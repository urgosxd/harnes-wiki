import { after, test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { agentToolNames, createAgentTools } from "../src/pi/agent-tools.ts";
import type { ReplaceDocumentDeps } from "../src/pi/replace-document-tool.ts";
import { withRequestContext } from "../src/pi/stack-context.ts";
import { TenantRuntime } from "../src/pi/tenant-runtime.ts";
import { MAX_UPLOAD_BYTES } from "../src/api/document-routes.ts";
import type { DocumentRecord, DocumentStore } from "../src/db/document-store.ts";
import { IngestClient } from "../src/ingest/client.ts";

// The local `replace_document` tool driven through real createAgentTools wiring, an in-memory
// documents double that records its lookups, and the real IngestClient over a recording
// fetchImpl (no client method is mocked, no module mocking).

type ToolResult = { content: Array<{ type: string; text?: string }>; details?: unknown; isError?: boolean };
type ToolLike = {
  name: string;
  description?: string;
  parameters?: { properties?: Record<string, unknown> };
  execute: (id: string, params: Record<string, unknown>) => Promise<ToolResult>;
};
type Context = { stackId?: string | undefined; userId?: string | undefined };
type FetchAnswer = { kind: "response"; status: number; body: unknown } | { kind: "throw"; error: Error };
type RecordedRequest = {
  method: string;
  url: string;
  path: string;
  headers: Record<string, string>;
  bodyBytes: Buffer | undefined;
  bodyText: string | undefined;
};
type PreviewPayload = {
  requires_confirmation: true;
  preview: {
    documentId: string;
    upstreamDocumentId: string;
    filename: string;
    bytes: number;
    sha256: string;
    content: string;
  };
};
type SeedRecord = {
  id: string;
  userId?: string;
  filename: string;
  contentHash?: string | null;
  secret?: string;
};

const tempDirs: string[] = [];
function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}
const workspaceDir = tempDir("replace-document-tool-");
after(() => {
  for (const dir of tempDirs) rmSync(dir, { recursive: true, force: true });
});

const USER = "alice";
const STACK = "stack-a";
const OWNED_ID = "5f0c1a2b-3c4d-4e5f-8a9b-0c1d2e3f4a5b";
const SECOND_OWNED_ID = "6a1d2b3c-4d5e-4f60-9b0c-1d2e3f4a5b6c";
const UPSTREAM_ID = "up-42";
const SECRET = "capability-secret-1";
const MARKDOWN = "# Informe\n\nAño 2026 — ñandú\n";
const SHA = createHash("sha256").update(Buffer.from(MARKDOWN, "utf8")).digest("hex");
const HASH_A = "a".repeat(64);
const HASH_B = "b".repeat(64);

const REPLACED_BODY = {
  documentId: UPSTREAM_ID,
  sourceHash: HASH_B,
  chunks: 3,
  retiredEdges: [
    { from: "ent-a", to: "ent-b", type: "supports", polarity: "positive", modality: "asserted" },
    { from: "ent-c", to: "ent-d", type: "contradicts", polarity: "negative", modality: "hedged" },
  ],
  wikiSourceUpdated: true,
  wikiSource: "updated",
  assessment: { ok: true, score: 0.9 },
  unknownExtraField: "preserved",
};

const DEFAULT_RECORD: SeedRecord = {
  id: OWNED_ID,
  userId: USER,
  filename: "informe.md",
  contentHash: HASH_A,
  secret: SECRET,
};

const textOf = (result: ToolResult): string =>
  result.content.filter((b) => b.type === "text").map((b) => b.text ?? "").join("");

/**
 * The REAL `IngestClient` over a recording `fetchImpl`. Every request is recorded verbatim
 * (method, path, headers, raw body bytes), so the tests prove which listings were read, that
 * preview never sends a PUT, and exactly what the multipart replacement carried.
 */
