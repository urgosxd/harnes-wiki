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
 * The stack compile proxy regenerates the wiki prose from the content already stored
 * (`wiki.source_documents`), so it is the HOST's stack compile, NOT the KG per-document
 * route:
 *
 *   BFF:      POST /stacks/:stackId/compile        (prefix `/api` is added by nginx/vite)
 *   upstream: POST /api/compile?stackId=<stackId>  (same deps.ingest baseUrl, no body)
 *
 * The failure modes this file exists for:
 *
 *   1. THE WRONG UPSTREAM PATH. The KG per-document route
 *      `/stacks/:stackId/documents/:docId/compile` only reads chunks and writes KG; it
 *      does not compile prose. The stub records method, path and raw search, so a passing
 *      test proves the proxy sent EXACTLY `POST /api/compile?stackId=<stackId>` — and one
 *      upstream request only — never the KG per-document route.
 *   2. A BODY, CREDENTIAL OR BROWSER HEADER INVENTED OR FORWARDED. Compile takes no body,
 *      no content-type, no API key and no browser credentials. The origin policy allows a
 *      request with NO Origin only when Host matches the bound host:port and
 *      Sec-Fetch-Site !== 'cross-site'; the adapter must neither forward the browser's
 *      Origin/Sec-Fetch-Site nor inject one. The stub records all of them.
 *   3. A REFUSAL FOLDED INTO 502. Every status below 500 and 503 itself pass through with
 *      the upstream body byte-for-byte — including the `409 {"error":{"code":"busy",
 *      "message":"another compile is in progress"}}` and the 404/422 refusals. Any other
 *      5xx becomes `502 ingest_service_error`.
 *   4. A 200 THE PROXY RESHAPED. `{...CompileResult, dimensions}` travels bare and
 *      byte-for-byte.
 *   5. A CALL THAT REACHED UPSTREAM WHEN IT SHOULD NOT. Unconfigured deployment answers
 *      `503 ingest_not_configured`; an unauthenticated call answers `401`; both with zero
 *      upstream requests.
 */

const USER = "test-user";
const TOKEN = "test-token-value-1234";

interface SeenRequest {
  method: string;
  path: string;
  /** The query exactly as it arrived, so the stackId pair is visible verbatim. */
  rawSearch: string;
  search: URLSearchParams;
  bodyBytes: number;
  body: string;
  contentType: string | null;
  host: string | undefined;
  origin: string | undefined;
  secFetchSite: string | undefined;
  cookie: string | undefined;
  apiKey: string | undefined;
  xStackId: string | undefined;
}

/**
 * A stand-in for the compilation host: answers every request with the answer the test
 * controls and records the request verbatim.
 */
class StubHost {
  readonly seen: SeenRequest[] = [];
  server!: Server;
  port = 0;
  /** The literal answer the next upstream request receives. */
  next: { status: number; text: string } = { status: 200, text: "{}" };
  /** Delay every answer by this many milliseconds, so a deadline can be observed. */
  delayMs = 0;

