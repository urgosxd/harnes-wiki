import { after, test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fauxAssistantMessage, fauxProvider, fauxToolCall } from "@earendil-works/pi-ai";
import { agentToolNames, createAgentTools, type AgentToolOptions } from "../src/pi/agent-tools.ts";
import { toolLabel } from "../src/pi/activity.ts";
import { MemoryEntryStore, TOOLS_WITH_OBSERVABLE_RESULT, runTurn } from "../src/pi/session-factory.ts";
import { TenantRuntime } from "../src/pi/tenant-runtime.ts";
import { withRequestContext } from "../src/pi/stack-context.ts";
import { NOT_CONFIGURED_DETAIL } from "../src/api/document-id-resolution.ts";
import { IngestClient } from "../src/ingest/client.ts";
import type { ResolveContradictionDeps } from "../src/pi/resolve-contradiction-tool.ts";
import { RESOLVE_STATUSES } from "../src/api/contradiction-routes.ts";

type ToolResult = { content: Array<{ type: string; text?: string }>; details?: unknown; isError?: boolean };
type ToolLike = {
  name: string;
  description?: string;
  parameters?: { properties?: Record<string, unknown> };
  execute: (id: string, params: Record<string, unknown>) => Promise<ToolResult>;
};
type Req = { method: string; path: string; contentType: string | undefined; body: string | undefined; url: string };
type Answer = { status: number; body: unknown } | { throw: Error };

const dirs: string[] = [];
function tmp(prefix: string): string {
  const d = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(d);
  return d;
}
after(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); });

const STACK = "stack-probe";
const FINDING_ID = "kgf:probe-1";
const FINDING = {
  stackId: STACK,
  findingId: FINDING_ID,
  rule: "contradiction",
  threat: "HIGH",
  class: "relationship",
  subject: "entity-x",
  message: "entity-x conflicts with entity-y",
  documentId: "doc-up-1",
  affectedRelationshipIds: ["rel-a", "rel-b"],
  refutedRelationshipIds: [],
  status: "reported",
  resolvedAt: null,
  extraUnused: "ignored",
};

const textOf = (r: ToolResult): string => r.content.filter((b) => b.type === "text").map((b) => b.text ?? "").join("");
const sha = (action: Record<string, unknown>): string =>
  createHash("sha256").update(JSON.stringify(action), "utf8").digest("hex");