function recordingFetch(
  answers: { sources?: FetchAnswer; documents?: FetchAnswer; replace?: FetchAnswer } = {},
) {
  const requests: RecordedRequest[] = [];
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = input instanceof Request ? input.url : String(input);
    const method = init?.method ?? "GET";
    const parsed = new URL(url);
    const headers: Record<string, string> = {};
    const raw = init?.headers;
    if (raw && !Array.isArray(raw) && !(raw instanceof Headers)) {
      for (const [key, value] of Object.entries(raw)) headers[key.toLowerCase()] = String(value);
    }
    let bodyBytes: Buffer | undefined;
    if (typeof init?.body === "string") bodyBytes = Buffer.from(init.body, "utf8");
    else if (init?.body instanceof Uint8Array) bodyBytes = Buffer.from(init.body);
    const record: RecordedRequest = {
      method,
      url,
      path: parsed.pathname,
      headers,
      bodyBytes,
      bodyText: bodyBytes?.toString("utf8"),
    };
    requests.push(record);

    let answer: FetchAnswer | undefined;
    if (method === "GET" && parsed.pathname.endsWith("/sources")) {
      answer = answers.sources ?? { kind: "response", status: 200, body: { sources: [] } };
    } else if (method === "GET" && parsed.pathname.endsWith("/documents")) {
      answer = answers.documents ?? {
        kind: "response",
        status: 200,
        body: [{ id: UPSTREAM_ID, filename: "informe.md", source_hash: HASH_A }],
      };
    } else if (method === "PUT") {
      answer = answers.replace ?? { kind: "response", status: 200, body: REPLACED_BODY };
    }
    if (answer === undefined) throw new Error(`unexpected upstream request: ${method} ${url}`);
    if (answer.kind === "throw") throw answer.error;
    return new Response(JSON.stringify(answer.body), {
      status: answer.status,
      headers: { "content-type": "application/json" },
    });
  }) as typeof fetch;
  return { requests, fetchImpl };
}

/** An in-memory `documents` double that records every lookup it answers. */
function recordingDocuments(seed: SeedRecord[]) {
  const records: DocumentRecord[] = seed.map((entry, index) => ({
    id: entry.id,
    userId: entry.userId ?? USER,
    filename: entry.filename,
    contentType: "text/markdown",
    bytes: 1,
    secret: entry.secret ?? `secret-${index}`,
    createdAt: new Date(0),
    contentHash: entry.contentHash === undefined ? HASH_A : entry.contentHash,
  }));
  const lookups = {
    findOwned: [] as Array<{ documentId: string; userId: string }>,
    listForUser: [] as string[],
  };
  const documents: Pick<DocumentStore, "findOwned" | "listForUser"> = {
    async findOwned(documentId, userId) {
      lookups.findOwned.push({ documentId, userId });
      return records.find((record) => record.id === documentId && record.userId === userId);
    },
    async listForUser(userId) {
      lookups.listForUser.push(userId);
      return records.filter((record) => record.userId === userId);
    },
  };
  return { records, lookups, documents };
}

function setup(
  options: {
    records?: SeedRecord[];
    answers?: Parameters<typeof recordingFetch>[0];
    withoutIngest?: boolean;
  } = {},
) {
  const docs = recordingDocuments(options.records ?? [DEFAULT_RECORD]);
  const upstream = recordingFetch(options.answers ?? {});
  const ingest = options.withoutIngest === true
    ? undefined
    : new IngestClient({ baseUrl: "http://ingest.test", timeoutMs: 2000, fetchImpl: upstream.fetchImpl });
  const deps: ReplaceDocumentDeps = { documents: docs.documents, ingest };
  const agentOptions = { workspaceDir, enableReplaceDocument: true, replaceDocument: deps };
  const mounted = createAgentTools(agentOptions) as unknown as ToolLike[];
  const tool = mounted.find((candidate) => candidate.name === "replace_document");
  assert.ok(tool, "replace_document must be mounted when the gate is on and deps are supplied");
  return { docs, upstream, ingest, deps, agentOptions, tool };
}

async function callWith(
  tool: ToolLike,
  params: Record<string, unknown>,
  context: Context | null = { stackId: STACK, userId: USER },
): Promise<ToolResult> {
  if (context === null) return tool.execute("call", params);
  return withRequestContext(context, () => tool.execute("call", params));
}

const previewParams = (extra: Record<string, unknown> = {}): Record<string, unknown> => ({
  documentId: OWNED_ID,
  content: MARKDOWN,
  ...extra,
});
const confirmParams = (extra: Record<string, unknown> = {}): Record<string, unknown> =>
  previewParams({ confirm: true, previewSha256: SHA, ...extra });

