import { test, before, after, describe } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { IngestClient } from "../src/ingest/client.ts";
import { registerLintRoutes } from "../src/api/lint-routes.ts";
import { createRouter } from "../src/http/router.ts";
import { createAuthenticator } from "../src/http/auth.ts";

/**
 * WHAT THESE TESTS PIN, AND WHY EACH ONE EXISTS
 *
 * `POST /lint/corpus` is a proxy over the ingest service's `POST /api/lint`, and it
 * answers `{ ranAt, summary }` where `summary` is the service's body untouched. The
 * failure modes are not "the JSON shape is wrong":
 *
 *   1. A CORPUS RESULT THAT IS NOT FROM THIS RUN. Every call has to reach the service and
 *      be stamped with its own `ranAt`. A cached or deduped answer shown as current is the
 *      exact lie this route exists to avoid, so freshness is pinned by two consecutive
 *      calls whose upstream bodies DIFFER: the second answer can only show the new body if
 *      this proxy really ran the lint again.
 *   2. A RESHAPED SUMMARY. `summary` is what the service sent, verbatim — including fields
 *      this product does not use (`health`) and the flat `results` array, which must not be
 *      grouped, filtered, reordered or validated. A proxy that understands one field starts
 *      dropping the next one the provider adds.
 *   3. A DROPPED STACK. The Stack travels as `?stackId=` on the upstream URL; dropping it
 *      silently lints the endpoint's bound Stack instead. Only the SENT query can show that.
 *   4. AN EMPTY `?stackId=`. Absence is the statement "no Stack named"; `stackId=""` names a
 *      Stack with no id.
 *   5. A REFUSAL FOLDED INTO `502`. A `503` (or a `4xx`) from the service is its own answer
 *      with its own body and travels unchanged; only a `5xx` other than `503` is this
 *      server's deployment fault. A failed run also gets NO `ranAt`: a timestamp on a
 *      failure would read as "a lint ran and produced this".
 *   6. A REQUEST BODY INVENTED ON THE WAY OUT. This proxy sends none, ever, and forwards
 *      whatever the caller sent nowhere.
 *
 * The fake host below answers exactly `POST /api/lint` and records every request — method,
 * raw query, body length — so a passing test proves what the proxy SENT, not merely what it
 * returned.
 */

const USER = "test-user";
const TOKEN = "test-token-value-1234";

const LINT_PATH = "/api/lint";

interface SeenRequest {
  method: string;
  path: string;
  /** The query exactly as it arrived, so an EMPTY parameter is distinguishable. */
  rawSearch: string;
  search: URLSearchParams;
  /** Bytes of request body the proxy actually sent. */
  bodyBytes: number;
  contentType: string | null;
}

/**
 * A stand-in for the lint endpoint: one route, one answer the test controls.
 *
 * Anything other than `POST /api/lint` answers `404`, so a test that passed against a more
 * forgiving fake — one that also accepted a GET, or a body — could not exist.
 */
class LintHost {
  readonly seen: SeenRequest[] = [];
  server!: Server;
  port = 0;
  /** The literal answer the next lint call receives. */
  next: { status: number; text: string } = { status: 200, text: "{}" };

