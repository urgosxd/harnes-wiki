import { after, test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fauxAssistantMessage, fauxProvider, fauxToolCall } from "@earendil-works/pi-ai";
import { agentToolNames, createAgentTools } from "../src/pi/agent-tools.ts";
import { toolLabel } from "../src/pi/activity.ts";
import type { IngestMarkdownDeps } from "../src/pi/ingest-markdown-tool.ts";
import { withRequestContext } from "../src/pi/stack-context.ts";
import { loadConfig, parseGrantAllTools } from "../src/config.ts";
import { MemoryEntryStore, TOOLS_WITH_OBSERVABLE_RESULT, runTurn } from "../src/pi/session-factory.ts";
import { TenantRuntime } from "../src/pi/tenant-runtime.ts";
import { MAX_UPLOAD_BYTES } from "../src/api/document-routes.ts";
import { DocumentStore, type DocumentRecord } from "../src/db/document-store.ts";
import { IngestClient } from "../src/ingest/client.ts";

// The local `ingest_markdown` tool driven through real createAgentTools wiring, an in-memory
// store double and the real IngestClient over a recording fetchImpl (no module mocking).

type ToolResult = { content: Array<{ type: string; text?: string }>; details?: unknown; isError?: boolean };
type ToolLike = {
  name: string;
  description?: string;
  parameters?: { properties?: Record<string, unknown> };
  execute: (id: string, params: Record<string, unknown>) => Promise<ToolResult>;
};
type Context = { stackId?: string | undefined; userId?: string | undefined };
type PreviewPayload = {
  requires_confirmation: true;
  preview: { filename: string; bytes: number; sha256: string; content: string };
};
type CreateInput = Parameters<DocumentStore["create"]>[0];
type RecordIngestInput = Parameters<DocumentStore["recordIngest"]>[0];
type Documents = Pick<DocumentStore, "create" | "recordIngest">;
type UpstreamAnswer = { kind: "response"; status: number; body: unknown } | { kind: "throw"; error: Error };
type RecordedRequest = { url: string; method: string; headers: Record<string, string>; body: string | undefined };

const workspaceDir = mkdtempSync(join(tmpdir(), "ingest-markdown-tool-"));
const scratchDirs: string[] = [];
after(() => {
  rmSync(workspaceDir, { recursive: true, force: true });
  for (const dir of scratchDirs) rmSync(dir, { recursive: true, force: true });
});
const MARKDOWN = "# Informe\n\nAño 2026 — ñandú\n";
const SHA = createHash("sha256").update(Buffer.from(MARKDOWN, "utf8")).digest("hex");
const USER = "alice";
const STACK = "stack-a";
const BASE = "http://server.test";
const BASE_ENV = {
  PI_AGENT_DIR: "/pi/agent",
  PI_WORKSPACE_DIR: "/var/lib/chat/workspace",
  CHAT_PROVIDER: "synthetic",
  CHAT_MODEL: "syn:large:text",
} satisfies NodeJS.ProcessEnv;

const textOf = (result: ToolResult): string =>
  result.content.filter((b) => b.type === "text").map((b) => b.text ?? "").join("");

function recordingDocuments() {
  const creates: CreateInput[] = [];
  const ingests: RecordIngestInput[] = [];
  let seq = 0;
  const documents: Documents = {
    async create(input) {
      creates.push(input);
      seq += 1;
      return {
        id: `doc-${seq}`, userId: input.userId, filename: input.filename, contentType: input.contentType,
        bytes: input.content.length, secret: `secret-${seq}`, createdAt: new Date(0), contentHash: input.contentHash ?? null,
      };
    },
    async recordIngest(input) {
      ingests.push(input);
      return {
        documentId: input.documentId, stackId: input.stackId, userId: input.userId, jobId: input.jobId,
        lastStatus: input.status, requestedAt: new Date(0), updatedAt: new Date(0),
      };
    },
  };
  return { creates, ingests, documents };
}