test("the write gate mounts replace_document only with the grant, in createAgentTools and runtime toolNames (S8)", async () => {
  const defaults = (createAgentTools({ workspaceDir }) as unknown as ToolLike[]).map((t) => t.name);
  assert.deepEqual(defaults, ["read", "grep", "find", "ls"]);
  assert.equal(agentToolNames({ workspaceDir }).includes("replace_document"), false);
  const flagOnly = (createAgentTools({ workspaceDir, enableReplaceDocument: true }) as unknown as ToolLike[]).map(
    (t) => t.name,
  );
  assert.equal(
    flagOnly.includes("replace_document"),
    false,
    "the flag alone mounts nothing without deps, exactly like ingest_markdown",
  );

  const { agentOptions, tool } = setup();
  assert.equal(tool.name, "replace_document");
  assert.equal(agentToolNames(agentOptions).includes("replace_document"), true);
  const offOptions = { ...agentOptions, enableReplaceDocument: false };
  assert.equal(
    (createAgentTools(offOptions) as unknown as ToolLike[]).some((t) => t.name === "replace_document"),
    false,
  );
  assert.equal(agentToolNames(offOptions).includes("replace_document"), false);

  // Runtime surface: grantAllTools gates both local write tools; a read-only grant mounts neither.
  const agentDir = tempDir("replace-doc-agent-");
  mkdirSync(agentDir, { recursive: true });
  writeFileSync(join(agentDir, "models.json"), JSON.stringify({ providers: {} }), "utf8");
  writeFileSync(join(agentDir, "auth.json"), JSON.stringify({}), "utf8");
  const runtimeRoot = tempDir("replace-doc-runtime-");
  const runtimeWs = join(runtimeRoot, "workspace");
  mkdirSync(runtimeWs, { recursive: true });

  const tenant = { id: "gate-tenant", mcpServers: [], exposedMcpTools: [], scopes: [] };
  const ingestMarkdown = {
    documents: {
      create: async (): Promise<DocumentRecord> => {
        throw new Error("not called");
      },
      recordIngest: async (): Promise<never> => {
        throw new Error("not called");
      },
    },
    ingest: undefined,
    publicBaseUrl: "http://server.test",
  };
  const shared = {
    tenant,
    agentDir,
    workspaceDir: runtimeWs,
    systemPrompt: "test",
    capabilities: { readTools: true, skills: false },
    replaceDocument: setup().deps,
    ingestMarkdown,
  };
  const granted = await TenantRuntime.create({ ...shared, grantAllTools: true });
  const readOnly = await TenantRuntime.create({ ...shared, grantAllTools: false });
  const defaulted = await TenantRuntime.create({ ...shared });
  try {
    assert.equal(granted.toolNames.includes("replace_document"), true, "grant all exposes replace_document");
    assert.equal(granted.builtinTools.some((t) => t.name === "replace_document"), true);
    assert.equal(granted.toolNames.includes("ingest_markdown"), true);

    assert.equal(readOnly.toolNames.includes("replace_document"), false, "read-only grant hides replace_document");
    assert.equal(readOnly.builtinTools.some((t) => t.name === "replace_document"), false);
    assert.equal(readOnly.toolNames.includes("ingest_markdown"), false, "read-only grant hides ingest_markdown");

    assert.equal(defaulted.toolNames.includes("replace_document"), false, "the gate defaults off");
    assert.equal(defaulted.toolNames.includes("ingest_markdown"), false, "the gate defaults off");
  } finally {
    await granted.close();
    await readOnly.close();
    await defaulted.close();
  }
});

test("preview without confirm writes nothing, sends no PUT, and returns the exact preview JSON (S14)", async () => {
  const { docs, upstream, tool } = setup();
  for (const extra of [{}, { confirm: false }]) {
    const fresh = Object.keys(extra).length === 0 ? { docs, upstream, tool } : setup();
    const result = await callWith(fresh.tool, previewParams(extra));
    assert.notEqual(result.isError, true, textOf(result));
    assert.equal(fresh.upstream.requests.some((r) => r.method === "PUT"), false, "preview sends no PUT");
    const parsed = JSON.parse(textOf(result)) as PreviewPayload;
    assert.deepEqual(parsed, {
      requires_confirmation: true,
      preview: {
        documentId: OWNED_ID,
        upstreamDocumentId: UPSTREAM_ID,
        filename: "informe.md",
        bytes: Buffer.byteLength(MARKDOWN, "utf8"),
        sha256: SHA,
        content: MARKDOWN,
      },
    });
    assert.notEqual(parsed.preview.bytes, MARKDOWN.length, "bytes is the UTF-8 byte length, not characters");
    assert.equal(textOf(result), JSON.stringify(parsed, null, 2), "2-space indented JSON");
    assert.deepEqual(result.details, parsed, "details carries the same preview object");
    assert.equal(result.content.length, 1, "one text block");
    assert.equal(result.content[0]?.type, "text");
    assert.deepEqual(
      fresh.upstream.requests.map((r) => `${r.method} ${r.path}`),
      [`GET /stacks/${STACK}/sources`, `GET /stacks/${STACK}/documents`],
      "only the read-only listings needed by resolution were read",
    );
  }
  assert.deepEqual(docs.lookups.listForUser, [], "the documentId path never lists the user's documents");
  assert.equal(docs.lookups.findOwned.every((lookup) => lookup.userId === USER), true);
});

