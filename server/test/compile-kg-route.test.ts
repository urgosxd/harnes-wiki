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
 * The stack-wide KG recompile proxies are TWO NEW routes on the contradiction-routes module,
 * beside the host stack compile:
 *
 *   BFF:      POST /stacks/:stackId/compile-kg  -> upstream POST /stacks/:stackId/compile-kg
 *   BFF:      POST /stacks/:stackId/lint-kg     -> upstream POST /stacks/:stackId/lint
 *
 * The failure modes this file exists for:
 *
 *   1. THE WRONG UPSTREAM PATH. Each stub records method and path, so a passing test proves
 *      the proxy sent EXACTLY the route the contract names — and one upstream request only.
 *      `lint-kg` maps to `/lint` upstream, not `/lint-kg`.
 *   2. A BODY, CREDENTIAL OR BROWSER HEADER INVENTED OR FORWARDED. Neither route takes a
 *      body, a content-type, an API key nor a browser credential, and a client body is
 *      IGNORED rather than forwarded. The stub records all of them.
 *   3. A REFUSAL FOLDED INTO 502. Every status below 500 and 503 itself pass through with
 *      the upstream body byte-for-byte — including `409 {"error":{"code":"busy",...}}` and
 *      the 400/404/503 refusals. Any other 5xx becomes `502 ingest_service_error` after the
 *      `[ingest-upstream-502]` log line.
 *   4. A 200 THE PROXY RESHAPED. The upstream payload travels bare and byte-for-byte.
 *   5. A CALL THAT REACHED UPSTREAM WHEN IT SHOULD NOT. Unconfigured deployment answers
 *      `503 ingest_not_configured`; an unauthenticated call answers `401`; both with zero
 *      upstream requests.
 *   6. THE WRONG DEADLINE. `compile-kg` owns the dedicated `RECOMPILE_KG_TIMEOUT_MS`
 *      deadline (`recompileKgTimeoutMs`), while `lint-kg` keeps the general `timeoutMs`.
 *      The deadline cases assert the 502 and the timing ONLY, never the path: a request that
 *      is expected to expire may be aborted before the stub records it (lesson recorded in
 *      `odd/tasks/document-id-space-and-compile-timeout.md`).
 */

const USER = "test-user";
const TOKEN = "test-token-value-1234";

interface SeenRequest {
  method: string;
  path: string;
  /** The query exactly as it arrived, so an absent query is observable. */
  rawSearch: string;
  bodyBytes: number;
  headers: Record<string, string>;
  accept: string | undefined;
  contentType: string | undefined;
  origin: string | undefined;
  cookie: string | undefined;
  apiKey: string | undefined;
  xStackId: string | undefined;
  devToken: string | undefined;
}

/** A stand-in for the compilation service: records the request verbatim, answers as told. */
class StubHost {
  readonly seen: SeenRequest[] = [];
  server!: Server;
  port = 0;
  next: { status: number; text: string } = { status: 200, text: "{}" };
  /** Delay every answer by this many milliseconds, so a deadline can be observed. */
  delayMs = 0;