function upstream(answers: { listing?: Answer; resolve?: Answer } = {}) {
  const requests: Req[] = [];
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = input instanceof Request ? input.url : String(input);
    const method = init?.method ?? "GET";
    const path = new URL(url).pathname;
    const rawHeaders = init?.headers;
    let contentType: string | undefined;
    if (rawHeaders && !Array.isArray(rawHeaders) && !(rawHeaders instanceof Headers)) {
      for (const [k, v] of Object.entries(rawHeaders)) if (k.toLowerCase() === "content-type") contentType = String(v);
    }
    requests.push({
      method,
      path,
      contentType,
      body: typeof init?.body === "string" ? init.body : undefined,
      url,
    });
    let answer: Answer | undefined;
    if (method === "GET" && /^\/stacks\/[^/]+\/contradictions$/.test(path)) {
      answer = answers.listing ?? { status: 200, body: [FINDING] };
    } else if (method === "POST" && path === `/stacks/${STACK}/contradictions/${encodeURIComponent(FINDING_ID)}/resolve`) {
      answer = answers.resolve ?? { status: 200, body: { outcome: "resolved", findingId: FINDING_ID, status: "mark_disputed", reason: "resolved", resolvedAt: "2026-02-01T00:00:00.000Z", message: "ok", refutedRelationshipIds: [], refutedSourceDocumentIds: [] } };
    }
    if (answer === undefined) throw new Error(`unexpected ${method} ${url}`);
    if ("throw" in answer) throw answer.throw;
    return new Response(JSON.stringify(answer.body), { status: answer.status, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  const ingest = new IngestClient({ baseUrl: "http://ingest.probe", timeoutMs: 1500, fetchImpl });
  return { requests, ingest };
}

function toolOf(options: { answers?: { listing?: Answer; resolve?: Answer }; withoutIngest?: boolean } = {}) {
  const up = upstream(options.answers ?? {});
  const deps: ResolveContradictionDeps = { ingest: options.withoutIngest === true ? undefined : up.ingest };
  const workspaceDir = tmp("t3-probe-ws-");
  const opts: AgentToolOptions = { workspaceDir, grantAllTools: true, resolveContradiction: deps };
  const tools = createAgentTools(opts) as unknown as ToolLike[];
  const tool = tools.find((t) => t.name === "resolve_contradiction");
  assert.ok(tool, "resolve_contradiction must mount with grant and deps");
  return { ...up, deps, opts, tool, workspaceDir };
}

async function call(tool: ToolLike, params: Record<string, unknown>, ctx: { stackId?: string; userId?: string } | null = { stackId: STACK, userId: "probe-user" }): Promise<ToolResult> {
  if (ctx === null) return tool.execute("call-1", params);
  return withRequestContext(ctx, () => tool.execute("call-1", params));
}
const parse = (r: ToolResult): any => JSON.parse(textOf(r));

// ---------- GATE / SCHEMA / ALS ----------

test("probe gate: mount only when grantAllTools true and deps object supplied; agentToolNames and TenantRuntime agree", async () => {
  const ws = tmp("t3-gate-ws-");
  const defaultNames = (createAgentTools({ workspaceDir: ws }) as unknown as ToolLike[]).map((t) => t.name);
  assert.deepEqual(defaultNames, ["read", "grep", "find", "ls"]);

  const up = upstream();
  const deps: ResolveContradictionDeps = { ingest: up.ingest };
  const namesOf = (o: Partial<AgentToolOptions>) =>
    (createAgentTools({ workspaceDir: ws, ...o }) as unknown as ToolLike[]).map((t) => t.name);

  assert.equal(namesOf({ resolveContradiction: deps }).includes("resolve_contradiction"), false, "deps alone no mount");
  assert.equal(namesOf({ grantAllTools: false, resolveContradiction: deps }).includes("resolve_contradiction"), false, "grant false no mount");
  assert.equal(namesOf({ grantAllTools: true }).includes("resolve_contradiction"), false, "grant without deps no mount");
  assert.equal(namesOf({ grantAllTools: true, resolveContradiction: deps }).includes("resolve_contradiction"), true);
  assert.equal(agentToolNames({ workspaceDir: ws, grantAllTools: false, resolveContradiction: deps }).includes("resolve_contradiction"), false);
  assert.equal(agentToolNames({ workspaceDir: ws, grantAllTools: true }).includes("resolve_contradiction"), false);
  assert.deepEqual(agentToolNames({ workspaceDir: ws, grantAllTools: true, resolveContradiction: deps }), [...defaultNames, "resolve_contradiction"]);

  const agentDir = tmp("t3-gate-agent-");
  mkdirSync(agentDir, { recursive: true });
  writeFileSync(join(agentDir, "models.json"), JSON.stringify({ providers: {} }), "utf8");
  writeFileSync(join(agentDir, "auth.json"), JSON.stringify({}), "utf8");
  const tenant = { id: "probe-tenant", mcpServers: [], exposedMcpTools: [], scopes: [] };
  const base = { tenant, agentDir, workspaceDir: ws, systemPrompt: "probe", capabilities: { readTools: true, skills: false } };
  const rt = await Promise.all([
    TenantRuntime.create({ ...base, grantAllTools: true, resolveContradiction: deps }),
    TenantRuntime.create({ ...base, grantAllTools: false, resolveContradiction: deps }),
    TenantRuntime.create({ ...base, grantAllTools: true }),
    TenantRuntime.create({ ...base, resolveContradiction: deps }),
  ]);
  try {
    assert.equal(rt[0]!.toolNames.includes("resolve_contradiction"), true);
    assert.equal(rt[0]!.builtinTools.some((t) => t.name === "resolve_contradiction"), true);
    assert.equal(rt[1]!.toolNames.includes("resolve_contradiction"), false);
    assert.equal(rt[1]!.builtinTools.some((t) => t.name === "resolve_contradiction"), false);
    assert.equal(rt[2]!.toolNames.includes("resolve_contradiction"), false);
    assert.equal(rt[3]!.toolNames.includes("resolve_contradiction"), false);
  } finally {
    await Promise.all(rt.map((r) => r.close()));
  }

  const { tool } = toolOf();
  const props = Object.keys(tool.parameters?.properties ?? {});
  assert.equal(props.includes("stackId"), false);
  assert.equal(props.includes("userId"), false);
  assert.deepEqual(props.sort(), ["actor", "confirm", "findingId", "previewSha256", "reason", "refutedBy", "status"]);
});

test("probe ALS: missing/blank user or stack refuses preview and confirm with zero fetch calls", async () => {
  const { tool, requests } = toolOf();
  const validSha = sha({ stackId: STACK, findingId: FINDING_ID, status: "mark_disputed" });
  for (const ctx of [null, { stackId: STACK }, { userId: "u" }, { stackId: "   ", userId: "u" }, { stackId: STACK, userId: "  " }]) {
    const preview = await call(tool, { findingId: FINDING_ID, status: "mark_disputed" }, ctx);
    assert.equal(preview.isError, true, `preview ctx=${JSON.stringify(ctx)}`);
    const confirm = await call(tool, { findingId: FINDING_ID, status: "mark_disputed", confirm: true, previewSha256: validSha }, ctx);
    assert.equal(confirm.isError, true, `confirm ctx=${JSON.stringify(ctx)}`);
  }
  assert.deepEqual(requests, []);
});

// ---------- PREVIEW ----------

test("probe preview: zero writes, exact shape, refuted warnings/ids, single-affected default, 2+ warning, finding_not_found", async () => {
  // non-refuted preview
  const a = toolOf();
  const r1 = await call(a.tool, { findingId: FINDING_ID, status: "keep_both" });
  assert.notEqual(r1.isError, true);
  assert.deepEqual(a.requests.map((r) => `${r.method} ${r.path}`), [`GET /stacks/${STACK}/contradictions`]);
  const p1 = parse(r1);
  assert.equal(p1.requires_confirmation, true);
  assert.equal(p1.preview.findingId, FINDING_ID);
  assert.equal(p1.preview.status, "keep_both");
  assert.equal(p1.preview.finding.findingId, FINDING_ID);
  assert.equal("extraUnused" in p1.preview.finding, false);
  assert.deepEqual(p1.preview.finding.affectedRelationshipIds, ["rel-a", "rel-b"]);
  assert.deepEqual(p1.preview.refutedRelationshipIds, []);
  assert.match(p1.preview.effect, /no graph edges are retired/i);
  assert.match(p1.preview.sha256, /^[0-9a-f]{64}$/);

  // explicit confirm:false is preview
  const b = toolOf();
  const r2 = await call(b.tool, { findingId: FINDING_ID, status: "mark_disputed", confirm: false });
  assert.notEqual(r2.isError, true);
  assert.equal(b.requests.some((r) => r.method === "POST"), false);

  // refuted explicit subset, deduped effective ids, warning sentence
  const c = toolOf();
  const r3 = await call(c.tool, { findingId: FINDING_ID, status: "refuted", reason: "raw reason", actor: "raw actor", refutedBy: ["rel-b", "rel-b"] });
  assert.notEqual(r3.isError, true);
  assert.equal(c.requests.some((r) => r.method === "POST"), false);
  const p3 = parse(r3);
  assert.deepEqual(p3.preview.refutedRelationshipIds, ["rel-b"], "deduped effective ids");
  assert.deepEqual(p3.preview.refutedBy, ["rel-b", "rel-b"], "echo exact sent array");
  assert.match(p3.preview.effect, /EdgeRetired/);
  assert.match(p3.preview.effect, /HIGH block stays open/);
  assert.match(p3.preview.effect, /retires/i);
  assert.equal(p3.preview.sha256, sha({ stackId: STACK, findingId: FINDING_ID, status: "refuted", reason: "raw reason", actor: "raw actor", refutedBy: ["rel-b", "rel-b"] }));

  // single affected, omitted refutedBy -> sole id
  const single = { ...FINDING, affectedRelationshipIds: ["rel-only"] };
  const d = toolOf({ answers: { listing: { status: 200, body: [single] } } });
  const r4 = await call(d.tool, { findingId: FINDING_ID, status: "refuted", reason: "r", actor: "a" });
  assert.notEqual(r4.isError, true);
  const p4 = parse(r4);
  assert.deepEqual(p4.preview.refutedRelationshipIds, ["rel-only"]);
  assert.equal("refutedBy" in p4.preview, false);
  assert.equal(p4.preview.sha256, sha({ stackId: STACK, findingId: FINDING_ID, status: "refuted", reason: "r", actor: "a" }));
  assert.match(p4.preview.effect, /EdgeRetired/);
  assert.match(p4.preview.effect, /HIGH block stays open/);

  // 2+ affected, omitted refutedBy -> [] and explicit 2+ requirement warning
  const e = toolOf();
  const r5 = await call(e.tool, { findingId: FINDING_ID, status: "refuted", reason: "r", actor: "a" });
  assert.notEqual(r5.isError, true);
  const p5 = parse(r5);
  assert.deepEqual(p5.preview.refutedRelationshipIds, []);
  assert.match(p5.preview.effect, /two or more/i);
  assert.match(p5.preview.effect, /refutedBy is required/i);
  assert.match(p5.preview.effect, /EdgeRetired/);
  assert.equal(e.requests.some((r) => r.method === "POST"), false);

  // finding absent -> 404 finding_not_found, zero writes
  const f = toolOf({ answers: { listing: { status: 200, body: [{ ...FINDING, findingId: "other" }] } } });
  const r6 = await call(f.tool, { findingId: FINDING_ID, status: "keep_both" });
  assert.equal(r6.isError, true);
  const p6 = parse(r6);
  assert.equal(p6.status, 404);
  assert.equal(p6.code, "finding_not_found");
  assert.match(p6.detail, new RegExp(FINDING_ID.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
  assert.equal(f.requests.some((r) => r.method === "POST"), false);
});

// ---------- DIGEST BINDING ----------

test("probe digest: status/reason/actor/refutedBy/findingId/stack each change sha256; missing/wrong digest refuses with zero requests", async () => {
  const baseAction = { stackId: STACK, findingId: FINDING_ID, status: "refuted", reason: "r", actor: "a", refutedBy: ["rel-b"] };
  const baseTool = toolOf();
  const baseSha = parse(await call(baseTool.tool, baseAction)).preview.sha256 as string;

  const variants: Array<[string, Record<string, unknown>, { stackId: string; userId: string }, { answers?: { listing?: Answer } }]> = [
    ["status", { ...baseAction, status: "mark_disputed" }, { stackId: STACK, userId: "u" }, {}],
    ["reason", { ...baseAction, reason: "r2" }, { stackId: STACK, userId: "u" }, {}],
    ["actor", { ...baseAction, actor: "a2" }, { stackId: STACK, userId: "u" }, {}],
    ["refutedBy", { ...baseAction, refutedBy: ["rel-a"] }, { stackId: STACK, userId: "u" }, {}],
    ["findingId", { ...baseAction, findingId: "kgf:probe-2" }, { stackId: STACK, userId: "u" }, { answers: { listing: { status: 200, body: [{ ...FINDING, findingId: "kgf:probe-2" }] } } }],
    ["stack", { ...baseAction }, { stackId: "stack-other", userId: "u" }, { answers: { listing: { status: 200, body: [{ ...FINDING, stackId: "stack-other" }] } } }],
  ];
  for (const [label, params, ctx, opts] of variants) {
    const t = toolOf(opts);
    const r = await call(t.tool, params as Record<string, unknown>, ctx);
    assert.notEqual(r.isError, true, label);
    const got = parse(r).preview.sha256 as string;
    assert.notEqual(got, baseSha, `${label} must change sha256`);
  }

  const expected = sha({ stackId: STACK, findingId: FINDING_ID, status: "mark_disputed" });
  for (const [label, extra, received] of [
    ["missing", {}, "(missing)"],
    ["blank", { previewSha256: "   " }, "(missing)"],
    ["wrong", { previewSha256: "f".repeat(64) }, "f".repeat(64)],
    ["other-action", { previewSha256: baseSha }, baseSha],
  ] as const) {
    const t = toolOf();
    const r = await call(t.tool, { findingId: FINDING_ID, status: "mark_disputed", confirm: true, ...extra });
    assert.equal(r.isError, true, label);
    const msg = textOf(r);
    assert.ok(msg.includes(expected), `${label}: names expected digest`);
    assert.ok(msg.includes(received), `${label}: names received digest`);
    assert.match(msg, /nothing was written/i);
    assert.deepEqual(t.requests, [], `${label}: zero fetch calls`);
  }
});

// ---------- CONFIRM ----------

test("probe confirm refuted: exact POST path/body, real 2xx payload with refutedSourceDocumentIds verbatim", async () => {
  const resolvedBody = {
    outcome: "resolved",
    findingId: FINDING_ID,
    status: "refuted",
    reason: " source corrected ",
    resolvedAt: "2026-02-02T00:00:00.000Z",
    message: "Finding recorded as refuted",
    refutedRelationshipIds: ["rel-b"],
    refutedSourceDocumentIds: ["doc-b", "doc-a"],
  };
  const t = toolOf({ answers: { resolve: { status: 200, body: resolvedBody } } });
  const preview = await call(t.tool, {
    findingId: FINDING_ID,
    status: "refuted",
    reason: " source corrected ",
    actor: " dr who ",
    refutedBy: ["rel-b"],
  });
  assert.notEqual(preview.isError, true);
  const p = parse(preview);
  assert.equal(p.preview.reason, " source corrected ", "reason untrimmed");
  assert.equal(p.preview.actor, " dr who ", "actor untrimmed");
  const before = t.requests.length;
  const result = await call(t.tool, {
    findingId: FINDING_ID,
    status: "refuted",
    reason: " source corrected ",
    actor: " dr who ",
    refutedBy: ["rel-b"],
    confirm: true,
    previewSha256: p.preview.sha256,
  });
  assert.notEqual(result.isError, true, textOf(result));
  const posts = t.requests.slice(before);
  assert.equal(posts.length, 1);
  assert.equal(posts[0]!.method, "POST");
  assert.equal(posts[0]!.path, `/stacks/${STACK}/contradictions/${encodeURIComponent(FINDING_ID)}/resolve`);
  assert.equal(posts[0]!.contentType, "application/json");
  assert.equal(JSON.stringify(JSON.parse(posts[0]!.body!)), JSON.stringify({ status: "refuted", reason: " source corrected ", actor: " dr who ", refutedBy: ["rel-b"] }));
  assert.deepEqual(parse(result), resolvedBody);
  assert.deepEqual(result.details, resolvedBody);
  assert.equal(textOf(result), JSON.stringify(resolvedBody, null, 2));

  // single-affected, omitted refutedBy: body omits refutedBy key
  const single = { ...FINDING, affectedRelationshipIds: ["rel-only"] };
  const s = toolOf({ answers: { listing: { status: 200, body: [single] }, resolve: { status: 200, body: { ...resolvedBody, refutedRelationshipIds: ["rel-only"] } } } });
  const sp = parse(await call(s.tool, { findingId: FINDING_ID, status: "refuted", reason: "r", actor: "a" }));
  const sc = await call(s.tool, { findingId: FINDING_ID, status: "refuted", reason: "r", actor: "a", confirm: true, previewSha256: sp.preview.sha256 });
  assert.notEqual(sc.isError, true);
  const spost = s.requests.filter((r) => r.method === "POST");
  assert.equal(spost.length, 1);
  assert.equal(spost[0]!.body, JSON.stringify({ status: "refuted", reason: "r", actor: "a" }));

  // empty refutedBy array admitted and sent as sent
  const e = toolOf({ answers: { resolve: { status: 200, body: { ...resolvedBody, refutedRelationshipIds: [], refutedSourceDocumentIds: [] } } } });
  const ep = parse(await call(e.tool, { findingId: FINDING_ID, status: "refuted", reason: "r", actor: "a", refutedBy: [] }));
  assert.deepEqual(ep.preview.refutedRelationshipIds, []);
  const ec = await call(e.tool, { findingId: FINDING_ID, status: "refuted", reason: "r", actor: "a", refutedBy: [], confirm: true, previewSha256: ep.preview.sha256 });
  assert.notEqual(ec.isError, true);
  const epost = e.requests.filter((r) => r.method === "POST");
  assert.equal(epost[0]!.body, JSON.stringify({ status: "refuted", reason: "r", actor: "a", refutedBy: [] }));
});

test("probe confirm six non-refuted statuses: body only {status}, ignored fields never travel, outcome:'refused' visible", async () => {
  for (const status of RESOLVE_STATUSES.filter((s) => s !== "refuted")) {
    const refusedBody = {
      outcome: "refused",
      findingId: FINDING_ID,
      status,
      reason: "already_resolved",
      resolvedAt: "2026-01-01T00:00:00.000Z",
      message: "already resolved",
      refutedRelationshipIds: [],
      refutedSourceDocumentIds: [],
    };
    const t = toolOf({ answers: { resolve: { status: 200, body: refusedBody } } });
    const preview = await call(t.tool, { findingId: FINDING_ID, status, reason: "ignored", actor: "ignored", refutedBy: ["rel-a"] });
    assert.notEqual(preview.isError, true, status);
    const p = parse(preview);
    assert.equal("reason" in p.preview, false, status);
    assert.equal("actor" in p.preview, false, status);
    assert.equal("refutedBy" in p.preview, false, status);
    assert.deepEqual(p.preview.refutedRelationshipIds, [], status);
    const result = await call(t.tool, { findingId: FINDING_ID, status, reason: "ignored", actor: "ignored", refutedBy: ["rel-a"], confirm: true, previewSha256: p.preview.sha256 });
    assert.notEqual(result.isError, true, status);
    const posts = t.requests.filter((r) => r.method === "POST");
    assert.equal(posts.length, 1, status);
    assert.equal(posts[0]!.body, JSON.stringify({ status }), status);
    assert.deepEqual(parse(result), refusedBody, `${status}: refused payload visible`);
    assert.equal(result.details && (result.details as any).outcome, "refused", status);
  }
});

test("probe upstream error mapping: 422/409/503 passthrough, 500 -> 502 ingest_service_error, unreachable -> 502 ingest_service_*", async () => {
  const run = async (ans: { resolve?: Answer; listing?: Answer }, params: Record<string, unknown> = {}) => {
    const t = toolOf({ answers: ans });
    if (params.confirm === true) {
      const preview = await call(t.tool, { findingId: FINDING_ID, status: "keep_both" });
      const previewSha256 = parse(preview).preview.sha256;
      return { t, result: await call(t.tool, { findingId: FINDING_ID, status: "keep_both", ...params, previewSha256 }) };
    }
    return { t, result: await call(t.tool, { findingId: FINDING_ID, status: "keep_both", ...params }) };
  };

  const r422 = await run({ resolve: { status: 422, body: { detail: "refuted requires at least one refutedBy relationship: refuted_by_required" } } }, { confirm: true });
  assert.equal(r422.result.isError, true);
  assert.deepEqual(parse(r422.result), { status: 422, detail: "refuted requires at least one refutedBy relationship: refuted_by_required" });
  assert.ok(textOf(r422.result).includes("refuted_by_required"));

  const r409 = await run({ resolve: { status: 409, body: { detail: "the finding carries no refutable claim: no_refutable_claim" } } }, { confirm: true });
  assert.equal(r409.result.isError, true);
  assert.deepEqual(parse(r409.result), { status: 409, detail: "the finding carries no refutable claim: no_refutable_claim" });

  const r503 = await run({ resolve: { status: 503, body: { code: "busy", detail: "try later" } } }, { confirm: true });
  assert.equal(r503.result.isError, true);
  assert.deepEqual(parse(r503.result), { status: 503, code: "busy", detail: "try later" });

  const r500 = await run({ resolve: { status: 500, body: { code: "boom", detail: "internal" } } }, { confirm: true });
  assert.equal(r500.result.isError, true);
  assert.deepEqual(parse(r500.result), { status: 502, code: "ingest_service_error", detail: "the ingest service answered 500" });

  const net = await run({ resolve: { throw: new TypeError("fetch failed") } }, { confirm: true });
  assert.equal(net.result.isError, true);
  assert.equal(parse(net.result).status, 502);
  assert.equal(parse(net.result).code, "ingest_service_network");

  const timeoutErr = new Error("timed out");
  timeoutErr.name = "TimeoutError";
  const to = await run({ resolve: { throw: timeoutErr } }, { confirm: true });
  assert.equal(to.result.isError, true);
  assert.equal(parse(to.result).status, 502);
  assert.equal(parse(to.result).code, "ingest_service_timeout");

  const l404 = await run({ listing: { status: 404, body: { code: "stack_not_found", detail: "no stack" } } });
  assert.equal(l404.result.isError, true);
  assert.deepEqual(parse(l404.result), { status: 404, code: "stack_not_found", detail: "no stack" });
  assert.equal(l404.t.requests.some((r) => r.method === "POST"), false);

  const l500 = await run({ listing: { status: 500, body: { error: "boom" } } });
  assert.equal(l500.result.isError, true);
  assert.deepEqual(parse(l500.result), { status: 502, code: "ingest_service_error", detail: "the ingest service answered 500" });

  // no ingest client configured -> 503 ingest_not_configured for preview and confirm
  const noIngest = toolOf({ withoutIngest: true });
  const np = await call(noIngest.tool, { findingId: FINDING_ID, status: "keep_both" });
  assert.equal(np.isError, true);
  assert.deepEqual(parse(np), { status: 503, code: "ingest_not_configured", detail: NOT_CONFIGURED_DETAIL });
  const nc = await call(noIngest.tool, { findingId: FINDING_ID, status: "keep_both", confirm: true, previewSha256: sha({ stackId: STACK, findingId: FINDING_ID, status: "keep_both" }) });
  assert.equal(nc.isError, true);
  assert.deepEqual(parse(nc), { status: 503, code: "ingest_not_configured", detail: NOT_CONFIGURED_DETAIL });
  assert.deepEqual(noIngest.requests, []);
});

// ---------- VALIDATION ----------

test("probe validation mirrors BFF codes before any upstream call (invalid_status, invalid_reason, invalid_actor, invalid_refuted_by, blank findingId)", async () => {
  const statusCases: Array<[string, unknown]> = [
    ["uppercase", "KEEP_BOTH"],
    ["untrimmed", " keep_both"],
    ["unknown", "reported"],
    ["empty", ""],
    ["number", 7],
    ["missing", undefined],
  ];
  for (const [label, status] of statusCases) {
    const t = toolOf();
    const params: Record<string, unknown> = { findingId: FINDING_ID };
    if (status !== undefined) params.status = status;
    const r = await call(t.tool, params);
    assert.equal(r.isError, true, label);
    const p = parse(r);
    assert.equal(p.status, 400, label);
    assert.equal(p.code, "invalid_status", label);
    assert.equal(
      p.detail,
      `status must be exactly "keep_both", "mark_disputed", "supersede", "reject_claim", "request_more_evidence", "human_review" or "refuted" (case-sensitive, untrimmed), got ${JSON.stringify(status) ?? "undefined"}`,
      label,
    );
    assert.deepEqual(t.requests, [], `${label}: zero calls`);
  }

  const refutedCases: Array<[string, Record<string, unknown>, string, string]> = [
    ["missing reason", { status: "refuted", actor: "a" }, "invalid_reason", "reason must be a non-blank string"],
    ["blank reason", { status: "refuted", reason: " \t ", actor: "a" }, "invalid_reason", "reason must be a non-blank string"],
    ["non-string reason", { status: "refuted", reason: 1, actor: "a" }, "invalid_reason", "reason must be a non-blank string"],
    ["missing actor", { status: "refuted", reason: "r" }, "invalid_actor", "actor must be a non-blank string"],
    ["blank actor", { status: "refuted", reason: "r", actor: "  " }, "invalid_actor", "actor must be a non-blank string"],
    ["refutedBy string", { status: "refuted", reason: "r", actor: "a", refutedBy: "rel-a" }, "invalid_refuted_by", "refutedBy must be an array of strings"],
    ["refutedBy mixed", { status: "refuted", reason: "r", actor: "a", refutedBy: ["rel-a", 2] }, "invalid_refuted_by", "refutedBy must be an array of strings"],
    ["refutedBy null", { status: "refuted", reason: "r", actor: "a", refutedBy: null }, "invalid_refuted_by", "refutedBy must be an array of strings"],
    ["refutedBy object", { status: "refuted", reason: "r", actor: "a", refutedBy: { id: "rel-a" } }, "invalid_refuted_by", "refutedBy must be an array of strings"],
  ];
  for (const [label, extra, code, detail] of refutedCases) {
    const t = toolOf();
    const r = await call(t.tool, { findingId: FINDING_ID, ...extra });
    assert.equal(r.isError, true, label);
    const p = parse(r);
    assert.equal(p.status, 400, label);
    assert.equal(p.code, code, label);
    assert.equal(p.detail, detail, label);
    assert.deepEqual(t.requests, [], `${label}: zero calls`);
  }

  // validation precedes digest check
  const t = toolOf();
  const pre = await call(t.tool, { findingId: FINDING_ID, status: "refuted", reason: " ", actor: "a", confirm: true, previewSha256: "0".repeat(64) });
  assert.equal(pre.isError, true);
  assert.equal(parse(pre).code, "invalid_reason");
  assert.deepEqual(t.requests, []);

  // blank/absent/non-string findingId refuses readably with zero calls
  for (const findingId of [undefined, "", "   ", 42]) {
    const b = toolOf();
    const params: Record<string, unknown> = { status: "mark_disputed" };
    if (findingId !== undefined) params.findingId = findingId;
    const r = await call(b.tool, params);
    assert.equal(r.isError, true, String(findingId));
    assert.match(textOf(r), /findingId/i);
    assert.deepEqual(b.requests, [], `${String(findingId)}: zero calls`);
  }

  // extra stackId/userId inputs ignored; ALS scopes path
  const inj = toolOf();
  const ip = parse(await call(inj.tool, { findingId: FINDING_ID, status: "mark_disputed", stackId: "evil", userId: "mallory" }));
  assert.equal(inj.requests[0]!.path, `/stacks/${STACK}/contradictions`);
  const ic = await call(inj.tool, { findingId: FINDING_ID, status: "mark_disputed", stackId: "evil", userId: "mallory", confirm: true, previewSha256: ip.preview.sha256 });
  assert.notEqual(ic.isError, true, textOf(ic));
  assert.equal(inj.requests.filter((r) => r.method === "POST")[0]!.path, `/stacks/${STACK}/contradictions/${encodeURIComponent(FINDING_ID)}/resolve`);
});

// ---------- OBSERVABILITY / LABELS / RUNTIME ----------

test("probe observability: exact allowlist, label, and preview result reaches onToolResult with JSON payload", async () => {
  assert.deepEqual([...TOOLS_WITH_OBSERVABLE_RESULT].sort(), [
    "accept_finding",
    "ingest_markdown",
    "list_stacks",
    "replace_document",
    "resolve_contradiction",
    "resolve_contradiction_block",
  ]);
  assert.equal(toolLabel("resolve_contradiction"), "Resolving a contradiction");
  assert.equal(toolLabel("accept_finding"), "Accepting a finding");
  assert.equal(toolLabel("resolve_contradiction_block"), "Resolving a contradiction block");

  const agentDir = tmp("t3-obs-agent-");
  mkdirSync(agentDir, { recursive: true });
  writeFileSync(join(agentDir, "models.json"), JSON.stringify({ providers: {} }), "utf8");
  writeFileSync(join(agentDir, "auth.json"), JSON.stringify({}), "utf8");
  const runtimeWs = tmp("t3-obs-ws-");

  const requests: Array<{ method: string; path: string }> = [];
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = input instanceof Request ? input.url : String(input);
    const method = init?.method ?? "GET";
    const path = new URL(url).pathname;
    requests.push({ method, path });
    if (method === "GET" && path === `/stacks/${STACK}/contradictions`) {
      return new Response(JSON.stringify([FINDING]), { status: 200, headers: { "content-type": "application/json" } });
    }
    throw new Error(`unexpected upstream ${method} ${url}`);
  }) as typeof fetch;

  const runtime = await TenantRuntime.create({
    tenant: { id: "t3-obs", mcpServers: [], exposedMcpTools: [], scopes: [] },
    agentDir,
    workspaceDir: runtimeWs,
    systemPrompt: "probe assistant",
    capabilities: { readTools: true, skills: false },
    grantAllTools: true,
    resolveContradiction: { ingest: new IngestClient({ baseUrl: "http://ingest.obs", timeoutMs: 1500, fetchImpl }) },
  });
  const providerId = "t3-obs-faux";
  const faux = fauxProvider({ provider: providerId, models: [{ id: "t3-obs-model", contextWindow: 100_000, maxTokens: 4096 }] });
  runtime.modelRuntime.registerNativeProvider(faux.provider);
  const model = runtime.modelRuntime.getModel(providerId, "t3-obs-model");
  assert.ok(model);
  faux.setResponses([
    fauxAssistantMessage(fauxToolCall("resolve_contradiction", { findingId: FINDING_ID, status: "human_review" }), { stopReason: "toolUse" }),
    fauxAssistantMessage("done"),
  ]);
  const observed: Array<{ tool: string; text: string; isError: boolean }> = [];
  try {
    const result = await withRequestContext({ stackId: STACK, userId: "probe-user" }, () =>
      runTurn({
        runtime,
        store: new MemoryEntryStore(),
        conversationId: "t3-obs-conv",
        message: "preview resolution",
        workspaceDir: runtimeWs,
        agentDir,
        model,
        thinkingLevel: "off",
        hooks: { onToolResult: (tool, text, isError) => observed.push({ tool, text, isError }) },
      }),
    );
    assert.equal(result.outcome, "ok", result.errorMessage);
    assert.equal(observed.length, 1);
    assert.equal(observed[0]!.tool, "resolve_contradiction");
    assert.equal(observed[0]!.isError, false);
    const payload = JSON.parse(observed[0]!.text);
    assert.equal(payload.requires_confirmation, true);
    assert.equal(payload.preview.findingId, FINDING_ID);
    assert.equal(payload.preview.status, "human_review");
    assert.match(payload.preview.sha256, /^[0-9a-f]{64}$/);
    assert.deepEqual(requests, [{ method: "GET", path: `/stacks/${STACK}/contradictions` }]);
  } finally {
    await runtime.close();
  }
});