test("confirm with the right previewSha256 sends exactly one multipart PUT with one file field and returns the real shape (S12/S15)", async () => {
  const { upstream, tool } = setup();
  const result = await callWith(tool, confirmParams());
  assert.notEqual(result.isError, true, textOf(result));
  const parsed = JSON.parse(textOf(result));
  assert.deepEqual(parsed, REPLACED_BODY, "the upstream body is returned as-is, extra fields preserved");
  assert.equal(parsed.retiredEdges.length, 2, "retiredEdges are visible");
  assert.deepEqual(parsed.retiredEdges[0], REPLACED_BODY.retiredEdges[0]);
  assert.equal(parsed.wikiSource, "updated");
  assert.equal(parsed.wikiSourceUpdated, true);
  assert.deepEqual(parsed.assessment, { ok: true, score: 0.9 });
  assert.deepEqual(result.details, REPLACED_BODY);

  const puts = upstream.requests.filter((r) => r.method === "PUT");
  assert.equal(puts.length, 1, "exactly one multipart PUT");
  assert.equal(upstream.requests.at(-1)?.method, "PUT");
  const put = puts[0]!;
  assert.equal(put.path, `/stacks/${STACK}/documents/${UPSTREAM_ID}`);
  const contentType = put.headers["content-type"] ?? "";
  const match = /^multipart\/form-data; boundary=(.+)$/.exec(contentType);
  assert.ok(match, `content-type must be multipart/form-data with a boundary, got ${contentType}`);
  const boundary = match[1]!;
  const body = put.bodyText ?? "";
  assert.equal((body.match(/name="file"/g) ?? []).length, 1, "exactly ONE field named file");
  assert.match(body, /Content-Disposition: form-data; name="file"; filename="informe\.md"/);
  assert.match(body, /Content-Type: text\/markdown/);
  assert.ok(body.startsWith(`--${boundary}\r\n`));
  assert.ok(body.endsWith(`\r\n--${boundary}--\r\n`));

  const rawBytes = put.bodyBytes!;
  const headerEnd = rawBytes.indexOf("\r\n\r\n");
  assert.ok(headerEnd > 0, "the part has a header block");
  const tail = Buffer.from(`\r\n--${boundary}--\r\n`, "utf8");
  const sent = rawBytes.subarray(headerEnd + 4, rawBytes.length - tail.length);
  assert.ok(sent.equals(Buffer.from(MARKDOWN, "utf8")), "the part payload is the UTF-8 content byte for byte");

  const trimmed = setup();
  const accepted = await callWith(
    trimmed.tool,
    confirmParams({ previewSha256: `  ${SHA.toUpperCase()}  ` }),
  );
  assert.notEqual(accepted.isError, true, "previewSha256 is compared trimmed and lowercased");
});

test("confirm with a wrong, blank or missing previewSha256 refuses naming both digests with zero calls (S15)", async () => {
  const wrong = "0".repeat(64);
  const cases: Array<[string, Record<string, unknown>, string]> = [
    ["wrong", { previewSha256: wrong }, wrong],
    ["blank", { previewSha256: "   " }, "(missing)"],
    ["missing", {}, "(missing)"],
  ];
  for (const [label, extra, received] of cases) {
    const { docs, upstream, tool } = setup();
    const result = await callWith(tool, { documentId: OWNED_ID, content: MARKDOWN, confirm: true, ...extra });
    assert.equal(result.isError, true, label);
    assert.match(textOf(result), /previewSha256/, label);
    assert.ok(textOf(result).includes(SHA), `${label}: the refusal names the expected sha256`);
    assert.ok(textOf(result).includes(received), `${label}: the refusal names the received sha256`);
    assert.equal(result.content.length, 1, `${label}: one text block`);
    assert.deepEqual(result.details, {}, `${label}: structured refusal details`);
    assert.deepEqual(upstream.requests, [], `${label}: zero upstream calls`);
    assert.deepEqual(docs.lookups.findOwned, [], `${label}: no lookup before the digest matches`);
  }
});