  async start(): Promise<void> {
    this.server = createServer(async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(chunk as Buffer);
      const rawBody = Buffer.concat(chunks);

      const url = new URL(req.url ?? "/", "http://placeholder");
      const header = (name: string): string | undefined => {
        const value = req.headers[name];
        return typeof value === "string" ? value : undefined;
      };
      this.seen.push({
        method: req.method ?? "GET",
        path: url.pathname,
        rawSearch: url.search,
        search: url.searchParams,
        bodyBytes: rawBody.length,
        body: rawBody.toString("utf8"),
        contentType: header("content-type") ?? null,
        host: header("host"),
        origin: header("origin"),
        secFetchSite: header("sec-fetch-site"),
        cookie: header("cookie"),
        apiKey: header("x-api-key"),
        xStackId: header("x-stack-id"),
      });

      if (this.delayMs > 0) await new Promise((resolve) => setTimeout(resolve, this.delayMs));
      if (!res.writableEnded && !res.destroyed) {
        try {
          res.writeHead(this.next.status, { "content-type": "application/json" });
          res.end(this.next.text);
        } catch {
          // The client already aborted the socket; nothing to answer.
        }
      }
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

describe("the stack compile proxy (host POST /api/compile?stackId=)", () => {
  const host = new StubHost();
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

  /** One compile through the proxy, keeping the raw text so bytes can be compared. */
  const compile = async (
    stackId: string,
    extraHeaders: Record<string, string> = {},
    query = "",
  ): Promise<{ status: number; text: string; body: unknown }> => {
    const res = await fetch(
      `${baseUrl}/stacks/${encodeURIComponent(stackId)}/compile${query}`,
      {
        method: "POST",
        headers: { ...headers, ...extraHeaders },
      },
    );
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
  // The request the proxy SENDS: exact method, path, query, no body, no credentials
  // ---------------------------------------------------------------------------

  test("POST /stacks/:stackId/compile forwards EXACTLY POST /api/compile?stackId=<stackId> with no body, no content-type and no x-api-key", async () => {
    host.next = { status: 200, text: '{"compiled":true,"dimensions":{}}' };

    const before = host.seen.length;
    const res = await compile("s1", {
      origin: "http://browser.example",
      "sec-fetch-site": "cross-site",
      cookie: "sid=should-not-forward",
    });

    assert.equal(res.status, 200);
    assert.equal(host.seen.length - before, 1, "exactly one upstream request");
    const seen = host.seen[before];
    assert.equal(seen?.method, "POST");
    assert.equal(seen?.path, "/api/compile", "the host stack compile route, not the KG per-document route");
    assert.notEqual(
      seen?.path,
      "/stacks/s1/documents/doc1/compile",
      "the KG per-document route is NOT used",
    );
    assert.equal(seen?.rawSearch, "?stackId=s1", "the stackId travels in the query exactly once");
    assert.deepEqual(seen?.search.getAll("stackId"), ["s1"]);
    assert.equal(seen?.bodyBytes, 0, "compile takes no body");
    assert.equal(seen?.contentType, null, "no content-type is invented");
    assert.equal(seen?.apiKey, undefined, "no x-api-key is sent");
    assert.equal(seen?.origin, undefined, "the browser Origin is never forwarded");
    assert.equal(seen?.secFetchSite, undefined, "no Sec-Fetch-Site is forwarded or added");
    assert.equal(seen?.cookie, undefined, "no cookie is forwarded");
    assert.equal(seen?.xStackId, undefined, "x-stack-id is never forwarded");
    assert.equal(seen?.host, `127.0.0.1:${host.port}`, "Host is the configured deps.ingest baseUrl");
  });

  test("the stackId from the BFF path is percent-encoded into the upstream query", async () => {
    host.next = { status: 200, text: '{"compiled":true,"dimensions":{}}' };
    const stackId = "stack one/two";

    const before = host.seen.length;
    const res = await compile(stackId);

    assert.equal(res.status, 200);
    assert.equal(host.seen.length - before, 1);
    const seen = host.seen[before];
    assert.equal(seen?.path, "/api/compile");
    assert.equal(seen?.rawSearch, `?stackId=${encodeURIComponent(stackId)}`);
    assert.deepEqual(seen?.search.getAll("stackId"), [stackId]);
  });

  // ---------------------------------------------------------------------------
  // Optional ?mode=changed|all — validated locally, forwarded only when present
  // ---------------------------------------------------------------------------

  test("mode=all and mode=changed are forwarded as mode=<value> beside stackId", async () => {
    host.next = { status: 200, text: '{"compiled":true,"dimensions":{}}' };
    for (const mode of ["all", "changed"] as const) {
      const before = host.seen.length;
      const res = await compile("s1", {}, `?mode=${mode}`);
      assert.equal(res.status, 200, mode);
      assert.equal(host.seen.length - before, 1, `${mode}: exactly one upstream request`);
      const seen = host.seen[before];
      assert.equal(seen?.method, "POST", mode);
      assert.equal(seen?.path, "/api/compile", mode);
      assert.equal(seen?.rawSearch, `?stackId=s1&mode=${mode}`, mode);
      assert.deepEqual(seen?.search.getAll("stackId"), ["s1"], mode);
      assert.deepEqual(seen?.search.getAll("mode"), [mode], mode);
      assert.equal(seen?.bodyBytes, 0, `${mode}: compile still takes no body`);
    }
  });

  test("an absent or single blank mode stays absent: no mode parameter reaches upstream", async () => {
    host.next = { status: 200, text: '{"compiled":true,"dimensions":{}}' };
    for (const query of ["", "?mode=", "?mode=%20%20"]) {
      const before = host.seen.length;
      const res = await compile("s1", {}, query);
      assert.equal(res.status, 200, query);
      assert.equal(host.seen.length - before, 1, query);
      const seen = host.seen[before];
      assert.equal(seen?.path, "/api/compile", query);
      assert.equal(seen?.rawSearch, "?stackId=s1", `${query}: no mode parameter is sent`);
      assert.deepEqual(seen?.search.getAll("mode"), [], query);
    }
  });

  test("an invalid mode is refused with 400 invalid_mode and zero upstream requests", async () => {
    const cases: ReadonlyArray<{ query: string; got: string }> = [
      { query: "mode=full", got: '"full"' },
      { query: "mode=All", got: '"All"' },
      { query: "mode=all%20", got: '"all "' },
    ];
    for (const entry of cases) {
      const before = host.seen.length;
      const res = await compile("s1", {}, `?${entry.query}`);
      const message = `mode must be exactly "changed" or "all" (case-sensitive, untrimmed), got ${entry.got}`;
      assert.equal(res.status, 400, entry.query);
      assert.equal(res.text, JSON.stringify({ error: "invalid_mode", message }), entry.query);
      assert.deepEqual(res.body, { error: "invalid_mode", message }, entry.query);
      assert.equal(host.seen.length, before, `${entry.query}: zero upstream requests`);
    }
  });

  test("a repeated mode is refused with 400 invalid_mode and zero upstream requests", async () => {
    const cases: ReadonlyArray<{ query: string; values: string }> = [
      { query: "mode=all&mode=changed", values: '["all","changed"]' },
      { query: "mode=all&mode=", values: '["all",""]' },
    ];
    for (const entry of cases) {
      const before = host.seen.length;
      const res = await compile("s1", {}, `?${entry.query}`);
      const message =
        'mode must name exactly one of "changed" or "all" (case-sensitive, untrimmed); ' +
        `the request sent 2 values: ${entry.values}`;
      assert.equal(res.status, 400, entry.query);
      assert.equal(res.text, JSON.stringify({ error: "invalid_mode", message }), entry.query);
      assert.deepEqual(res.body, { error: "invalid_mode", message }, entry.query);
      assert.equal(host.seen.length, before, `${entry.query}: zero upstream requests`);
    }
  });

  // ---------------------------------------------------------------------------
  // 200 — bare passthrough of {...CompileResult, dimensions}
  // ---------------------------------------------------------------------------

  test("the 200 {...CompileResult, dimensions} payload passes through byte-for-byte", async () => {
    const body =
      '{"compiled":true,"status":"done","dimensions":{"source":{"status":"done","chunks":7}}}';
    host.next = { status: 200, text: body };

    const res = await compile("s1");

    assert.equal(res.status, 200);
    assert.equal(res.text, body, "the upstream 200 reaches the client byte-for-byte");
  });

  // ---------------------------------------------------------------------------
  // Refusals below 500 and 503 pass through verbatim
  // ---------------------------------------------------------------------------

  test("409 busy passes through byte-for-byte", async () => {
    const body = '{"error":{"code":"busy","message":"another compile is in progress"}}';
    host.next = { status: 409, text: body };

    const res = await compile("s1");

    assert.equal(res.status, 409);
    assert.equal(res.text, body, "the busy body is shown verbatim");
    assert.deepEqual(res.body, {
      error: { code: "busy", message: "another compile is in progress" },
    });
  });

  test("404 and 422 pass through with their exact status and body byte-for-byte", async () => {
    const cases: ReadonlyArray<{ label: string; status: number; text: string }> = [
      {
        label: "404 stack_not_found",
        status: 404,
        text: '{"detail":"Stack \'s1\' not found","code":"stack_not_found"}',
      },
      {
        label: "422 validation",
        status: 422,
        text: '{"detail":[{"type":"string_type","loc":["query","stackId"],"msg":"bad"}]}',
      },
    ];

    for (const entry of cases) {
      host.next = { status: entry.status, text: entry.text };
      const before = host.seen.length;
      const res = await compile("s1");
      assert.equal(res.status, entry.status, entry.label);
      assert.equal(res.text, entry.text, `${entry.label}: body byte-for-byte`);
      assert.equal(host.seen.length - before, 1, `${entry.label}: exactly one upstream request`);
    }
  });

  test("an upstream 503 is forwarded as-is with its body byte-for-byte", async () => {
    const body = '{"detail":"the compile service is restarting"}';
    host.next = { status: 503, text: body };

    const res = await compile("s1");

    assert.equal(res.status, 503, "503 is forwarded, not folded into a 502");
    assert.equal(res.text, body);
  });

  // ---------------------------------------------------------------------------
  // Any other 5xx becomes 502 ingest_service_error
  // ---------------------------------------------------------------------------

  test("an upstream 500 becomes 502 ingest_service_error", async () => {
    host.next = { status: 500, text: '{"detail":"boom"}' };

    const before = host.seen.length;
    const res = await compile("s1");

    assert.equal(res.status, 502);
    assert.equal((res.body as { error?: string }).error, "ingest_service_error");
    assert.match(
      (res.body as { message?: string }).message ?? "",
      /the ingest service answered 500/,
    );
    assert.equal(host.seen.length - before, 1, "the fault was an upstream answer");
  });

  // ---------------------------------------------------------------------------
  // Guards: unconfigured deployment and unauthenticated call reach nothing
  // ---------------------------------------------------------------------------

  test("an unconfigured deployment answers 503 ingest_not_configured and reaches nothing", async () => {
    const before = host.seen.length;
    const unconfigured = await startProxy(undefined);
    try {
      const res = await fetch(`${unconfigured.baseUrl}/stacks/s1/compile`, {
        method: "POST",
        headers,
      });
      assert.equal(res.status, 503);
      const body = (await res.json()) as { error?: string };
      assert.equal(body.error, "ingest_not_configured");
    } finally {
      unconfigured.server.close();
    }
    assert.equal(host.seen.length, before, "an unconfigured deployment never reaches the service");
  });

  test("an unauthenticated POST answers 401 with ZERO upstream requests", async () => {
    const before = host.seen.length;

    const res = await fetch(`${baseUrl}/stacks/s1/compile`, { method: "POST" });

    assert.equal(res.status, 401);
    assert.match(await res.text(), /"error":"unauthorized"/);
    assert.equal(host.seen.length, before, "an unauthenticated call never reaches the service");
  });

  test("a compile that outlives its compile deadline becomes 502 ingest_service_timeout", async () => {
    const slow = new StubHost();
    await slow.start();
    slow.next = { status: 200, text: '{"compiled":true,"dimensions":{}}' };
    slow.delayMs = 1_000;
    const started = await startProxy(
      new IngestClient({ baseUrl: slow.baseUrl, timeoutMs: 5_000, compileTimeoutMs: 200 }),
    );
    try {
      const res = await fetch(`${started.baseUrl}/stacks/s1/compile`, {
        method: "POST",
        headers,
      });
      assert.equal(res.status, 502, "an expired compile deadline is a 502, not a hang");
      const body = (await res.json()) as { error?: string; message?: string };
      assert.equal(body.error, "ingest_service_timeout");
      assert.match(body.message ?? "", /within 200ms/);
    } finally {
      started.server.close();
      await slow.close();
    }
  });

  test("a client body sent to POST /stacks/:stackId/compile is NOT forwarded upstream (S11)", async () => {
    host.next = { status: 200, text: '{"compiled":true,"dimensions":{}}' };
    const before = host.seen.length;
    const res = await fetch(`${baseUrl}/stacks/s1/compile`, {
      method: "POST",
      headers: { ...headers, "content-type": "application/json" },
      body: JSON.stringify({ ignored: true }),
    });
    assert.equal(res.status, 200);
    assert.equal(host.seen.length - before, 1);
    const seen = host.seen[before];
    assert.equal(seen?.bodyBytes, 0, "the compile route reads no body");
    assert.equal(seen?.contentType, null, "no content-type is forwarded");
    assert.equal(seen?.path, "/api/compile");
    assert.equal(seen?.rawSearch, "?stackId=s1");
  });
});
