import { test, before, after, describe } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { connect } from "node:net";
import type { AddressInfo } from "node:net";
import { IngestClient } from "../src/ingest/client.ts";
import { registerContradictionRoutes } from "../src/api/contradiction-routes.ts";
import { createRouter } from "../src/http/router.ts";
import { createAuthenticator } from "../src/http/auth.ts";

/**
 * WHAT THESE TESTS PIN, AND WHY EACH ONE EXISTS
 *
 * CONTRATO 1 (source replacement) adds ONE write to the contradiction proxy:
 *
 *   PUT /stacks/:stackId/documents/:documentId — multipart/form-data with ONE `file` field,
 *   and NO `reason` nor `actor` (the act itself fixes `source_replaced` / `documents-api`).
 *
 * The failure modes this file exists for:
 *
 *   1. A RESHAPED OR ALTERED UPLOAD. The proxy must NOT parse or re-encode the multipart
 *      body: it forwards the RAW bytes and the caller's `content-type` header verbatim
 *      (boundary included), because the contract assigns the `400`/`422 invalid_file`
 *      answers to the backend. The stub records method, path, raw search, content-type and
 *      the raw body bytes, so a passing test proves the browser's own part — `name="file"`
 *      with the sent bytes — reached the service untouched, with no query string, no
 *      `reason`/`actor`, and no Host/Origin/cookie of the browser's.
 *   2. AN ID DECIDED LOCALLY. Both ids travel as ONE percent-encoded path segment each,
 *      never as `?stackId=`, and no local validation of extension, UUID or field count
 *      happens: those answers are the backend's and pass through.
 *   3. A BODY THE PROXY INVENTED OR WRAPPED. A `200` — idempotent no-op or with retired
 *      edges — travels verbatim and bare.
 *   4. A REFUSAL FOLDED INTO 502. Every status below `500` (and `503`) passes through with
 *      the upstream body byte-for-byte, `{detail, code}` envelope and `existingDocumentId`
 *      included; any other `5xx` becomes `502 ingest_service_error`; an unreachable
 *      upstream becomes `502 ingest_service_*`.
 *   5. A LOCAL 413 IN THE WRONG ENVELOPE, OR ONE THAT STILL CALLED UPSTREAM. The local
 *      ceiling answers `413` with the KG envelope `{detail, code:"payload_too_large"}` and
 *      makes ZERO upstream requests, both for a declared oversized `content-length` and for
 *      a chunked body that crosses the ceiling while being buffered.
 *   6. AN UNAUTHENTICATED CALL THAT REACHED UPSTREAM. The router's auth step answers `401`
 *      and the service is never called.
 */

const USER = "test-user";
const TOKEN = "test-token-value-1234";

/**
 * The local ceiling, restated here on purpose: the test must build an oversized body, and a
 * body derived from the constant under test would prove nothing about the limit being 25 MB.
 */
const CEILING = 25 * 1024 * 1024;

interface SeenRequest {
  method: string;
  path: string;
  /** The query exactly as it arrived, so a stray `?stackId=` is visible. */
  rawSearch: string;
  search: URLSearchParams;
  bodyBytes: number;
  body: string;
  rawBody: Buffer;
  contentType: string | null;
  host: string | undefined;
  origin: string | undefined;
  cookie: string | undefined;
  xStackId: string | undefined;
}

/**
 * A stand-in for the compilation backend: answers every request with the answer the test
 * controls and records the request verbatim. Tests assert the recorded method, path, search,
 * content-type and body bytes, and compare `seen.length` before and after to prove "zero
 * upstream requests".
 */
class StubHost {
  readonly seen: SeenRequest[] = [];
  server!: Server;
  port = 0;
  /** The literal answer the next upstream request receives. */
  next: { status: number; text: string } = { status: 200, text: "{}" };