test("target resolution: filename-only matches one owned record, zero/multiple refuse with 409 codes, and filename defaults preserve the owned name (S10/S13)", async () => {
  const single = setup({
    records: [{ id: OWNED_ID, filename: "mi_informe.md", contentHash: HASH_A }],
    answers: {
      documents: {
        kind: "response",
        status: 200,
        body: [{ id: UPSTREAM_ID, filename: "mi_informe.md", source_hash: HASH_A }],
      },
    },
  });
  const shown = await callWith(single.tool, { filename: "mi_informe.md", content: MARKDOWN });
  assert.notEqual(shown.isError, true, textOf(shown));
  const shownPayload = JSON.parse(textOf(shown)) as PreviewPayload;
  assert.equal(shownPayload.preview.documentId, OWNED_ID, "the owned listing id is reported");
  assert.equal(shownPayload.preview.upstreamDocumentId, UPSTREAM_ID);
  assert.equal(shownPayload.preview.filename, "mi_informe.md");
  assert.deepEqual(single.docs.lookups.listForUser, [USER]);
  assert.equal(single.upstream.requests.some((r) => r.method === "PUT"), false);
  const singlePutResult = await callWith(single.tool, {
    filename: "mi_informe.md",
    content: MARKDOWN,
    confirm: true,
    previewSha256: SHA,
  });
  assert.notEqual(singlePutResult.isError, true, textOf(singlePutResult));

  const named = setup({
    records: [{ id: OWNED_ID, filename: "notas.md", contentHash: HASH_A }],
    answers: {
      documents: {
        kind: "response",
        status: 200,
        body: [{ id: UPSTREAM_ID, filename: "notas.md", source_hash: HASH_A }],
      },
    },
  });
  const namedShown = JSON.parse(
    textOf(await callWith(named.tool, { documentId: OWNED_ID, content: MARKDOWN })),
  ) as PreviewPayload;
  assert.equal(namedShown.preview.filename, "notas.md", "defaults to the owned filename, extension preserved");

  const sanitized = setup();
  const sanitizedShown = JSON.parse(
    textOf(await callWith(sanitized.tool, previewParams({ filename: "../Mi Informe.md" }))),
  ) as PreviewPayload;
  assert.equal(sanitizedShown.preview.filename, "Mi_Informe.md", "the filename is sanitized with sanitizeFilename");

  const verbatim = setup();
  const verbatimShown = JSON.parse(
    textOf(await callWith(verbatim.tool, { documentId: "raw-upstream-id", content: MARKDOWN })),
  ) as PreviewPayload;
  assert.deepEqual(verbatimShown.preview, {
    documentId: "raw-upstream-id",
    upstreamDocumentId: "raw-upstream-id",
    filename: "document.md",
    bytes: Buffer.byteLength(MARKDOWN, "utf8"),
    sha256: SHA,
    content: MARKDOWN,
  });
  assert.deepEqual(verbatim.upstream.requests, [], "a verbatim id reads no listing");
  assert.deepEqual(verbatim.docs.lookups.findOwned, [], "a non-UUID id never reaches the store");

  const zero = setup({ records: [{ id: OWNED_ID, filename: "informe.md" }] });
  const zeroResult = await callWith(zero.tool, { filename: "missing.md", content: MARKDOWN });
  assert.equal(zeroResult.isError, true);
  assert.equal(JSON.parse(textOf(zeroResult)).status, 409);
  assert.equal(JSON.parse(textOf(zeroResult)).code, "document_id_unresolved");
  assert.deepEqual(zero.upstream.requests, [], "zero matches refuse before any upstream call");
  assert.deepEqual(zero.docs.lookups.listForUser, [USER]);

  const many = setup({
    records: [
      { id: OWNED_ID, filename: "informe.md" },
      { id: SECOND_OWNED_ID, filename: "informe.md" },
    ],
  });
  const manyResult = await callWith(many.tool, { filename: "informe.md", content: MARKDOWN });
  assert.equal(manyResult.isError, true);
  const manyText = textOf(manyResult);
  assert.equal(JSON.parse(manyText).status, 409);
  assert.equal(JSON.parse(manyText).code, "document_id_ambiguous");
  assert.ok(manyText.includes(OWNED_ID), "names the first candidate id");
  assert.ok(manyText.includes(SECOND_OWNED_ID), "names the second candidate id");
  assert.deepEqual(many.upstream.requests, [], "an ambiguous filename refuses before any upstream call");

  const foreign = setup({ records: [{ id: OWNED_ID, userId: "bob", filename: "informe.md" }] });
  const foreignResult = await callWith(foreign.tool, { filename: "informe.md", content: MARKDOWN });
  assert.equal(foreignResult.isError, true);
  assert.equal(JSON.parse(textOf(foreignResult)).code, "document_id_unresolved");
  assert.deepEqual(foreign.upstream.requests, []);

  const neither = setup();
  const neitherResult = await callWith(neither.tool, { content: MARKDOWN });
  assert.equal(neitherResult.isError, true);
  assert.match(textOf(neitherResult), /documentId/);
  assert.match(textOf(neitherResult), /filename/);
  assert.deepEqual(neither.upstream.requests, []);

  const badName = setup();
  const badNameResult = await callWith(badName.tool, { filename: "../", content: MARKDOWN });
  assert.equal(badNameResult.isError, true);
  assert.deepEqual(badName.docs.lookups.listForUser, []);
  assert.deepEqual(badName.upstream.requests, []);
});