function recordingFetch(answer: UpstreamAnswer) {
  const requests: RecordedRequest[] = [];
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = input instanceof Request ? input.url : String(input);
    const headers: Record<string, string> = {};
    const raw = init?.headers;
    if (raw && !Array.isArray(raw) && !(raw instanceof Headers)) {
      for (const [key, value] of Object.entries(raw)) headers[key.toLowerCase()] = String(value);
    }
    requests.push({ url, method: init?.method ?? "GET", headers, body: typeof init?.body === "string" ? init.body : undefined });
    if (answer.kind === "throw") throw answer.error;
    return new Response(JSON.stringify(answer.body), { status: answer.status, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  return { requests, fetchImpl };
}

function setup(
  options: { publicBaseUrl?: string | undefined; withoutIngest?: boolean; answer?: UpstreamAnswer; documents?: Documents } = {},
) {
  const docs = recordingDocuments();
  const upstream = recordingFetch(options.answer ?? { kind: "response", status: 202, body: { jobId: "job_1" } });
  const ingest = options.withoutIngest === true
    ? undefined
    : new IngestClient({ baseUrl: "http://ingest.test", timeoutMs: 2000, fetchImpl: upstream.fetchImpl });
  const deps: IngestMarkdownDeps = {
    documents: options.documents ?? docs.documents,
    ingest,
    publicBaseUrl: "publicBaseUrl" in options ? options.publicBaseUrl : BASE,
  };
  const agentOptions = { workspaceDir, enableIngestMarkdown: true, ingestMarkdown: deps };
  const mounted = createAgentTools(agentOptions) as unknown as ToolLike[];
  const tool = mounted.find((candidate) => candidate.name === "ingest_markdown");
  assert.ok(tool, "ingest_markdown must be mounted when the gate is on and deps are supplied");
  return { docs, upstream, tool, agentOptions };
}

async function callWith(
  tool: ToolLike,
  params: Record<string, unknown>,
  context: Context | null = { stackId: STACK, userId: USER },
): Promise<ToolResult> {
  if (context === null) return tool.execute("call", params);
  return withRequestContext(context, () => tool.execute("call", params));
}

async function preview(tool: ToolLike, params: Record<string, unknown>): Promise<PreviewPayload> {
  const result = await callWith(tool, params);
  assert.notEqual(result.isError, true, `preview must succeed: ${textOf(result)}`);
  return JSON.parse(textOf(result)) as PreviewPayload;
}

const previewParams = (extra: Record<string, unknown> = {}): Record<string, unknown> => ({
  stackId: STACK, markdown: MARKDOWN, filename: "informe.md", ...extra,
});
const confirmParams = (extra: Record<string, unknown> = {}): Record<string, unknown> =>
  previewParams({ confirm: true, previewSha256: SHA, ...extra });

test("identity comes from the request ALS; its absence refuses with zero writes and zero upstream calls (S1)", async () => {
  const { docs, tool } = setup();
  const confirmed = await callWith(tool, confirmParams());
  assert.notEqual(confirmed.isError, true, textOf(confirmed));
  assert.equal(docs.creates.length, 1);
  assert.equal(docs.creates[0]?.userId, USER, "create receives the ALS userId");
  for (const context of [{ stackId: STACK }, null] as const) {
    const fresh = setup();
    for (const params of [previewParams(), confirmParams()]) {
      const result = await callWith(fresh.tool, params, context);
      assert.equal(result.isError, true, "a call without a userId must be refused");
      assert.match(textOf(result), /identity/i, "the refusal names the missing request identity");
    }
    assert.deepEqual([fresh.docs.creates.length, fresh.docs.ingests.length, fresh.upstream.requests.length], [0, 0, 0]);
  }
});

test("the gate keeps ingest_markdown off by default and exposes it when on (S2/S10)", () => {
  const names = (createAgentTools({ workspaceDir }) as unknown as ToolLike[]).map((t) => t.name);
  assert.deepEqual(names, ["read", "grep", "find", "ls"]);
  assert.equal(agentToolNames({ workspaceDir }).includes("ingest_markdown"), false);
  const flagOnly = (createAgentTools({ workspaceDir, enableIngestMarkdown: true }) as unknown as ToolLike[]).map((t) => t.name);
  assert.equal(flagOnly.includes("ingest_markdown"), false, "the flag alone mounts nothing without deps");
  assert.equal(setup().tool.name, "ingest_markdown");

  assert.equal(agentToolNames(setup().agentOptions).includes("ingest_markdown"), true);

  for (const raw of ["1", "true", "yes", "on", "TRUE", " on "]) assert.equal(parseGrantAllTools(raw), true, JSON.stringify(raw));
  for (const raw of ["", "false", "no", "off", "0", undefined]) assert.equal(parseGrantAllTools(raw), false, JSON.stringify(raw));
  assert.equal(loadConfig({ ...BASE_ENV, MCP_GRANT_ALL_TOOLS: "true" }).grantAllTools, true);
  assert.equal(loadConfig({ ...BASE_ENV }).grantAllTools, false, "the gate defaults off");
});

test("ingest_markdown is an observable tool result so the preview reaches the browser (S3/S16)", () => {
  assert.equal(TOOLS_WITH_OBSERVABLE_RESULT.has("ingest_markdown"), true);
  assert.equal(TOOLS_WITH_OBSERVABLE_RESULT.has("list_stacks"), true, "list_stacks stays observable");
});

test("replace_document is observable and has a human label instead of the generic fallback (S2/S18)", () => {
  assert.equal(TOOLS_WITH_OBSERVABLE_RESULT.has("replace_document"), true);
  assert.equal(TOOLS_WITH_OBSERVABLE_RESULT.has("ingest_markdown"), true, "ingest_markdown stays observable");
  assert.equal(TOOLS_WITH_OBSERVABLE_RESULT.has("list_stacks"), true, "list_stacks stays observable");
  assert.equal(toolLabel("replace_document"), "Replacing a document");
  assert.notEqual(toolLabel("replace_document"), "Using a tool");
});

test("a replace_document text result reaches the observable-result hook whole, as the tool_result frame carries it (S2/S18)", async () => {
  const REPLACE_OWNED_ID = "5f0c1a2b-3c4d-4e5f-8a9b-0c1d2e3f4a5b";
  const REPLACE_UPSTREAM_ID = "up-42";
  const PREVIOUS_HASH = "a".repeat(64);
  const REPLACED_BODY = {
    documentId: REPLACE_UPSTREAM_ID,
    sourceHash: "b".repeat(64),
    chunks: 3,
    retiredEdges: [
      { from: "ent-a", to: "ent-b", type: "supports", polarity: "positive", modality: "asserted" },
      { from: "ent-c", to: "ent-d", type: "contradicts", polarity: "negative", modality: "hedged" },
    ],
    wikiSourceUpdated: true,
    wikiSource: "updated",
    assessment: { status: "succeeded", findingsCreated: 2 },
  };

  const agentDir = mkdtempSync(join(tmpdir(), "replace-observable-agent-"));
  const runtimeWs = mkdtempSync(join(tmpdir(), "replace-observable-ws-"));
  scratchDirs.push(agentDir, runtimeWs);
  mkdirSync(agentDir, { recursive: true });
  writeFileSync(join(agentDir, "models.json"), JSON.stringify({ providers: {} }), "utf8");
  writeFileSync(join(agentDir, "auth.json"), JSON.stringify({}), "utf8");

  const requests: Array<{ method: string; path: string }> = [];
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = input instanceof Request ? input.url : String(input);
    const method = init?.method ?? "GET";
    const path = new URL(url).pathname;
    requests.push({ method, path });
    const answer = (status: number, body: unknown) =>
      new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
    if (method === "GET" && path.endsWith("/sources")) return answer(200, { sources: [] });
    if (method === "GET" && path.endsWith("/documents")) {
      return answer(200, [{ id: REPLACE_UPSTREAM_ID, filename: "informe.md", source_hash: PREVIOUS_HASH }]);
    }
    if (method === "PUT") return answer(200, REPLACED_BODY);
    throw new Error(`unexpected upstream request: ${method} ${url}`);
  }) as typeof fetch;

  const owned: DocumentRecord = {
    id: REPLACE_OWNED_ID,
    userId: USER,
    filename: "informe.md",
    contentType: "text/markdown",
    bytes: 1,
    secret: "secret-1",
    createdAt: new Date(0),
    contentHash: PREVIOUS_HASH,
  };
  const runtime = await TenantRuntime.create({
    tenant: { id: "replace-observable", mcpServers: [], exposedMcpTools: [], scopes: [] },
    agentDir,
    workspaceDir: runtimeWs,
    systemPrompt: "You are a test assistant.",
    capabilities: { readTools: true, skills: false },
    grantAllTools: true,
    replaceDocument: {
      documents: {
        findOwned: async (documentId, userId) =>
          documentId === owned.id && userId === USER ? owned : undefined,
        listForUser: async (userId) => (userId === USER ? [owned] : []),
      },
      ingest: new IngestClient({ baseUrl: "http://ingest.test", timeoutMs: 2000, fetchImpl }),
    },
  });

  const providerId = "replace-observable-faux";
  const faux = fauxProvider({
    provider: providerId,
    models: [{ id: "replace-observable-1", contextWindow: 100_000, maxTokens: 4096 }],
  });
  runtime.modelRuntime.registerNativeProvider(faux.provider);
  const model = runtime.modelRuntime.getModel(providerId, "replace-observable-1");
  assert.ok(model, `the faux model ${providerId}/replace-observable-1 must be registered`);
  faux.setResponses([
    fauxAssistantMessage(
      fauxToolCall("replace_document", {
        documentId: REPLACE_OWNED_ID,
        content: MARKDOWN,
        confirm: true,
        previewSha256: SHA,
      }),
      { stopReason: "toolUse" },
    ),
    fauxAssistantMessage("done"),
  ]);

  const observed: Array<{ tool: string; text: string; isError: boolean }> = [];
  try {
    const result = await withRequestContext({ stackId: STACK, userId: USER }, () =>
      runTurn({
        runtime,
        store: new MemoryEntryStore(),
        conversationId: "conv-replace-observable",
        message: "replace the document source",
        workspaceDir: runtimeWs,
        agentDir,
        model,
        thinkingLevel: "off",
        hooks: {
          onToolResult: (tool, text, isError) => observed.push({ tool, text, isError }),
        },
      }),
    );

    assert.equal(result.outcome, "ok", `the turn failed: ${result.errorMessage}`);
    assert.equal(observed.length, 1, "the tool result must reach onToolResult exactly once");
    assert.equal(observed[0]!.tool, "replace_document");
    assert.equal(observed[0]!.isError, false);
    assert.deepEqual(
      JSON.parse(observed[0]!.text),
      REPLACED_BODY,
      "the whole JSON result travels, including retiredEdges and wikiSource",
    );
    assert.equal(
      requests.filter(
        (r) => r.method === "PUT" && r.path === `/stacks/${STACK}/documents/${REPLACE_UPSTREAM_ID}`,
      ).length,
      1,
      "the observable result is the real replacement's answer",
    );
  } finally {
    await runtime.close();
  }
});

