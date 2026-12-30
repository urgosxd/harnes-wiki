import { after, test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { agentToolNames, createAgentTools } from "../src/pi/agent-tools.ts";
import type { ResolveContradictionDeps } from "../src/pi/resolve-contradiction-tool.ts";
import { toolLabel } from "../src/pi/activity.ts";
import { TOOLS_WITH_OBSERVABLE_RESULT } from "../src/pi/session-factory.ts";
import { TenantRuntime } from "../src/pi/tenant-runtime.ts";
import { withRequestContext } from "../src/pi/stack-context.ts";
import { NOT_CONFIGURED_DETAIL } from "../src/api/document-id-resolution.ts";
import { IngestClient } from "../src/ingest/client.ts";

// The local `resolve_contradiction` tool driven through real createAgentTools wiring and the
// real IngestClient over a recording fetchImpl (no client method is mocked, no module mocking).

type ToolResult = { content: Array<{ type: string; text?: string }>; details?: unknown; isError?: boolean };
type ToolLike = {
  name: string;
  description?: string;
  parameters?: { properties?: Record<string, unknown>; required?: string[] };
  execute: (id: string, params: Record<string, unknown>) => Promise<ToolResult>;
};
type Context = { stackId?: string | undefined; userId?: string | undefined };
type FetchAnswer = { kind: "response"; status: number; body: unknown } | { kind: "throw"; error: Error };
type RecordedRequest = {
  method: string;
  url: string;
  path: string;
  headers: Record<string, string>;
  bodyText: string | undefined;
};

const tempDirs: string[] = [];
function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}
const workspaceDir = tempDir("resolve-contradiction-tool-");
after(() => {
  for (const dir of tempDirs) rmSync(dir, { recursive: true, force: true });
});

const USER = "alice";
const STACK = "stack-a";
const FINDING_ID = "f1";

const FINDING = {
  stackId: STACK,
  findingId: FINDING_ID,
  rule: "contradiction",
  threat: "HIGH",
  tier: "HIGH",
  class: "relationship",
  subject: "ent-a",
  message: "ent-a and ent-b disagree",
  documentId: "doc-up-1",
  affectedRelationshipIds: ["rel-1", "rel-2"],
  refutedRelationshipIds: [],
  status: "reported",
  resolvedAt: null,
  providerExtraField: "not-in-summary",
};

const FINDING_SUMMARY = {
  findingId: FINDING_ID,
  status: "reported",
  rule: "contradiction",
  threat: "HIGH",
  class: "relationship",
  subject: "ent-a",
  message: "ent-a and ent-b disagree",
  documentId: "doc-up-1",
  affectedRelationshipIds: ["rel-1", "rel-2"],
  refutedRelationshipIds: [],
};

const REFUTED_RESOLVED_BODY = {
  outcome: "resolved",
  findingId: FINDING_ID,
  status: "refuted",
  reason: "resolved",
  resolvedAt: "2026-01-02T00:00:00.000Z",
  message: "Finding 'f1' recorded as refuted",
  refutedRelationshipIds: ["rel-1"],
  refutedSourceDocumentIds: ["doc-a", "doc-b"],
};

const DISPUTED_RESOLVED_BODY = {
  outcome: "resolved",
  findingId: FINDING_ID,
  status: "mark_disputed",
  reason: "resolved",
  resolvedAt: "2026-01-02T00:00:00.000Z",
  message: "Finding 'f1' recorded as mark_disputed",
  refutedRelationshipIds: [],
  refutedSourceDocumentIds: [],
};

const textOf = (result: ToolResult): string =>
  result.content.filter((b) => b.type === "text").map((b) => b.text ?? "").join("");

const digestOf = (action: Record<string, unknown>): string =>
  createHash("sha256").update(JSON.stringify(action), "utf8").digest("hex");

/**
 * The REAL `IngestClient` over a recording `fetchImpl`. Every request is recorded verbatim so
 * the tests prove that preview only reads the listing, confirm never re-reads it, and the
 * POST path and JSON body are exactly what the contract names.
 */
