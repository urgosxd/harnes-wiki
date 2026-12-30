import { test, before, after, beforeEach, describe } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { IngestClient } from "../src/ingest/client.ts";
import { registerCompileJobRoutes } from "../src/api/compile-job-routes.ts";
import { createRouter } from "../src/http/router.ts";
import { createAuthenticator } from "../src/http/auth.ts";

/**
 * WHAT THESE TESTS PIN, AND WHY EACH ONE EXISTS
 *
 * The compile-job consumer half is THREE ADDITIVE BFF routes that forward to the host's
 * `/api/compile/jobs` family (the engine repository implements its own half; see
 * `odd/tasks/compile-job-consumer.md`, S1-S2 and S7):
 *
 *   BFF:         POST /stacks/:stackId/compile-jobs           -> POST /api/compile/jobs?stackId=<id>
 *   BFF:         GET  /stacks/:stackId/compile-jobs           -> GET  /api/compile/jobs?stackId=<id>
 *   BFF:         GET  /stacks/:stackId/compile-jobs/:jobId    -> GET  /api/compile/jobs/<jobId>?stackId=<id>
 *
 * The failure modes this file exists for:
 *
 *   1. THE WRONG UPSTREAM PATH OR A MISSING `?stackId=`. The stub records method, pathname
 *      and the exact decoded query pairs, and VALIDATES them against what the test armed,
 *      so a route that forgets the query, swaps the method or drops the encoding fails.
 *   2. A BODY, CONTENT-TYPE OR BROWSER HEADER INVENTED OR FORWARDED. The create route is
 *      body-less upstream: the Stack travels in the query only, and a client body is
 *      ignored rather than forwarded. The stub records zero body bytes and no content-type.
 *   3. A 501 FOLDED INTO 502. Every status below 500, `503` itself, AND `501` pass through
 *      verbatim with the host's bytes — the 501 passthrough is the ONE deliberate exception
 *      to the copied `forward()` rule, because the web fallback triggers on host 404-or-501
 *      (feature document S7). Any OTHER 5xx (500, 504...) becomes `502
 *      ingest_service_error` after the `[ingest-upstream-502]` log line.
 *   4. A 200/202 THE PROXY RESHAPED. The host payload travels bare and byte-for-byte: no
 *      envelope of this server's own on the listing or the detail, no reshape on the accept.
 *   5. A CALL THAT REACHED UPSTREAM WHEN IT SHOULD NOT. An unconfigured deployment answers
 *      `503 ingest_not_configured`; an unauthenticated call answers `401`; both with zero
 *      upstream requests.
 *   6. A HOST THAT IS NOT ANSWERING FOLDED INTO A 200 OR A 503. Unreachable -> `502
 *      ingest_service_network`; expired deadline -> `502 ingest_service_timeout`; both on
 *      the general `timeoutMs` (no dedicated compile-job deadline exists).
 */

const USER = "test-user";
const TOKEN = "test-token-value-1234";
const authHeaders = { "x-dev-token": TOKEN, "x-user-id": USER };