test("preview returns the exact markdown and its hash with zero writes and zero upstream calls (S5/S14)", async () => {
  const { docs, upstream, tool } = setup();
  const result = await callWith(tool, previewParams({ title: "not stored anywhere" }));
  assert.notEqual(result.isError, true, textOf(result));
  const parsed = JSON.parse(textOf(result)) as PreviewPayload;
  assert.deepEqual(parsed, {
    requires_confirmation: true,
    preview: { filename: "informe.md", bytes: Buffer.byteLength(MARKDOWN, "utf8"), sha256: SHA, content: MARKDOWN },
  });
  assert.deepEqual(result.details, parsed, "details carries the same preview object");
  assert.notEqual(parsed.preview.bytes, MARKDOWN.length, "bytes is UTF-8 length, not characters");
  assert.equal(parsed.preview.sha256, parsed.preview.sha256.toLowerCase());
  assert.deepEqual([docs.creates.length, docs.ingests.length, upstream.requests.length], [0, 0, 0]);
});

test("confirm stores the document and starts the ingest with the capability URL (S6/S14)", async () => {
  const { docs, upstream, tool } = setup();
  const shown = await preview(tool, previewParams({ title: "not stored" }));
  const result = await callWith(tool, previewParams({ confirm: true, previewSha256: shown.preview.sha256 }));
  assert.notEqual(result.isError, true, textOf(result));
  assert.deepEqual(JSON.parse(textOf(result)), {
    documentId: "doc-1", filename: "informe.md", sha256: SHA,
    ingest: { jobId: "job_1", status: "requested", compile: true, stackId: STACK },
  });
  assert.equal(docs.creates.length, 1);
  assert.deepEqual(docs.creates[0], {
    userId: USER, filename: "informe.md", contentType: "text/markdown",
    content: Buffer.from(MARKDOWN, "utf8"), contentHash: SHA,
  });
  assert.deepEqual(docs.ingests, [
    { documentId: "doc-1", stackId: STACK, userId: USER, jobId: "job_1", status: "requested" },
  ]);
  assert.equal(upstream.requests.length, 1);
  const request = upstream.requests[0]!;
  const sourceUrl = `${BASE}/documents/doc-1/secret-1/informe.md`;
  assert.equal(request.method, "POST");
  assert.equal(request.url, `http://ingest.test/api/ingest?stackId=${STACK}`);
  assert.equal(request.headers["content-type"], "application/json");
  assert.deepEqual(JSON.parse(request.body ?? "{}"), { source: sourceUrl, async: true, compile: true });
  assert.ok(sourceUrl.startsWith(BASE) && sourceUrl.includes("/documents/doc-1/secret-1/informe.md"));

  const trimmed = setup();
  const accepted = await callWith(trimmed.tool, confirmParams({ previewSha256: `  ${SHA.toUpperCase()}  ` }));
  assert.notEqual(accepted.isError, true, "previewSha256 is compared trimmed and case-insensitively");
});

