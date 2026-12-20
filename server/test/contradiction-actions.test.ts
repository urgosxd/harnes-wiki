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
 * `registerContradictionRoutes` proxies the eight contradiction acts (R1-R8) of the external
 * compilation backend. The failure modes are not "the JSON shape is wrong":
 *
 *   1. A DROPPED OR ALTERED REQUEST. Every act addresses one upstream resource with an exact
 *      method, path, query and body; the stub records all of them so a passing test proves
 *      what the proxy SENT, not merely what it answered.
 *   2. AN INVALID INPUT THAT REACHES THE SERVICE. Local validation refuses bad enums and
 *      blank fields with a 400 snake_case code and ZERO upstream requests.
 *   3. A REFUSAL FOLDED INTO 502. Every status below 500 (and 503) travels unchanged with the
 *      upstream body; only a 5xx other than 503 becomes `502 ingest_service_error`.
 *   4. A BODY INVENTED ON `accept`. R3 takes no body at all, so zero bytes and no
 *      content-type reach the stub, and no Stack pre-check is made (R3 answers 200 refused).
 *   5. A PATH SEGMENT THAT LOSES ITS IDENTITY. Path params travel percent-encoded; a
 *      `documentId` carrying an encoded sequence arrives upstream with that same raw segment.
 *   6. A BROWSER HEADER LEAKED UPSTREAM. No Origin, cookie or x-stack-id is forwarded, and
 *      the Host the stub sees is the stub's own authority.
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
class ContradictionHost {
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
  body?: unknown;
  /** Send this text verbatim as the request body (for malformed JSON). */
  rawBody?: string;
  headers?: Record<string, string>;
}

