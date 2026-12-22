import { test, before, after, describe } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { IngestClient } from "../src/ingest/client.ts";
import { registerContradictionRoutes } from "../src/api/contradiction-routes.ts";
import { createRouter } from "../src/http/router.ts";
import { createAuthenticator } from "../src/http/auth.ts";

/**
 * WHAT THESE TESTS PIN, AND WHY EACH ONE EXISTS
 *
 * S6 (entity override actions) adds TWO read-only BFF listings to the contradiction proxy:
 *
 *   - `GET /stacks/:stackId/relationships[?include_retired=true|false]` — a NEW upstream read
 *     the adapter speaks for the first time;
 *   - `GET /stacks/:stackId/documents` — an EXISTING upstream read, already wrapped by
 *     `IngestClient.listStackDocuments`.
 *
 * The failure modes this file exists for:
 *
 *   1. A DROPPED OR ALTERED REQUEST. The stub records method, path and the raw search string,
 *      so a passing test proves what the proxy SENT: EVERY occurrence of `include_retired`
 *      travels upstream raw, one pair per occurrence and in order — a blank value arrives as
 *      `include_retired=`, a repeated key as two pairs, never trimmed and never interpreted —
 *      while a foreign query key (`stackId`) is dropped.
 *   2. A PARAMETER DECIDED LOCALLY. It is NOT: this listing deliberately delegates the query
 *      contract to the service, so a value outside the admitted tokens is reforwarded and the
 *      service's own answer (`422 bool_parsing`, body byte-for-byte) reaches the client. There
 *      is no local `400 invalid_include_retired` any more, and such a call costs exactly one
 *      upstream request.
 *   3. A LISTING BODY THE PROXY INVENTED OR WRAPPED. A `200` travels verbatim and bare.
 *   4. A REFUSAL FOLDED INTO 502. Every status below 500 (and 503) passes through with the
 *      upstream body; only a 5xx other than 503 becomes `502 ingest_service_error`; an
 *      unreachable upstream becomes `502 ingest_service_*`.
 *   5. A REQUEST THAT CARRIES MORE THAN A READ. Both routes are GET or nothing: no body bytes,
 *      no `content-type`, and no Host/Origin/cookie/x-stack-id of the browser's forwarded —
 *      the Stack id comes from the PATH only, as ONE percent-encoded segment.
 */

const USER = "test-user";
const TOKEN = "test-token-value-1234";

interface SeenRequest {
  method: string;
  path: string;
  /** The query exactly as it arrived, so an empty parameter is distinguishable. */
  rawSearch: string;
  search: URLSearchParams;
  bodyBytes: number;
  body: string;
  contentType: string | null;
  host: string | undefined;
  origin: string | undefined;
  cookie: string | undefined;
  xStackId: string | undefined;
}

/**
 * A stand-in for the compilation backend: answers every request with the answer the test
 * controls and records the request verbatim. Tests assert the recorded method, path, search
 * and body, and compare `seen.length` before and after to prove "zero upstream requests".
 */
class ListHost {
  readonly seen: SeenRequest[] = [];
  server!: Server;
  port = 0;
  /** The literal answer the next upstream request receives. */
  next: { status: number; text: string } = { status: 200, text: "{}" };

  async start(): Promise<void> {
    this.server = createServer(async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(chunk as Buffer);

      const url = new URL(req.url ?? "/", "http://placeholder");
      const contentType = req.headers["content-type"];
      const origin = req.headers["origin"];
      const cookie = req.headers["cookie"];
      const xStackId = req.headers["x-stack-id"];
      const hostHeader = req.headers["host"];
      this.seen.push({
        method: req.method ?? "GET",
        path: url.pathname,
        rawSearch: url.search,
        search: url.searchParams,
        bodyBytes: Buffer.concat(chunks).length,
        body: Buffer.concat(chunks).toString("utf8"),
        contentType: typeof contentType === "string" ? contentType : null,
        host: typeof hostHeader === "string" ? hostHeader : undefined,
        origin: typeof origin === "string" ? origin : undefined,
        cookie: typeof cookie === "string" ? cookie : undefined,
        xStackId: typeof xStackId === "string" ? xStackId : undefined,
      });

      res.writeHead(this.next.status, { "content-type": "application/json" });
      res.end(this.next.text);
    });
    await new Promise<void>((resolve) => this.server.listen(0, "127.0.0.1", resolve));
    this.port = (this.server.address() as AddressInfo).port;
  }

  get baseUrl(): string {
    return `http://127.0.0.1:${this.port}`;
  }

  async close(): Promise<void> {
    await new Promise<void>((resolve, reject) =>
      this.server.close((error) => (error ? reject(error) : resolve())),
    );
  }
}