test("resolution refusals and listing failures map to readable refusals with the same codes and statuses as the BFF, with zero writes (S10/S16)", async () => {
  const unresolved = setup({
    answers: {
      documents: {
        kind: "response",
        status: 200,
        body: [{ id: "up-9", filename: "otro.md", source_hash: HASH_B }],
      },
    },
  });
  const unresolvedResult = await callWith(unresolved.tool, confirmParams());
  assert.equal(unresolvedResult.isError, true);
  const unresolvedPayload = JSON.parse(textOf(unresolvedResult));
  assert.equal(unresolvedPayload.status, 409);
  assert.equal(unresolvedPayload.code, "document_id_unresolved");
  assert.match(unresolvedPayload.detail, /informe\.md/);
  assert.equal(unresolved.upstream.requests.some((r) => r.method === "PUT"), false, "zero writes");

  const ambiguous = setup({
    answers: {
      documents: {
        kind: "response",
        status: 200,
        body: [
          { id: "up-1", filename: "informe.md", source_hash: HASH_A },
          { id: "up-2", filename: "informe.md", source_hash: HASH_A },
        ],
      },
    },
  });
  const ambiguousPayload = JSON.parse(textOf(await callWith(ambiguous.tool, confirmParams())));
  assert.equal(ambiguousPayload.status, 409);
  assert.equal(ambiguousPayload.code, "document_id_ambiguous");
  assert.equal(ambiguous.upstream.requests.some((r) => r.method === "PUT"), false, "zero writes");

  const unreadable = setup({
    answers: { documents: { kind: "response", status: 200, body: {} } },
  });
  const unreadablePayload = JSON.parse(textOf(await callWith(unreadable.tool, confirmParams())));
  assert.equal(unreadablePayload.status, 502);
  assert.equal(unreadablePayload.code, "document_listing_unreadable");
  assert.equal(unreadable.upstream.requests.some((r) => r.method === "PUT"), false, "zero writes");

  const listingRefused = setup({
    answers: {
      documents: { kind: "response", status: 404, body: { code: "stack_not_found", detail: "no such stack" } },
    },
  });
  const listingPayload = JSON.parse(textOf(await callWith(listingRefused.tool, confirmParams())));
  assert.deepEqual(listingPayload, { status: 404, code: "stack_not_found", detail: "no such stack" });
  assert.equal(listingRefused.upstream.requests.some((r) => r.method === "PUT"), false);

  const listing5xx = setup({
    answers: { sources: { kind: "response", status: 500, body: { error: "boom" } } },
  });
  const listing5xxPayload = JSON.parse(textOf(await callWith(listing5xx.tool, confirmParams())));
  assert.equal(listing5xxPayload.status, 502);
  assert.equal(listing5xxPayload.code, "ingest_service_error");

  const listingDown = setup({
    answers: { sources: { kind: "throw", error: new TypeError("fetch failed") } },
  });
  const listingDownPayload = JSON.parse(textOf(await callWith(listingDown.tool, confirmParams())));
  assert.equal(listingDownPayload.status, 502);
  assert.equal(listingDownPayload.code, "ingest_service_network");

  const noClient = setup({ withoutIngest: true });
  const noClientPayload = JSON.parse(textOf(await callWith(noClient.tool, confirmParams())));
  assert.equal(noClientPayload.status, 503);
  assert.equal(noClientPayload.code, "ingest_not_configured");
  assert.equal(noClient.upstream.requests.length, 0);
});