interface SeenRequest {
  method: string;
  path: string;
  /** The query exactly as it arrived, so an absent query is observable. */
  rawSearch: string;
  /** Decoded query pairs in arrival order. */
  searchParams: Array<[string, string]>;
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

/**
 * What the stub expects to receive for the next request(s).
 *
 * The stub validates every incoming request against it and records a human-readable
 * violation, which each test asserts empty: the check lives in the stub, not in the
 * assertions, so a request that never arrives is the only way to skip it.
 */
interface Expectation {
  method: "GET" | "POST";
  /** Exact upstream pathname. */
  path: string;
  /** Exact decoded query pairs: a missing `?stackId=` produces a violation. */
  search: Record<string, string>;
}

/** A stand-in for the compilation host: records the request verbatim, validates, answers. */
class StubHost {
  readonly seen: SeenRequest[] = [];
  readonly violations: string[] = [];
  server!: Server;
  port = 0;
  next: { status: number; text: string } = { status: 200, text: "{}" };
  /** When set, every received request is validated against it. */
  expect: Expectation | undefined;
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
      const method = req.method ?? "GET";
      const searchParams = [...url.searchParams.entries()];
      this.seen.push({
        method,
        path: url.pathname,
        rawSearch: url.search,
        searchParams,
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

      if (this.expect) {
        if (method !== this.expect.method) {
          this.violations.push(`method: expected ${this.expect.method}, got ${method}`);
        }
        if (url.pathname !== this.expect.path) {
          this.violations.push(`path: expected ${this.expect.path}, got ${url.pathname}`);
        }
        const want = Object.entries(this.expect.search).sort(([a], [b]) => a.localeCompare(b));
        const got = [...searchParams].sort(([a], [b]) => a.localeCompare(b));
        if (JSON.stringify(got) !== JSON.stringify(want)) {
          this.violations.push(
            `search: expected ${JSON.stringify(want)}, got ${JSON.stringify(got)} (raw ${url.search})`,
          );
        }
      }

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

  /** Arm the next answer, the expectation the request must satisfy, and clear old violations. */
  arm(status: number, text: string, expect: Expectation): void {
    this.next = { status, text };
    this.expect = expect;
    this.violations.length = 0;
  }

  async close(): Promise<void> {
    await new Promise<void>((resolve, reject) =>
      this.server.close((error) => (error ? reject(error) : resolve())),
    );
  }
}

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

const ACCEPTED_BODY =
  '{"jobId":"cmp_01ARZ3NDEKTSV4RRFFQ69G5FAV","kind":"compile","stackId":"s1","status":"queued","createdAt":"2026-12-28T00:00:00.000Z","steps":[{"name":"wiki","status":"queued"},{"name":"kg","status":"queued"},{"name":"lintKg","status":"queued"},{"name":"lintCorpus","status":"queued"},{"name":"prose","status":"queued"}]}';

const LIST_BODY =
  '{"jobs":[{"jobId":"cmp_01ARZ3NDEKTSV4RRFFQ69G5FAV","kind":"compile","stackId":"s1","status":"ok","createdAt":"2026-12-28T00:00:00.000Z"},{"jobId":"cmp_01ARZ3NDEKTSV4RRFFQ69G5FAW","kind":"compile","stackId":"s1","status":"warning","createdAt":"2026-12-27T00:00:00.000Z"}]}';

const DETAIL_BODY =
  '{"jobId":"cmp_01ARZ3NDEKTSV4RRFFQ69G5FAV","kind":"compile","stackId":"s1","status":"warning","createdAt":"2026-12-28T00:00:00.000Z","startedAt":"2026-12-28T00:00:01.000Z","endedAt":"2026-12-28T00:00:09.000Z","summary":"compiled with warnings","counts":{"pages":12,"claims":40},"steps":[{"name":"wiki","status":"ok"},{"name":"kg","status":"ok"},{"name":"lintKg","status":"warning"},{"name":"lintCorpus","status":"ok"},{"name":"prose","status":"skipped","reason":"LLMWIKI_CONTRADICTION_ENGINE!=1"}],"dimensions":[{"dimension":"kg","status":"warning","findingCount":3}],"lint":{"findingCount":3,"findingsByDimension":{"kg":{"findings":[],"truncated":false,"omittedCount":0}}}}';

describe("the additive compile-job BFF routes", () => {
  const host = new StubHost();
  let server: Server;
  let baseUrl: string;

  const startProxy = async (
    ingest: IngestClient | undefined,
  ): Promise<{ server: Server; baseUrl: string }> => {
    const router = createRouter({
      authenticate: createAuthenticator({ users: `${USER}:${TOKEN}` }),
    });
    registerCompileJobRoutes(router, { ingest });
    const started = await router.listen(0, "127.0.0.1");
    return {
      server: started,
      baseUrl: `http://127.0.0.1:${(started.address() as AddressInfo).port}`,
    };
  };

  /** One call through a proxy route, keeping the raw text so bytes can be compared. */
  const call = async (
    target: string,
    path: string,
    init: { method?: string; headers?: Record<string, string>; body?: string } = {},
  ): Promise<{ status: number; text: string; body: unknown }> => {
    const res = await fetch(`${target}${path}`, {
      method: init.method ?? "GET",
      headers: { ...authHeaders, ...(init.headers ?? {}) },
      ...(init.body === undefined ? {} : { body: init.body }),
    });
    const text = await res.text();
    return { status: res.status, text, body: text === "" ? undefined : JSON.parse(text) };
  };

  before(async () => {
    await host.start();
    const started = await startProxy(
      new IngestClient({ baseUrl: host.baseUrl, timeoutMs: 2_000 }),
    );
    server = started.server;
    baseUrl = started.baseUrl;
  });

  after(async () => {
    server?.close();
    await host.close();
  });

  beforeEach(() => {
    host.expect = undefined;
    host.violations.length = 0;
    host.delayMs = 0;
  });

  // ---------------------------------------------------------------------------
  // 1. POST create — body-less forward, 202 accept verbatim
  // ---------------------------------------------------------------------------

  test("POST /stacks/:stackId/compile-jobs forwards POST /api/compile/jobs?stackId=<id> with zero body bytes and answers 202 verbatim", async () => {
    host.arm(202, ACCEPTED_BODY, {
      method: "POST",
      path: "/api/compile/jobs",
      search: { stackId: "s1" },
    });
    const before = host.seen.length;

    // A client body is deliberately sent and must NOT be forwarded: the host contract
    // carries the Stack in the query only, and the create takes no body at all.
    const res = await call(baseUrl, "/stacks/s1/compile-jobs", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ignored: true }),
    });

    assert.equal(res.status, 202, "the host's 202 accept status reaches the client");
    assert.equal(res.text, ACCEPTED_BODY, "the accept body reaches the client byte-for-byte");
    assert.equal(host.seen.length - before, 1, "exactly one upstream request");
    const seen = host.seen[before];
    assert.equal(seen?.method, "POST");
    assert.equal(seen?.path, "/api/compile/jobs", "the exact upstream route");
    assert.equal(seen?.rawSearch, "?stackId=s1", "the Stack travels in the query");
    assert.deepEqual(seen?.searchParams, [["stackId", "s1"]]);
    assert.equal(seen?.bodyBytes, 0, "the create route is body-less upstream");
    assert.equal(seen?.contentType, undefined, "no content-type is invented or forwarded");
    assert.equal(seen?.xStackId, undefined, "x-stack-id is never forwarded");
    assert.equal(seen?.origin, undefined, "the browser Origin is never forwarded");
    assert.deepEqual(host.violations, [], "the stub saw exactly the expected request");
  });