  async start(): Promise<void> {
    this.server = createServer(async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(chunk as Buffer);
      const rawBody = Buffer.concat(chunks);

      const url = new URL(req.url ?? "/", "http://placeholder");
      const headers: Record<string, string> = {};
      for (const [name, value] of Object.entries(req.headers)) {
        headers[name] = Array.isArray(value) ? value.join(",") : (value ?? "");
      }
      this.seen.push({
        method: req.method ?? "GET",
        path: url.pathname,
        rawSearch: url.search,
        bodyBytes: rawBody.length,
        headers,
        accept: headers.accept,
        contentType: headers["content-type"],
        origin: headers.origin,
        cookie: headers.cookie,
        apiKey: headers["x-api-key"],
        xStackId: headers["x-stack-id"],
        devToken: headers["x-dev-token"],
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

/** One route under test: the BFF suffix and the upstream path it must address. */
interface RouteCase {
  label: string;
  /** BFF route suffix after `/stacks/:stackId`. */
  bffSuffix: string;
  /** Upstream pathname the stub must see, for stack `s1`. */
  upstreamPath: string;
}

const ROUTES: readonly RouteCase[] = [
  {
    label: "compile-kg",
    bffSuffix: "compile-kg",
    upstreamPath: "/stacks/s1/compile-kg",
  },
  {
    label: "lint-kg",
    bffSuffix: "lint-kg",
    upstreamPath: "/stacks/s1/lint",
  },
];

const headers = { "x-dev-token": TOKEN, "x-user-id": USER };

/**
 * Run `fn` with `console.error` captured, restoring it in a `finally`.
 *
 * The `forward()` helper writes its upstream 502 record to `console.error`, so capturing
 * the real global is the only way to observe what an operator would see.
 */
async function captureErrors<T>(fn: () => Promise<T>): Promise<{ result: T; lines: string[] }> {
  const lines: string[] = [];
  const original = console.error;
  console.error = (...args: unknown[]) => {
    lines.push(args.map((arg) => (typeof arg === "string" ? arg : String(arg))).join(" "));
  };
  try {
    const result = await fn();
    return { result, lines };
  } finally {
    console.error = original;
  }
}

describe("the stack-wide KG recompile proxies (compile-kg and lint-kg)", () => {
  const host = new StubHost();
  let server: Server;
  let baseUrl: string;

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

  /** One call through a proxy route, keeping the raw text so bytes can be compared. */
  const call = async (
    target: string,
    route: RouteCase,
    stackId: string,
    init: { extraHeaders?: Record<string, string>; body?: string; query?: string } = {},
  ): Promise<{ status: number; text: string; body: unknown }> => {
    const res = await fetch(
      `${target}/stacks/${encodeURIComponent(stackId)}/${route.bffSuffix}${init.query ?? ""}`,
      {
        method: "POST",
        headers: { ...headers, ...(init.extraHeaders ?? {}) },
        ...(init.body === undefined ? {} : { body: init.body }),
      },
    );
    const text = await res.text();
    return { status: res.status, text, body: text === "" ? undefined : JSON.parse(text) };
  };

  before(async () => {
    await host.start();
    const started = await startProxy(
      new IngestClient({
        baseUrl: host.baseUrl,
        timeoutMs: 5_000,
        recompileKgTimeoutMs: 10_000,
      }),
    );
    server = started.server;
    baseUrl = started.baseUrl;
  });

  after(async () => {
    server?.close();
    await host.close();
  });

  // ---------------------------------------------------------------------------
  // The request the proxy SENDS: exact method, path, no query, no body, no credentials
  // ---------------------------------------------------------------------------

  for (const route of ROUTES) {
    test(`${route.label}: forwards EXACTLY POST ${route.upstreamPath} with empty rawSearch, no body, no content-type and no browser header`, async () => {
      host.next = { status: 200, text: "{}" };
      const before = host.seen.length;

      const res = await call(baseUrl, route, "s1", {
        extraHeaders: {
          origin: "http://browser.example",
          "sec-fetch-site": "cross-site",
          cookie: "sid=should-not-forward",
          "x-stack-id": "caller-stack",
          "x-api-key": "caller-key",
        },
      });

      assert.equal(res.status, 200);
      assert.equal(host.seen.length - before, 1, "exactly one upstream request");
      const seen = host.seen[before];
      assert.equal(seen?.method, "POST");
      assert.equal(seen?.path, route.upstreamPath, "the exact upstream route");
      assert.equal(seen?.rawSearch, "", "no query string is sent");
      assert.equal(seen?.bodyBytes, 0, "the route takes no body");
      assert.equal(seen?.accept, "application/json", "only accept is sent as an application header");
      assert.equal(seen?.contentType, undefined, "no content-type is invented");
      assert.equal(seen?.origin, undefined, "the browser Origin is never forwarded");
      assert.equal(seen?.cookie, undefined, "no cookie is forwarded");
      assert.equal(seen?.xStackId, undefined, "x-stack-id is never forwarded");
      assert.equal(seen?.apiKey, undefined, "no x-api-key is sent");
      assert.equal(seen?.devToken, undefined, "the caller's own credential is never forwarded");
      assert.equal(
        seen?.headers.host,
        `127.0.0.1:${host.port}`,
        "Host is derived from the configured deps.ingest baseUrl",
      );
    });

    test(`${route.label}: the stackId from the BFF path is percent-encoded into ONE upstream path segment`, async () => {
      host.next = { status: 200, text: "{}" };
      const stackId = "stack one/two";
      const before = host.seen.length;

      const res = await call(baseUrl, route, stackId);

      assert.equal(res.status, 200);
      assert.equal(host.seen.length - before, 1);
      const seen = host.seen[before];
      const upstreamSuffix = route.upstreamPath.replace("/stacks/s1", "");
      assert.equal(seen?.path, `/stacks/${encodeURIComponent(stackId)}${upstreamSuffix}`);
      assert.equal(seen?.rawSearch, "");
    });

    // -------------------------------------------------------------------------
    // 200 — bare passthrough, unreshaped
    // -------------------------------------------------------------------------

    test(`${route.label}: the 200 payload passes through byte-for-byte`, async () => {
      const body =
        route.label === "compile-kg"
          ? '{"stackId":"s1","documents":[{"documentId":"d1","filename":"a.md","status":"compiled","findingsCreated":2,"durationMs":12}],"totals":{"documents":1,"compiled":1,"skipped":0,"failed":0,"findingsCreated":2,"durationMs":14}}'
          : '{"health":"ok","errors":0,"warnings":1,"info":3,"results":[{"severity":"warning","message":"stale edge"}]}';
      host.next = { status: 200, text: body };

      const res = await call(baseUrl, route, "s1");

      assert.equal(res.status, 200);
      assert.equal(res.text, body, "the upstream 200 reaches the client byte-for-byte");
    });

    // -------------------------------------------------------------------------
    // Every refusal below 500, and 503 itself, pass through verbatim
    // -------------------------------------------------------------------------

    test(`${route.label}: 409 busy, 400, 404, 418, 429 and 503 refusals pass through byte-for-byte`, async () => {
      const cases: ReadonlyArray<{ label: string; status: number; text: string }> = [
        {
          label: "409 busy",
          status: 409,
          text: '{"error":{"code":"busy","message":"another compile is in progress"}}',
        },
        {
          label: "400 invalid_request",
          status: 400,
          text: '{"error":{"code":"invalid_request","message":"bad stack id"}}',
        },
        {
          label: "404 unknown_stack",
          status: 404,
          text: '{"detail":"Stack \'s1\' not found","code":"unknown_stack"}',
        },
        {
          label: "404 stack_inactive",
          status: 404,
          text: '{"detail":"Stack \'s1\' is inactive","code":"stack_inactive"}',
        },
        {
          label: "503 stack_lookup_failed",
          status: 503,
          text: '{"detail":"the stack lookup failed","code":"stack_lookup_failed"}',
        },
        {
          label: "503 provider_unavailable",
          status: 503,
          text: '{"detail":"the model provider is unavailable","code":"provider_unavailable"}',
        },
        // The rule is "any status below 500, and 503 itself", not a list of the codes the
        // contract happens to name: a `4xx` nobody enumerated must still travel verbatim.
        {
          label: "418 teapot",
          status: 418,
          text: '{"detail":"I am a teapot"}',
        },
        {
          label: "429 rate_limited",
          status: 429,
          text: '{"detail":"slow down","code":"rate_limited"}',
        },
      ];

      for (const entry of cases) {
        host.next = { status: entry.status, text: entry.text };
        const before = host.seen.length;
        const res = await call(baseUrl, route, "s1");
        assert.equal(res.status, entry.status, entry.label);
        assert.equal(res.text, entry.text, `${entry.label}: body byte-for-byte`);
        assert.equal(host.seen.length - before, 1, `${entry.label}: exactly one upstream request`);
      }
    });

    // -------------------------------------------------------------------------
    // Any other 5xx becomes 502 ingest_service_error, with the observability line
    // -------------------------------------------------------------------------

    test(`${route.label}: an upstream 500 or 504 becomes 502 ingest_service_error and logs [ingest-upstream-502]`, async () => {
      const cases: ReadonlyArray<{ label: string; status: number; text: string }> = [
        {
          label: "500 internal_error",
          status: 500,
          text: '{"error":{"code":"internal_error","message":"boom"}}',
        },
        {
          label: "504 gateway timeout",
          status: 504,
          text: '{"detail":"upstream gateway timeout"}',
        },
      ];

      for (const entry of cases) {
        host.next = { status: entry.status, text: entry.text };

        const before = host.seen.length;
        const { result: res, lines } = await captureErrors(() => call(baseUrl, route, "s1"));

        assert.equal(res.status, 502, entry.label);
        assert.equal((res.body as { error?: string }).error, "ingest_service_error", entry.label);
        assert.match(
          (res.body as { message?: string }).message ?? "",
          new RegExp(`the ingest service answered ${entry.status}`),
          entry.label,
        );
        assert.equal(host.seen.length - before, 1, `${entry.label}: the fault was an upstream answer`);
        const record = lines.find((line) => line.startsWith("[ingest-upstream-502]"));
        assert.ok(
          record,
          `${entry.label}: an [ingest-upstream-502] line is emitted, got ${JSON.stringify(lines)}`,
        );
        assert.match(
          record,
          new RegExp(`^\\[ingest-upstream-502\\] status=${entry.status} `),
          entry.label,
        );
        assert.ok(
          record.includes(entry.text),
          `${entry.label}: the record carries the upstream body, got ${JSON.stringify(record)}`,
        );
      }
    });

    // -------------------------------------------------------------------------
    // Guards: unconfigured deployment and unauthenticated call reach nothing
    // -------------------------------------------------------------------------

    test(`${route.label}: an unconfigured deployment answers 503 ingest_not_configured and reaches nothing`, async () => {
      const before = host.seen.length;
      const unconfigured = await startProxy(undefined);
      try {
        const res = await call(unconfigured.baseUrl, route, "s1");
        assert.equal(res.status, 503);
        assert.equal((res.body as { error?: string }).error, "ingest_not_configured");
      } finally {
        unconfigured.server.close();
      }
      assert.equal(host.seen.length, before, "an unconfigured deployment never reaches the service");
    });

    test(`${route.label}: an unauthenticated POST answers 401 with ZERO upstream requests`, async () => {
      const before = host.seen.length;

      const res = await fetch(`${baseUrl}/stacks/s1/${route.bffSuffix}`, { method: "POST" });

      assert.equal(res.status, 401);
      assert.match(await res.text(), /"error":"unauthorized"/);
      assert.equal(host.seen.length, before, "an unauthenticated call never reaches the service");
    });

    // -------------------------------------------------------------------------
    // A client body is ignored, never forwarded
    // -------------------------------------------------------------------------

    test(`${route.label}: a client body is NOT forwarded upstream`, async () => {
      host.next = { status: 200, text: "{}" };
      const before = host.seen.length;

      const res = await call(baseUrl, route, "s1", {
        extraHeaders: { "content-type": "application/json" },
        body: JSON.stringify({ ignored: true }),
      });

      assert.equal(res.status, 200);
      assert.equal(host.seen.length - before, 1);
      const seen = host.seen[before];
      assert.equal(seen?.bodyBytes, 0, "the route reads no body");
      assert.equal(seen?.contentType, undefined, "no content-type is forwarded");
      assert.equal(seen?.path, route.upstreamPath);
      assert.equal(seen?.rawSearch, "");
    });
  }

  // ---------------------------------------------------------------------------
  // compile-kg only: optional ?mode=changed|all — validated locally, forwarded only when present
  // ---------------------------------------------------------------------------

  const COMPILE_KG_ROUTE: RouteCase = {
    label: "compile-kg",
    bffSuffix: "compile-kg",
    upstreamPath: "/stacks/s1/compile-kg",
  };

  test("compile-kg forwards mode=all and mode=changed as ?mode=<value>", async () => {
    host.next = { status: 200, text: "{}" };
    for (const mode of ["all", "changed"] as const) {
      const before = host.seen.length;
      const res = await call(baseUrl, COMPILE_KG_ROUTE, "s1", { query: `?mode=${mode}` });
      assert.equal(res.status, 200, mode);
      assert.equal(host.seen.length - before, 1, `${mode}: exactly one upstream request`);
      const seen = host.seen[before];
      assert.equal(seen?.method, "POST", mode);
      assert.equal(seen?.path, "/stacks/s1/compile-kg", mode);
      assert.equal(seen?.rawSearch, `?mode=${mode}`, mode);
      assert.equal(seen?.bodyBytes, 0, `${mode}: compile-kg still takes no body`);
    }
  });

  test("compile-kg leaves an absent or single blank mode absent upstream", async () => {
    host.next = { status: 200, text: "{}" };
    for (const query of ["", "?mode=", "?mode=%20%20"]) {
      const before = host.seen.length;
      const res = await call(baseUrl, COMPILE_KG_ROUTE, "s1", { query });
      assert.equal(res.status, 200, query);
      assert.equal(host.seen.length - before, 1, query);
      const seen = host.seen[before];
      assert.equal(seen?.path, "/stacks/s1/compile-kg", query);
      assert.equal(seen?.rawSearch, "", `${query}: no query parameter is sent`);
    }
  });

  test("compile-kg refuses an invalid mode with 400 invalid_mode and zero upstream requests", async () => {
    const cases: ReadonlyArray<{ query: string; got: string }> = [
      { query: "mode=full", got: '"full"' },
      { query: "mode=All", got: '"All"' },
      { query: "mode=all%20", got: '"all "' },
    ];
    for (const entry of cases) {
      const before = host.seen.length;
      const res = await call(baseUrl, COMPILE_KG_ROUTE, "s1", { query: `?${entry.query}` });
      const message = `mode must be exactly "changed" or "all" (case-sensitive, untrimmed), got ${entry.got}`;
      assert.equal(res.status, 400, entry.query);
      assert.equal(res.text, JSON.stringify({ error: "invalid_mode", message }), entry.query);
      assert.deepEqual(res.body, { error: "invalid_mode", message }, entry.query);
      assert.equal(host.seen.length, before, `${entry.query}: zero upstream requests`);
    }
  });

  test("compile-kg refuses a repeated mode with 400 invalid_mode and zero upstream requests", async () => {
    const cases: ReadonlyArray<{ query: string; values: string }> = [
      { query: "mode=all&mode=changed", values: '["all","changed"]' },
      { query: "mode=all&mode=", values: '["all",""]' },
    ];
    for (const entry of cases) {
      const before = host.seen.length;
      const res = await call(baseUrl, COMPILE_KG_ROUTE, "s1", { query: `?${entry.query}` });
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
  // Deadline ownership: compile-kg uses recompileKgTimeoutMs, lint-kg the general timeout
  // ---------------------------------------------------------------------------

  test("compile-kg outlives the general timeout: its own RECOMPILE_KG deadline keeps the call alive", async () => {
    // 400 ms of upstream work against a 200 ms general deadline and a 5000 ms recompile
    // deadline: only the dedicated deadline lets this 200 through (margin 200 ms).
    const slow = new StubHost();
    await slow.start();
    slow.next = { status: 200, text: '{"stackId":"s1","documents":[],"totals":{}}' };
    slow.delayMs = 400;
    const started = await startProxy(
      new IngestClient({
        baseUrl: slow.baseUrl,
        timeoutMs: 200,
        recompileKgTimeoutMs: 5_000,
      }),
    );
    try {
      const res = await fetch(`${started.baseUrl}/stacks/s1/compile-kg`, {
        method: "POST",
        headers,
      });
      assert.equal(res.status, 200, "the dedicated recompile deadline, not the general one, applies");
    } finally {
      started.server.close();
      await slow.close();
    }
  });

  test("compile-kg that outlives RECOMPILE_KG_TIMEOUT_MS becomes 502 ingest_service_timeout", async () => {
    // 1000 ms of upstream work against a 200 ms recompile deadline and a 5000 ms general
    // deadline: only the dedicated deadline can expire here.
    const slow = new StubHost();
    await slow.start();
    slow.next = { status: 200, text: '{"stackId":"s1","documents":[],"totals":{}}' };
    slow.delayMs = 1_000;
    const started = await startProxy(
      new IngestClient({
        baseUrl: slow.baseUrl,
        timeoutMs: 5_000,
        recompileKgTimeoutMs: 200,
      }),
    );
    try {
      const begin = performance.now();
      const res = await fetch(`${started.baseUrl}/stacks/s1/compile-kg`, {
        method: "POST",
        headers,
      });
      const elapsed = performance.now() - begin;

      assert.equal(res.status, 502, "an expired recompile deadline is a 502, not a hang");
      const body = (await res.json()) as { error?: string; message?: string };
      assert.equal(body.error, "ingest_service_timeout");
      assert.match(body.message ?? "", /within 200ms/);
      assert.ok(elapsed >= 150, `the deadline fired (elapsed ${Math.round(elapsed)}ms)`);
      assert.ok(
        elapsed < 900,
        `the call ended at its deadline, not at the upstream delay (elapsed ${Math.round(elapsed)}ms)`,
      );
    } finally {
      started.server.close();
      await slow.close();
    }
  });

  test("lint-kg keeps the general timeoutMs: a slow lint becomes 502 ingest_service_timeout at that deadline", async () => {
    // 1000 ms of upstream work against a 200 ms general deadline and a 5000 ms recompile
    // deadline: lint-kg has no dedicated deadline, so the general one expires.
    const slow = new StubHost();
    await slow.start();
    slow.next = { status: 200, text: '{"health":"ok","results":[]}' };
    slow.delayMs = 1_000;
    const started = await startProxy(
      new IngestClient({
        baseUrl: slow.baseUrl,
        timeoutMs: 200,
        recompileKgTimeoutMs: 5_000,
      }),
    );
    try {
      const begin = performance.now();
      const res = await fetch(`${started.baseUrl}/stacks/s1/lint-kg`, {
        method: "POST",
        headers,
      });
      const elapsed = performance.now() - begin;

      assert.equal(res.status, 502, "an expired lint deadline is a 502, not a hang");
      const body = (await res.json()) as { error?: string; message?: string };
      assert.equal(body.error, "ingest_service_timeout");
      assert.match(body.message ?? "", /within 200ms/);
      assert.ok(elapsed >= 150, `the deadline fired (elapsed ${Math.round(elapsed)}ms)`);
      assert.ok(
        elapsed < 900,
        `the call ended at its deadline, not at the upstream delay (elapsed ${Math.round(elapsed)}ms)`,
      );
    } finally {
      started.server.close();
      await slow.close();
    }
  });
});