test("confirm refuses a different, blank or absent previewSha256 with zero writes and zero upstream calls (S6)", async () => {
  const { docs, upstream, tool } = setup();
  for (const extra of [{ previewSha256: "0".repeat(64) }, { previewSha256: "   " }, {}]) {
    const result = await callWith(tool, previewParams({ confirm: true, ...extra }));
    assert.equal(result.isError, true, `confirm must refuse ${JSON.stringify(extra)}`);
    assert.match(textOf(result), /previewSha256/);
  }
  assert.deepEqual([docs.creates.length, docs.ingests.length, upstream.requests.length], [0, 0, 0]);
});

test("blank markdown, markdown over 25 MB and blank stackId are refused with zero writes and zero upstream calls (S5/S11)", async () => {
  const { docs, upstream, tool } = setup();
  const cases: Array<[Record<string, unknown>, RegExp]> = [
    [{ stackId: STACK, markdown: "   \n" }, /markdown/i],
    [{ stackId: STACK, markdown: "a".repeat(MAX_UPLOAD_BYTES + 1) }, new RegExp(String(MAX_UPLOAD_BYTES))],
    [{ stackId: "   ", markdown: MARKDOWN }, /stackId/],
  ];
  for (const [params, pattern] of cases) {
    const result = await callWith(tool, params);
    assert.equal(result.isError, true);
    assert.match(textOf(result), pattern);
  }
  assert.deepEqual([docs.creates.length, docs.ingests.length, upstream.requests.length], [0, 0, 0]);
});