test("upstream errors keep code, detail and existingDocumentId, 5xx maps to 502, and the local ceiling refuses with payload_too_large first (S12/S13/S16)", async () => {
  const conflict = setup({
    answers: {
      replace: {
        kind: "response",
        status: 409,
        body: { code: "hash_conflict", detail: "the source changed", existingDocumentId: "other-upstream-id" },
      },
    },
  });
  const conflictResult = await callWith(conflict.tool, confirmParams());
  assert.equal(conflictResult.isError, true);
  assert.deepEqual(JSON.parse(textOf(conflictResult)), {
    status: 409,
    code: "hash_conflict",
    detail: "the source changed",
    existingDocumentId: "other-upstream-id",
  });
  assert.match(textOf(conflictResult), /existingDocumentId/);
  assert.equal(conflict.upstream.requests.filter((r) => r.method === "PUT").length, 1);

  const mismatch = setup({
    answers: {
      replace: {
        kind: "response",
        status: 409,
        body: { code: "extension_mismatch", detail: "document.md expects markdown" },
      },
    },
  });
  const mismatchShown = JSON.parse(
    textOf(await callWith(mismatch.tool, previewParams({ filename: "informe.txt" }))),
  ) as PreviewPayload;
  assert.equal(mismatchShown.preview.filename, "informe.txt", "the extension is never forced or rewritten");
  const mismatchResult = await callWith(mismatch.tool, confirmParams({ filename: "informe.txt" }));
  assert.equal(mismatchResult.isError, true);
  const mismatchPayload = JSON.parse(textOf(mismatchResult));
  assert.equal(mismatchPayload.status, 409);
  assert.equal(mismatchPayload.code, "extension_mismatch");
  const mismatchPut = mismatch.upstream.requests.find((r) => r.method === "PUT")!;
  assert.match(mismatchPut.bodyText ?? "", /filename="informe\.txt"/);

  const unavailable = setup({
    answers: {
      replace: { kind: "response", status: 503, body: { code: "compile_unavailable", detail: "busy" } },
    },
  });
  const unavailablePayload = JSON.parse(textOf(await callWith(unavailable.tool, confirmParams())));
  assert.deepEqual(unavailablePayload, { status: 503, code: "compile_unavailable", detail: "busy" });

  const serverError = setup({
    answers: {
      replace: { kind: "response", status: 500, body: { code: "boom", detail: "internal" } },
    },
  });
  const serverErrorResult = await callWith(serverError.tool, confirmParams());
  assert.equal(serverErrorResult.isError, true);
  assert.deepEqual(JSON.parse(textOf(serverErrorResult)), {
    status: 502,
    code: "ingest_service_error",
    detail: "the ingest service answered 500",
  });

  const unreachable = setup({
    answers: { replace: { kind: "throw", error: new TypeError("fetch failed") } },
  });
  const unreachableResult = await callWith(unreachable.tool, confirmParams());
  assert.equal(unreachableResult.isError, true);
  const unreachablePayload = JSON.parse(textOf(unreachableResult));
  assert.equal(unreachablePayload.status, 502);
  assert.equal(unreachablePayload.code, "ingest_service_network");

  const noClient = setup({ withoutIngest: true });
  const noClientResult = await callWith(noClient.tool, confirmParams({ documentId: "raw-upstream-id" }));
  assert.equal(noClientResult.isError, true);
  assert.equal(JSON.parse(textOf(noClientResult)).status, 503);
  assert.equal(JSON.parse(textOf(noClientResult)).code, "ingest_not_configured");
  assert.deepEqual(noClient.upstream.requests, []);

  const oversized = setup();
  const tooLarge = await callWith(
    oversized.tool,
    previewParams({ content: "a".repeat(MAX_UPLOAD_BYTES + 1) }),
  );
  assert.equal(tooLarge.isError, true);
  const tooLargePayload = JSON.parse(textOf(tooLarge));
  assert.equal(tooLargePayload.status, 413);
  assert.equal(tooLargePayload.code, "payload_too_large");
  assert.match(textOf(tooLarge), new RegExp(String(MAX_UPLOAD_BYTES)));
  assert.equal(oversized.upstream.requests.length, 0, "oversized content refuses before any upstream call");
  assert.deepEqual(oversized.docs.lookups.findOwned, [], "oversized content refuses before any lookup");

  const atCap = await callWith(
    oversized.tool,
    previewParams({ content: "a".repeat(MAX_UPLOAD_BYTES) }),
  );
  assert.notEqual(atCap.isError, true, textOf(atCap));
  assert.equal(JSON.parse(textOf(atCap)).preview.bytes, MAX_UPLOAD_BYTES, "the exact ceiling passes locally");
  assert.equal(oversized.upstream.requests.some((r) => r.method === "PUT"), false, "the preview writes nothing");
  assert.deepEqual(
    oversized.upstream.requests.map((r) => `${r.method} ${r.path}`),
    [`GET /stacks/${STACK}/sources`, `GET /stacks/${STACK}/documents`],
    "only the read-only listings needed by resolution followed the exact-cap preview",
  );

  const blank = setup();
  const blankResult = await callWith(blank.tool, previewParams({ content: "  \n\t " }));
  assert.equal(blankResult.isError, true);
  assert.match(textOf(blankResult), /content/i);
  assert.deepEqual(blank.upstream.requests, [], "blank content refuses before any upstream call");
});

