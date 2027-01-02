import { after, test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { agentToolNames, createAgentTools } from "../src/pi/agent-tools.ts";
import { MCP_WRITE_TOOLS } from "../src/pi/mcp-tools.ts";
import type { ReplaceDocumentDeps } from "../src/pi/replace-document-tool.ts";
import { withRequestContext } from "../src/pi/stack-context.ts";
import { TenantRuntime } from "../src/pi/tenant-runtime.ts";
import { MAX_UPLOAD_BYTES, capabilityPath } from "../src/api/document-routes.ts";
import { NOT_CONFIGURED_DETAIL } from "../src/api/document-id-resolution.ts";
import type { DocumentRecord, DocumentStore } from "../src/db/document-store.ts";
import { IngestClient } from "../src/ingest/client.ts";

// Independent verification probes for the local replace_document tool (S1, S3, S8-S17).
// Real createAgentTools wiring, real IngestClient over a recording fetchImpl, in-memory
// documents double recording lookups; no client method is mocked.

type ToolResult = { content: Array<{ type: string; text?: string }>; details?: unknown; isError?: boolean };
type ToolLike = {
  name: string;
  description?: string;
  parameters?: { properties?: Record<string, unknown> };
  execute: (id: string, params: Record<string, unknown>) => Promise<ToolResult>;
};
type Answer = { status: number; body: unknown } | { error: Error };
type Req = { method: string; path: string; headers: Record<string, string>; bytes?: Buffer };
type Seed = { id: string; userId?: string; filename: string; contentHash?: string | null; secret?: string };

const dirs: string[] = [];
function dir(prefix: string): string {
  const d = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(d);
  return d;
}
const workspaceDir = dir("probe-replace-doc-");
after(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); });

const USER = "alice";
const STACK = "stack-a";
const OWNED = "5f0c1a2b-3c4d-4e5f-8a9b-0c1d2e3f4a5b";
const OTHER = "6a1d2b3c-4d5e-4f60-9b0c-1d2e3f4a5b6c";
const UP = "up-42";
const SECRET = "sec-9";
const MD = "# Título\n\nAño — ñandú 🚀\n";
const SHA = createHash("sha256").update(Buffer.from(MD, "utf8")).digest("hex");
const HASH_A = "a".repeat(64);
const HASH_B = "b".repeat(64);
const text = (r: ToolResult) => r.content.map((b) => b.text ?? "").join("");