function recordingFetch(answers: { listing?: FetchAnswer; resolve?: FetchAnswer } = {}) {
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
    const record: RecordedRequest = {
      method,
      url,
      path: parsed.pathname,
      headers,
      bodyText: typeof init?.body === "string" ? init.body : undefined,
    };
    requests.push(record);

    let answer: FetchAnswer | undefined;
    if (method === "GET" && parsed.pathname === `/stacks/${STACK}/contradictions`) {
      answer = answers.listing ?? { kind: "response", status: 200, body: [FINDING] };
    } else if (method === "POST" && parsed.pathname === `/stacks/${STACK}/contradictions/${FINDING_ID}/resolve`) {
      answer = answers.resolve ?? { kind: "response", status: 200, body: DISPUTED_RESOLVED_BODY };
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

function setup(
  options: {
    answers?: Parameters<typeof recordingFetch>[0];
    withoutIngest?: boolean;
  } = {},
) {
  const upstream = recordingFetch(options.answers ?? {});
  const ingest = options.withoutIngest === true
    ? undefined
    : new IngestClient({ baseUrl: "http://ingest.test", timeoutMs: 2000, fetchImpl: upstream.fetchImpl });
  const deps: ResolveContradictionDeps = { ingest };
  const agentOptions = { workspaceDir, grantAllTools: true, resolveContradiction: deps };
  const mounted = createAgentTools(agentOptions) as unknown as ToolLike[];
  const tool = mounted.find((candidate) => candidate.name === "resolve_contradiction");
  assert.ok(tool, "resolve_contradiction must be mounted when the write grant is on and deps are supplied");
  return { upstream, ingest, deps, agentOptions, tool };
}

async function callWith(
  tool: ToolLike,
  params: Record<string, unknown>,
  context: Context | null = { stackId: STACK, userId: USER },
): Promise<ToolResult> {
  if (context === null) return tool.execute("call", params);
  return withRequestContext(context, () => tool.execute("call", params));
}

const KEEP_BOTH_SHA = digestOf({ stackId: STACK, findingId: FINDING_ID, status: "keep_both" });

test("the write gate mounts resolve_contradiction only with grantAllTools and deps, in createAgentTools, agentToolNames and TenantRuntime (S3/S11)", async () => {
  const defaults = (createAgentTools({ workspaceDir }) as unknown as ToolLike[]).map((t) => t.name);
  assert.deepEqual(defaults, ["read", "grep", "find", "ls"]);
  assert.equal(agentToolNames({ workspaceDir }).includes("resolve_contradiction"), false);

  const { deps, agentOptions, tool } = setup();
  assert.equal(tool.name, "resolve_contradiction");
  const grantOnly = (createAgentTools({ workspaceDir, grantAllTools: true }) as unknown as ToolLike[]).map(
    (t) => t.name,
  );
  assert.equal(grantOnly.includes("resolve_contradiction"), false, "the grant alone mounts nothing without deps");
  const depsOnly = (createAgentTools({ workspaceDir, resolveContradiction: deps }) as unknown as ToolLike[]).map(
    (t) => t.name,
  );
  assert.equal(depsOnly.includes("resolve_contradiction"), false, "deps alone mount nothing without the grant");
  assert.equal(agentToolNames({ workspaceDir, resolveContradiction: deps }).includes("resolve_contradiction"), false);
  assert.equal(agentToolNames(agentOptions).includes("resolve_contradiction"), true);

  const offOptions = { ...agentOptions, grantAllTools: false };
  assert.equal(
    (createAgentTools(offOptions) as unknown as ToolLike[]).some((t) => t.name === "resolve_contradiction"),
    false,
  );
  assert.equal(agentToolNames(offOptions).includes("resolve_contradiction"), false);

  // Runtime surface: grantAllTools gates it; a read-only grant or missing deps mounts nothing.
  const agentDir = tempDir("resolve-contradiction-agent-");
  mkdirSync(agentDir, { recursive: true });
  writeFileSync(join(agentDir, "models.json"), JSON.stringify({ providers: {} }), "utf8");
  writeFileSync(join(agentDir, "auth.json"), JSON.stringify({}), "utf8");
  const runtimeWs = tempDir("resolve-contradiction-ws-");

  const tenant = { id: "gate-tenant", mcpServers: [], exposedMcpTools: [], scopes: [] };
  const shared = {
    tenant,
    agentDir,
    workspaceDir: runtimeWs,
    systemPrompt: "test",
    capabilities: { readTools: true, skills: false },
    resolveContradiction: deps,
  };
  const granted = await TenantRuntime.create({ ...shared, grantAllTools: true });
  const readOnly = await TenantRuntime.create({ ...shared, grantAllTools: false });
  const defaulted = await TenantRuntime.create({ ...shared });
  const noDeps = await TenantRuntime.create({
    tenant,
    agentDir,
    workspaceDir: runtimeWs,
    systemPrompt: "test",
    capabilities: { readTools: true, skills: false },
    grantAllTools: true,
  });
  try {
    assert.equal(granted.toolNames.includes("resolve_contradiction"), true);
    assert.equal(granted.builtinTools.some((t) => t.name === "resolve_contradiction"), true);
    assert.equal(readOnly.toolNames.includes("resolve_contradiction"), false, "read-only grant hides it");
    assert.equal(readOnly.builtinTools.some((t) => t.name === "resolve_contradiction"), false);
    assert.equal(defaulted.toolNames.includes("resolve_contradiction"), false, "the gate defaults off");
    assert.equal(noDeps.toolNames.includes("resolve_contradiction"), false, "missing deps mount nothing");
  } finally {
    await Promise.all([granted.close(), readOnly.close(), defaulted.close(), noDeps.close()]);
  }

  assert.equal(TOOLS_WITH_OBSERVABLE_RESULT.has("resolve_contradiction"), true);
  assert.equal(toolLabel("resolve_contradiction"), "Resolving a contradiction");
  assert.notEqual(toolLabel("resolve_contradiction"), "Using a tool");
});

test("preview without confirm reads the listing only, writes nothing, and returns the exact preview JSON with digest (S3/S11)", async () => {
  for (const extra of [{}, { confirm: false }]) {
    const { upstream, tool } = setup();
    const result = await callWith(tool, { findingId: FINDING_ID, status: "mark_disputed", ...extra });
    assert.notEqual(result.isError, true, textOf(result));
    assert.equal(upstream.requests.some((r) => r.method === "POST"), false, "preview sends no POST");
    assert.deepEqual(
      upstream.requests.map((r) => `${r.method} ${r.path}`),
      [`GET /stacks/${STACK}/contradictions`],
      "preview reads the listing once",
    );
    const parsed = JSON.parse(textOf(result)) as {
      requires_confirmation: boolean;
      preview: Record<string, unknown> & { sha256: string };
    };
    assert.deepEqual(parsed, {
      requires_confirmation: true,
      preview: {
        findingId: FINDING_ID,
        status: "mark_disputed",
        finding: FINDING_SUMMARY,
        refutedRelationshipIds: [],
        effect:
          "Recording the mark_disputed verdict only writes the status and resolution time; no graph edges are retired.",
        sha256: digestOf({ stackId: STACK, findingId: FINDING_ID, status: "mark_disputed" }),
      },
    });
    assert.match(parsed.preview.sha256, /^[0-9a-f]{64}$/);
    assert.equal(textOf(result), JSON.stringify(parsed, null, 2), "2-space indented JSON");
    assert.deepEqual(result.details, parsed, "details carries the same preview object");
    assert.equal(result.content.length, 1, "one text block");
    assert.equal(result.content[0]?.type, "text");
  }
});

test("refuted preview with explicit refutedBy shows the deduped subset, warns edges retire and binds the exact action digest (S3/S11)", async () => {
  const { upstream, tool } = setup();
  const result = await callWith(tool, {
    findingId: FINDING_ID,
    status: "refuted",
    reason: "source corrected",
    actor: "alice",
    refutedBy: ["rel-2", "rel-2"],
  });
  assert.notEqual(result.isError, true, textOf(result));
  assert.deepEqual(
    upstream.requests.map((r) => `${r.method} ${r.path}`),
    [`GET /stacks/${STACK}/contradictions`],
  );
  const parsed = JSON.parse(textOf(result)) as {
    requires_confirmation: boolean;
    preview: {
      findingId: string;
      status: string;
      reason: string;
      actor: string;
      refutedBy: string[];
      finding: unknown;
      refutedRelationshipIds: string[];
      effect: string;
      sha256: string;
    };
  };
  assert.equal(parsed.requires_confirmation, true);
  assert.equal(parsed.preview.findingId, FINDING_ID);
  assert.equal(parsed.preview.status, "refuted");
  assert.equal(parsed.preview.reason, "source corrected");
  assert.equal(parsed.preview.actor, "alice");
  assert.deepEqual(parsed.preview.refutedBy, ["rel-2", "rel-2"], "the preview echoes the array as sent");
  assert.deepEqual(parsed.preview.refutedRelationshipIds, ["rel-2"], "effective ids are deduped");
  assert.deepEqual(parsed.preview.finding, FINDING_SUMMARY);
  assert.match(parsed.preview.effect, /WARNING/);
  assert.match(parsed.preview.effect, /refuted/i);
  assert.match(parsed.preview.effect, /retires/i);
  assert.match(parsed.preview.effect, /EdgeRetired/);
  assert.match(parsed.preview.effect, /HIGH block stays open/i);
  assert.equal(
    parsed.preview.sha256,
    digestOf({
      stackId: STACK,
      findingId: FINDING_ID,
      status: "refuted",
      reason: "source corrected",
      actor: "alice",
      refutedBy: ["rel-2", "rel-2"],
    }),
  );

  const subset = setup();
  const subsetParsed = JSON.parse(
    textOf(
      await callWith(subset.tool, {
        findingId: FINDING_ID,
        status: "refuted",
        reason: "r",
        actor: "a",
        refutedBy: ["rel-1"],
      }),
    ),
  ) as { preview: { refutedRelationshipIds: string[] } };
  assert.deepEqual(subsetParsed.preview.refutedRelationshipIds, ["rel-1"], "explicit subset is shown");
  assert.equal(subset.upstream.requests.some((r) => r.method === "POST"), false);
});

test("refuted with exactly one affected relationship and no refutedBy previews that id as the effective retirement (S11)", async () => {
  const single = { ...FINDING, affectedRelationshipIds: ["rel-9"], refutedRelationshipIds: [] };
  const { upstream, tool } = setup({
    answers: { listing: { kind: "response", status: 200, body: [single] } },
  });
  const result = await callWith(tool, {
    findingId: FINDING_ID,
    status: "refuted",
    reason: "stale",
    actor: "alice",
  });
  assert.notEqual(result.isError, true, textOf(result));
  const parsed = JSON.parse(textOf(result)) as {
    preview: { refutedRelationshipIds: string[]; sha256: string; effect: string; finding: unknown };
  };
  assert.deepEqual(parsed.preview.refutedRelationshipIds, ["rel-9"]);
  assert.equal("refutedBy" in parsed.preview, false, "no refutedBy key when absent");
  assert.deepEqual(parsed.preview.finding, {
    ...FINDING_SUMMARY,
    affectedRelationshipIds: ["rel-9"],
  });
  assert.match(parsed.preview.effect, /retires/i);
  assert.equal(
    parsed.preview.sha256,
    digestOf({
      stackId: STACK,
      findingId: FINDING_ID,
      status: "refuted",
      reason: "stale",
      actor: "alice",
    }),
  );
  assert.equal(upstream.requests.some((r) => r.method === "POST"), false);
});

test("refuted with two or more affected relationships and no refutedBy warns in the preview and surfaces the engine refusal on confirm (S11)", async () => {
  const engineRefusal = "refuted requires at least one refutedBy relationship: refuted_by_required";
  const { upstream, tool } = setup({
    answers: { resolve: { kind: "response", status: 422, body: { detail: engineRefusal } } },
  });
  const preview = await callWith(tool, {
    findingId: FINDING_ID,
    status: "refuted",
    reason: "stale",
    actor: "alice",
  });
  assert.notEqual(preview.isError, true, textOf(preview));
  const parsed = JSON.parse(textOf(preview)) as {
    preview: { refutedRelationshipIds: string[]; effect: string; sha256: string };
  };
  assert.deepEqual(parsed.preview.refutedRelationshipIds, []);
  assert.match(parsed.preview.effect, /refutedBy is required/i);
  assert.match(parsed.preview.effect, /two or more/i);
  assert.match(parsed.preview.effect, /engine will refuse/i);
  assert.match(parsed.preview.effect, /retires/i);

  const confirmed = await callWith(tool, {
    findingId: FINDING_ID,
    status: "refuted",
    reason: "stale",
    actor: "alice",
    confirm: true,
    previewSha256: parsed.preview.sha256,
  });
  assert.equal(confirmed.isError, true);
  assert.deepEqual(JSON.parse(textOf(confirmed)), { status: 422, detail: engineRefusal });
  const posts = upstream.requests.filter((r) => r.method === "POST");
  assert.equal(posts.length, 1);
  assert.equal(posts[0]?.bodyText, JSON.stringify({ status: "refuted", reason: "stale", actor: "alice" }));
});

test("confirm with the right previewSha256 sends the exact refuted POST body and returns the real 2xx shape with refutedSourceDocumentIds (S3/S11)", async () => {
  const { upstream, tool } = setup({
    answers: { resolve: { kind: "response", status: 200, body: REFUTED_RESOLVED_BODY } },
  });
  const preview = JSON.parse(
    textOf(
      await callWith(tool, {
        findingId: FINDING_ID,
        status: "refuted",
        reason: " source corrected ",
        actor: " alice ",
        refutedBy: ["rel-2", "rel-1"],
      }),
    ),
  ) as { preview: { reason: string; actor: string; sha256: string } };
  assert.equal(preview.preview.reason, " source corrected ", "reason travels raw, never trimmed");
  assert.equal(preview.preview.actor, " alice ", "actor travels raw, never trimmed");
  assert.equal(
    preview.preview.sha256,
    digestOf({
      stackId: STACK,
      findingId: FINDING_ID,
      status: "refuted",
      reason: " source corrected ",
      actor: " alice ",
      refutedBy: ["rel-2", "rel-1"],
    }),
  );

  const before = upstream.requests.length;
  const result = await callWith(tool, {
    findingId: FINDING_ID,
    status: "refuted",
    reason: " source corrected ",
    actor: " alice ",
    refutedBy: ["rel-2", "rel-1"],
    confirm: true,
    previewSha256: preview.preview.sha256,
  });
  assert.notEqual(result.isError, true, textOf(result));
  assert.deepEqual(JSON.parse(textOf(result)), REFUTED_RESOLVED_BODY);
  assert.equal(result.content.length, 1, "one JSON text block");
  assert.equal(result.content[0]?.type, "text");
  assert.deepEqual(result.details, REFUTED_RESOLVED_BODY, "details carries the upstream record");

  const posts = upstream.requests.slice(before);
  assert.equal(posts.length, 1, "confirm performs exactly one request and never re-reads the listing");
  assert.equal(posts[0]?.method, "POST");
  assert.equal(posts[0]?.path, `/stacks/${STACK}/contradictions/${FINDING_ID}/resolve`);
  assert.equal(posts[0]?.headers["content-type"], "application/json");
  assert.equal(
    posts[0]?.bodyText,
    JSON.stringify({
      status: "refuted",
      reason: " source corrected ",
      actor: " alice ",
      refutedBy: ["rel-2", "rel-1"],
    }),
    "the body carries the conditional keys exactly as previewed",
  );
});

test("confirm for the other six statuses forwards only status, ignores reason/actor/refutedBy, and returns real 2xx bodies including outcome:'refused' as-is (S3/S11)", async () => {
  const refusedBody = {
    outcome: "refused",
    findingId: FINDING_ID,
    status: "mark_disputed",
    reason: "already_resolved",
    resolvedAt: "2026-01-01T00:00:00.000Z",
    message: "Finding 'f1' is already resolved as mark_disputed",
    refutedRelationshipIds: [],
    refutedSourceDocumentIds: [],
  };
  const { upstream, tool } = setup({
    answers: { resolve: { kind: "response", status: 200, body: refusedBody } },
  });
  const preview = await callWith(tool, {
    findingId: ` ${FINDING_ID} `,
    status: "keep_both",
    reason: "ignored",
    actor: "ignored",
    refutedBy: ["rel-1"],
  });
  assert.notEqual(preview.isError, true, textOf(preview));
  const parsed = JSON.parse(textOf(preview)) as {
    preview: Record<string, unknown> & { findingId: string; sha256: string };
  };
  assert.equal(parsed.preview.findingId, FINDING_ID, "findingId is trimmed");
  assert.equal("reason" in parsed.preview, false, "reason is ignored and absent for the other statuses");
  assert.equal("actor" in parsed.preview, false);
  assert.equal("refutedBy" in parsed.preview, false);
  assert.deepEqual(parsed.preview.finding, FINDING_SUMMARY);
  assert.deepEqual(parsed.preview.refutedRelationshipIds, []);
  assert.equal(parsed.preview.sha256, KEEP_BOTH_SHA);

  const result = await callWith(tool, {
    findingId: FINDING_ID,
    status: "keep_both",
    reason: "ignored",
    actor: "ignored",
    refutedBy: ["rel-1"],
    confirm: true,
    previewSha256: parsed.preview.sha256,
  });
  assert.notEqual(result.isError, true, textOf(result));
  const post = upstream.requests.find((r) => r.method === "POST");
  assert.ok(post);
  assert.equal(
    post.bodyText,
    JSON.stringify({ status: "keep_both" }),
    "only status is forwarded; ignored fields and undefined keys never travel",
  );
  assert.deepEqual(JSON.parse(textOf(result)), refusedBody, "the 2xx refusal payload is returned as-is and visible");
  assert.deepEqual(result.details, refusedBody);

  const resolved = setup({
    answers: { resolve: { kind: "response", status: 200, body: DISPUTED_RESOLVED_BODY } },
  });
  const disputedPreview = JSON.parse(
    textOf(
      await callWith(resolved.tool, {
        findingId: FINDING_ID,
        status: "mark_disputed",
      }),
    ),
  ) as { preview: { sha256: string } };
  const disputed = await callWith(resolved.tool, {
    findingId: FINDING_ID,
    status: "mark_disputed",
    confirm: true,
    previewSha256: disputedPreview.preview.sha256,
  });
  assert.notEqual(disputed.isError, true, textOf(disputed));
  assert.deepEqual(JSON.parse(textOf(disputed)), DISPUTED_RESOLVED_BODY);
  assert.deepEqual(disputed.details, DISPUTED_RESOLVED_BODY);
});

test("confirm with a missing, blank or wrong previewSha256 refuses naming both digests with zero upstream calls (S3/S11)", async () => {
  const expected = digestOf({ stackId: STACK, findingId: FINDING_ID, status: "mark_disputed" });
  const wrong = "0".repeat(64);
  const cases: Array<[string, Record<string, unknown>, string]> = [
    ["wrong", { previewSha256: wrong }, wrong],
    ["blank", { previewSha256: "   " }, "(missing)"],
    ["missing", {}, "(missing)"],
  ];
  for (const [label, extra, received] of cases) {
    const { upstream, tool } = setup();
    const result = await callWith(tool, {
      findingId: FINDING_ID,
      status: "mark_disputed",
      confirm: true,
      ...extra,
    });
    assert.equal(result.isError, true, label);
    assert.match(textOf(result), /previewSha256/, label);
    assert.ok(textOf(result).includes(expected), `${label}: the refusal names the expected digest`);
    assert.ok(textOf(result).includes(received), `${label}: the refusal names the received digest`);
    assert.match(textOf(result), /nothing was written/i, `${label}: the refusal says nothing was written`);
    assert.equal(result.content.length, 1);
    assert.deepEqual(result.details, {});
    assert.deepEqual(upstream.requests, [], `${label}: zero upstream calls`);
  }
});

test("local validation refuses invalid status, refuted ground and malformed refutedBy with 400 codes and zero upstream calls (S3/S11)", async () => {
  const statusCases: Array<[string, unknown]> = [
    ["uppercase", "KEEP_BOTH"],
    ["untrimmed", " keep_both"],
    ["reported", "reported"],
    ["empty", ""],
    ["non-string", 42],
    ["missing", undefined],
  ];
  for (const [label, status] of statusCases) {
    const { upstream, tool } = setup();
    const params: Record<string, unknown> = { findingId: FINDING_ID };
    if (status !== undefined) params.status = status;
    const result = await callWith(tool, params);
    assert.equal(result.isError, true, label);
    const payload = JSON.parse(textOf(result)) as { status: number; code: string; detail: string };
    assert.equal(payload.status, 400, label);
    assert.equal(payload.code, "invalid_status", label);
    assert.match(payload.detail, /keep_both/, label);
    assert.match(payload.detail, /refuted/, label);
    assert.deepEqual(result.details, {});
    assert.equal(result.content.length, 1, label);
    assert.deepEqual(upstream.requests, [], `${label}: zero upstream calls`);
  }

  const groundCases: Array<[string, Record<string, unknown>, string]> = [
    ["missing reason", { status: "refuted", actor: "alice" }, "invalid_reason"],
    ["blank reason", { status: "refuted", reason: "   ", actor: "alice" }, "invalid_reason"],
    ["non-string reason", { status: "refuted", reason: 7, actor: "alice" }, "invalid_reason"],
    ["missing actor", { status: "refuted", reason: "stale" }, "invalid_actor"],
    ["blank actor", { status: "refuted", reason: "stale", actor: " \t " }, "invalid_actor"],
    ["non-string actor", { status: "refuted", reason: "stale", actor: null }, "invalid_actor"],
    [
      "refutedBy string",
      { status: "refuted", reason: "stale", actor: "alice", refutedBy: "rel-1" },
      "invalid_refuted_by",
    ],
    [
      "refutedBy mixed array",
      { status: "refuted", reason: "stale", actor: "alice", refutedBy: ["rel-1", 2] },
      "invalid_refuted_by",
    ],
    [
      "refutedBy object",
      { status: "refuted", reason: "stale", actor: "alice", refutedBy: { id: "rel-1" } },
      "invalid_refuted_by",
    ],
  ];
  for (const [label, extra, code] of groundCases) {
    const { upstream, tool } = setup();
    const result = await callWith(tool, { findingId: FINDING_ID, ...extra });
    assert.equal(result.isError, true, label);
    const payload = JSON.parse(textOf(result)) as { status: number; code: string; detail: string };
    assert.equal(payload.status, 400, label);
    assert.equal(payload.code, code, label);
    assert.equal(typeof payload.detail, "string", label);
    assert.deepEqual(result.details, {}, label);
    assert.deepEqual(upstream.requests, [], `${label}: zero upstream calls`);
  }

  // Validation runs before the digest check: a confirm with poor inputs still refuses validation.
  const invalidConfirm = setup();
  const confirmResult = await callWith(invalidConfirm.tool, {
    findingId: FINDING_ID,
    status: "refuted",
    reason: "  ",
    actor: "alice",
    confirm: true,
    previewSha256: "0".repeat(64),
  });
  assert.equal(confirmResult.isError, true);
  assert.equal((JSON.parse(textOf(confirmResult)) as { code: string }).code, "invalid_reason");
  assert.deepEqual(invalidConfirm.upstream.requests, []);

  // A blank or absent findingId refuses with a readable sentence before any upstream call.
  for (const findingId of [undefined, "", "   ", 42]) {
    const blank = setup();
    const params: Record<string, unknown> = { status: "mark_disputed" };
    if (findingId !== undefined) params.findingId = findingId;
    const result = await callWith(blank.tool, params);
    assert.equal(result.isError, true, String(findingId));
    assert.match(textOf(result), /findingId/i);
    assert.deepEqual(result.details, {});
    assert.deepEqual(blank.upstream.requests, [], `${String(findingId)}: zero upstream calls`);
  }

  // An empty refutedBy array is admitted (BFF mirror) and travels as sent.
  const admitted = setup();
  const emptyPreview = JSON.parse(
    textOf(
      await callWith(admitted.tool, {
        findingId: FINDING_ID,
        status: "refuted",
        reason: "stale",
        actor: "alice",
        refutedBy: [],
      }),
    ),
  ) as { preview: { refutedBy: string[]; refutedRelationshipIds: string[]; sha256: string } };
  assert.deepEqual(emptyPreview.preview.refutedBy, []);
  assert.deepEqual(emptyPreview.preview.refutedRelationshipIds, []);
  const emptyConfirmed = await callWith(admitted.tool, {
    findingId: FINDING_ID,
    status: "refuted",
    reason: "stale",
    actor: "alice",
    refutedBy: [],
    confirm: true,
    previewSha256: emptyPreview.preview.sha256,
  });
  assert.notEqual(emptyConfirmed.isError, true, textOf(emptyConfirmed));
  const emptyPost = admitted.upstream.requests.find((r) => r.method === "POST");
  assert.equal(
    emptyPost?.bodyText,
    JSON.stringify({ status: "refuted", reason: "stale", actor: "alice", refutedBy: [] }),
  );
});

test("identity and Stack come only from the request ALS; absent values refuse with zero upstream calls and the schema carries neither (S11)", async () => {
  const { upstream, tool } = setup();
  assert.deepEqual(
    Object.keys(tool.parameters?.properties ?? {}).sort(),
    ["actor", "confirm", "findingId", "previewSha256", "reason", "refutedBy", "status"],
    "the declared schema is exactly the seven fields",
  );
  assert.equal("stackId" in (tool.parameters?.properties ?? {}), false, "no stackId in the schema");
  assert.equal("userId" in (tool.parameters?.properties ?? {}), false, "no userId in the schema");

  const params = { findingId: FINDING_ID, status: "mark_disputed" };
  const confirmParams = {
    ...params,
    confirm: true,
    previewSha256: digestOf({ stackId: STACK, findingId: FINDING_ID, status: "mark_disputed" }),
  };

  const noUser = await callWith(tool, params, { stackId: STACK });
  assert.equal(noUser.isError, true);
  assert.match(textOf(noUser), /identity/i, "the refusal names the missing identity");

  const noStack = await callWith(tool, params, { userId: USER });
  assert.equal(noStack.isError, true);
  assert.match(textOf(noStack), /Stack/, "the refusal names the Stack");
  assert.match(textOf(noStack), /no Stack/i, "the refusal says no Stack is selected");

  const noContext = await callWith(tool, params, null);
  assert.equal(noContext.isError, true);
  assert.match(textOf(noContext), /identity/i);

  const blank = await callWith(tool, params, { stackId: "   ", userId: "   " });
  assert.equal(blank.isError, true);

  const confirmNoUser = await callWith(tool, confirmParams, { stackId: STACK });
  assert.equal(confirmNoUser.isError, true);
  const confirmNoStack = await callWith(tool, confirmParams, { userId: USER });
  assert.equal(confirmNoStack.isError, true);

  assert.deepEqual(upstream.requests, [], "no upstream call without identity and Stack");

  // Extra identity fields in the input are ignored: the ALS values scope the listing and the POST.
  const injected = setup();
  const injectedPreview = JSON.parse(
    textOf(await callWith(injected.tool, { ...params, stackId: "evil-stack", userId: "mallory" })),
  ) as { preview: { sha256: string } };
  assert.equal(injected.upstream.requests[0]?.path, `/stacks/${STACK}/contradictions`);
  const injectedConfirm = await callWith(injected.tool, {
    ...confirmParams,
    stackId: "evil-stack",
    userId: "mallory",
    previewSha256: injectedPreview.preview.sha256,
  });
  assert.notEqual(injectedConfirm.isError, true, textOf(injectedConfirm));
  const post = injected.upstream.requests.find((r) => r.method === "POST");
  assert.ok(post);
  assert.equal(post.path, `/stacks/${STACK}/contradictions/${FINDING_ID}/resolve`);
});

test("upstream errors are visible: 4xx/503 passthrough, 5xx -> 502 ingest_service_error, unreachable -> 502 ingest_service_*, preview 404 finding_not_found (S3/S11)", async () => {
  const unprocessable = setup({
    answers: {
      resolve: {
        kind: "response",
        status: 422,
        body: { detail: "the finding does not affect relationship rel-9: not_an_affected_relationship" },
      },
    },
  });
  const r422 = await callWith(unprocessable.tool, {
    findingId: FINDING_ID,
    status: "mark_disputed",
    confirm: true,
    previewSha256: digestOf({ stackId: STACK, findingId: FINDING_ID, status: "mark_disputed" }),
  });
  assert.equal(r422.isError, true);
  assert.deepEqual(JSON.parse(textOf(r422)), {
    status: 422,
    detail: "the finding does not affect relationship rel-9: not_an_affected_relationship",
  });
  assert.match(textOf(r422), /not_an_affected_relationship/, "the upstream detail is visible");

  const conflict = setup({
    answers: {
      resolve: {
        kind: "response",
        status: 409,
        body: { detail: "the finding carries no refutable claim: no_refutable_claim" },
      },
    },
  });
  const r409 = await callWith(conflict.tool, {
    findingId: FINDING_ID,
    status: "keep_both",
    confirm: true,
    previewSha256: KEEP_BOTH_SHA,
  });
  assert.equal(r409.isError, true);
  assert.deepEqual(JSON.parse(textOf(r409)), {
    status: 409,
    detail: "the finding carries no refutable claim: no_refutable_claim",
  });

  const unavailable = setup({
    answers: {
      resolve: { kind: "response", status: 503, body: { code: "compile_unavailable", detail: "busy" } },
    },
  });
  const r503 = await callWith(unavailable.tool, {
    findingId: FINDING_ID,
    status: "keep_both",
    confirm: true,
    previewSha256: KEEP_BOTH_SHA,
  });
  assert.equal(r503.isError, true);
  assert.deepEqual(JSON.parse(textOf(r503)), { status: 503, code: "compile_unavailable", detail: "busy" });

  const serverError = setup({
    answers: {
      resolve: { kind: "response", status: 500, body: { code: "boom", detail: "internal" } },
    },
  });
  const r500 = await callWith(serverError.tool, {
    findingId: FINDING_ID,
    status: "keep_both",
    confirm: true,
    previewSha256: KEEP_BOTH_SHA,
  });
  assert.equal(r500.isError, true);
  assert.deepEqual(JSON.parse(textOf(r500)), {
    status: 502,
    code: "ingest_service_error",
    detail: "the ingest service answered 500",
  });

  const down = setup({ answers: { resolve: { kind: "throw", error: new TypeError("fetch failed") } } });
  const rDown = await callWith(down.tool, {
    findingId: FINDING_ID,
    status: "keep_both",
    confirm: true,
    previewSha256: KEEP_BOTH_SHA,
  });
  assert.equal(rDown.isError, true);
  const downPayload = JSON.parse(textOf(rDown)) as { status: number; code: string; detail: string };
  assert.equal(downPayload.status, 502);
  assert.equal(downPayload.code, "ingest_service_network");
  assert.match(downPayload.code, /^ingest_service_/);

  const timeoutError = new Error("timed out");
  timeoutError.name = "TimeoutError";
  const timedOut = setup({ answers: { resolve: { kind: "throw", error: timeoutError } } });
  const rTimeout = await callWith(timedOut.tool, {
    findingId: FINDING_ID,
    status: "keep_both",
    confirm: true,
    previewSha256: KEEP_BOTH_SHA,
  });
  assert.equal(rTimeout.isError, true);
  const timeoutPayload = JSON.parse(textOf(rTimeout)) as { status: number; code: string };
  assert.equal(timeoutPayload.status, 502);
  assert.equal(timeoutPayload.code, "ingest_service_timeout");

  // Preview listing failures map the same way with zero writes.
  const listingRefused = setup({
    answers: {
      listing: { kind: "response", status: 404, body: { code: "stack_not_found", detail: "no such stack" } },
    },
  });
  const rListing404 = await callWith(listingRefused.tool, { findingId: FINDING_ID, status: "keep_both" });
  assert.equal(rListing404.isError, true);
  assert.deepEqual(JSON.parse(textOf(rListing404)), {
    status: 404,
    code: "stack_not_found",
    detail: "no such stack",
  });
  assert.equal(listingRefused.upstream.requests.some((r) => r.method === "POST"), false);

  const listing500 = setup({
    answers: { listing: { kind: "response", status: 500, body: { error: "boom" } } },
  });
  const rListing500 = await callWith(listing500.tool, { findingId: FINDING_ID, status: "keep_both" });
  assert.equal(rListing500.isError, true);
  assert.deepEqual(JSON.parse(textOf(rListing500)), {
    status: 502,
    code: "ingest_service_error",
    detail: "the ingest service answered 500",
  });

  const listingDown = setup({
    answers: { listing: { kind: "throw", error: new TypeError("fetch failed") } },
  });
  const rListingDown = await callWith(listingDown.tool, { findingId: FINDING_ID, status: "keep_both" });
  assert.equal(rListingDown.isError, true);
  const listingDownPayload = JSON.parse(textOf(rListingDown)) as { status: number; code: string };
  assert.equal(listingDownPayload.status, 502);
  assert.match(listingDownPayload.code, /^ingest_service_/);

  const absent = setup({
    answers: {
      listing: { kind: "response", status: 200, body: [{ ...FINDING, findingId: "other" }] },
    },
  });
  const rAbsent = await callWith(absent.tool, { findingId: FINDING_ID, status: "keep_both" });
  assert.equal(rAbsent.isError, true);
  const absentPayload = JSON.parse(textOf(rAbsent)) as { status: number; code: string; detail: string };
  assert.equal(absentPayload.status, 404);
  assert.equal(absentPayload.code, "finding_not_found");
  assert.ok(absentPayload.detail.includes(FINDING_ID));
  assert.equal(absent.upstream.requests.some((r) => r.method === "POST"), false, "zero writes");

  const noClient = setup({ withoutIngest: true });
  const noClientPreview = await callWith(noClient.tool, { findingId: FINDING_ID, status: "keep_both" });
  assert.equal(noClientPreview.isError, true);
  assert.deepEqual(JSON.parse(textOf(noClientPreview)), {
    status: 503,
    code: "ingest_not_configured",
    detail: NOT_CONFIGURED_DETAIL,
  });
  const noClientConfirm = await callWith(noClient.tool, {
    findingId: FINDING_ID,
    status: "keep_both",
    confirm: true,
    previewSha256: KEEP_BOTH_SHA,
  });
  assert.equal(noClientConfirm.isError, true);
  assert.deepEqual(JSON.parse(textOf(noClientConfirm)), {
    status: 503,
    code: "ingest_not_configured",
    detail: NOT_CONFIGURED_DETAIL,
  });
  assert.deepEqual(noClient.upstream.requests, []);
});

test("the description and status schema state the preview/confirm flow, the seven literals and the refuted effect (S3/S11)", () => {
  const { tool } = setup();
  const description = tool.description ?? "";
  const required: Array<[RegExp, string]> = [
    [/preview/i, "mentions the preview"],
    [/previewSha256/, "names previewSha256"],
    [/confirm/i, "mentions confirm"],
    [/keep_both/, "names keep_both"],
    [/mark_disputed/, "names mark_disputed"],
    [/supersede/, "names supersede"],
    [/reject_claim/, "names reject_claim"],
    [/request_more_evidence/, "names request_more_evidence"],
    [/human_review/, "names human_review"],
    [/refuted/, "names refuted"],
    [/refutedBy/, "names refutedBy"],
    [/EdgeRetired/, "names EdgeRetired"],
    [/HIGH block stays open/i, "says the open HIGH block stays open"],
    [/refutedSourceDocumentIds/, "names refutedSourceDocumentIds"],
    [/nothing was written/i, "says preview writes nothing"],
  ];
  for (const [pattern, message] of required) assert.match(description, pattern, message);

  const properties = tool.parameters?.properties as
    | Record<string, { description?: string }>
    | undefined;
  const statusDescription = properties?.status?.description ?? "";
  assert.match(
    statusDescription,
    /keep_both \| mark_disputed \| supersede \| reject_claim \| request_more_evidence \| human_review \| refuted/,
    "the status schema enumerates the exact seven literals",
  );
});