test("identity and Stack come only from the request ALS; absent values refuse and the schema carries neither (S9/S13)", async () => {
  const { docs, upstream, tool } = setup();
  assert.deepEqual(
    Object.keys(tool.parameters?.properties ?? {}).sort(),
    ["confirm", "content", "documentId", "filename", "previewSha256"],
    "the declared schema is exactly the five fields",
  );
  assert.equal("stackId" in (tool.parameters?.properties ?? {}), false, "no stackId in the schema");
  assert.equal("userId" in (tool.parameters?.properties ?? {}), false, "no userId in the schema");

  const noUser = await callWith(tool, previewParams(), { stackId: STACK });
  assert.equal(noUser.isError, true);
  assert.match(textOf(noUser), /identity/i, "the refusal names the missing identity");

  const noStack = await callWith(tool, previewParams(), { userId: USER });
  assert.equal(noStack.isError, true);
  assert.match(textOf(noStack), /Stack/, "the refusal names the Stack");
  assert.match(textOf(noStack), /no Stack/i, "the refusal says no Stack is selected");

  const noContext = await callWith(tool, previewParams(), null);
  assert.equal(noContext.isError, true);
  assert.match(textOf(noContext), /identity/i);

  const confirmNoUser = await callWith(tool, confirmParams(), { stackId: STACK });
  assert.equal(confirmNoUser.isError, true);

  assert.deepEqual(upstream.requests, [], "no upstream call without identity and Stack");
  assert.deepEqual(docs.lookups.findOwned, []);
  assert.deepEqual(docs.lookups.listForUser, []);

  // Extra identity fields in the input are ignored: the ALS values scope the lookup and the PUT.
  const injected = setup();
  const injectedResult = await callWith(
    injected.tool,
    confirmParams({ stackId: "evil-stack", userId: "mallory" }),
  );
  assert.notEqual(injectedResult.isError, true, textOf(injectedResult));
  assert.equal(
    injected.docs.lookups.findOwned.every((lookup) => lookup.userId === USER),
    true,
    "userId is never read from the input",
  );
  const put = injected.upstream.requests.find((r) => r.method === "PUT");
  assert.ok(put, "confirm reached the upstream");
  assert.equal(put.path, `/stacks/${STACK}/documents/${UPSTREAM_ID}`, "stackId is never read from the input");
});

test("the description states the two-step flow, the wikiSource meanings, retiredEdges and the compile_wiki + compile_kg post-replacement flow (S2/S3/S17)", () => {
  const { tool } = setup();
  const description = tool.description ?? "";
  const required: Array<[RegExp, string]> = [
    [/does NOT auto-compile/i, "says the replacement does not auto-compile"],
    [/stale/i, "says the wiki prose stays stale"],
    [/compile_wiki/, "names compile_wiki"],
    [/two steps/i, "says the flow is two steps"],
    [/previewSha256/, "names previewSha256"],
    [/mandatory/i, "says preview then confirm with previewSha256 is mandatory"],
    [/wikiSource/, "names wikiSource"],
    [/updated/, "explains updated"],
    [/not_linked/, "explains not_linked"],
    [/unchanged/, "explains unchanged"],
    [/retiredEdges/, "names retiredEdges"],
    [/no longer supports/i, "says what retiredEdges are"],
    [/irreversible|append-only/i, "says retirement is irreversible"],
    [/compile_kg/, "names compile_kg"],
    [/knowledge graph/i, "says compile_kg compiles the knowledge graph"],
    [/documentId/, "names documentId"],
    [/dryRun/, "names dryRun"],
    [/dryRun applies ONLY with documentId/, "says dryRun applies only with documentId"],
    [/invalid_request/, "says dryRun without documentId is refused invalid_request"],
    [/defaults? to mode "changed"/, "says compile_wiki and compile_kg default to mode \"changed\""],
    [/incremental/, "says the default changed compilation is incremental"],
    [/mode:\s*"all"/, "names the mode:\"all\" form"],
    [/only when the user asks for a full recompilation/, "says mode \"all\" is only for a user-requested full recompilation"],
  ];
  for (const [pattern, message] of required) assert.match(description, pattern, message);
  assert.doesNotMatch(description, /HTTP endpoint/i, "the old compile_kg HTTP-only limit is superseded");
  assert.doesNotMatch(description, /not an MCP tool/i, "the old compile_kg not-an-MCP-tool limit is superseded");
});