interface CallInit {
  method?: string;
  path: string;
  headers?: Record<string, string>;
}

/** One relationship as `GET /stacks/:stackId/relationships` publishes it. */
const RELATIONSHIPS_200 =
  '{"relationships":[{"relationshipId":"rel1","fromEntityId":"e1","toEntityId":"e2",' +
  '"fromLabel":null,"toLabel":null,"type":"depends_on","polarity":"positive",' +
  '"modality":"asserted","retiredAt":null,"supersededBy":null}]}';

/** One document as `GET /stacks/:stackId/documents` publishes it. */
const DOCUMENTS_200 =
  '[{"id":"doc1","stack_id":"s1","filename":"informe.md","size_bytes":10,' +
  '"content_type":"text/markdown","source_hash":"h1","truncated":false,' +
  '"original_length":10,"ingested_at":"2026-01-01T00:00:00.000Z","audit":{}}]';

describe("the entity override listings proxy", () => {
  const host = new ListHost();
  let server: Server;
  let baseUrl: string;

  const headers = { "x-dev-token": TOKEN, "x-user-id": USER };

  const startProxy = async (
    ingest: IngestClient | undefined,
  ): Promise<{ server: Server; baseUrl: string }> => {
    const router = createRouter({
      authenticate: createAuthenticator({ users: `${USER}:${TOKEN}` }),
    });
    registerContradictionRoutes(router, { ingest });
    const started = await router.listen(0, "127.0.0.1");
    return {
      server: started,
      baseUrl: `http://127.0.0.1:${(started.address() as AddressInfo).port}`,
    };
  };

  /** One call through the proxy, keeping the raw text so bytes can be compared. */
  const call = async (
    init: CallInit,
  ): Promise<{ status: number; text: string; body: unknown }> => {
    const res = await fetch(`${baseUrl}${init.path}`, {
      method: init.method ?? "GET",
      headers: init.headers ?? headers,
    });
    const text = await res.text();
    return { status: res.status, text, body: text === "" ? undefined : JSON.parse(text) };
  };

  before(async () => {
    await host.start();
    const started = await startProxy(
      new IngestClient({ baseUrl: host.baseUrl, timeoutMs: 2000 }),
    );
    server = started.server;
    baseUrl = started.baseUrl;
  });

  after(async () => {
    server?.close();
    await host.close();
  });

  // ---------------------------------------------------------------------------
  // GET /stacks/:stackId/relationships — the query contract
  // ---------------------------------------------------------------------------

  test("relationships with no include_retired GETs the path with NO query and forwards the bare body", async () => {
    host.next = { status: 200, text: RELATIONSHIPS_200 };

    const before = host.seen.length;
    const res = await call({ path: "/stacks/s1/relationships" });

    assert.equal(res.status, 200);
    // Bare payload: no wrapper key around the upstream object.
    assert.equal(res.text, RELATIONSHIPS_200);
    assert.equal(host.seen.length - before, 1, "exactly one upstream request");
    const seen = host.seen[before];
    assert.equal(seen?.method, "GET");
    assert.equal(seen?.path, "/stacks/s1/relationships");
    assert.equal(seen?.rawSearch, "", "an absent filter stays absent upstream");
    assert.equal(seen?.bodyBytes, 0);
    assert.equal(seen?.contentType, null);
  });

  test("include_retired=true travels raw and untrimmed as ?include_retired=true", async () => {
    host.next = { status: 200, text: RELATIONSHIPS_200 };

    const before = host.seen.length;
    const res = await call({ path: "/stacks/s1/relationships?include_retired=true" });

    assert.equal(res.status, 200);
    assert.equal(res.text, RELATIONSHIPS_200);
    assert.equal(host.seen.length - before, 1);
    const seen = host.seen[before];
    assert.equal(seen?.method, "GET");
    assert.equal(seen?.path, "/stacks/s1/relationships");
    assert.equal(seen?.rawSearch, "?include_retired=true");
    assert.equal(seen?.search.get("include_retired"), "true");
    assert.equal(seen?.bodyBytes, 0);
    assert.equal(seen?.contentType, null);
  });

  test("include_retired=false travels raw and untrimmed as ?include_retired=false", async () => {
    host.next = { status: 200, text: RELATIONSHIPS_200 };

    const before = host.seen.length;
    const res = await call({ path: "/stacks/s1/relationships?include_retired=false" });

    assert.equal(res.status, 200);
    assert.equal(res.text, RELATIONSHIPS_200);
    assert.equal(host.seen.length - before, 1);
    const seen = host.seen[before];
    assert.equal(seen?.method, "GET");
    assert.equal(seen?.path, "/stacks/s1/relationships");
    assert.equal(seen?.rawSearch, "?include_retired=false");
    assert.equal(seen?.search.get("include_retired"), "false");
  });

  test("a blank include_retired is REFORWARDED raw as an empty parameter, never omitted", async () => {
    host.next = { status: 200, text: RELATIONSHIPS_200 };

    const before = host.seen.length;
    const res = await call({ path: "/stacks/s1/relationships?include_retired=" });

    assert.equal(res.status, 200);
    assert.equal(res.text, RELATIONSHIPS_200);
    assert.equal(host.seen.length - before, 1, "exactly one upstream request");
    const seen = host.seen[before];
    assert.equal(seen?.path, "/stacks/s1/relationships");
    assert.equal(
      seen?.rawSearch,
      "?include_retired=",
      "the empty value reaches the service as an empty parameter",
    );
    assert.deepEqual(seen?.search.getAll("include_retired"), [""]);
  });

  test("a whitespace-only include_retired is reforwarded verbatim, never trimmed away", async () => {
    host.next = { status: 200, text: RELATIONSHIPS_200 };

    const before = host.seen.length;
    const res = await call({ path: "/stacks/s1/relationships?include_retired=%20%20" });

    assert.equal(res.status, 200);
    assert.equal(res.text, RELATIONSHIPS_200);
    assert.equal(host.seen.length - before, 1, "exactly one upstream request");
    const seen = host.seen[before];
    assert.equal(seen?.path, "/stacks/s1/relationships");
    assert.equal(seen?.rawSearch, "?include_retired=%20%20");
    assert.deepEqual(seen?.search.getAll("include_retired"), ["  "]);
  });

  // ---------------------------------------------------------------------------
  // GET /stacks/:stackId/relationships — no local validation, the service decides
  // ---------------------------------------------------------------------------

  test("an include_retired outside the literals is reforwarded raw with NO local refusal", async () => {
    host.next = { status: 200, text: RELATIONSHIPS_200 };

    const before = host.seen.length;
    const res = await call({ path: "/stacks/s1/relationships?include_retired=maybe" });

    assert.equal(res.status, 200, "the BFF no longer refuses include_retired locally");
    assert.equal(res.text, RELATIONSHIPS_200);
    assert.equal(host.seen.length - before, 1, "exactly one upstream request");
    const seen = host.seen[before];
    assert.equal(seen?.method, "GET");
    assert.equal(seen?.path, "/stacks/s1/relationships");
    assert.equal(seen?.rawSearch, "?include_retired=maybe");
    assert.deepEqual(seen?.search.getAll("include_retired"), ["maybe"]);
  });

  test("every other literal zone is reforwarded raw too: case, digits and padding are not folded", async () => {
    const cases: ReadonlyArray<readonly [string, string, string]> = [
      ["uppercase is not folded", "TRUE", "?include_retired=TRUE"],
      ["mixed case is not folded", "True", "?include_retired=True"],
      ["the numeric spelling is not interpreted", "1", "?include_retired=1"],
      ["padded whitespace is not trimmed", "%20true%20", "?include_retired=%20true%20"],
    ];
    for (const [label, raw, expected] of cases) {
      host.next = { status: 200, text: RELATIONSHIPS_200 };
      const before = host.seen.length;
      const res = await call({ path: `/stacks/s1/relationships?include_retired=${raw}` });
      assert.equal(res.status, 200, label);
      assert.equal(host.seen.length - before, 1, `${label}: exactly one upstream request`);
      assert.equal(host.seen[before]?.rawSearch, expected, label);
    }
  });

  test("a repeated include_retired is reforwarded as ONE upstream pair per occurrence, in order", async () => {
    const cases: ReadonlyArray<readonly [string, string, readonly string[]]> = [
      [
        "two different values",
        "?include_retired=true&include_retired=false",
        ["true", "false"],
      ],
      [
        "the same value twice",
        "?include_retired=true&include_retired=true",
        ["true", "true"],
      ],
      [
        "one valid and one invalid",
        "?include_retired=true&include_retired=yes",
        ["true", "yes"],
      ],
    ];
    for (const [label, query, expected] of cases) {
      host.next = { status: 200, text: RELATIONSHIPS_200 };
      const before = host.seen.length;
      const res = await call({ path: `/stacks/s1/relationships${query}` });
      assert.equal(res.status, 200, label);
      assert.equal(res.text, RELATIONSHIPS_200, label);
      assert.equal(host.seen.length - before, 1, `${label}: exactly one upstream request`);
      const seen = host.seen[before];
      assert.equal(seen?.path, "/stacks/s1/relationships", label);
      assert.equal(seen?.rawSearch, query, label);
      assert.deepEqual(seen?.search.getAll("include_retired"), expected, label);
    }
  });

  test("a 422 bool_parsing answer passes through with its detail[] body byte-for-byte", async () => {
    const body =
      '{"detail":[{"type":"bool_parsing","loc":["query","include_retired"],' +
      '"msg":"Input should be a valid boolean, unable to interpret input","input":"maybe"}]}';
    host.next = { status: 422, text: body };

    const before = host.seen.length;
    const res = await call({ path: "/stacks/s1/relationships?include_retired=maybe" });

    assert.equal(res.status, 422, "the upstream 422 is forwarded, not turned into a 400 or 502");
    assert.equal(res.text, body, "the upstream body reaches the client byte-for-byte");
    assert.equal(host.seen.length - before, 1, "exactly one upstream request");
    assert.equal(
      host.seen[before]?.rawSearch,
      "?include_retired=maybe",
      "the value that caused the 422 was forwarded raw",
    );
  });

  test("a malformed-stackId 422 naming loc path/stackId passes through byte-for-byte too", async () => {
    const body =
      '{"detail":[{"type":"uuid_parsing","loc":["path","stackId"],' +
      '"msg":"Input should be a valid UUID, invalid character","input":"not-a-uuid"}]}';
    host.next = { status: 422, text: body };

    const before = host.seen.length;
    const res = await call({ path: "/stacks/not-a-uuid/relationships" });

    assert.equal(res.status, 422);
    assert.equal(res.text, body, "the upstream body reaches the client byte-for-byte");
    assert.equal(host.seen.length - before, 1, "the BFF does not pre-validate the Stack id");
    assert.equal(host.seen[before]?.path, "/stacks/not-a-uuid/relationships");
  });

  test("a 404 answer carries the backend's own detail text, never a stack_not_found literal", async () => {
    const body = `{"detail":"Stack 's1' not found"}`;
    host.next = { status: 404, text: body };

    const before = host.seen.length;
    const res = await call({ path: "/stacks/s1/relationships?include_retired=true" });

    assert.equal(res.status, 404);
    assert.equal(res.text, body, "the detail the service wrote arrives byte-for-byte");
    assert.equal(host.seen.length - before, 1, "exactly one upstream request");
  });

  // ---------------------------------------------------------------------------
  // GET /stacks/:stackId/documents
  // ---------------------------------------------------------------------------

  test("documents GETs /stacks/:stackId/documents with no query, no body and no content-type", async () => {
    host.next = { status: 200, text: DOCUMENTS_200 };

    const before = host.seen.length;
    const res = await call({ path: "/stacks/s1/documents" });

    assert.equal(res.status, 200);
    assert.equal(res.text, DOCUMENTS_200);
    assert.equal(host.seen.length - before, 1, "exactly one upstream request");
    const seen = host.seen[before];
    assert.equal(seen?.method, "GET");
    assert.equal(seen?.path, "/stacks/s1/documents");
    assert.equal(seen?.rawSearch, "", "no query reaches the documents listing");
    assert.equal(seen?.bodyBytes, 0, "no body reaches upstream");
    assert.equal(seen?.contentType, null, "no content-type on a GET");
  });

  test("no browser header is forwarded upstream on either listing and stackId comes from the path only", async () => {
    host.next = { status: 200, text: DOCUMENTS_200 };

    for (const path of ["/stacks/s1/relationships", "/stacks/s1/documents"]) {
      const before = host.seen.length;
      const res = await call({
        path,
        headers: {
          ...headers,
          "x-stack-id": "other-stack",
          cookie: "session=abc",
          origin: "http://browser.test",
        },
      });
      assert.equal(res.status, 200, path);
      assert.equal(host.seen.length - before, 1, path);
      const seen = host.seen[before];
      assert.equal(seen?.path, path, `${path}: stackId comes from the path`);
      assert.equal(seen?.xStackId, undefined, `${path}: x-stack-id is never forwarded`);
      assert.equal(seen?.cookie, undefined, `${path}: no cookie is forwarded`);
      assert.equal(seen?.origin, undefined, `${path}: no Origin is forwarded`);
      assert.equal(seen?.host, `127.0.0.1:${host.port}`, `${path}: Host is the configured origin`);
    }
  });

  test("an x-stack-id query cannot displace the path Stack on either listing", async () => {
    host.next = { status: 200, text: RELATIONSHIPS_200 };

    for (const path of [
      "/stacks/s1/relationships?stackId=other",
      "/stacks/s1/documents?stackId=other",
    ]) {
      const before = host.seen.length;
      const res = await call({ path });
      assert.equal(res.status, 200, path);
      assert.equal(host.seen.length - before, 1, path);
      const seen = host.seen[before];
      assert.equal(seen?.path, path.split("?")[0], `${path}: the path carries the Stack`);
      assert.equal(
        new URLSearchParams(seen?.rawSearch ?? "").get("stackId"),
        null,
        `${path}: a stackId query is never forwarded`,
      );
    }
  });

  // ---------------------------------------------------------------------------
  // Percent-encoded stackId — one encoded segment on both routes
  // ---------------------------------------------------------------------------

  test("a stackId needing encoding travels as ONE encoded path segment on both listings", async () => {
    host.next = { status: 200, text: DOCUMENTS_200 };

    const raw = "stack one/slash";
    const encoded = encodeURIComponent(raw);
    for (const path of [
      `/stacks/${encoded}/relationships?include_retired=true`,
      `/stacks/${encoded}/documents`,
    ]) {
      const before = host.seen.length;
      const res = await call({ path });
      assert.equal(res.status, 200, path);
      assert.equal(host.seen.length - before, 1, path);
      const seen = host.seen[before];
      assert.equal(
        seen?.path,
        `/stacks/${encoded}/${path.includes("relationships") ? "relationships" : "documents"}`,
        `${path}: the encoded id stays one segment`,
      );
    }
  });

  // ---------------------------------------------------------------------------
  // Passthrough of upstream codes — both listings, same rule
  // ---------------------------------------------------------------------------

  test("both listings pass 200, 404, 400 and 503 through verbatim and bare", async () => {
    const routes = ["/stacks/s1/relationships", "/stacks/s1/documents"];
    for (const route of routes) {
      for (const next of [
        { status: 200, text: route.includes("relationships") ? RELATIONSHIPS_200 : DOCUMENTS_200 },
        { status: 404, text: `{"detail":"Stack 's1' not found"}` },
        { status: 400, text: '{"detail":"bad stack id"}' },
        { status: 409, text: '{"detail":"already_retired"}' },
        { status: 503, text: '{"detail":"unavailable"}' },
      ]) {
        host.next = next;
        const before = host.seen.length;
        const res = await call({ path: route });
        assert.equal(res.status, next.status, `${route} ${next.text}`);
        assert.equal(res.text, next.text, `${route} ${next.text}`);
        assert.equal(host.seen.length - before, 1, `${route}: one upstream request`);
      }
    }
  });

  test("both listings turn any other 5xx into 502 ingest_service_error", async () => {
    for (const route of ["/stacks/s1/relationships", "/stacks/s1/documents"]) {
      for (const upstreamStatus of [500, 501, 502, 504]) {
        host.next = { status: upstreamStatus, text: '{"detail":"boom"}' };
        const before = host.seen.length;
        const res = await call({ path: route });
        assert.equal(res.status, 502, `${route} upstream ${upstreamStatus}`);
        assert.equal(
          (res.body as { error?: string }).error,
          "ingest_service_error",
          `${route} upstream ${upstreamStatus}`,
        );
        assert.match(
          (res.body as { message?: string }).message ?? "",
          new RegExp(`the ingest service answered ${upstreamStatus}`),
          `${route} upstream ${upstreamStatus}`,
        );
        assert.equal(host.seen.length - before, 1, `${route}: the fault was an upstream answer`);
      }
    }
  });

  test("both listings answer 502 ingest_service_network when the upstream is unreachable", async () => {
    const dead = await startProxy(
      new IngestClient({ baseUrl: "http://127.0.0.1:1", timeoutMs: 2000 }),
    );
    try {
      for (const route of ["/stacks/s1/relationships", "/stacks/s1/documents"]) {
        const res = await fetch(`${dead.baseUrl}${route}`, { headers });
        assert.equal(res.status, 502, route);
        const body = (await res.json()) as { error?: string; message?: string };
        assert.equal(body.error, "ingest_service_network", route);
        assert.ok((body.message ?? "").length > 0, route);
      }
    } finally {
      dead.server.close();
    }
  });

  test("both listings answer 503 ingest_not_configured on an unconfigured deployment and reach nothing", async () => {
    const before = host.seen.length;
    const unconfigured = await startProxy(undefined);
    try {
      for (const route of [
        "/stacks/s1/relationships",
        "/stacks/s1/relationships?include_retired=true",
        "/stacks/s1/documents",
      ]) {
        const res = await fetch(`${unconfigured.baseUrl}${route}`, { headers });
        assert.equal(res.status, 503, route);
        const body = (await res.json()) as { error?: string };
        assert.equal(body.error, "ingest_not_configured", route);
      }
    } finally {
      unconfigured.server.close();
    }
    assert.equal(host.seen.length, before, "an unconfigured deployment never reaches the service");
  });

  // ---------------------------------------------------------------------------
  // The client seam: one method for the new read, the existing one for documents
  // ---------------------------------------------------------------------------

  test("IngestClient.listStackRelationships sends one pair per occurrence, nothing when empty, and one encoded segment", async () => {
    host.next = { status: 200, text: RELATIONSHIPS_200 };
    const client = new IngestClient({ baseUrl: host.baseUrl, timeoutMs: 2000 });

    const cases: ReadonlyArray<readonly [readonly string[] | undefined, string, readonly string[]]> = [
      [undefined, "", []],
      [[], "", []],
      [["true"], "?include_retired=true", ["true"]],
      [["false"], "?include_retired=false", ["false"]],
      [[""], "?include_retired=", [""]],
      [["   "], "?include_retired=%20%20%20", ["   "]],
      [["maybe"], "?include_retired=maybe", ["maybe"]],
      [
        ["true", "false"],
        "?include_retired=true&include_retired=false",
        ["true", "false"],
      ],
    ];
    for (const [values, expected, expectedValues] of cases) {
      const label = JSON.stringify(values);
      const before = host.seen.length;
      const response = await client.listStackRelationships("s1", values);
      assert.equal(response.status, 200, label);
      assert.equal(host.seen.length - before, 1, label);
      assert.equal(host.seen[before]?.rawSearch, expected, label);
      assert.deepEqual(host.seen[before]?.search.getAll("include_retired"), expectedValues, label);
    }

    const before = host.seen.length;
    await client.listStackRelationships("stack one/slash", ["true"]);
    assert.equal(host.seen[before]?.path, "/stacks/stack%20one%2Fslash/relationships");
    assert.equal(host.seen[before]?.rawSearch, "?include_retired=true");
  });
});