  test("POST /stacks/:stackId/compile-jobs percent-encodes the stackId into the query value", async () => {
    const stackId = "stack one/two";
    host.arm(202, ACCEPTED_BODY, {
      method: "POST",
      path: "/api/compile/jobs",
      search: { stackId },
    });
    const before = host.seen.length;

    const res = await call(baseUrl, `/stacks/${encodeURIComponent(stackId)}/compile-jobs`, {
      method: "POST",
    });

    assert.equal(res.status, 202);
    assert.equal(host.seen.length - before, 1);
    const seen = host.seen[before];
    assert.equal(seen?.rawSearch, "?stackId=stack%20one%2Ftwo", "the query value is encoded");
    assert.deepEqual(seen?.searchParams, [["stackId", stackId]]);
    assert.deepEqual(host.violations, []);
  });

  // ---------------------------------------------------------------------------
  // 1b. POST create — optional ?mode=changed|all validated locally and forwarded
  // ---------------------------------------------------------------------------

  test("POST /stacks/:stackId/compile-jobs forwards mode=all and mode=changed beside stackId", async () => {
    for (const mode of ["all", "changed"] as const) {
      host.arm(202, ACCEPTED_BODY, {
        method: "POST",
        path: "/api/compile/jobs",
        search: { stackId: "s1", mode },
      });
      const before = host.seen.length;

      const res = await call(baseUrl, `/stacks/s1/compile-jobs?mode=${mode}`, { method: "POST" });

      assert.equal(res.status, 202, mode);
      assert.equal(res.text, ACCEPTED_BODY, `${mode}: the accept body reaches the client`);
      assert.equal(host.seen.length - before, 1, `${mode}: exactly one upstream request`);
      const seen = host.seen[before];
      assert.equal(seen?.method, "POST", mode);
      assert.equal(seen?.path, "/api/compile/jobs", mode);
      assert.equal(seen?.rawSearch, `?stackId=s1&mode=${mode}`, mode);
      assert.deepEqual(seen?.searchParams, [["stackId", "s1"], ["mode", mode]], mode);
      assert.equal(seen?.bodyBytes, 0, `${mode}: the create route is body-less upstream`);
      assert.deepEqual(host.violations, [], mode);
    }
  });