function fetchRecorder(answers: { sources?: Answer; documents?: Answer; replace?: Answer } = {}) {
  const requests: Req[] = [];
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = input instanceof Request ? input.url : String(input);
    const method = init?.method ?? "GET";
    const path = new URL(url).pathname;
    const headers: Record<string, string> = {};
    if (init?.headers && !Array.isArray(init.headers) && !(init.headers instanceof Headers)) {
      for (const [k, v] of Object.entries(init.headers)) headers[k.toLowerCase()] = String(v);
    }
    const bytes = typeof init?.body === "string" ? Buffer.from(init.body, "utf8")
      : init?.body instanceof Uint8Array ? Buffer.from(init.body) : undefined;
    requests.push({ method, path, headers, ...(bytes ? { bytes } : {}) });
    let answer: Answer | undefined;
    if (method === "GET" && path.endsWith("/sources")) answer = answers.sources ?? { status: 200, body: { sources: [] } };
    else if (method === "GET" && path.endsWith("/documents")) {
      answer = answers.documents ?? { status: 200, body: [{ id: UP, filename: "informe.md", source_hash: HASH_A }] };
    } else if (method === "PUT") answer = answers.replace ?? { status: 200, body: { ok: true } };
    if (!answer) throw new Error(`unexpected ${method} ${url}`);
    if ("error" in answer) throw answer.error;
    return new Response(JSON.stringify(answer.body), { status: answer.status, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  return { requests, fetchImpl };
}

function docsRecorder(seeds: Seed[]) {
  const records: DocumentRecord[] = seeds.map((s, i) => ({
    id: s.id, userId: s.userId ?? USER, filename: s.filename, contentType: "text/markdown", bytes: 1,
    secret: s.secret ?? SECRET, createdAt: new Date(0), contentHash: s.contentHash === undefined ? HASH_A : s.contentHash,
  }));
  const lookups = { findOwned: [] as Array<{ id: string; userId: string }>, listForUser: [] as string[] };
  const documents: Pick<DocumentStore, "findOwned" | "listForUser"> = {
    async findOwned(id, userId) {
      lookups.findOwned.push({ id, userId });
      return records.find((r) => r.id === id && r.userId === userId);
    },
    async listForUser(userId) {
      lookups.listForUser.push(userId);
      return records.filter((r) => r.userId === userId);
    },
  };
  return { lookups, documents };
}

function setup(opts: { seeds?: Seed[]; answers?: Parameters<typeof fetchRecorder>[0]; noIngest?: boolean } = {}) {
  const docs = docsRecorder(opts.seeds ?? [{ id: OWNED, filename: "informe.md", contentHash: HASH_A, secret: SECRET }]);
  const up = fetchRecorder(opts.answers ?? {});
  const ingest = opts.noIngest ? undefined : new IngestClient({ baseUrl: "http://ingest.test", timeoutMs: 2000, fetchImpl: up.fetchImpl });
  const deps: ReplaceDocumentDeps = { documents: docs.documents, ingest };
  const options = { workspaceDir, enableReplaceDocument: true, replaceDocument: deps };
  const tool = (createAgentTools(options) as unknown as ToolLike[]).find((t) => t.name === "replace_document")!;
  assert.ok(tool, "replace_document mounted");
  return { docs, up, deps, options, tool };
}

const call = (tool: ToolLike, params: Record<string, unknown>, ctx: { stackId?: string; userId?: string } = { stackId: STACK, userId: USER }) =>
  withRequestContext(ctx, () => tool.execute("call", params));

test("P1 gate: grant without deps and read-only with deps mount neither; createAgentTools and agentToolNames agree (S8)", async () => {
  const base = setup();
  const namesNoFlag = agentToolNames({ workspaceDir, replaceDocument: base.deps });
  assert.equal(namesNoFlag.includes("replace_document"), false);
  const toolsNoFlag = (createAgentTools({ workspaceDir, replaceDocument: base.deps }) as unknown as ToolLike[]).map((t) => t.name);
  assert.equal(toolsNoFlag.includes("replace_document"), false);
  const agentDir = dir("probe-agent-");
  mkdirSync(agentDir, { recursive: true });
  writeFileSync(join(agentDir, "models.json"), JSON.stringify({ providers: {} }), "utf8");
  writeFileSync(join(agentDir, "auth.json"), JSON.stringify({}), "utf8");
  const ws = join(dir("probe-ws-"), "w");
  mkdirSync(ws, { recursive: true });
  const shared = {
    tenant: { id: "t", mcpServers: [], exposedMcpTools: [], scopes: [] },
    agentDir, workspaceDir: ws, systemPrompt: "test",
    capabilities: { readTools: true, skills: false },
    ingestMarkdown: { documents: { create: async () => { throw new Error("no"); }, recordIngest: async () => { throw new Error("no"); } }, ingest: undefined, publicBaseUrl: "http://s.test" },
  };
  const grantNoDeps = await TenantRuntime.create({ ...shared, grantAllTools: true });
  const grantWithDeps = await TenantRuntime.create({ ...shared, grantAllTools: true, replaceDocument: base.deps });
  const readOnlyWithDeps = await TenantRuntime.create({ ...shared, grantAllTools: false, replaceDocument: base.deps });
  try {
    assert.equal(grantNoDeps.toolNames.includes("replace_document"), false, "flag alone without deps mounts nothing");
    assert.equal(grantNoDeps.builtinTools.some((t) => t.name === "replace_document"), false);
    assert.equal(grantWithDeps.toolNames.includes("replace_document"), true);
    assert.equal(grantWithDeps.builtinTools.some((t) => t.name === "replace_document"), true);
    assert.equal(readOnlyWithDeps.toolNames.includes("replace_document"), false, "read-only grant hides it even with deps");
    assert.equal(readOnlyWithDeps.builtinTools.some((t) => t.name === "replace_document"), false);
    assert.equal(readOnlyWithDeps.toolNames.includes("ingest_markdown"), false);
  } finally {
    await grantNoDeps.close(); await grantWithDeps.close(); await readOnlyWithDeps.close();
  }
});

test("P2 preview: capability-first maps the owned UUID via /sources, sends zero mutations, exact preview JSON (S10/S14)", async () => {
  const record = { id: OWNED, filename: "informe.md", secret: SECRET };
  const answers = {
    sources: { status: 200, body: { sources: [
      { documentId: "doc-link-x", storagePath: capabilityPath(record), sourceIdentity: "link-hash-9", state: "active" },
    ] } },
    documents: { status: 200, body: [
      { id: "linked-upstream-77", filename: "renamed.md", source_hash: "link-hash-9" },
    ] },
  };
  const { up, tool } = setup({ answers });
  const result = await call(tool, { documentId: OWNED, content: MD });
  assert.notEqual(result.isError, true, text(result));
  assert.deepEqual(JSON.parse(text(result)), {
    requires_confirmation: true,
    preview: {
      documentId: OWNED,
      upstreamDocumentId: "linked-upstream-77",
      filename: "informe.md",
      bytes: Buffer.byteLength(MD, "utf8"),
      sha256: SHA,
      content: MD,
    },
  });
  assert.equal(text(result), JSON.stringify(JSON.parse(text(result)), null, 2));
  assert.deepEqual(up.requests.map((r) => `${r.method} ${r.path}`), [
    `GET /stacks/${STACK}/sources`,
    `GET /stacks/${STACK}/documents`,
  ], "preview reads only the two listings and mutates nothing");
  assert.equal(up.requests.some((r) => r.method !== "GET"), false);
});

test("P3 confirm: filename change after preview keeps the digest, sends one multipart PUT with exact UTF-8 bytes, preserves extra fields (S12/S15)", async () => {
  const body = {
    documentId:UP, sourceHash: HASH_B, chunks: 4,
    retiredEdges: [{ from: "e1", to: "e2", type: "supports", polarity: "positive", modality: "asserted" }],
    wikiSourceUpdated: true, wikiSource: "updated",
    assessment: { ok: true, nested: { score: 1 } },
    futureField: { list: [1, 2, 3] },
  };
  const { up, tool } = setup({ answers: { replace: { status: 200, body } } });
  const preview = await call(tool, { documentId: OWNED, content: MD, filename: "informe.md" });
  assert.notEqual(preview.isError, true);
  const before = up.requests.length;
  const confirmed = await call(tool, {
    documentId: OWNED, content: MD, filename: "otro.md", confirm: true, previewSha256: SHA,
  });
  assert.notEqual(confirmed.isError, true, text(confirmed));
  assert.deepEqual(JSON.parse(text(confirmed)), body, "unknown extra fields preserved verbatim");
  const after = up.requests.slice(before);
  assert.equal(up.requests.length - before, 3, "confirm adds two read-only listings and one PUT");
  const puts = up.requests.filter((r) => r.method === "PUT");
  assert.equal(puts.length, 1, "exactly one PUT in total");
  const put = puts[0]!;
  assert.equal(put.method, "PUT");
  assert.equal(put.path, `/stacks/${STACK}/documents/${UP}`);
  const ct = put.headers["content-type"] ?? "";
  const boundary = /^multipart\/form-data; boundary=(.+)$/.exec(ct)?.[1];
  assert.ok(boundary, `boundary in ${ct}`);
  const raw = put.bytes!;
  const headEnd = raw.indexOf("\r\n\r\n");
  assert.ok(headEnd > 0);
  const head = raw.subarray(0, headEnd).toString("utf8");
  assert.equal((raw.toString("utf8").match(/name="file"/g) ?? []).length, 1, "exactly one file field");
  assert.match(head, /Content-Disposition: form-data; name="file"; filename="otro\.md"/);
  assert.match(head, /Content-Type: text\/markdown/);
  const tail = Buffer.from(`\r\n--${boundary}--\r\n`, "utf8");
  const payload = raw.subarray(headEnd + 4, raw.length - tail.length);
  assert.ok(payload.equals(Buffer.from(MD, "utf8")), "UTF-8 bytes byte for byte");
  assert.equal(raw.subarray(0, 2 + boundary.length + 2).toString("utf8"), `--${boundary}\r\n`);
});

test("P4 digest refusal runs before any lookup or listing, including the filename-only path (S15)", async () => {
  for (const [label, params] of [
    ["missing", { filename: "informe.md", content: MD, confirm: true }],
    ["wrong", { documentId: OWNED, content: MD, confirm: true, previewSha256: "f".repeat(64) }],
    ["blank", { documentId: OWNED, content: MD, confirm: true, previewSha256: "   " }],
  ] as Array<[string, Record<string, unknown>]>) {
    const { docs, up, tool } = setup();
    const result = await call(tool, params);
    assert.equal(result.isError, true, label);
    assert.ok(text(result).includes(SHA), label);
    assert.ok(text(result).includes(label === "wrong" ? "f".repeat(64) : "(missing)"), label);
    assert.deepEqual(up.requests, [], `${label}: zero upstream calls`);
    assert.deepEqual(docs.lookups.findOwned, [], `${label}: zero findOwned`);
    assert.deepEqual(docs.lookups.listForUser, [], `${label}: zero listForUser`);
  }
});

test("P5 ceiling on confirm refuses payload_too_large with zero lookups and requests (S12)", async () => {
  const { docs, up, tool } = setup();
  const big = "c".repeat(MAX_UPLOAD_BYTES + 1);
  const sha = createHash("sha256").update(Buffer.from(big, "utf8")).digest("hex");
  const result = await call(tool, { documentId: OWNED, content: big, confirm: true, previewSha256: sha });
  assert.equal(result.isError, true);
  assert.deepEqual(JSON.parse(text(result)), {
    status: 413,
    code: "payload_too_large",
    detail: `a document may be at most ${MAX_UPLOAD_BYTES} bytes`,
  });
  assert.deepEqual(up.requests, []);
  assert.deepEqual(docs.lookups.findOwned, []);
});

test("P6 upstream 400/503 verbatim, 502 mapped to ingest_service_error, timeout reason, listing 503 verbatim, no client 503 (S16)", async () => {
  const confirm = { documentId: OWNED, content: MD, confirm: true, previewSha256: SHA };
  const c400 = setup({ answers: { replace: { status: 400, body: { code: "invalid_file", detail: "bad", existingDocumentId: "ex-1" } } } });
  assert.deepEqual(JSON.parse(text(await call(c400.tool, confirm))), {
    status: 400, code: "invalid_file", detail: "bad", existingDocumentId: "ex-1",
  });

  const c503 = setup({ answers: { replace: { status: 503, body: { code: "compile_unavailable", detail: "busy" } } } });
  assert.deepEqual(JSON.parse(text(await call(c503.tool, confirm))), {
    status: 503, code: "compile_unavailable", detail: "busy",
  });

  const c502 = setup({ answers: { replace: { status: 502, body: { code: "upstream", detail: "x" } } } });
  assert.deepEqual(JSON.parse(text(await call(c502.tool, confirm))), {
    status: 502, code: "ingest_service_error", detail: "the ingest service answered 502",
  });

  const timeout = new Error("slow");
  timeout.name = "TimeoutError";
  const cTimeout = setup({ answers: { replace: { error: timeout } } });
  const timeoutPayload = JSON.parse(text(await call(cTimeout.tool, confirm)));
  assert.equal(timeoutPayload.status, 502);
  assert.equal(timeoutPayload.code, "ingest_service_timeout");
  assert.match(timeoutPayload.detail, /did not answer within 2000ms/);

  const cList = setup({ answers: { sources: { status: 503, body: { code: "stack_locked", detail: "later" } } } });
  const listPayload = JSON.parse(text(await call(cList.tool, preview0())));
  assert.deepEqual(listPayload, { status: 503, code: "stack_locked", detail: "later" });
  assert.equal(cList.up.requests.some((r) => r.method === "PUT"), false);

  const cNone = setup({ noIngest: true });
  const nonePayload = JSON.parse(text(await call(cNone.tool, confirm)));
  assert.deepEqual(nonePayload, { status: 503, code: "ingest_not_configured", detail: NOT_CONFIGURED_DETAIL });
  assert.deepEqual(cNone.up.requests, []);
});

function preview0() { return { documentId: OWNED, content: MD }; }

test("P7 owned filename default preserves extension, extension_mismatch passes through, and no target refuses (S10/S13)", async () => {
  const seeds = [{ id: OWNED, filename: "notas.txt", contentHash: HASH_A, secret: SECRET }];
  const shown = setup({
    seeds,
    answers: { documents: { status: 200, body: [{ id: "up-txt", filename: "notas.txt", source_hash: HASH_A }] } },
  });
  const preview = await call(shown.tool, { documentId: OWNED, content: MD });
  assert.notEqual(preview.isError, true, text(preview));
  assert.equal(JSON.parse(text(preview)).preview.filename, "notas.txt");

  const mismatch = setup({
    seeds,
    answers: {
      documents: { status: 200, body: [{ id: "up-txt", filename: "notas.txt", source_hash: HASH_A }] },
      replace: { status: 409, body: { code: "extension_mismatch", detail: "document.md expects markdown" } },
    },
  });
  const refused = await call(mismatch.tool, { documentId: OWNED, content: MD, confirm: true, previewSha256: SHA });
  assert.equal(refused.isError, true);
  assert.deepEqual(JSON.parse(text(refused)), {
    status: 409, code: "extension_mismatch", detail: "document.md expects markdown",
  });
  const put = mismatch.up.requests.find((r) => r.method === "PUT")!;
  assert.match(put.bytes!.toString("utf8"), /filename="notas\.txt"/);

  const neither = setup();
  const neitherResult = await call(neither.tool, { content: MD });
  assert.equal(neitherResult.isError, true);
  assert.match(text(neitherResult), /documentId/);
  assert.match(text(neitherResult), /filename/);
  assert.deepEqual(neither.docs.lookups.findOwned, []);
  assert.deepEqual(neither.up.requests, []);

  const ambiguous = setup({ seeds: [
    { id: OWNED, filename: "informe.md" },
    { id: OTHER, filename: "informe.md" },
  ] });
  const amb = await call(ambiguous.tool, { filename: "informe.md", content: MD });
  const ambPayload = JSON.parse(text(amb));
  assert.equal(ambPayload.status, 409);
  assert.equal(ambPayload.code, "document_id_ambiguous");
  assert.ok(text(amb).includes(OWNED) && text(amb).includes(OTHER), "names both candidate ids");
  assert.deepEqual(ambiguous.up.requests, []);
});

test("P8 identity: blank ALS values refuse, injected fields ignored, schema has exactly five fields (S9)", async () => {
  const { docs, up, tool } = setup();
  assert.deepEqual(Object.keys(tool.parameters?.properties ?? {}).sort(),
    ["confirm", "content", "documentId", "filename", "previewSha256"]);
  assert.equal("userId" in (tool.parameters?.properties ?? {}), false);
  assert.equal("stackId" in (tool.parameters?.properties ?? {}), false);

  const blankUser = await call(tool, { documentId: OWNED, content: MD }, { stackId: STACK, userId: "   " });
  assert.equal(blankUser.isError, true);
  assert.match(text(blankUser), /identity/i);
  const blankStack = await call(tool, { documentId: OWNED, content: MD }, { stackId: "  ", userId: USER });
  assert.equal(blankStack.isError, true);
  assert.match(text(blankStack), /no Stack/i);
  assert.equal(up.requests.length, 0);

  const injected = await call(tool, {
    documentId: OWNED, content: MD, confirm: true, previewSha256: SHA, userId: "mallory", stackId: "evil",
  });
  assert.notEqual(injected.isError, true, text(injected));
  assert.equal(docs.lookups.findOwned.every((l) => l.userId === USER), true, "ALS userId scopes the store lookup");
  const put = up.requests.find((r) => r.method === "PUT")!;
  assert.equal(put.path, `/stacks/${STACK}/documents/${UP}`, "ALS stackId scopes the PUT");
});

test("P9 description carries every S17 clause (S3/S17)", () => {
  const { tool } = setup();
  const d = tool.description ?? "";
  for (const phrase of [
    "does NOT auto-compile",
    "stays stale until you call compile_wiki",
    "flow is two steps",
    "previewSha256 is mandatory",
    '"updated" means the linked wiki page was regenerated',
    '"not_linked" means this document has no wiki page',
    '"unchanged" means the content hash was already current and nothing changed',
    "retiredEdges are the graph edges the new content no longer supports",
    "stop being served",
    "irreversible",
    "graph_events is append-only",
    "compile_wiki for the wiki AND compile_kg for the knowledge graph",
    "documentId to compile one document",
    "dryRun applies ONLY with documentId",
    "refused invalid_request",
    'default to mode "changed" (incremental)',
    'pass mode:"all" only when the user asks for a full recompilation',
  ]) assert.ok(d.includes(phrase), `description missing: ${phrase}`);
  assert.equal(d.includes("compile_kg is an HTTP endpoint and not an MCP tool"), false, "the superseded compile_kg limit must be gone");
  assert.equal(d.includes("engine contract is not extended"), false, "the superseded engine-contract limit must be gone");
});

test("P10 description pins the mode guidance as an append-only clause and keeps the write allowlist unchanged (S3)", () => {
  const { tool } = setup();
  const d = tool.description ?? "";
  const guidance =
    'Both compile_wiki and compile_kg default to mode "changed" (incremental); pass mode:"all" only when the user asks for a full recompilation.';
  assert.ok(
    d.endsWith("irreversible because graph_events is append-only. " + guidance),
    "the mode guidance follows the append-only retirement sentence verbatim and ends the description",
  );
  assert.equal(d.length, 1579, "description carries exactly the pre-existing clauses plus the 140-char guidance sentence");
  assert.deepEqual(
    [...MCP_WRITE_TOOLS],
    ["ingest_source", "compile_wiki", "compile_kg", "compile_job_create", "export_okf", "run_eval", "ingest_job_delete"],
    "compile_wiki and compile_kg stay allowlisted beside compile_job_create",
  );
  assert.equal((MCP_WRITE_TOOLS as readonly string[]).includes("replace_document"), false, "replace_document is not an MCP grant");
});