  async start(): Promise<void> {
    this.server = createServer(async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(chunk as Buffer);

      const url = new URL(req.url ?? "/", "http://placeholder");
      const method = req.method ?? "GET";
      const contentType = req.headers["content-type"];
      this.seen.push({
        method,
        path: url.pathname,
        rawSearch: url.search,
        search: url.searchParams,
        bodyBytes: Buffer.concat(chunks).length,
        contentType: typeof contentType === "string" ? contentType : null,
      });

      if (method !== "POST" || url.pathname !== LINT_PATH) {
        res.writeHead(404, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: { code: "not_found", message: "no such route" } }));
        return;
      }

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

describe("the corpus lint proxy", () => {
  const host = new LintHost();
  let server: Server;
  let baseUrl: string;

  const startProxy = async (
    configured: boolean,
  ): Promise<{ server: Server; baseUrl: string }> => {
    const router = createRouter({
      authenticate: createAuthenticator({ users: `${USER}:${TOKEN}` }),
    });
    registerLintRoutes(router, {
      ingest: configured ? new IngestClient({ baseUrl: host.baseUrl, timeoutMs: 2000 }) : undefined,
    });
    const started = await router.listen(0, "127.0.0.1");
    return {
      server: started,
      baseUrl: `http://127.0.0.1:${(started.address() as AddressInfo).port}`,
    };
  };

  const headers = { "x-dev-token": TOKEN, "x-user-id": USER };

  /** One call through the proxy, keeping the raw text so bytes can be compared. */
  const call = async (
    init: {
      headers?: Record<string, string>;
      body?: unknown;
      path?: string;
      method?: string;
    } = {},
  ): Promise<{ status: number; text: string; body: unknown }> => {
    const res = await fetch(`${baseUrl}${init.path ?? "/lint/corpus"}`, {
      method: init.method ?? "POST",
      headers: init.headers ?? headers,
      ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
    });
    const text = await res.text();
    return { status: res.status, text, body: text === "" ? undefined : JSON.parse(text) };
  };

  before(async () => {
    await host.start();
    const started = await startProxy(true);
    server = started.server;
    baseUrl = started.baseUrl;
  });

  after(async () => {
    server?.close();
    await host.close();
  });

  // ---------------------------------------------------------------------------
  // Success: the wrapper adds a timestamp, and nothing else
  // ---------------------------------------------------------------------------

  test("200 answers the run's own timestamp and the upstream body untouched", async () => {
    // A flat `results` array and a `health` field this product does not use: both must
    // survive byte for byte, which is what "the summary is what the service sent" means.
    host.next = {
      status: 200,
      text:
        '{"errors":1,"warnings":2,"info":3,"results":[{"rule":"r2","severity":"warnings"},' +
        '{"rule":"r1","severity":"errors"}],"health":{"score":0.5}}',
    };

    const before = Date.now();
    const res = await call();
    const after = Date.now();

    assert.equal(res.status, 200);
    const body = res.body as { ranAt?: unknown; summary?: unknown };

    // The wrapper adds ONE key. Anything else appearing beside it is a reshape.
    assert.deepEqual(Object.keys(body).sort(), ["ranAt", "summary"]);

    assert.equal(typeof body.ranAt, "string");
    const ranAt = Date.parse(body.ranAt as string);
    assert.ok(Number.isFinite(ranAt), `ranAt must be a parseable timestamp, got ${String(body.ranAt)}`);
    assert.ok(ranAt >= before, "ranAt cannot predate the call that stamped it");
    assert.ok(ranAt <= after, "ranAt cannot postdate the answer");

    assert.deepEqual(body.summary, JSON.parse(host.next.text));
    // Byte for byte: the same value in the same order, with nothing added or dropped.
    assert.equal(JSON.stringify(body.summary), host.next.text);
  });

  // ---------------------------------------------------------------------------
  // No cache: every call is a new run
  // ---------------------------------------------------------------------------

  test("two consecutive calls are two upstream runs with their own ranAt", async () => {
    // The upstream body CHANGES between the calls, so a cached or deduped answer is
    // detectable: the second response could only carry the new body by running again.
    host.next = { status: 200, text: '{"errors":1,"warnings":0,"info":0,"results":[]}' };
    const firstCount = host.seen.length;
    const first = await call();
    host.next = { status: 200, text: '{"errors":9,"warnings":0,"info":0,"results":[]}' };
    const second = await call();

    assert.equal(firstCount + 2, host.seen.length, "each call must reach the service once");

    const firstBody = first.body as { ranAt: string; summary: { errors: number } };
    const secondBody = second.body as { ranAt: string; summary: { errors: number } };

    assert.equal(firstBody.summary.errors, 1);
    assert.equal(secondBody.summary.errors, 9, "a stale answer would still read 1");
    assert.equal(typeof secondBody.ranAt, "string");
    assert.ok(
      Date.parse(secondBody.ranAt) >= Date.parse(firstBody.ranAt),
      "the second run's timestamp cannot be older than the first run's",
    );
  });

  // ---------------------------------------------------------------------------
  // Where the request actually goes
  // ---------------------------------------------------------------------------

  test("the Stack travels in the query, encoded; no Stack means no parameter", async () => {
    const withStack = host.seen.length;
    await call({ headers: { ...headers, "x-stack-id": "stack one" } });
    const seen = host.seen[withStack];
    assert.equal(seen?.path, LINT_PATH);
    // Asserted on the SENT query: a dropped parameter looks identical in the response.
    assert.equal(seen?.rawSearch, "?stackId=stack%20one");
    assert.equal(seen?.search.get("stackId"), "stack one");

    const withoutStack = host.seen.length;
    await call();
    const bare = host.seen[withoutStack];
    assert.equal(bare?.path, LINT_PATH);
    // Not `?stackId=`: an empty value names a Stack whose id is "".
    assert.equal(bare?.rawSearch, "", "absence must stay absence, not an empty parameter");
    assert.equal(bare?.search.has("stackId"), false);
  });

  test("a blank or comma-joined x-stack-id names NO Stack, so no parameter is sent", async () => {
    // Two shapes that LOOK like a Stack and are not one. `requestStackId` collapses both to
    // "no Stack named", and the pin is on the SENT query: the failure this stops is an
    // `?stackId=` (empty value, a Stack whose id is "") or a `?stackId=a,b` (two tenants in
    // one parameter, which the service would either reject or resolve to whichever it picks).
    const cases: ReadonlyArray<readonly [string, string]> = [
      ["blank", "   "],
      ["comma-joined", "stack-a,stack-b"],
    ];

    for (const [label, header] of cases) {
      const at = host.seen.length;
      const res = await call({ headers: { ...headers, "x-stack-id": header } });

      // The call still runs: refusing to name a tenant is not refusing to lint.
      assert.equal(res.status, 200, `${label}: the run still happens`);
      const seen = host.seen[at];
      assert.equal(seen?.path, LINT_PATH, label);
      assert.equal(seen?.rawSearch, "", `${label}: an unnamed Stack sends no query at all`);
      assert.equal(seen?.search.has("stackId"), false, `${label}: not even an empty parameter`);
    }
  });

  // ---------------------------------------------------------------------------
  // Refusals are the service's answer, and are never given a timestamp
  // ---------------------------------------------------------------------------

  test("a 503 keeps the service's status and body, and invents no ranAt", async () => {
    const text = '{"error":{"code":"lint_unavailable","message":"the wiki is not readable"}}';
    host.next = { status: 503, text };

    const res = await call();
    assert.equal(res.status, 503, "a service refusing this run is not a deployment outage");
    assert.equal(res.text, text, "the body carries the code a client branches on");
    assert.equal((res.body as { ranAt?: unknown }).ranAt, undefined);
  });

  test("any other 4xx travels unchanged too, never folded into the 502", async () => {
    // The rule rather than an enumeration: a proxy that passes only the codes someone
    // thought of rewrites the next one the service adds. A malformed Stack is a caller's
    // typo, not an outage behind this server.
    const text = '{"error":{"code":"invalid_stack","message":"not a stack id"}}';
    host.next = { status: 400, text };

    const res = await call({ headers: { ...headers, "x-stack-id": "nope" } });
    assert.equal(res.status, 400);
    assert.equal(res.text, text);
  });

  test("an upstream 500 is this call failing, so it becomes 502 with no ranAt", async () => {
    host.next = { status: 500, text: '{"error":{"code":"internal_error","message":"boom"}}' };

    const res = await call();
    assert.equal(res.status, 502);
    assert.equal((res.body as { error?: string }).error, "ingest_service_error");
    assert.equal((res.body as { ranAt?: unknown }).ranAt, undefined);
  });

  // ---------------------------------------------------------------------------
  // Authentication, and the request body we never send
  // ---------------------------------------------------------------------------

  test("no session is a 401, and reaches no service", async () => {
    const before = host.seen.length;
    const res = await fetch(`${baseUrl}/lint/corpus`, { method: "POST" });
    assert.equal(res.status, 401);
    assert.equal(host.seen.length, before, "an unauthenticated lint never reaches the service");
  });

  test("no request body goes upstream, whatever the caller sent", async () => {
    host.next = { status: 200, text: '{"errors":0,"warnings":0,"info":0,"results":[]}' };
    const before = host.seen.length;
    // A caller that sends something must not cause it to be forwarded: the service's lint
    // route takes no body, and inventing one here would be this proxy guessing a contract.
    const res = await call({ body: { stackId: "ignored", scope: "everything" } });

    assert.equal(res.status, 200);
    assert.equal(host.seen.length - before, 1, "exactly one upstream call");
    const seen = host.seen[before];
    assert.equal(seen?.method, "POST");
    assert.equal(seen?.bodyBytes, 0, "the proxy sends no body upstream");
    assert.equal(seen?.contentType, null, "no body means no declared content-type either");
  });

  test("an unconfigured deployment answers 503 without reaching anything", async () => {
    const before = host.seen.length;
    const unconfigured = await startProxy(false);
    try {
      const res = await fetch(`${unconfigured.baseUrl}/lint/corpus`, {
        method: "POST",
        headers,
      });
      assert.equal(res.status, 503);
      const body = (await res.json()) as { error?: string };
      assert.equal(body.error, "ingest_not_configured");
    } finally {
      unconfigured.server.close();
    }
    assert.equal(host.seen.length, before);
  });

  // ---------------------------------------------------------------------------
  // `health` is not read
  // ---------------------------------------------------------------------------

  test("a health field of a shape nobody expects is carried, not validated or dropped", async () => {
    // `health` is the field this product knowingly ignores. Ignoring it means passing it
    // through: a value that validates cleanly proves nothing, so this one could not be a
    // number and is not the shape any consumer here would accept.
    host.next = {
      status: 200,
      text: '{"errors":0,"warnings":0,"info":0,"results":[],"health":{"score":"weird"}}',
    };

    const res = await call();
    assert.equal(res.status, 200);
    const summary = (res.body as { summary: unknown }).summary;
    assert.deepEqual(summary, JSON.parse(host.next.text));
    assert.equal(JSON.stringify(summary), host.next.text, "no path may read, repair or drop it");
    assert.deepEqual((summary as { health: unknown }).health, { score: "weird" });
  });
});