  test("POST /stacks/:stackId/compile-jobs leaves an absent or single blank mode absent upstream", async () => {
    for (const query of ["", "?mode=", "?mode=%20%20"]) {
      host.arm(202, ACCEPTED_BODY, {
        method: "POST",
        path: "/api/compile/jobs",
        search: { stackId: "s1" },
      });
      const before = host.seen.length;

      const res = await call(baseUrl, `/stacks/s1/compile-jobs${query}`, { method: "POST" });

      assert.equal(res.status, 202, query);
      assert.equal(host.seen.length - before, 1, query);
      const seen = host.seen[before];
      assert.equal(seen?.rawSearch, "?stackId=s1", `${query}: no mode parameter is sent`);
      assert.deepEqual(seen?.searchParams, [["stackId", "s1"]], query);
      assert.deepEqual(host.violations, [], query);
    }
  });

  test("POST /stacks/:stackId/compile-jobs refuses an invalid mode with 400 invalid_mode and zero upstream requests", async () => {
    const cases: ReadonlyArray<{ query: string; got: string }> = [
      { query: "mode=full", got: '"full"' },
      { query: "mode=All", got: '"All"' },
      { query: "mode=all%20", got: '"all "' },
    ];
    for (const entry of cases) {
      const before = host.seen.length;

      const res = await call(baseUrl, `/stacks/s1/compile-jobs?${entry.query}`, {
        method: "POST",
      });

      const message = `mode must be exactly "changed" or "all" (case-sensitive, untrimmed), got ${entry.got}`;
      assert.equal(res.status, 400, entry.query);
      assert.equal(res.text, JSON.stringify({ error: "invalid_mode", message }), entry.query);
      assert.deepEqual(res.body, { error: "invalid_mode", message }, entry.query);
      assert.equal(host.seen.length, before, `${entry.query}: zero upstream requests`);
    }
  });