  async start(): Promise<void> {
    this.server = createServer(async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(chunk as Buffer);
      const rawBody = Buffer.concat(chunks);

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
        bodyBytes: rawBody.length,
        body: rawBody.toString("utf8"),
        rawBody,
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

/** The boundary is fixed by the test: the browser owns it and the proxy forwards it verbatim. */
const BOUNDARY = "----AgentDocumentorSourceUpdateBoundary7MA4YWxkTrZu0gW";

interface Multipart {
  body: Buffer;
  contentType: string;
}

/** A real multipart/form-data body carrying ONE `file` part and the given bytes. */
function multipartWithFile(filename: string, content: string): Multipart {
  const body = Buffer.concat([
    Buffer.from(`--${BOUNDARY}\r\n`),
    Buffer.from(`Content-Disposition: form-data; name="file"; filename="${filename}"\r\n`),
    Buffer.from("Content-Type: text/markdown\r\n\r\n"),
    Buffer.from(content, "utf8"),
    Buffer.from(`\r\n--${BOUNDARY}--\r\n`),
  ]);
  return { body, contentType: `multipart/form-data; boundary=${BOUNDARY}` };
}

/** A multipart body with NO part at all: the service, not the proxy, must refuse it. */
function multipartWithNoPart(): Multipart {
  const body = Buffer.from(`--${BOUNDARY}--\r\n`);
  return { body, contentType: `multipart/form-data; boundary=${BOUNDARY}` };
}

interface CallInit {
  method?: string;
  path: string;
  headers?: Record<string, string>;
  body?: Buffer | string;
}

describe("the document source update proxy (CONTRATO 1)", () => {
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

  /** One PUT through the proxy, keeping the raw text so bytes can be compared. */
  const putSource = async (
    init: CallInit,
  ): Promise<{ status: number; text: string; body: unknown }> => {
    const res = await fetch(`${baseUrl}${init.path}`, {
      method: init.method ?? "PUT",
      headers: init.headers ?? headers,
      ...(init.body === undefined ? {} : { body: init.body }),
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
  // The request the proxy SENDS: method, path, raw multipart bytes, no extras
  // ---------------------------------------------------------------------------

  test("PUT forwards the raw multipart bytes and the caller's content-type verbatim, with no query and no reason/actor", async () => {
    host.next = { status: 200, text: '{"documentId":"doc1","sourceHash":"h2","chunks":3,"retiredEdges":[]}' };
    const form = multipartWithFile("informe.md", "# Informe\n\ncontenido nuevo\n");

    const before = host.seen.length;
    const res = await putSource({
      path: "/stacks/s1/documents/doc1",
      headers: { ...headers, "content-type": form.contentType },
      body: form.body,
    });

    assert.equal(res.status, 200);
    assert.equal(host.seen.length - before, 1, "exactly one upstream request");
    const seen = host.seen[before];
    assert.equal(seen?.method, "PUT");
    assert.equal(seen?.path, "/stacks/s1/documents/doc1");
    assert.equal(seen?.rawSearch, "", "no query string reaches the service");
    assert.equal(
      seen?.contentType,
      form.contentType,
      "the caller's content-type travels verbatim, boundary included",
    );
    assert.match(seen?.contentType ?? "", /^multipart\/form-data; boundary=/);
    assert.ok(
      seen?.rawBody.equals(form.body),
      "the multipart body reaches the service byte-for-byte — no parse, no re-encode",
    );
    assert.ok(seen?.body.includes('name="file"'), "the file part is present upstream");
    assert.ok(seen?.body.includes("contenido nuevo"), "the sent bytes are present upstream");
    assert.ok(
      !/reason|actor/i.test(seen?.body ?? ""),
      "no reason and no actor travel in the body: the act itself fixes them",
    );
    assert.equal(seen?.xStackId, undefined, "x-stack-id is never forwarded");
    assert.equal(seen?.cookie, undefined, "no cookie is forwarded");
    assert.equal(seen?.origin, undefined, "no Origin is forwarded");
    assert.equal(seen?.host, `127.0.0.1:${host.port}`, "Host is the configured origin");
  });

  test("both ids travel as ONE percent-encoded path segment each, never as ?stackId=", async () => {
    host.next = { status: 200, text: '{"documentId":"doc id/3","sourceHash":"h2","chunks":1,"retiredEdges":[]}' };
    const form = multipartWithFile("informe.md", "contenido\n");
    const stackId = "stack one/two";
    const documentId = "doc id/3";

    const before = host.seen.length;
    const res = await putSource({
      path: `/stacks/${encodeURIComponent(stackId)}/documents/${encodeURIComponent(documentId)}?stackId=other`,
      headers: { ...headers, "content-type": form.contentType },
      body: form.body,
    });

    assert.equal(res.status, 200);
    assert.equal(host.seen.length - before, 1);
    const seen = host.seen[before];
    assert.equal(
      seen?.path,
      `/stacks/${encodeURIComponent(stackId)}/documents/${encodeURIComponent(documentId)}`,
      "each id is one encoded segment and the stray stackId query is dropped",
    );
    assert.equal(seen?.rawSearch, "", "no query string reaches the service");
  });

  // ---------------------------------------------------------------------------
  // 200 — bare passthrough, both the no-op and the with-retired-edges shapes
  // ---------------------------------------------------------------------------

  test("an idempotent no-op 200 (same hash) passes through byte-for-byte", async () => {
    const body =
      '{"documentId":"doc1","sourceHash":"' + "a".repeat(64) + '","chunks":12,"retiredEdges":[]}';
    host.next = { status: 200, text: body };
    const form = multipartWithFile("informe.md", "contenido\n");

    const res = await putSource({
      path: "/stacks/s1/documents/doc1",
      headers: { ...headers, "content-type": form.contentType },
      body: form.body,
    });

    assert.equal(res.status, 200);
    assert.equal(res.text, body, "the upstream 200 reaches the client byte-for-byte");
  });

  test("a 200 with retiredEdges — polarity/modality null and non-null — passes through byte-for-byte", async () => {
    const body =
      '{"documentId":"doc1","sourceHash":"' +
      "b".repeat(64) +
      '","chunks":4,"retiredEdges":[' +
      '{"from":"e1","to":"e2","type":"depends_on","polarity":"positive","modality":"asserted"},' +
      '{"from":"e2","to":"e3","type":"contradicts","polarity":null,"modality":null},' +
      '{"from":"e3","to":"e4","type":"supports","polarity":null,"modality":"asserted"}' +
      "]}";
    host.next = { status: 200, text: body };
    const form = multipartWithFile("informe.md", "contenido\n");

    const res = await putSource({
      path: "/stacks/s1/documents/doc1",
      headers: { ...headers, "content-type": form.contentType },
      body: form.body,
    });

    assert.equal(res.status, 200);
    assert.equal(res.text, body, "every retired edge field survives the proxy untouched");
  });

  // ---------------------------------------------------------------------------
  // Every error code of the contract, byte-for-byte
  // ---------------------------------------------------------------------------

  test("every contract error passes through with its exact status and body byte-for-byte", async () => {
    const cases: ReadonlyArray<{ label: string; status: number; text: string }> = [
      { label: "401 auth", status: 401, text: '{"detail":"Not authenticated"}' },
      {
        label: "404 stack_not_found",
        status: 404,
        text: '{"detail":"Stack \'s1\' not found","code":"stack_not_found"}',
      },
      {
        label: "404 document_not_found",
        status: 404,
        text: '{"detail":"Document \'doc1\' not found","code":"document_not_found"}',
      },
      {
        label: "409 already_superseded",
        status: 409,
        text: '{"detail":"Document \'doc1\' was already superseded","code":"already_superseded"}',
      },
      {
        label: "409 extension_mismatch",
        status: 409,
        text:
          '{"detail":"the uploaded file extension does not match the document\'s",' +
          '"code":"extension_mismatch"}',
      },
      {
        label: "409 hash_conflict with existingDocumentId",
        status: 409,
        text:
          '{"detail":"another document already holds this source hash",' +
          '"code":"hash_conflict","existingDocumentId":"doc9"}',
      },
      {
        label: "400 invalid_file (malformed/empty form)",
        status: 400,
        text: '{"detail":"the multipart body is malformed","code":"invalid_file"}',
      },
      {
        label: "422 invalid_file (no file field)",
        status: 422,
        text: '{"detail":"the multipart form carries no \'file\' field","code":"invalid_file"}',
      },
      {
        label: "413 payload_too_large",
        status: 413,
        text: '{"detail":"payload too large","code":"payload_too_large"}',
      },
    ];

    for (const entry of cases) {
      host.next = { status: entry.status, text: entry.text };
      const form = multipartWithFile("informe.md", "contenido\n");
      const before = host.seen.length;
      const res = await putSource({
        path: "/stacks/s1/documents/doc1",
        headers: { ...headers, "content-type": form.contentType },
        body: form.body,
      });
      assert.equal(res.status, entry.status, entry.label);
      assert.equal(res.text, entry.text, `${entry.label}: the upstream body reaches the client byte-for-byte`);
      assert.equal(host.seen.length - before, 1, `${entry.label}: exactly one upstream request`);
    }
  });

  test("an upstream 422 pydantic array for a malformed documentId passes through untouched and is NOT refused locally", async () => {
    const body =
      '{"detail":[{"type":"uuid_parsing","loc":["path","documentId"],' +
      '"msg":"Input should be a valid UUID, invalid character","input":"not-a-uuid"}]}';
    host.next = { status: 422, text: body };
    const form = multipartWithFile("informe.md", "contenido\n");

    const before = host.seen.length;
    const res = await putSource({
      path: "/stacks/s1/documents/not-a-uuid",
      headers: { ...headers, "content-type": form.contentType },
      body: form.body,
    });

    assert.equal(res.status, 422, "the BFF does not pre-validate the document id");
    assert.equal(res.text, body, "the upstream body reaches the client byte-for-byte");
    assert.equal(host.seen.length - before, 1, "exactly one upstream request");
    assert.equal(host.seen[before]?.path, "/stacks/s1/documents/not-a-uuid");
  });

  test("a multipart body carrying NO file field still reaches upstream untouched, and its 422 is forwarded", async () => {
    const body = '{"detail":"the multipart form carries no \'file\' field","code":"invalid_file"}';
    host.next = { status: 422, text: body };
    const form = multipartWithNoPart();

    const before = host.seen.length;
    const res = await putSource({
      path: "/stacks/s1/documents/doc1",
      headers: { ...headers, "content-type": form.contentType },
      body: form.body,
    });

    assert.equal(res.status, 422, "the BFF does not count fields locally");
    assert.equal(res.text, body);
    assert.equal(host.seen.length - before, 1);
    assert.ok(
      host.seen[before]?.rawBody.equals(form.body),
      "the empty form reached the service exactly as sent",
    );
  });

  // ---------------------------------------------------------------------------
  // 503 and the 5xx rule
  // ---------------------------------------------------------------------------

  test("an upstream 503 is forwarded as-is with its body byte-for-byte", async () => {
    const body = '{"detail":"the ingest service is restarting"}';
    host.next = { status: 503, text: body };
    const form = multipartWithFile("informe.md", "contenido\n");

    const before = host.seen.length;
    const res = await putSource({
      path: "/stacks/s1/documents/doc1",
      headers: { ...headers, "content-type": form.contentType },
      body: form.body,
    });

    assert.equal(res.status, 503, "503 is forwarded, not folded into a 502");
    assert.equal(res.text, body, "the upstream 503 body reaches the client byte-for-byte");
    assert.equal(host.seen.length - before, 1);
  });

  test("any other 5xx becomes 502 ingest_service_error", async () => {
    const form = multipartWithFile("informe.md", "contenido\n");
    for (const upstreamStatus of [500, 501, 502, 504]) {
      host.next = { status: upstreamStatus, text: '{"detail":"boom"}' };
      const before = host.seen.length;
      const res = await putSource({
        path: "/stacks/s1/documents/doc1",
        headers: { ...headers, "content-type": form.contentType },
        body: form.body,
      });
      assert.equal(res.status, 502, `upstream ${upstreamStatus}`);
      assert.equal(
        (res.body as { error?: string }).error,
        "ingest_service_error",
        `upstream ${upstreamStatus}`,
      );
      assert.match(
        (res.body as { message?: string }).message ?? "",
        new RegExp(`the ingest service answered ${upstreamStatus}`),
        `upstream ${upstreamStatus}`,
      );
      assert.equal(host.seen.length - before, 1, `${upstreamStatus}: the fault was an upstream answer`);
    }
  });

  test("an unreachable upstream becomes 502 ingest_service_network", async () => {
    const dead = await startProxy(
      new IngestClient({ baseUrl: "http://127.0.0.1:1", timeoutMs: 2000 }),
    );
    const form = multipartWithFile("informe.md", "contenido\n");
    try {
      const res = await fetch(`${dead.baseUrl}/stacks/s1/documents/doc1`, {
        method: "PUT",
        headers: { ...headers, "content-type": form.contentType },
        body: form.body,
      });
      assert.equal(res.status, 502);
      const body = (await res.json()) as { error?: string; message?: string };
      assert.equal(body.error, "ingest_service_network");
      assert.ok((body.message ?? "").length > 0);
    } finally {
      dead.server.close();
    }
  });

  test("an unconfigured deployment answers 503 ingest_not_configured and reaches nothing", async () => {
    const before = host.seen.length;
    const unconfigured = await startProxy(undefined);
    const form = multipartWithFile("informe.md", "contenido\n");
    try {
      const res = await fetch(`${unconfigured.baseUrl}/stacks/s1/documents/doc1`, {
        method: "PUT",
        headers: { ...headers, "content-type": form.contentType },
        body: form.body,
      });
      assert.equal(res.status, 503);
      const body = (await res.json()) as { error?: string };
      assert.equal(body.error, "ingest_not_configured");
    } finally {
      unconfigured.server.close();
    }
    assert.equal(host.seen.length, before, "an unconfigured deployment never reaches the service");
  });

  // ---------------------------------------------------------------------------
  // Auth and the local ceiling
  // ---------------------------------------------------------------------------

  test("an unauthenticated PUT answers 401 with ZERO upstream requests", async () => {
    const form = multipartWithFile("informe.md", "contenido\n");
    const before = host.seen.length;

    const res = await fetch(`${baseUrl}/stacks/s1/documents/doc1`, {
      method: "PUT",
      headers: { "content-type": form.contentType },
      body: form.body,
    });

    assert.equal(res.status, 401);
    const text = await res.text();
    assert.match(text, /"error":"unauthorized"/);
    assert.equal(host.seen.length, before, "an unauthenticated call never reaches the service");
  });

  /** Send one raw HTTP request on a socket and resolve with the raw response when it closes. */
  const rawRequest = (
    head: string,
    afterHead?: (socket: import("node:net").Socket) => void,
    targetBaseUrl: string = baseUrl,
  ): Promise<string> =>
    new Promise<string>((resolve, reject) => {
      const port = Number(new URL(targetBaseUrl).port);
      const socket = connect(port, "127.0.0.1", () => {
        socket.write(head);
        afterHead?.(socket);
      });
      let data = "";
      const timer = setTimeout(() => resolve(data), 15_000);
      socket.on("data", (chunk) => (data += chunk.toString("utf8")));
      socket.on("close", () => {
        clearTimeout(timer);
        resolve(data);
      });
      socket.on("error", (error: NodeJS.ErrnoException) => {
        clearTimeout(timer);
        // The server may close while the client is still writing; the response already in
        // flight is the evidence.
        if (data.includes("HTTP/1.1")) resolve(data);
        else reject(error);
      });
    });

  /** Parse the JSON body out of a raw HTTP response, tolerating chunked framing. */
  const jsonOfRawResponse = (raw: string): { status: number; body: unknown } => {
    const separator = raw.indexOf("\r\n\r\n");
    assert.ok(separator >= 0, `no response head in ${JSON.stringify(raw)}`);
    const head = raw.slice(0, separator);
    const match = /^HTTP\/1\.1 (\d{3})/.exec(head);
    assert.ok(match, `no status line in ${JSON.stringify(head)}`);
    const payload = /\{[\s\S]*\}/.exec(raw.slice(separator + 4));
    assert.ok(payload, `no JSON body in ${JSON.stringify(raw)}`);
    return { status: Number(match[1]), body: JSON.parse(payload[0]) };
  };

  test("a declared content-length above the ceiling answers 413 payload_too_large with ZERO upstream requests", async () => {
    const before = host.seen.length;

    // A raw socket, because the body is deliberately never sent: the refusal must come from
    // the declared length alone, before a single byte is buffered.
    const port = Number(new URL(baseUrl).port);
    const raw = await rawRequest(
      "PUT /stacks/s1/documents/doc1 HTTP/1.1\r\n" +
        `Host: 127.0.0.1:${port}\r\n` +
        "Connection: close\r\n" +
        `x-dev-token: ${TOKEN}\r\n` +
        `x-user-id: ${USER}\r\n` +
        `content-type: multipart/form-data; boundary=${BOUNDARY}\r\n` +
        `content-length: ${CEILING + 1}\r\n\r\n`,
    );

    const parsed = jsonOfRawResponse(raw);
    assert.equal(parsed.status, 413, `declared oversize must be refused locally: ${raw.slice(0, 200)}`);
    assert.deepEqual(parsed.body, {
      detail: `a document may be at most ${CEILING} bytes`,
      code: "payload_too_large",
    });
    assert.equal(host.seen.length, before, "an oversized request never reaches the service");
  });

  test("a chunked body above the ceiling answers 413 payload_too_large with ZERO upstream requests", async () => {
    const before = host.seen.length;
    const port = Number(new URL(baseUrl).port);
    // Chunked, so there is NO declared length: the ceiling must be enforced while buffering.
    const oversized = Buffer.alloc(CEILING + 1024, 0x61);

    const raw = await rawRequest(
      "PUT /stacks/s1/documents/doc1 HTTP/1.1\r\n" +
        `Host: 127.0.0.1:${port}\r\n` +
        "Connection: close\r\n" +
        `x-dev-token: ${TOKEN}\r\n` +
        `x-user-id: ${USER}\r\n` +
        `content-type: multipart/form-data; boundary=${BOUNDARY}\r\n` +
        "transfer-encoding: chunked\r\n\r\n",
      (socket) => {
        const step = 1024 * 1024;
        for (let offset = 0; offset < oversized.length; offset += step) {
          const chunk = oversized.subarray(offset, Math.min(offset + step, oversized.length));
          socket.write(`${chunk.length.toString(16)}\r\n`);
          socket.write(chunk);
          socket.write("\r\n");
        }
        socket.write("0\r\n\r\n");
      },
    );

    const parsed = jsonOfRawResponse(raw);
    assert.equal(parsed.status, 413, `an oversized chunked body must be refused locally: ${raw.slice(0, 200)}`);
    assert.deepEqual(parsed.body, {
      detail: `a document may be at most ${CEILING} bytes`,
      code: "payload_too_large",
    });
    assert.equal(host.seen.length, before, "an oversized request never reaches the service");
  });

  test("an unconfigured deployment still refuses an oversized PUT locally with 413 payload_too_large", async () => {
    // The local ceiling wins over the `503 ingest_not_configured` gate, the same ordering
    // `api/document-routes.ts` applies to its own uploads: the size check is a local
    // precondition that names no backend, so an unconfigured deployment still refuses locally
    // and reaches nobody.
    const before = host.seen.length;
    const unconfigured = await startProxy(undefined);
    try {
      const port = Number(new URL(unconfigured.baseUrl).port);
      const raw = await rawRequest(
        "PUT /stacks/s1/documents/doc1 HTTP/1.1\r\n" +
          `Host: 127.0.0.1:${port}\r\n` +
          "Connection: close\r\n" +
          `x-dev-token: ${TOKEN}\r\n` +
          `x-user-id: ${USER}\r\n` +
          `content-type: multipart/form-data; boundary=${BOUNDARY}\r\n` +
          `content-length: ${CEILING + 1}\r\n\r\n`,
        undefined,
        unconfigured.baseUrl,
      );

      const parsed = jsonOfRawResponse(raw);
      assert.equal(
        parsed.status,
        413,
        `an oversized request to an unconfigured deployment must still be refused locally: ${raw.slice(0, 200)}`,
      );
      assert.deepEqual(parsed.body, {
        detail: `a document may be at most ${CEILING} bytes`,
        code: "payload_too_large",
      });
    } finally {
      unconfigured.server.close();
    }
    assert.equal(host.seen.length, before, "an oversized request never reaches the service");
  });

  // ---------------------------------------------------------------------------
  // The two edges of the ceiling and the header contract
  // ---------------------------------------------------------------------------

  test("a body of exactly MAX_UPLOAD_BYTES is accepted and forwarded untouched", async () => {
    // The limit is a CEILING, not a strict bound: a body of exactly the limit is a legal
    // upload and must reach the service with every byte, so an off-by-one in the comparison
    // (`>=` instead of `>`) would be a silent regression here.
    host.next = { status: 200, text: '{"ok":true}' };
    const atCeiling = Buffer.alloc(CEILING, 0x61);
    const before = host.seen.length;
    const res = await fetch(`${baseUrl}/stacks/s1/documents/doc1`, {
      method: "PUT",
      headers: { ...headers, "content-type": `multipart/form-data; boundary=${BOUNDARY}` },
      body: atCeiling,
    });
    assert.equal(res.status, 200);
    assert.equal(host.seen.length - before, 1);
    assert.equal(host.seen[before]?.bodyBytes, CEILING);
  });

  test("a PUT without a content-type header forwards none upstream rather than inventing a boundary", async () => {
    // No content-type means no boundary, and the proxy must not invent one: it forwards the
    // bytes header-less and lets the service's own `400 invalid_file` be the answer.
    host.next = { status: 400, text: '{"detail":"malformed","code":"invalid_file"}' };
    const before = host.seen.length;
    const res = await fetch(`${baseUrl}/stacks/s1/documents/doc1`, {
      method: "PUT",
      headers,
      body: multipartWithNoPart().body,
    });
    assert.equal(res.status, 400);
    assert.equal(host.seen[before]?.contentType, null);
  });

  test("unicode and space ids stay one encoded segment and multi-byte body bytes survive", async () => {
    // Two real-world edges in one call: an id carrying `?` must never be mistaken for a query
    // delimiter upstream (that is what `rawSearch === ""` proves), and the raw bytes of a
    // UTF-8 payload must reach the service intact — a proxy that re-encoded the form through a
    // string with the wrong charset would corrupt them.
    host.next = {
      status: 200,
      text: '{"documentId":"d?1","sourceHash":"h","chunks":1,"retiredEdges":[]}',
    };
    const form = multipartWithFile("a.md", "# probe\nñandú bytes\n");
    const stackId = "s one/x";
    const documentId = "d?1";
    const before = host.seen.length;
    const res = await putSource({
      path: `/stacks/${encodeURIComponent(stackId)}/documents/${encodeURIComponent(documentId)}`,
      headers: { ...headers, "content-type": form.contentType },
      body: form.body,
    });
    assert.equal(res.status, 200);
    assert.equal(host.seen.length - before, 1, "exactly one upstream request");
    const seen = host.seen[before];
    assert.equal(
      seen?.path,
      `/stacks/${encodeURIComponent(stackId)}/documents/${encodeURIComponent(documentId)}`,
      "each id stays ONE percent-encoded segment, `?` included",
    );
    assert.equal(seen?.rawSearch, "", "a `?` inside a document id never becomes a query string");
    assert.ok(seen?.rawBody.equals(form.body), "the multi-byte body reaches the service untouched");
    assert.ok(seen?.body.includes("ñandú bytes"), "the UTF-8 payload survives the proxy");
  });
});
