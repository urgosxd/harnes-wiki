import { test, before, after, describe } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { IngestClient } from "../src/ingest/client.ts";
import { registerIngestRoutes } from "../src/api/ingest-routes.ts";
import { registerContradictionRoutes } from "../src/api/contradiction-routes.ts";
import { registerLintRoutes } from "../src/api/lint-routes.ts";
import { formatUpstream502Line, logUpstream502 } from "../src/api/upstream-502-log.ts";
import { createRouter } from "../src/http/router.ts";
import { createAuthenticator } from "../src/http/auth.ts";

const USER = "test-user";
const TOKEN = "test-token-value-1234";

const headers = { "x-dev-token": TOKEN, "x-user-id": USER };

/** A stand-in upstream that answers every path with one mutable response. */
class UpstreamHost {
  readonly seen: { method: string; path: string; rawSearch: string }[] = [];
  server!: Server;
  port = 0;
  next: { status: number; text?: string; bytes?: Buffer } = { status: 200, text: "{}" };

  async start(): Promise<void> {
    this.server = createServer(async (req, res) => {
      for await (const chunk of req) void chunk;
      const url = new URL(req.url ?? "/", "http://placeholder");
      this.seen.push({
        method: req.method ?? "GET",
        path: url.pathname,
        rawSearch: url.search,
      });
      if (this.next.bytes !== undefined) {
        res.writeHead(this.next.status, { "content-type": "application/octet-stream" });
        res.end(this.next.bytes);
        return;
      }
      res.writeHead(this.next.status, { "content-type": "application/json" });
      res.end(this.next.text ?? "");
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

/**
 * Run `fn` with `console.error` captured, restoring it in a `finally`.
 *
 * The route call sites use the helper's default sink, which writes to `console.error`,
 * so capturing the real global is the only way to observe what an operator would see.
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

describe("the upstream 502 observability log", () => {
  const host = new UpstreamHost();
  let server: Server;
  let baseUrl: string;

  const call = async (
    path: string,
    init: { method?: string | undefined; body?: unknown } = {},
  ): Promise<{ status: number; text: string }> => {
    const res = await fetch(`${baseUrl}${path}`, {
      method: init.method ?? "GET",
      headers: {
        ...headers,
        ...(init.body === undefined ? {} : { "content-type": "application/json" }),
      },
      ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
    });
    return { status: res.status, text: await res.text() };
  };

  before(async () => {
    await host.start();
    const router = createRouter({
      authenticate: createAuthenticator({ users: `${USER}:${TOKEN}` }),
    });
    const ingest = new IngestClient({ baseUrl: host.baseUrl, timeoutMs: 2000 });
    registerIngestRoutes(router, { ingest, documents: undefined, ingests: undefined });
    registerContradictionRoutes(router, { ingest });
    registerLintRoutes(router, { ingest });
    server = await router.listen(0, "127.0.0.1");
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  after(async () => {
    server?.close();
    await host.close();
  });

  // ---------------------------------------------------------------------------
  // (i) The client-visible 502 is unchanged byte for byte
  // ---------------------------------------------------------------------------

  test("upstream 500, 502 and 504 each answer the exact unchanged 502 body", async () => {
    for (const status of [500, 502, 504]) {
      host.next = { status, text: '{"error":{"code":"internal_error","message":"boom"}}' };
      const { result, lines } = await captureErrors(() => call("/ingest/jobs/job-1"));

      assert.equal(result.status, 502, `upstream ${status}`);
      assert.equal(
        result.text,
        `{"error":"ingest_service_error","message":"the ingest service answered ${status}"}`,
        `upstream ${status}: the client body must stay byte-identical`,
      );
      assert.equal(lines.length, 1, `upstream ${status}: one log line`);
    }
  });

  // ---------------------------------------------------------------------------
  // (ii) The log line was emitted exactly once, with the full stable shape
  // ---------------------------------------------------------------------------

  test("500 emits exactly one physical line with the stable field order and known body", async () => {
    const text = '{"error":{"code":"internal_error","message":"boom-from-upstream"}}';
    host.next = { status: 500, text };
    const { lines } = await captureErrors(() => call("/ingest/jobs/job-1"));

    assert.equal(lines.length, 1);
    const line = lines[0] ?? "";
    assert.equal(line.includes("\n"), false, "one physical line only");
    assert.equal(
      line,
      `[ingest-upstream-502] status=500 method=- path=- bytes=${text.length} truncated=false body=${text}`,
    );
  });

  // ---------------------------------------------------------------------------
  // (iii) Secret values are redacted; the secret itself never appears
  // ---------------------------------------------------------------------------

  test("known secrets are redacted and never appear in the log", async () => {
    const text = '{"error":{"detail":"Authorization: Bearer abc123","headers":"x-api-key: SECRET"}}';
    host.next = { status: 500, text };
    const { lines } = await captureErrors(() => call("/ingest/jobs/job-1"));

    assert.equal(lines.length, 1);
    const line = lines[0] ?? "";
    assert.equal(line.includes("abc123"), false, "the bearer token must not be logged");
    assert.equal(line.includes("SECRET"), false, "the api key must not be logged");
    assert.equal(
      line,
      `[ingest-upstream-502] status=500 method=- path=- bytes=${text.length} truncated=false ` +
        `body={"error":{"detail":"Authorization: Bearer [redacted]","headers":"x-api-key: [redacted]"}}`,
    );
  });

  // ---------------------------------------------------------------------------
  // (iv) Long bodies are truncated at the 2048-character cap with the exact suffix
  // ---------------------------------------------------------------------------

  test("a body over 2048 characters is truncated once with the exact byte count", async () => {
    const text = JSON.stringify({ message: "a".repeat(3000) });
    host.next = { status: 500, text };
    const { lines } = await captureErrors(() => call("/ingest/jobs/job-1"));

    assert.equal(lines.length, 1);
    const line = lines[0] ?? "";
    const remaining = text.length - 2048;
    assert.equal(
      line,
      `[ingest-upstream-502] status=500 method=- path=- bytes=${text.length} truncated=true ` +
        `body=${text.slice(0, 2048)}...[truncated ${remaining} bytes]`,
    );
    const bodyPortion = line.slice(line.indexOf("body=") + "body=".length);
    assert.ok(
      bodyPortion.length <= 2048 + `...[truncated ${remaining} bytes]`.length,
      "the logged body portion is bounded by the cap plus the suffix",
    );
  });

  // ---------------------------------------------------------------------------
  // (v) 503 and 4xx emit nothing and still pass the body through byte for byte
  // ---------------------------------------------------------------------------

  test("503 and 404 emit no log line and pass the upstream body through byte for byte", async () => {
    const cases: ReadonlyArray<readonly [number, string]> = [
      [503, '{"error":{"code":"jobs_unavailable","message":"this host does not track jobs"}}'],
      [404, '{"error":{"code":"job_not_found","message":"no such job"}}'],
    ];

    for (const [status, text] of cases) {
      host.next = { status, text };
      const { result, lines } = await captureErrors(() => call("/ingest/jobs/job-1"));

      assert.equal(result.status, status);
      assert.equal(result.text, text, `upstream ${status}: body must pass through unchanged`);
      assert.deepEqual(lines, [], `upstream ${status}: no observability log`);
    }
  });

  // ---------------------------------------------------------------------------
  // (vi) A binary / non-UTF8 body logs only its byte count and a marker
  // ---------------------------------------------------------------------------

  test("a non-UTF8 body logs bytes and body=[binary] and nothing of the payload", async () => {
    const raw = Buffer.from([0xff, 0xfe, 0xfd, 0x80, 0x81]);
    const decoded = new TextDecoder().decode(raw);
    const serialized = JSON.stringify({
      error: { code: "invalid_upstream_body", message: decoded.slice(0, 500) },
    });
    host.next = { status: 500, bytes: raw };

    const { result, lines } = await captureErrors(() => call("/ingest/jobs/job-1"));

    assert.equal(result.status, 502);
    assert.equal(lines.length, 1);
    const line = lines[0] ?? "";
    assert.equal(
      line,
      `[ingest-upstream-502] status=500 method=- path=- bytes=${serialized.length} truncated=false body=[binary]`,
    );
    assert.equal(line.includes("invalid_upstream_body"), false);
    assert.equal(line.includes("\uFFFD"), false);
  });

  // ---------------------------------------------------------------------------
  // (vii) Newlines and tabs are sanitized into one line with no control chars
  // ---------------------------------------------------------------------------

  test("a body with newlines and tabs logs on one line with no control characters", async () => {
    const text = JSON.stringify("line1\nline2\tcol");
    host.next = { status: 500, text };
    const { result, lines } = await captureErrors(() => call("/ingest/jobs/job-1"));

    assert.equal(result.status, 502);
    assert.equal(lines.length, 1);
    const line = lines[0] ?? "";
    assert.equal(line.includes("\n"), false);
    assert.equal(line.includes("\t"), false);
    assert.equal(/[\u0000-\u001F\u007F-\u009F]/.test(line), false, "no control characters");
    assert.equal(
      line,
      `[ingest-upstream-502] status=500 method=- path=- bytes=${"line1\nline2\tcol".length} ` +
        `truncated=false body=line1 line2 col`,
    );
  });

  // ---------------------------------------------------------------------------
  // (viii) Every one of the four wired sites emits the line
  // ---------------------------------------------------------------------------

  test("each wired throw site emits one log line and still answers 502", async () => {
    const sites: ReadonlyArray<{
      label: string;
      path: string;
      method?: string;
      body?: unknown;
    }> = [
      {
        label: "contradiction-routes forward",
        path: "/stacks/stack-a/contradictions",
      },
      {
        label: "ingest-routes forward",
        path: "/ingest/jobs/job-1",
      },
      {
        label: "ingest-routes create job",
        path: "/ingest/jobs",
        method: "POST",
        body: { source: "http://example.test/source.txt", compile: false },
      },
      {
        label: "lint-routes lint corpus",
        path: "/lint/corpus",
        method: "POST",
      },
    ];

    for (const site of sites) {
      const text = `{"error":{"code":"internal_error","message":"${site.label}"}}`;
      host.next = { status: 500, text };
      const { result, lines } = await captureErrors(() =>
        call(site.path, { method: site.method, body: site.body }),
      );

      assert.equal(result.status, 502, `${site.label}: status`);
      assert.equal(
        result.text,
        '{"error":"ingest_service_error","message":"the ingest service answered 500"}',
        `${site.label}: client body`,
      );
      assert.equal(lines.length, 1, `${site.label}: one log line`);
      const line = lines[0] ?? "";
      assert.equal(
        line,
        `[ingest-upstream-502] status=500 method=- path=- bytes=${text.length} truncated=false body=${text}`,
        `${site.label}: log line`,
      );
    }
  });

  // ---------------------------------------------------------------------------
  // (ix) A throwing sink never changes the HTTP response
  // ---------------------------------------------------------------------------

  test("a throwing console.error sink still yields the 502 response", async () => {
    host.next = { status: 500, text: '{"error":{"code":"internal_error","message":"boom"}}' };
    const original = console.error;
    console.error = () => {
      throw new Error("sink exploded");
    };
    try {
      const result = await call("/ingest/jobs/job-1");
      assert.equal(result.status, 502);
      assert.equal(
        result.text,
        '{"error":"ingest_service_error","message":"the ingest service answered 500"}',
      );
    } finally {
      console.error = original;
    }
  });

  test("logUpstream502 swallows a throwing sink and a formatter error", () => {
    assert.doesNotThrow(() =>
      logUpstream502({ status: 500, body: "x" }, () => {
        throw new Error("sink exploded");
      }),
    );
    const circular: Record<string, unknown> = {};
    circular.self = circular;
    assert.doesNotThrow(() => logUpstream502({ status: 500, body: circular }, () => {}));
  });

  // ---------------------------------------------------------------------------
  // (x) The pure formatter rules directly, with a plain sink
  // ---------------------------------------------------------------------------

  test("formatUpstream502Line builds the exact line, naming method and path when given", () => {
    assert.equal(
      formatUpstream502Line({
        status: 500,
        method: "POST",
        path: "/api/ingest",
        body: { a: 1 },
      }),
      '[ingest-upstream-502] status=500 method=POST path=/api/ingest bytes=7 truncated=false body={"a":1}',
    );
    assert.equal(
      formatUpstream502Line({ status: 504, body: "plain" }),
      "[ingest-upstream-502] status=504 method=- path=- bytes=5 truncated=false body=plain",
    );
  });

  test("formatUpstream502Line logs an unserializable body with a marker", () => {
    const circular: Record<string, unknown> = {};
    circular.self = circular;
    const line = formatUpstream502Line({ status: 500, body: circular });
    assert.equal(
      line,
      "[ingest-upstream-502] status=500 method=- path=- bytes=16 truncated=false body=[unserializable]",
    );
  });

  test("formatUpstream502Line redacts every required secret shape and leaves clean bodies alone", () => {
    const redactedCases: ReadonlyArray<readonly [string, string]> = [
      ["Authorization: Bearer abc123", "Authorization: Bearer [redacted]"],
      ["Authorization: Basic abc123", "Authorization: Basic [redacted]"],
      ["Authorization: abc123", "Authorization: [redacted]"],
      ["Bearer abc123", "Bearer [redacted]"],
      ["x-api-key: SECRET", "x-api-key: [redacted]"],
    ];
    for (const [input, expected] of redactedCases) {
      assert.equal(
        formatUpstream502Line({ status: 500, body: input }),
        `[ingest-upstream-502] status=500 method=- path=- bytes=${input.length} truncated=false body=${expected}`,
        input,
      );
    }

    const jsonKeys = [
      "password",
      "api_key",
      "api-key",
      "apikey",
      "secret",
      "token",
      "credential",
      "passwd",
      "PASSWORD",
      "Api_Key",
    ];
    for (const key of jsonKeys) {
      const body = JSON.stringify({ [key]: "hunter2" });
      const expected = `[ingest-upstream-502] status=500 method=- path=- bytes=${body.length} truncated=false ` +
        `body={"${key}":"[redacted]"}`;
      assert.equal(formatUpstream502Line({ status: 500, body }), expected, key);
    }

    const clean =
      '{"error":{"code":"internal_error","message":"the database is unavailable and the tokenizer stayed quiet"}}';
    const cleanLine = formatUpstream502Line({ status: 500, body: clean });
    assert.equal(
      cleanLine,
      `[ingest-upstream-502] status=500 method=- path=- bytes=${clean.length} truncated=false body=${clean}`,
      "a body with no secret must be logged unchanged",
    );
    assert.equal(cleanLine.includes("[redacted]"), false);
  });

  test("formatUpstream502Line sanitizes every C0/C1 control character to one space", () => {
    // Padded with ordinary characters so the C0 ratio stays under the binary threshold:
    // this case is about sanitization, not binary detection.
    const body = "a\nb\rc\td\u0000e\u001Ff\u007Fg\u0080h\u009Fi" + "x".repeat(100);
    const line = formatUpstream502Line({ status: 500, body });
    assert.equal(/[\u0000-\u001F\u007F-\u009F]/.test(line), false);
    assert.equal(line.includes("\n"), false);
    assert.equal(
      line,
      `[ingest-upstream-502] status=500 method=- path=- bytes=${body.length} truncated=false ` +
        `body=a b c d e f g h i${"x".repeat(100)}`,
    );
  });

  test("formatUpstream502Line truncates boundaries at exactly 2048 characters", () => {
    const exact = "a".repeat(2048);
    assert.equal(
      formatUpstream502Line({ status: 500, body: exact }),
      `[ingest-upstream-502] status=500 method=- path=- bytes=2048 truncated=false body=${exact}`,
    );

    const over = "a".repeat(2049);
    assert.equal(
      formatUpstream502Line({ status: 500, body: over }),
      `[ingest-upstream-502] status=500 method=- path=- bytes=2049 truncated=true ` +
        `body=${"a".repeat(2048)}...[truncated 1 bytes]`,
    );
  });

  test("formatUpstream502Line detects binary by U+FFFD or by more than 10% C0 controls", () => {
    const replacement = "abc\uFFFDdef";
    assert.equal(
      formatUpstream502Line({ status: 500, body: replacement }),
      `[ingest-upstream-502] status=500 method=- path=- bytes=${replacement.length} truncated=false body=[binary]`,
    );

    const controlHeavy = "\u0001".repeat(60) + "abc";
    assert.equal(
      formatUpstream502Line({ status: 500, body: controlHeavy }),
      `[ingest-upstream-502] status=500 method=- path=- bytes=${controlHeavy.length} truncated=false body=[binary]`,
    );

    // Exactly 10% is not MORE than 10%: it is sanitized, not marked binary.
    const boundary = "\u0001".repeat(10) + "a".repeat(90);
    const line = formatUpstream502Line({ status: 500, body: boundary });
    assert.equal(line.includes("[binary]"), false);
    assert.equal(
      line,
      `[ingest-upstream-502] status=500 method=- path=- bytes=100 truncated=false body=${" ".repeat(10)}${"a".repeat(90)}`,
    );
  });

  test("formatUpstream502Line redacts credential shapes that are valid JSON or escaped", () => {
    const cases: ReadonlyArray<readonly [string, string, string]> = [
      ['{"access_token": "abc"}', "access_token", "abc"],
      ['{"error":{"headers":{"authorization":"Basic dXNlcjpwYXNz"}}}', "Basic", "dXNlcjpwYXNz"],
      ['{"error":{"headers":{"x-api-key":"SECRET"}}}', "x-api-key", "SECRET"],
      ['{"error":{"code":"invalid_upstream_body","message":"oops \\"password\\":\\"hunter2\\" trailing"}}', "password", "hunter2"],
    ];
    for (const [body, _label, secret] of cases) {
      const line = formatUpstream502Line({ status: 500, body });
      assert.equal(line.includes(secret), false, `${body}: secret leaked -> ${line}`);
      assert.match(line, /\[redacted\]/, `${body}: must carry [redacted]`);
    }
  });

  test("formatUpstream502Line never emits a partial secret cut at the 2048 boundary", () => {
    const body = "a".repeat(2030) + '"password": "hunter2"';
    const line = formatUpstream502Line({ status: 500, body });
    assert.equal(line.includes("hunte"), false, `partial secret leaked -> ${line}`);
    assert.ok(line.endsWith("...[truncated 3 bytes]"), "suffix must keep the exact N");
  });

  test("formatUpstream502Line does not mangle secret-free prose", () => {
    const body = "the Bearer of bad news";
    assert.equal(
      formatUpstream502Line({ status: 500, body }),
      `[ingest-upstream-502] status=500 method=- path=- bytes=${body.length} truncated=false body=${body}`,
    );
  });

  test("formatUpstream502Line keeps the emitted line bounded by preamble + cap + suffix", () => {
    const body = "a".repeat(5000);
    const line = formatUpstream502Line({
      status: 500,
      method: "POST",
      path: "/api/ingest",
      body,
    });
    const prefix =
      "[ingest-upstream-502] status=500 method=POST path=/api/ingest bytes=5000 truncated=true body=";
    const suffix = "...[truncated 2952 bytes]";
    assert.equal(line.length, prefix.length + 2048 + suffix.length);
  });

  test("redacts Authorization after a JSON-escaped newline (adapter wrapper shape)", () => {
    const body = { error: { code: "invalid_upstream_body", message: "upstream says:\nAuthorization: Bearer abc123\nmore" } };
    const line = formatUpstream502Line({ status: 500, body });
    assert.equal(line.includes("abc123"), false, `bearer token leaked -> ${line}`);
    assert.equal(
      line,
      `[ingest-upstream-502] status=500 method=- path=- bytes=${JSON.stringify(body).length} truncated=false ` +
        `body={"error":{"code":"invalid_upstream_body","message":"upstream says:\\nAuthorization: Bearer [redacted]\\nmore"}}`,
    );
  });

  test("redacts Authorization Basic after a JSON-escaped newline", () => {
    const body = { error: { code: "invalid_upstream_body", message: "oops\nAuthorization: Basic dXNlcjpwYXNz" } };
    const line = formatUpstream502Line({ status: 500, body });
    assert.equal(line.includes("dXNlcjpwYXNz"), false, `basic credential leaked -> ${line}`);
    assert.match(line, /Authorization: Basic \[redacted\]/);
  });

  test("redacts an authorization array value and a multi-word unquoted password", () => {
    for (const [body, secret] of [
      ['{"authorization":["Basic dXNlcjpwYXNz"]}', "dXNlcjpwYXNz"],
      ['{"authorization":["Bearer abc"]}', "abc"],
      ["password: correct horse", "horse"],
    ] as const) {
      const line = formatUpstream502Line({ status: 500, body });
      assert.equal(line.includes(secret), false, `${body}: secret leaked -> ${line}`);
    }
  });

  test("formatUpstream502Line redacts a bare JWT", () => {
    const jwt = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.c2ln";
    const body = `here is ${jwt}`;
    const line = formatUpstream502Line({ status: 500, body });
    assert.equal(line.includes(jwt), false, `jwt leaked -> ${line}`);
    assert.equal(
      line,
      `[ingest-upstream-502] status=500 method=- path=- bytes=${body.length} truncated=false body=here is [redacted]`,
    );
  });

  test("formatUpstream502Line redacts URL userinfo", () => {
    const body = "https://user:pass@example.test/path";
    const line = formatUpstream502Line({ status: 500, body });
    assert.equal(line.includes("user:pass"), false, `userinfo leaked -> ${line}`);
    assert.equal(
      line,
      `[ingest-upstream-502] status=500 method=- path=- bytes=${body.length} truncated=false body=https://[redacted]@example.test/path`,
    );
  });

  test("formatUpstream502Line redacts cookie, session, bearer and query token shapes", () => {
    const cases: ReadonlyArray<readonly [string, string]> = [
      ["Cookie: sid=abc", "Cookie: [redacted]"],
      ["Set-Cookie: session=abc", "Set-Cookie: [redacted]"],
      ['{"session_id":"sess123"}', '{"session_id":"[redacted]"}'],
      ["Bearer abcdefghij", "Bearer [redacted]"],
      ["?token=abc&user=bob", "?token=[redacted]&user=bob"],
    ];
    for (const [body, expectedBody] of cases) {
      const line = formatUpstream502Line({ status: 500, body });
      assert.equal(
        line,
        `[ingest-upstream-502] status=500 method=- path=- bytes=${body.length} truncated=false body=${expectedBody}`,
        body,
      );
      assert.equal(line.includes("user=bob"), body.includes("user=bob"), body);
    }
  });

  test("formatUpstream502Line enforces the closed R1-R5 credential surface and leaves clean prose byte-identical", () => {
    const leaked: ReadonlyArray<readonly [string, readonly string[]]> = [
      ['{"access_token": "abc"}', ["abc"]],
      ['{"error":{"headers":{"authorization":"Basic dXNlcjpwYXNz"}}}', ["dXNlcjpwYXNz"]],
      ['{"error":{"headers":{"x-api-key":"SECRET"}}}', ["SECRET"]],
      ['{"error":{"code":"invalid_upstream_body","message":"oops \\"password\\":\\"hunter2\\" trailing"}}', ["hunter2"]],
      ["a".repeat(2030) + '"password": "hunter2"', ["hunter2", "hunte"]],
      ['{"refresh_token":"rt-9999"}', ["rt-9999"]],
      ['{"client_secret":"cs-9999"}', ["cs-9999"]],
      ['{"apiKey":"ak-9999"}', ["ak-9999"]],
      ['{"passwd":"pw-9999"}', ["pw-9999"]],
      ["Cookie: sid=abc", ["sid=abc"]],
      ["Set-Cookie: session=abc", ["session=abc"]],
      ['{"session_id":"sess123"}', ["sess123"]],
      ["?token=abc&user=bob", ["=abc"]],
      ["Bearer abcdefghij", ["abcdefghij"]],
      ["eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.c2ln", ["eyJhbGciOiJIUzI1NiJ9", "c2ln"]],
      ["https://user:pass@example.test/path", ["user:pass"]],
      ["Authorization: Token abc", ["Token abc"]],
      ['{"authorization":{"a":"Bearer abc"}}', ["abc"]],
      ['{"authorization":["Basic dXNlcjpwYXNz"]}', ["dXNlcjpwYXNz"]],
      ['{"authorization":["Bearer abc"]}', ["abc"]],
      ["password: correct horse", ["correct", "horse"]],
      [JSON.stringify({ error: { message: "x\\nAuthorization: Bearer abc123\\nmore" } }), ["abc123"]],
    ];
    for (const [body, secrets] of leaked) {
      const line = formatUpstream502Line({ status: 500, body });
      assert.equal(/[\u0000-\u001F\u007F-\u009F]/.test(line), false, `control char in ${body}`);
      for (const secret of secrets) assert.equal(line.includes(secret), false, `${body} leaked ${secret}: ${line}`);
    }
    const clean = [
      "the Bearer of bad news",
      '{"message":"the token and the secret and the password are ordinary words"}',
      '{"error":{"code":"internal_error","message":"boom"}}',
      '{"id":"job-1","status":"done","items":[{"name":"a","value":3}],"summary":{"count":1}}',
    ];
    for (const body of clean) {
      assert.equal(
        formatUpstream502Line({ status: 500, body }),
        `[ingest-upstream-502] status=500 method=- path=- bytes=${body.length} truncated=false body=${body}`,
        `clean body was mangled: ${body}`,
      );
    }
    assert.equal(formatUpstream502Line({ status: 502, body: undefined }), "[ingest-upstream-502] status=502 method=- path=- bytes=0 truncated=false body=");
  });
});