  test("POST /stacks/:stackId/compile-jobs refuses a repeated mode with 400 invalid_mode and zero upstream requests", async () => {
    const cases: ReadonlyArray<{ query: string; values: string }> = [
      { query: "mode=all&mode=changed", values: '["all","changed"]' },
      { query: "mode=all&mode=", values: '["all",""]' },
    ];
    for (const entry of cases) {
      const before = host.seen.length;

      const res = await call(baseUrl, `/stacks/s1/compile-jobs?${entry.query}`, {
        method: "POST",
      });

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
  // 2. GET listing — naked passthrough of `{jobs}`, no envelope of our own
  // ---------------------------------------------------------------------------

  test("GET /stacks/:stackId/compile-jobs forwards GET /api/compile/jobs?stackId=<id> and passes {jobs} through bare", async () => {
    host.arm(200, LIST_BODY, {
      method: "GET",
      path: "/api/compile/jobs",
      search: { stackId: "s1" },
    });
    const before = host.seen.length;

    const res = await call(baseUrl, "/stacks/s1/compile-jobs");

    assert.equal(res.status, 200);
    assert.equal(res.text, LIST_BODY, "the listing body reaches the client byte-for-byte");
    assert.deepEqual(
      Object.keys(res.body as Record<string, unknown>),
      ["jobs"],
      "no envelope of this server's own is added",
    );
    assert.equal(host.seen.length - before, 1, "exactly one upstream request");
    const seen = host.seen[before];
    assert.equal(seen?.method, "GET");
    assert.equal(seen?.path, "/api/compile/jobs");
    assert.equal(seen?.rawSearch, "?stackId=s1");
    assert.deepEqual(seen?.searchParams, [["stackId", "s1"]]);
    assert.equal(seen?.bodyBytes, 0);
    assert.equal(seen?.contentType, undefined);
    assert.deepEqual(host.violations, []);
  });

  // ---------------------------------------------------------------------------
  // 3. GET detail — jobId percent-encoded into ONE upstream path segment
  // ---------------------------------------------------------------------------

  test("GET /stacks/:stackId/compile-jobs/:jobId forwards GET /api/compile/jobs/<jobId>?stackId=<id> and answers 200 verbatim", async () => {
    const jobId = "cmp_01ARZ3NDEKTSV4RRFFQ69G5FAV";
    host.arm(200, DETAIL_BODY, {
      method: "GET",
      path: `/api/compile/jobs/${jobId}`,
      search: { stackId: "s1" },
    });
    const before = host.seen.length;

    const res = await call(baseUrl, `/stacks/s1/compile-jobs/${jobId}`);

    assert.equal(res.status, 200);
    assert.equal(res.text, DETAIL_BODY, "the detail body reaches the client byte-for-byte");
    assert.equal(host.seen.length - before, 1, "exactly one upstream request");
    const seen = host.seen[before];
    assert.equal(seen?.method, "GET");
    assert.equal(seen?.path, `/api/compile/jobs/${jobId}`);
    assert.equal(seen?.rawSearch, "?stackId=s1");
    assert.deepEqual(seen?.searchParams, [["stackId", "s1"]]);
    assert.equal(seen?.bodyBytes, 0);
    assert.deepEqual(host.violations, []);
  });

  test("GET /stacks/:stackId/compile-jobs/:jobId percent-encodes the jobId into ONE upstream path segment", async () => {
    const jobId = "cmp one/two?x";
    const encoded = encodeURIComponent(jobId);
    host.arm(200, DETAIL_BODY, {
      method: "GET",
      path: `/api/compile/jobs/${encoded}`,
      search: { stackId: "s1" },
    });
    const before = host.seen.length;

    const res = await call(baseUrl, `/stacks/s1/compile-jobs/${encoded}`);

    assert.equal(res.status, 200);
    assert.equal(host.seen.length - before, 1);
    const seen = host.seen[before];
    assert.equal(seen?.path, `/api/compile/jobs/${encoded}`, "the jobId is URL-encoded upstream");
    assert.equal(seen?.path.split("/").length, 5, "the jobId stays ONE path segment");
    assert.equal(seen?.rawSearch, "?stackId=s1", "the jobId is not spliced into the query");
    assert.deepEqual(host.violations, []);
  });

  // ---------------------------------------------------------------------------
  // 4. Passthrough of 404, 409 and 501 (the deliberate 501 exception, S7)
  // ---------------------------------------------------------------------------

  test("404 job_not_found, 409 busy and 501 not_implemented pass through with the host's bytes", async () => {
    const cases: ReadonlyArray<{
      label: string;
      method: "GET" | "POST";
      bffPath: string;
      expect: Expectation;
      status: number;
      text: string;
    }> = [
      {
        label: "404 job_not_found on the detail",
        method: "GET",
        bffPath: "/stacks/s1/compile-jobs/cmp_missing",
        expect: {
          method: "GET",
          path: "/api/compile/jobs/cmp_missing",
          search: { stackId: "s1" },
        },
        status: 404,
        text: '{"error":{"code":"job_not_found"}}',
      },
      {
        label: "409 busy on the create",
        method: "POST",
        bffPath: "/stacks/s1/compile-jobs",
        expect: { method: "POST", path: "/api/compile/jobs", search: { stackId: "s1" } },
        status: 409,
        text: '{"error":{"code":"busy","message":"a compile job is already running for this Stack"}}',
      },
      {
        label: "501 not_implemented on the create",
        method: "POST",
        bffPath: "/stacks/s1/compile-jobs",
        expect: { method: "POST", path: "/api/compile/jobs", search: { stackId: "s1" } },
        status: 501,
        text: '{"error":{"code":"not_implemented"}}',
      },
      {
        label: "501 not_implemented on the listing",
        method: "GET",
        bffPath: "/stacks/s1/compile-jobs",
        expect: { method: "GET", path: "/api/compile/jobs", search: { stackId: "s1" } },
        status: 501,
        text: '{"error":{"code":"not_implemented"}}',
      },
      {
        label: "501 not_implemented on the detail",
        method: "GET",
        bffPath: "/stacks/s1/compile-jobs/cmp_01ARZ3NDEKTSV4RRFFQ69G5FAV",
        expect: {
          method: "GET",
          path: "/api/compile/jobs/cmp_01ARZ3NDEKTSV4RRFFQ69G5FAV",
          search: { stackId: "s1" },
        },
        status: 501,
        text: '{"error":{"code":"not_implemented"}}',
      },
    ];

    for (const entry of cases) {
      host.arm(entry.status, entry.text, entry.expect);
      const before = host.seen.length;

      const res = await call(baseUrl, entry.bffPath, { method: entry.method });

      assert.equal(res.status, entry.status, entry.label);
      assert.equal(res.text, entry.text, `${entry.label}: body byte-for-byte`);
      assert.equal(
        host.seen.length - before,
        1,
        `${entry.label}: exactly one upstream request — the BFF creates nothing itself`,
      );
      assert.deepEqual(host.violations, [], `${entry.label}: the stub saw the expected request`);
    }
  });

  test("a 409 busy create leaves nothing created: one upstream POST and nothing replayed", async () => {
    const text = '{"error":{"code":"busy","message":"a compile job is already running for this Stack"}}';
    host.arm(409, text, {
      method: "POST",
      path: "/api/compile/jobs",
      search: { stackId: "s1" },
    });
    const before = host.seen.length;

    const res = await call(baseUrl, "/stacks/s1/compile-jobs", { method: "POST" });

    assert.equal(res.status, 409);
    assert.equal(res.text, text);
    assert.equal(host.seen.length - before, 1, "no retry, no second create, no follow-up read");
    assert.deepEqual(
      host.seen.slice(before).map((seen) => `${seen.method} ${seen.path}`),
      ["POST /api/compile/jobs"],
    );
    assert.deepEqual(host.violations, []);
  });

  // ---------------------------------------------------------------------------
  // 5. Any OTHER 5xx — 500, 502, 504 — becomes 502 ingest_service_error + log line
  // ---------------------------------------------------------------------------

  test("a plain upstream 500 becomes 502 ingest_service_error and logs [ingest-upstream-502]", async () => {
    const cases: ReadonlyArray<{
      label: string;
      method: "GET" | "POST";
      bffPath: string;
      expect: Expectation;
      status: number;
      text: string;
    }> = [
      {
        label: "500 on the create",
        method: "POST",
        bffPath: "/stacks/s1/compile-jobs",
        expect: { method: "POST", path: "/api/compile/jobs", search: { stackId: "s1" } },
        status: 500,
        text: '{"error":{"code":"internal_error","message":"boom"}}',
      },
      {
        label: "500 on the listing",
        method: "GET",
        bffPath: "/stacks/s1/compile-jobs",
        expect: { method: "GET", path: "/api/compile/jobs", search: { stackId: "s1" } },
        status: 500,
        text: '{"error":{"code":"internal_error","message":"boom"}}',
      },
      {
        label: "500 on the detail",
        method: "GET",
        bffPath: "/stacks/s1/compile-jobs/cmp_01ARZ3NDEKTSV4RRFFQ69G5FAV",
        expect: {
          method: "GET",
          path: "/api/compile/jobs/cmp_01ARZ3NDEKTSV4RRFFQ69G5FAV",
          search: { stackId: "s1" },
        },
        status: 500,
        text: '{"error":{"code":"internal_error","message":"boom"}}',
      },
      {
        label: "504 gateway timeout on the create",
        method: "POST",
        bffPath: "/stacks/s1/compile-jobs",
        expect: { method: "POST", path: "/api/compile/jobs", search: { stackId: "s1" } },
        status: 504,
        text: '{"detail":"upstream gateway timeout"}',
      },
    ];

    for (const entry of cases) {
      host.arm(entry.status, entry.text, entry.expect);

      const before = host.seen.length;
      const { result: res, lines } = await captureErrors(() =>
        call(baseUrl, entry.bffPath, { method: entry.method }),
      );

      assert.equal(res.status, 502, entry.label);
      assert.equal((res.body as { error?: string }).error, "ingest_service_error", entry.label);
      assert.match(
        (res.body as { message?: string }).message ?? "",
        new RegExp(`the ingest service answered ${entry.status}`),
        entry.label,
      );
      assert.equal(host.seen.length - before, 1, `${entry.label}: the fault was an upstream answer`);
      assert.deepEqual(host.violations, [], entry.label);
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

  // ---------------------------------------------------------------------------
  // 6. Guards: unconfigured deployment and unauthenticated call reach nothing
  // ---------------------------------------------------------------------------

  test("an unconfigured deployment answers 503 ingest_not_configured on every route with zero upstream requests", async () => {
    const before = host.seen.length;
    const unused = new StubHost();
    await unused.start();
    const unconfigured = await startProxy(undefined);
    const requests: ReadonlyArray<{ method: string; path: string }> = [
      { method: "POST", path: "/stacks/s1/compile-jobs" },
      { method: "GET", path: "/stacks/s1/compile-jobs" },
      { method: "GET", path: "/stacks/s1/compile-jobs/cmp_01ARZ3NDEKTSV4RRFFQ69G5FAV" },
    ];
    try {
      for (const request of requests) {
        const res = await call(unconfigured.baseUrl, request.path, { method: request.method });
        assert.equal(res.status, 503, `${request.method} ${request.path}`);
        assert.equal(
          (res.body as { error?: string }).error,
          "ingest_not_configured",
          `${request.method} ${request.path}`,
        );
      }
    } finally {
      unconfigured.server.close();
      await unused.close();
    }
    assert.deepEqual(unused.seen, [], "an unconfigured deployment never reaches the service");
    assert.equal(host.seen.length, before, "and the configured host is not reached either");
  });

  test("an unauthenticated request answers 401 on every route with ZERO upstream requests", async () => {
    const before = host.seen.length;
    const requests: ReadonlyArray<{ method: string; path: string }> = [
      { method: "POST", path: "/stacks/s1/compile-jobs" },
      { method: "GET", path: "/stacks/s1/compile-jobs" },
      { method: "GET", path: "/stacks/s1/compile-jobs/cmp_01ARZ3NDEKTSV4RRFFQ69G5FAV" },
    ];

    for (const request of requests) {
      const res = await fetch(`${baseUrl}${request.path}`, { method: request.method });
      assert.equal(res.status, 401, `${request.method} ${request.path}`);
      assert.match(await res.text(), /"error":"unauthorized"/);
    }

    assert.equal(host.seen.length, before, "an unauthenticated call never reaches the service");
  });

  // ---------------------------------------------------------------------------
  // 7. Host not answering: unreachable -> 502 network, deadline -> 502 timeout
  // ---------------------------------------------------------------------------

  test("a host that cannot be reached becomes 502 ingest_service_network", async () => {
    const dead = new StubHost();
    await dead.start();
    const deadBaseUrl = dead.baseUrl;
    await dead.close();

    const started = await startProxy(new IngestClient({ baseUrl: deadBaseUrl, timeoutMs: 2_000 }));
    try {
      const res = await call(started.baseUrl, "/stacks/s1/compile-jobs", { method: "POST" });
      assert.equal(res.status, 502);
      const body = res.body as { error?: string; message?: string };
      assert.equal(body.error, "ingest_service_network");
      assert.match(body.message ?? "", /cannot reach the ingest service/);
    } finally {
      started.server.close();
    }
  });

  test("a host that outlives the general timeoutMs becomes 502 ingest_service_timeout", async () => {
    const slow = new StubHost();
    await slow.start();
    slow.next = { status: 200, text: DETAIL_BODY };
    slow.delayMs = 1_000;
    const started = await startProxy(new IngestClient({ baseUrl: slow.baseUrl, timeoutMs: 200 }));
    try {
      const begin = performance.now();
      const res = await call(started.baseUrl, "/stacks/s1/compile-jobs/cmp_01ARZ3NDEKTSV4RRFFQ69G5FAV");
      const elapsed = performance.now() - begin;

      assert.equal(res.status, 502, "an expired deadline is a 502, not a hang");
      const body = res.body as { error?: string; message?: string };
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