test("filename is sanitized and forced to end in .md (S12)", async () => {
  const { docs, upstream, tool } = setup();
  const cases: Array<[string | undefined, string]> = [
    ["informe", "informe.md"], ["informe.md", "informe.md"], ["informe.txt", "informe.txt.md"],
    ["informe.MD", "informe.MD"], [undefined, "document.md"], ["../a b.md", "a_b.md"],
  ];
  for (const [filename, expected] of cases) {
    const params = filename === undefined ? { stackId: STACK, markdown: MARKDOWN } : previewParams({ filename });
    assert.equal((await preview(tool, params)).preview.filename, expected);
  }
  const refused = await callWith(tool, previewParams({ filename: "../" }));
  assert.equal(refused.isError, true, "a filename that sanitizes to nothing must be refused");
  assert.deepEqual([docs.creates.length, docs.ingests.length, upstream.requests.length], [0, 0, 0]);
});

test("missing PUBLIC_BASE_URL, missing ingest client, upstream failures and a recordIngest failure report honestly (S13/S14)", async () => {
  const noBase = setup({ publicBaseUrl: undefined });
  for (const params of [previewParams(), confirmParams()]) {
    const result = await callWith(noBase.tool, params);
    assert.equal(result.isError, true);
    assert.match(textOf(result), /PUBLIC_BASE_URL/);
  }
  assert.deepEqual([noBase.docs.creates.length, noBase.upstream.requests.length], [0, 0]);

  const noIngest = setup({ withoutIngest: true });
  for (const params of [previewParams(), confirmParams()]) {
    const result = await callWith(noIngest.tool, params);
    assert.equal(result.isError, true);
    assert.match(textOf(result), /INGEST_API_BASE_URL/);
  }
  assert.deepEqual([noIngest.docs.creates.length, noIngest.docs.ingests.length], [0, 0], "no orphan row is inserted");

  const failing = setup({ answer: { kind: "response", status: 500, body: { error: "boom" } } });
  const failed = await callWith(failing.tool, confirmParams());
  assert.equal(failed.isError, true);
  for (const pattern of [/Subidos/, /doc-1/, /500/, /boom/]) assert.match(textOf(failed), pattern);
  assert.deepEqual([failing.docs.creates.length, failing.docs.ingests.length], [1, 0], "stored, no ingest mark");

  const unreachable = setup({ answer: { kind: "throw", error: new TypeError("fetch failed") } });
  const down = await callWith(unreachable.tool, confirmParams());
  assert.equal(down.isError, true);
  for (const pattern of [/Subidos/, /doc-1/, /could not be reached/i]) assert.match(textOf(down), pattern);
  assert.deepEqual([unreachable.docs.creates.length, unreachable.docs.ingests.length], [1, 0]);

  const broken = recordingDocuments();
  const recordFail = setup({
    documents: {
      create: broken.documents.create,
      async recordIngest() {
        throw new Error("database down");
      },
    },
  });
  const lostMark = await callWith(recordFail.tool, confirmParams());
  assert.equal(lostMark.isError, true);
  for (const pattern of [/job_1/, /Subidos/, /database down/]) assert.match(textOf(lostMark), pattern);
  assert.equal(recordFail.upstream.requests.length, 1);
});

