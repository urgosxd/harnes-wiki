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
 *      so a passing test proves what the proxy SENT: the `include_retired` query travels
 *      exactly as admitted, and a blank parameter is OMITTED rather than sent as an empty one.
 *   2. AN INVALID FILTER THAT REACHES THE SERVICE. `include_retired` is validated locally with
 *      ZERO upstream requests: anything outside the two literals (case-sensitive, untrimmed)
 *      or a repeated parameter answers `400 invalid_include_retired`.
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

  test("a blank include_retired is OMITTED upstream rather than sent as an empty parameter", async () => {
    host.next = { status: 200, text: RELATIONSHIPS_200 };

    const before = host.seen.length;
    const res = await call({ path: "/stacks/s1/relationships?include_retired=" });

    assert.equal(res.status, 200);
    assert.equal(host.seen.length - before, 1);
    const seen = host.seen[before];
    assert.equal(seen?.path, "/stacks/s1/relationships");
    assert.equal(seen?.rawSearch, "", "no empty parameter reaches the service");
  });

  test("a whitespace-only include_retired is omitted upstream too", async () => {
    host.next = { status: 200, text: RELATIONSHIPS_200 };

    const before = host.seen.length;
    const res = await call({ path: "/stacks/s1/relationships?include_retired=%20%20" });

    assert.equal(res.status, 200);
    assert.equal(host.seen.length - before, 1);
    assert.equal(host.seen[before]?.rawSearch, "");
  });

  // ---------------------------------------------------------------------------
  // GET /stacks/:stackId/relationships — local validation, zero upstream calls
  // ---------------------------------------------------------------------------

  test("an include_retired outside the literals answers 400 invalid_include_retired with zero upstream requests", async () => {
    const cases: ReadonlyArray<readonly [string, string]> = [
      ["a word that is not a literal", "yes"],
      ["uppercase is refused, not folded", "TRUE"],
      ["mixed case is refused", "True"],
      ["the numeric spelling is refused", "1"],
      ["padded whitespace is refused, not trimmed", "%20true%20"],
    ];
    for (const [label, raw] of cases) {
      const before = host.seen.length;
      const res = await call({ path: `/stacks/s1/relationships?include_retired=${raw}` });
      assert.equal(res.status, 400, label);
      assert.equal((res.body as { error?: string }).error, "invalid_include_retired", label);
      const message = (res.body as { message?: string }).message ?? "";
      assert.match(message, /include_retired/, label);
      assert.match(message, /"true".*"false"/, label);
      assert.equal(host.seen.length, before, `${label}: zero upstream requests`);
    }
  });

  test("a repeated include_retired answers 400 invalid_include_retired with zero upstream requests", async () => {
    const cases: ReadonlyArray<readonly [string, string]> = [
      ["the same value twice", "?include_retired=true&include_retired=true"],
      ["two different values", "?include_retired=true&include_retired=false"],
      ["one valid and one invalid", "?include_retired=true&include_retired=yes"],
    ];
    for (const [label, query] of cases) {
      const before = host.seen.length;
      const res = await call({ path: `/stacks/s1/relationships${query}` });
      assert.equal(res.status, 400, label);
      assert.equal((res.body as { error?: string }).error, "invalid_include_retired", label);
      assert.equal(host.seen.length, before, `${label}: zero upstream requests`);
    }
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
        { status: 404, text: '{"detail":"stack_not_found"}' },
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

  test("IngestClient.listStackRelationships omits a blank filter and encodes the id as one segment", async () => {
    host.next = { status: 200, text: RELATIONSHIPS_200 };
    const client = new IngestClient({ baseUrl: host.baseUrl, timeoutMs: 2000 });

    const cases: ReadonlyArray<readonly [string | undefined, string]> = [
      [undefined, ""],
      ["", ""],
      ["   ", ""],
      ["true", "?include_retired=true"],
      ["false", "?include_retired=false"],
    ];
    for (const [value, expected] of cases) {
      const before = host.seen.length;
      const response = await client.listStackRelationships("s1", value);
      assert.equal(response.status, 200, JSON.stringify(value));
      assert.equal(host.seen.length - before, 1, JSON.stringify(value));
      assert.equal(host.seen[before]?.rawSearch, expected, JSON.stringify(value));
    }

    const before = host.seen.length;
    await client.listStackRelationships("stack one/slash", "true");
    assert.equal(host.seen[before]?.path, "/stacks/stack%20one%2Fslash/relationships");
    assert.equal(host.seen[before]?.rawSearch, "?include_retired=true");
  });
});