describe("the contradiction actions proxy", () => {
  const host = new ContradictionHost();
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
    const hasBody = init.rawBody !== undefined || init.body !== undefined;
    const res = await fetch(`${baseUrl}${init.path}`, {
      method: init.method ?? "GET",
      headers: {
        ...(init.headers ?? headers),
        ...(hasBody ? { "content-type": "application/json" } : {}),
      },
      ...(init.rawBody !== undefined
        ? { body: init.rawBody }
        : init.body !== undefined
          ? { body: JSON.stringify(init.body) }
          : {}),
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
  // R1 — GET /stacks/:stackId/contradictions
  // ---------------------------------------------------------------------------

  test("R1 GETs the exact path and forwards the bare array", async () => {
    const text =
      '[{"stackId":"s1","findingId":"f1","rule":"r1","threat":"HIGH","tier":"t",' +
      '"class":"entity","subject":"a","message":"m","confidence":0.9,' +
      '"classification":"c","severityBand":"high","explanation":"e",' +
      '"evidenceFingerprint":"fp","status":"reported","resolvedAt":null,"runs":1,' +
      '"firstSeenAt":"2026-01-01T00:00:00.000Z","lastSeenAt":"2026-01-02T00:00:00.000Z"}]';
    host.next = { status: 200, text };

    const before = host.seen.length;
    const res = await call({ path: "/stacks/s1/contradictions" });

    assert.equal(res.status, 200);
    // Bare payload: no wrapper key around the upstream array.
    assert.equal(res.text, text);
    assert.equal(host.seen.length - before, 1, "exactly one upstream request");
    const seen = host.seen[before];
    assert.equal(seen?.method, "GET");
    assert.equal(seen?.path, "/stacks/s1/contradictions");
    assert.equal(seen?.rawSearch, "");
    assert.equal(seen?.bodyBytes, 0);
    assert.equal(seen?.contentType, null);
  });

  test("R1 percent-encodes the stackId segment", async () => {
    host.next = { status: 200, text: "[]" };
    const before = host.seen.length;
    const res = await call({
      path: `/stacks/${encodeURIComponent("stack one/slash")}/contradictions`,
    });
    assert.equal(res.status, 200);
    assert.equal(host.seen[before]?.path, "/stacks/stack%20one%2Fslash/contradictions");
  });

  test("R1 passes a 404 through with the upstream body", async () => {
    const text = '{"detail":"Stack \'s1\' not found"}';
    host.next = { status: 404, text };
    const res = await call({ path: "/stacks/s1/contradictions" });
    assert.equal(res.status, 404);
    assert.equal(res.text, text);
  });

  // ---------------------------------------------------------------------------
  // R2 — POST /stacks/:stackId/contradictions/:findingId/resolve
  // ---------------------------------------------------------------------------

  test("R2 forwards {status} and nothing else, dropping unknown body keys", async () => {
    const text =
      '{"outcome":"resolved","findingId":"f1","status":"keep_both","reason":"r",' +
      '"resolvedAt":"2026-01-02T00:00:00.000Z","message":"ok"}';
    host.next = { status: 200, text };

    const before = host.seen.length;
    const res = await call({
      method: "POST",
      path: "/stacks/s1/contradictions/f1/resolve",
      body: { status: "keep_both", reason: "dropped", actor: "dropped" },
    });

    assert.equal(res.status, 200);
    assert.equal(res.text, text);
    assert.equal(host.seen.length - before, 1);
    const seen = host.seen[before];
    assert.equal(seen?.method, "POST");
    assert.equal(seen?.path, "/stacks/s1/contradictions/f1/resolve");
    assert.equal(seen?.contentType, "application/json");
    assert.deepEqual(JSON.parse(seen?.body ?? "null"), { status: "keep_both" });
    assert.deepEqual(Object.keys(JSON.parse(seen?.body ?? "null")), ["status"]);
  });

  test("R2 accepts all six literal statuses and forwards each raw", async () => {
    const statuses = [
      "keep_both",
      "mark_disputed",
      "supersede",
      "reject_claim",
      "request_more_evidence",
      "human_review",
    ];
    for (const status of statuses) {
      const text = `{"outcome":"resolved","status":"${status}"}`;
      host.next = { status: 200, text };
      const before = host.seen.length;
      const res = await call({
        method: "POST",
        path: "/stacks/s1/contradictions/f1/resolve",
        body: { status },
      });
      assert.equal(res.status, 200, status);
      assert.equal(res.text, text, status);
      assert.equal(host.seen.length - before, 1, status);
      assert.equal(host.seen[before]?.body, JSON.stringify({ status }), status);
    }
  });

  test("R2 refuses every invalid status with 400 invalid_status and zero upstream calls", async () => {
    const cases: ReadonlyArray<readonly [string, unknown]> = [
      ["missing", {}],
      ["empty", { status: "" }],
      ["blank", { status: "   " }],
      ["wrong case", { status: "KEEP_BOTH" }],
      ["leading space", { status: " keep_both" }],
      ["trailing space", { status: "keep_both " }],
      ["non-string", { status: 42 }],
      ["null", { status: null }],
      ["unknown literal", { status: "reopen" }],
    ];
    for (const [label, body] of cases) {
      const before = host.seen.length;
      const res = await call({
        method: "POST",
        path: "/stacks/s1/contradictions/f1/resolve",
        body,
      });
      assert.equal(res.status, 400, label);
      const parsed = res.body as { error?: string; message?: string };
      assert.equal(parsed.error, "invalid_status", label);
      assert.match(parsed.message ?? "", /keep_both/, `${label}: quotes an accepted literal`);
      assert.match(parsed.message ?? "", /human_review/, `${label}: quotes an accepted literal`);
      assert.equal(host.seen.length, before, `${label}: zero upstream requests`);
    }
  });

  test("R2 encodes both path parameters", async () => {
    host.next = { status: 200, text: "{}" };
    const before = host.seen.length;
    await call({
      method: "POST",
      path: "/stacks/s%201/contradictions/f%201%2Ftwo/resolve",
      body: { status: "supersede" },
    });
    assert.equal(host.seen[before]?.path, "/stacks/s%201/contradictions/f%201%2Ftwo/resolve");
  });

  test("R2 passes 422, 404 and 409 through unchanged", async () => {
    const bodies = [
      { status: 422, text: '{"detail":[{"type":"literal_error","loc":["body","status"]}]}' },
      { status: 404, text: '{"detail":"finding_not_found"}' },
      { status: 409, text: '{"detail":"already resolved"}' },
    ];
    for (const next of bodies) {
      host.next = next;
      const res = await call({
        method: "POST",
        path: "/stacks/s1/contradictions/f1/resolve",
        body: { status: "reject_claim" },
      });
      assert.equal(res.status, next.status, next.text);
      assert.equal(res.text, next.text);
    }
  });

  // ---------------------------------------------------------------------------
  // R3 — POST /stacks/:stackId/findings/:findingId/accept
  // ---------------------------------------------------------------------------

  test("R3 sends zero body bytes and no content-type, ignoring any client body", async () => {
    const text =
      '{"outcome":"accepted","findingId":"f1","rule":"r1","reason":"ok",' +
      '"findingCount":2,"acceptedCount":1,"message":"accepted"}';
    host.next = { status: 200, text };

    const before = host.seen.length;
    const res = await call({
      method: "POST",
      path: "/stacks/s1/findings/f1/accept",
      body: { ignored: "yes", stackId: "other" },
    });

    assert.equal(res.status, 200);
    assert.equal(res.text, text);
    assert.equal(host.seen.length - before, 1, "exactly one upstream request");
    const seen = host.seen[before];
    assert.equal(seen?.method, "POST");
    assert.equal(seen?.path, "/stacks/s1/findings/f1/accept");
    assert.equal(seen?.bodyBytes, 0, "R3 takes no body");
    assert.equal(seen?.contentType, null, "no body means no declared content-type");
  });

  test("R3 makes no Stack pre-check: an unknown Stack's 200 refused is the only upstream call", async () => {
    const text =
      '{"outcome":"refused","findingId":"f1","rule":"r1","reason":"stack_not_found",' +
      '"findingCount":0,"acceptedCount":0,"message":"no such stack"}';
    host.next = { status: 200, text };

    const before = host.seen.length;
    const res = await call({ method: "POST", path: "/stacks/ghost/findings/f1/accept" });

    assert.equal(res.status, 200);
    assert.equal(res.text, text);
    assert.equal(host.seen.length - before, 1, "no listing or pre-check call");
    assert.equal(host.seen[before]?.path, "/stacks/ghost/findings/f1/accept");
  });

  // ---------------------------------------------------------------------------
  // R4 — GET /stacks/:stackId/contradiction-blocks[?status=...]
  // ---------------------------------------------------------------------------

  test("R4 omits the status query when the caller sends none or a blank one", async () => {
    host.next = { status: 200, text: "[]" };
    for (const path of [
      "/stacks/s1/contradiction-blocks",
      "/stacks/s1/contradiction-blocks?status=",
      "/stacks/s1/contradiction-blocks?status=%20%20",
    ]) {
      const before = host.seen.length;
      const res = await call({ path });
      assert.equal(res.status, 200, path);
      assert.equal(host.seen.length - before, 1, path);
      const seen = host.seen[before];
      assert.equal(seen?.method, "GET", path);
      assert.equal(seen?.path, "/stacks/s1/contradiction-blocks", path);
      assert.equal(seen?.rawSearch, "", `${path}: upstream default open, no parameter`);
    }
  });

  test("R4 forwards an admitted status as status=<value>", async () => {
    host.next = { status: 200, text: "[]" };
    for (const status of ["open", "justified", "rejected"]) {
      const before = host.seen.length;
      const res = await call({ path: `/stacks/s1/contradiction-blocks?status=${status}` });
      assert.equal(res.status, 200, status);
      assert.equal(host.seen.length - before, 1, status);
      const seen = host.seen[before];
      assert.equal(seen?.method, "GET", status);
      assert.equal(seen?.path, "/stacks/s1/contradiction-blocks", status);
      assert.equal(seen?.rawSearch, `?status=${status}`, status);
    }
  });

  test("R4 refuses a non-blank status outside the literals with zero upstream calls", async () => {
    for (const query of ["status=pending", "status=Open", "status=open%20"]) {
      const before = host.seen.length;
      const res = await call({ path: `/stacks/s1/contradiction-blocks?${query}` });
      assert.equal(res.status, 400, query);
      const parsed = res.body as { error?: string; message?: string };
      assert.equal(parsed.error, "invalid_status", query);
      assert.match(parsed.message ?? "", /justified/, `${query}: quotes an accepted literal`);
      assert.match(parsed.message ?? "", /rejected/, `${query}: quotes an accepted literal`);
      assert.equal(host.seen.length, before, `${query}: zero upstream requests`);
    }
  });

  test("R4 refuses a multi-valued status with 400 invalid_status and zero upstream calls", async () => {
    for (const query of [
      "status=open&status=bogus",
      "status=open&status=justified",
      "status=open&status=",
    ]) {
      const before = host.seen.length;
      const res = await call({ path: `/stacks/s1/contradiction-blocks?${query}` });
      assert.equal(res.status, 400, query);
      const parsed = res.body as { error?: string; message?: string };
      assert.equal(parsed.error, "invalid_status", query);
      assert.match(parsed.message ?? "", /justified/, `${query}: quotes an accepted literal`);
      assert.match(parsed.message ?? "", /rejected/, `${query}: quotes an accepted literal`);
      assert.equal(host.seen.length, before, `${query}: zero upstream requests`);
    }
  });

  // ---------------------------------------------------------------------------
  // R5 — POST /stacks/:stackId/contradiction-blocks/:token/resolve
  // ---------------------------------------------------------------------------

  test("R5 forwards resolution, reason and actor exactly, dropping unknown keys", async () => {
    const text =
      '{"outcome":"resolved","token":"tok 1","findingId":"f1","status":"justified",' +
      '"reason":"because","note":null,"resolvedAt":"2026-01-02T00:00:00.000Z","message":"ok"}';
    host.next = { status: 200, text };

    const before = host.seen.length;
    const res = await call({
      method: "POST",
      path: "/stacks/s1/contradiction-blocks/tok%201/resolve",
      body: { resolution: "justified", reason: "because", actor: "ana", note: "dropped" },
    });

    assert.equal(res.status, 200);
    assert.equal(res.text, text);
    assert.equal(host.seen.length - before, 1);
    const seen = host.seen[before];
    assert.equal(seen?.method, "POST");
    assert.equal(seen?.path, "/stacks/s1/contradiction-blocks/tok%201/resolve");
    assert.deepEqual(JSON.parse(seen?.body ?? "null"), {
      resolution: "justified",
      reason: "because",
      actor: "ana",
    });
  });

  test("R5 accepts rejected and forwards raw untrimmed strings", async () => {
    const text = '{"outcome":"resolved","status":"rejected","note":null}';
    host.next = { status: 200, text };
    const before = host.seen.length;
    const res = await call({
      method: "POST",
      path: "/stacks/s1/contradiction-blocks/tok%201/resolve",
      body: { resolution: "rejected", reason: "  padded reason  ", actor: " ana " },
    });
    assert.equal(res.status, 200);
    assert.equal(host.seen[before]?.body, JSON.stringify({
      resolution: "rejected",
      reason: "  padded reason  ",
      actor: " ana ",
    }));
  });

  test("R5 refuses invalid resolution, reason or actor with zero upstream calls", async () => {
    const cases: ReadonlyArray<readonly [string, unknown, string]> = [
      ["missing resolution", { reason: "r", actor: "a" }, "invalid_resolution"],
      ["bad literal", { resolution: "maybe", reason: "r", actor: "a" }, "invalid_resolution"],
      ["wrong case", { resolution: "Justified", reason: "r", actor: "a" }, "invalid_resolution"],
      ["padded enum", { resolution: " justified", reason: "r", actor: "a" }, "invalid_resolution"],
      ["non-string enum", { resolution: 1, reason: "r", actor: "a" }, "invalid_resolution"],
      ["missing reason", { resolution: "justified", actor: "a" }, "invalid_reason"],
      ["blank reason", { resolution: "justified", reason: "   ", actor: "a" }, "invalid_reason"],
      ["non-string reason", { resolution: "justified", reason: 3, actor: "a" }, "invalid_reason"],
      ["missing actor", { resolution: "justified", reason: "r" }, "invalid_actor"],
      ["blank actor", { resolution: "justified", reason: "r", actor: " " }, "invalid_actor"],
      ["null actor", { resolution: "justified", reason: "r", actor: null }, "invalid_actor"],
    ];
    for (const [label, body, code] of cases) {
      const before = host.seen.length;
      const res = await call({
        method: "POST",
        path: "/stacks/s1/contradiction-blocks/tok/resolve",
        body,
      });
      assert.equal(res.status, 400, label);
      assert.equal((res.body as { error?: string }).error, code, label);
      assert.equal(host.seen.length, before, `${label}: zero upstream requests`);
    }
  });

  test("R5 passes block_not_found, already_resolved and unanswerable through", async () => {
    const bodies = [
      { status: 404, text: '{"detail":"block_not_found"}' },
      { status: 409, text: '{"detail":"already_resolved"}' },
      { status: 409, text: '{"detail":"unanswerable"}' },
    ];
    for (const next of bodies) {
      host.next = next;
      const res = await call({
        method: "POST",
        path: "/stacks/s1/contradiction-blocks/tok/resolve",
        body: { resolution: "justified", reason: "r", actor: "a" },
      });
      assert.equal(res.status, next.status, next.text);
      assert.equal(res.text, next.text);
    }
  });

  test("R5 passes a 422 validation detail body through", async () => {
    const text =
      '{"detail":[{"type":"value_error","loc":["body","reason"],' +
      '"msg":"Value error, reason must not be blank","input":" "}]}';
    host.next = { status: 422, text };

    const before = host.seen.length;
    const res = await call({
      method: "POST",
      path: "/stacks/s1/contradiction-blocks/tok/resolve",
      body: { resolution: "justified", reason: "r", actor: "a" },
    });

    assert.equal(res.status, 422);
    assert.equal(res.text, text);
    assert.equal(host.seen.length - before, 1, "exactly one upstream call");
  });

  // ---------------------------------------------------------------------------
  // R6 — POST /stacks/:stackId/relationships/:relationshipId/supersede
  // ---------------------------------------------------------------------------

  test("R6 forwards supersededBy, reason and actor exactly", async () => {
    const text =
      '{"outcome":"superseded","relationshipId":"rel 1","supersededBy":"rel 2",' +
      '"supersededAt":"2026-01-02T00:00:00.000Z","message":"ok"}';
    host.next = { status: 200, text };

    const before = host.seen.length;
    const res = await call({
      method: "POST",
      path: "/stacks/s1/relationships/rel%201/supersede",
      body: { supersededBy: "rel 2", reason: "r", actor: "ana", extra: "dropped" },
    });

    assert.equal(res.status, 200);
    assert.equal(res.text, text);
    assert.equal(host.seen.length - before, 1);
    const seen = host.seen[before];
    assert.equal(seen?.method, "POST");
    assert.equal(seen?.path, "/stacks/s1/relationships/rel%201/supersede");
    assert.deepEqual(JSON.parse(seen?.body ?? "null"), {
      supersededBy: "rel 2",
      reason: "r",
      actor: "ana",
    });
  });

  test("R6 refuses invalid supersededBy, reason or actor with zero upstream calls", async () => {
    const cases: ReadonlyArray<readonly [string, unknown, string]> = [
      ["missing supersededBy", { reason: "r", actor: "a" }, "invalid_superseded_by"],
      ["blank supersededBy", { supersededBy: "  ", reason: "r", actor: "a" }, "invalid_superseded_by"],
      ["non-string supersededBy", { supersededBy: 4, reason: "r", actor: "a" }, "invalid_superseded_by"],
      ["missing reason", { supersededBy: "x", actor: "a" }, "invalid_reason"],
      ["blank reason", { supersededBy: "x", reason: "", actor: "a" }, "invalid_reason"],
      ["missing actor", { supersededBy: "x", reason: "r" }, "invalid_actor"],
      ["blank actor", { supersededBy: "x", reason: "r", actor: "   " }, "invalid_actor"],
    ];
    for (const [label, body, code] of cases) {
      const before = host.seen.length;
      const res = await call({
        method: "POST",
        path: "/stacks/s1/relationships/rel1/supersede",
        body,
      });
      assert.equal(res.status, 400, label);
      assert.equal((res.body as { error?: string }).error, code, label);
      assert.equal(host.seen.length, before, `${label}: zero upstream requests`);
    }
  });

  test("R6 passes already_retired and already_superseded through", async () => {
    for (const next of [
      { status: 409, text: '{"detail":"already_retired"}' },
      { status: 409, text: '{"detail":"already_superseded"}' },
    ]) {
      host.next = next;
      const res = await call({
        method: "POST",
        path: "/stacks/s1/relationships/rel1/supersede",
        body: { supersededBy: "rel2", reason: "r", actor: "a" },
      });
      assert.equal(res.status, next.status, next.text);
      assert.equal(res.text, next.text);
    }
  });

  // ---------------------------------------------------------------------------
  // R7 — POST /stacks/:stackId/relationships/:relationshipId/retire
  // ---------------------------------------------------------------------------

  test("R7 forwards reason and actor only and carries the full payload back", async () => {
    const text =
      '{"outcome":"retired","relationshipId":"rel1","from":"a","to":"b","type":"t",' +
      '"polarity":"positive","modality":"asserted","retiredAt":"2026-01-02T00:00:00.000Z",' +
      '"message":"ok"}';
    host.next = { status: 200, text };

    const before = host.seen.length;
    const res = await call({
      method: "POST",
      path: "/stacks/s1/relationships/rel1/retire",
      body: { reason: "r", actor: "ana", supersededBy: "dropped" },
    });

    assert.equal(res.status, 200);
    assert.equal(res.text, text);
    assert.equal(host.seen.length - before, 1);
    const seen = host.seen[before];
    assert.equal(seen?.method, "POST");
    assert.equal(seen?.path, "/stacks/s1/relationships/rel1/retire");
    assert.deepEqual(JSON.parse(seen?.body ?? "null"), { reason: "r", actor: "ana" });
    assert.deepEqual(Object.keys(JSON.parse(seen?.body ?? "null")), ["reason", "actor"]);
  });

  test("R7 refuses invalid reason or actor with zero upstream calls", async () => {
    const cases: ReadonlyArray<readonly [string, unknown, string]> = [
      ["missing reason", { actor: "a" }, "invalid_reason"],
      ["blank reason", { reason: " ", actor: "a" }, "invalid_reason"],
      ["missing actor", { reason: "r" }, "invalid_actor"],
      ["blank actor", { reason: "r", actor: "" }, "invalid_actor"],
    ];
    for (const [label, body, code] of cases) {
      const before = host.seen.length;
      const res = await call({
        method: "POST",
        path: "/stacks/s1/relationships/rel1/retire",
        body,
      });
      assert.equal(res.status, 400, label);
      assert.equal((res.body as { error?: string }).error, code, label);
      assert.equal(host.seen.length, before, `${label}: zero upstream requests`);
    }
  });

  test("R7 passes already_retired through", async () => {
    const text = '{"detail":"already_retired"}';
    host.next = { status: 409, text };
    const res = await call({
      method: "POST",
      path: "/stacks/s1/relationships/rel1/retire",
      body: { reason: "r", actor: "a" },
    });
    assert.equal(res.status, 409);
    assert.equal(res.text, text);
  });

  test("R6 and R7 pass 404 through with the upstream body", async () => {
    const text = '{"detail":"relationship_not_found"}';
    for (const act of [
      { path: "/stacks/s1/relationships/rel1/supersede", body: { supersededBy: "rel2", reason: "r", actor: "a" } },
      { path: "/stacks/s1/relationships/rel1/retire", body: { reason: "r", actor: "a" } },
    ]) {
      const before = host.seen.length;
      host.next = { status: 404, text };
      const res = await call({ method: "POST", path: act.path, body: act.body });
      assert.equal(res.status, 404, act.path);
      assert.equal(res.text, text, act.path);
      assert.equal(host.seen.length - before, 1, act.path);
    }
  });

  // ---------------------------------------------------------------------------
  // R8 — POST /stacks/:stackId/documents/:documentId/supersede
  // ---------------------------------------------------------------------------

  test("R8 forwards the body and preserves a documentId with an encoded sequence", async () => {
    const text =
      '{"outcome":"superseded","documentId":"doc/word space","supersededBy":"doc2",' +
      '"supersededAt":"2026-01-02T00:00:00.000Z","message":"ok"}';
    host.next = { status: 200, text };

    const before = host.seen.length;
    // The browser sends the raw segment `doc%2Fword%20space`; the router decodes it to
    // `doc/word space`, and the adapter re-encodes it so the stub receives the SAME raw
    // segment upstream (documentId is never decodeURIComponent-ea upstream).
    const res = await call({
      method: "POST",
      path: "/stacks/s1/documents/doc%2Fword%20space/supersede",
      body: { supersededBy: "doc2", reason: "r", actor: "ana", extra: "dropped" },
    });

    assert.equal(res.status, 200);
    assert.equal(res.text, text);
    assert.equal(host.seen.length - before, 1);
    const seen = host.seen[before];
    assert.equal(seen?.method, "POST");
    assert.equal(seen?.path, "/stacks/s1/documents/doc%2Fword%20space/supersede");
    assert.deepEqual(JSON.parse(seen?.body ?? "null"), {
      supersededBy: "doc2",
      reason: "r",
      actor: "ana",
    });
  });

  test("R8 refuses invalid supersededBy, reason or actor with zero upstream calls", async () => {
    const cases: ReadonlyArray<readonly [string, unknown, string]> = [
      ["missing supersededBy", { reason: "r", actor: "a" }, "invalid_superseded_by"],
      ["blank supersededBy", { supersededBy: "", reason: "r", actor: "a" }, "invalid_superseded_by"],
      ["missing reason", { supersededBy: "d2", actor: "a" }, "invalid_reason"],
      ["missing actor", { supersededBy: "d2", reason: "r" }, "invalid_actor"],
      ["blank actor", { supersededBy: "d2", reason: "r", actor: "  " }, "invalid_actor"],
    ];
    for (const [label, body, code] of cases) {
      const before = host.seen.length;
      const res = await call({
        method: "POST",
        path: "/stacks/s1/documents/doc1/supersede",
        body,
      });
      assert.equal(res.status, 400, label);
      assert.equal((res.body as { error?: string }).error, code, label);
      assert.equal(host.seen.length, before, `${label}: zero upstream requests`);
    }
  });

  test("R8 passes 404 and already_superseded through", async () => {
    for (const next of [
      { status: 404, text: '{"detail":"document_not_found"}' },
      { status: 409, text: '{"detail":"already_superseded"}' },
    ]) {
      host.next = next;
      const res = await call({
        method: "POST",
        path: "/stacks/s1/documents/doc1/supersede",
        body: { supersededBy: "d2", reason: "r", actor: "a" },
      });
      assert.equal(res.status, next.status, next.text);
      assert.equal(res.text, next.text);
    }
  });

  // ---------------------------------------------------------------------------
  // Cross-cutting: deployment state, status mapping, headers, router facts
  // ---------------------------------------------------------------------------

  test("an unconfigured deployment answers 503 ingest_not_configured on all eight acts and reaches nothing", async () => {
    const before = host.seen.length;
    const unconfigured = await startProxy(undefined);
    const acts: ReadonlyArray<{ method: string; path: string; body?: unknown }> = [
      { method: "GET", path: "/stacks/s1/contradictions" },
      { method: "POST", path: "/stacks/s1/contradictions/f1/resolve", body: { status: "keep_both" } },
      { method: "POST", path: "/stacks/s1/findings/f1/accept" },
      { method: "GET", path: "/stacks/s1/contradiction-blocks" },
      {
        method: "POST",
        path: "/stacks/s1/contradiction-blocks/tok/resolve",
        body: { resolution: "justified", reason: "r", actor: "a" },
      },
      {
        method: "POST",
        path: "/stacks/s1/relationships/r1/supersede",
        body: { supersededBy: "r2", reason: "r", actor: "a" },
      },
      {
        method: "POST",
        path: "/stacks/s1/relationships/r1/retire",
        body: { reason: "r", actor: "a" },
      },
      {
        method: "POST",
        path: "/stacks/s1/documents/d1/supersede",
        body: { supersededBy: "d2", reason: "r", actor: "a" },
      },
    ];
    try {
      for (const act of acts) {
        const res = await fetch(`${unconfigured.baseUrl}${act.path}`, {
          method: act.method,
          headers: {
            ...headers,
            ...(act.body === undefined ? {} : { "content-type": "application/json" }),
          },
          ...(act.body === undefined ? {} : { body: JSON.stringify(act.body) }),
        });
        assert.equal(res.status, 503, act.path);
        const body = (await res.json()) as { error?: string };
        assert.equal(body.error, "ingest_not_configured", act.path);
      }
    } finally {
      unconfigured.server.close();
    }
    assert.equal(host.seen.length, before, "an unconfigured deployment never reaches the service");
  });

  test("a 500 becomes 502 ingest_service_error; 503, 400 and 405 pass through", async () => {
    host.next = { status: 500, text: '{"detail":"boom"}' };
    const fiveHundred = await call({ path: "/stacks/s1/contradictions" });
    assert.equal(fiveHundred.status, 502);
    assert.equal((fiveHundred.body as { error?: string }).error, "ingest_service_error");
    assert.match(
      (fiveHundred.body as { message?: string }).message ?? "",
      /the ingest service answered 500/,
    );

    for (const next of [
      { status: 503, text: '{"detail":"unavailable"}' },
      { status: 400, text: '{"detail":"bad stack id"}' },
      { status: 405, text: '{"detail":"method not allowed"}' },
    ]) {
      host.next = next;
      const res = await call({ path: "/stacks/s1/contradictions" });
      assert.equal(res.status, next.status, next.text);
      assert.equal(res.text, next.text);
    }
  });

  test("an unreachable upstream becomes 502 ingest_service_network", async () => {
    const dead = await startProxy(
      new IngestClient({ baseUrl: "http://127.0.0.1:1", timeoutMs: 2000 }),
    );
    try {
      const res = await fetch(`${dead.baseUrl}/stacks/s1/contradictions`, { headers });
      assert.equal(res.status, 502);
      const body = (await res.json()) as { error?: string; message?: string };
      assert.equal(body.error, "ingest_service_network");
      assert.ok((body.message ?? "").length > 0);
    } finally {
      dead.server.close();
    }
  });

  test("no browser header is forwarded upstream and stackId comes from the path only", async () => {
    host.next = { status: 200, text: "[]" };
    const before = host.seen.length;
    const res = await call({
      path: "/stacks/s1/contradictions",
      headers: {
        ...headers,
        "x-stack-id": "other-stack",
        cookie: "session=abc",
        origin: "http://browser.test",
      },
    });
    assert.equal(res.status, 200);
    assert.equal(host.seen.length - before, 1);
    const seen = host.seen[before];
    assert.equal(seen?.path, "/stacks/s1/contradictions", "stackId comes from the path");
    assert.equal(seen?.xStackId, undefined, "x-stack-id is never forwarded");
    assert.equal(seen?.cookie, undefined, "no cookie is forwarded");
    assert.equal(seen?.origin, undefined, "no Origin is forwarded");
    assert.equal(seen?.host, `127.0.0.1:${host.port}`, "Host is derived from the configured origin");
  });

  test("an unregistered method answers the router's 404 not_found without an upstream call", async () => {
    for (const act of [
      { method: "DELETE", path: "/stacks/s1/contradictions" },
      { method: "GET", path: "/stacks/s1/contradictions/f1/resolve" },
      { method: "DELETE", path: "/stacks/s1/documents/d1/supersede" },
    ]) {
      const before = host.seen.length;
      const res = await call(act);
      assert.equal(res.status, 404, `${act.method} ${act.path}`);
      assert.equal((res.body as { error?: string }).error, "not_found", `${act.method} ${act.path}`);
      assert.equal(host.seen.length, before, `${act.method} ${act.path}: zero upstream requests`);
    }
  });

  test("a malformed JSON body answers 500 internal_error without an upstream call", async () => {
    const before = host.seen.length;
    const res = await call({
      method: "POST",
      path: "/stacks/s1/contradictions/f1/resolve",
      rawBody: "{",
    });
    assert.equal(res.status, 500);
    assert.equal((res.body as { error?: string }).error, "internal_error");
    assert.equal(host.seen.length, before, "malformed JSON never reaches the service");
  });
});