test("a filename at the 200-char sanitize limit still ends in .md after storage (S12)", async () => {
  const queries: any[][] = [];
  const real = new DocumentStore({ async query(_s: string, a: any[]) { queries.push(a); return [{ id: a[0], user_id: a[1], filename: a[2], content_type: a[3], bytes: a[4], secret: a[5], created_at: new Date(0), content_hash: a[7] }]; } } as any);
  const docs = recordingDocuments(); docs.documents.create = (i) => real.create(i);
  const { tool } = setup({ documents: docs.documents });
  const r = await callWith(tool, confirmParams({ filename: "a".repeat(200) }));
  assert.notEqual(r.isError, true, textOf(r));
  assert.match(queries[0]![2], /\.md$/i, "the stored filename keeps the forced extension");
  const shown = await preview(tool, previewParams({ filename: "a".repeat(200) }));
  assert.equal(shown.preview.filename, queries[0]![2], "preview reports the stored filename");
  assert.equal(JSON.parse(textOf(r)).filename, queries[0]![2], "confirm reports the stored filename");
  assert.ok(shown.preview.filename.length <= 200, "the reported filename fits the store limit");
  const longMd = `${"a".repeat(197)}.MD`;
  assert.equal((await preview(tool, previewParams({ filename: longMd }))).preview.filename, longMd);
});

test("refusals are shaped for the model and the declared schema excludes identity (S4/S7/S9/S15)", async () => {
  const { docs, upstream, tool } = setup();
  assert.deepEqual(Object.keys(tool.parameters?.properties ?? {}).sort(), ["confirm", "filename", "markdown", "previewSha256", "stackId", "title"]);
  assert.match(tool.description ?? "", /WITHOUT confirm/i);
  assert.match(tool.description ?? "", /previewSha256/);
  assert.match(tool.description ?? "", /approv/i);
  const result = await callWith(tool, previewParams({ stackId: "   " }));
  assert.equal(result.isError, true);
  assert.deepEqual(result.details, {});
  assert.equal(result.content.length, 1);
  assert.equal(result.content[0]?.type, "text");
  assert.match(result.content[0]?.text ?? "", /stackId/);
  assert.deepEqual([docs.creates.length, docs.ingests.length, upstream.requests.length], [0, 0, 0]);
});

test("flag off with deps supplied still mounts nothing; non-UUID stackId and the exact 25 MB cap pass locally (S5/S10/S11)", async () => {
  const { agentOptions, docs, upstream, tool } = setup();
  const off = { ...agentOptions, enableIngestMarkdown: false };
  assert.equal((createAgentTools(off) as unknown as ToolLike[]).some((t) => t.name === "ingest_markdown"), false);
  assert.equal(agentToolNames(off).includes("ingest_markdown"), false);
  const atCap = "a".repeat(MAX_UPLOAD_BYTES);
  const result = await callWith(tool, { stackId: "not-a-uuid !!/../", markdown: atCap, filename: "informe.md" });
  assert.notEqual(result.isError, true, textOf(result));
  const parsed = JSON.parse(textOf(result)) as PreviewPayload;
  assert.equal(parsed.preview.bytes, MAX_UPLOAD_BYTES);
  assert.equal(parsed.preview.content.length, MAX_UPLOAD_BYTES);
  assert.deepEqual([docs.creates.length, docs.ingests.length, upstream.requests.length], [0, 0, 0]);
});
