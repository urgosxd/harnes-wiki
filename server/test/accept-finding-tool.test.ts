import { after, test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { agentToolNames, createAgentTools } from "../src/pi/agent-tools.ts";
import type { AcceptFindingDeps } from "../src/pi/accept-finding-tool.ts";
import { toolLabel } from "../src/pi/activity.ts";
import { TOOLS_WITH_OBSERVABLE_RESULT } from "../src/pi/session-factory.ts";
import { TenantRuntime } from "../src/pi/tenant-runtime.ts";
import { withRequestContext } from "../src/pi/stack-context.ts";
import { NOT_CONFIGURED_DETAIL } from "../src/api/document-id-resolution.ts";
import { IngestClient } from "../src/ingest/client.ts";

// The local `accept_finding` tool driven through real createAgentTools wiring and the real
// IngestClient over a recording fetchImpl (no client method is mocked, no module mocking).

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
const workspaceDir = tempDir("accept-finding-tool-");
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
  affectedRelationshipIds: ["rel-1"],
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
  affectedRelationshipIds: ["rel-1"],
  refutedRelationshipIds: [],
};

const ACCEPTED_BODY = {
  outcome: "accepted",
  findingId: FINDING_ID,
  rule: "contradiction",
  reason: "accepted_by_human",
  findingCount: 3,
  acceptedCount: 2,
  message: "Finding 'f1' accepted",
};

const REFUSED_BODY = {
  outcome: "refused",
  findingId: FINDING_ID,
  rule: "contradiction",
  reason: "already_resolved",
  findingCount: 4,
  acceptedCount: 1,
  message: "Finding 'f1' already resolved",
};

const textOf = (result: ToolResult): string =>
  result.content.filter((b) => b.type === "text").map((b) => b.text ?? "").join("");

const digestOf = (action: Record<string, unknown>): string =>
  createHash("sha256").update(JSON.stringify(action), "utf8").digest("hex");

const ACCEPT_SHA = digestOf({ stackId: STACK, findingId: FINDING_ID });

/**
 * The REAL `IngestClient` over a recording `fetchImpl`. Every request is recorded verbatim so
 * the tests prove that preview only reads the listing, confirm never re-reads it, and the
 * POST carries no body bytes at all.
 */
function recordingFetch(answers: { listing?: FetchAnswer; accept?: FetchAnswer } = {}) {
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
    if (method === "GET" && /^\/stacks\/[^/]+\/contradictions$/.test(parsed.pathname)) {
      answer = answers.listing ?? { kind: "response", status: 200, body: [FINDING] };
    } else if (method === "POST" && /^\/stacks\/[^/]+\/findings\/[^/]+\/accept$/.test(parsed.pathname)) {
      answer = answers.accept ?? { kind: "response", status: 200, body: ACCEPTED_BODY };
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

function setup(options: { answers?: Parameters<typeof recordingFetch>[0]; withoutIngest?: boolean } = {}) {
  const upstream = recordingFetch(options.answers ?? {});
  const ingest = options.withoutIngest === true
    ? undefined
    : new IngestClient({ baseUrl: "http://ingest.test", timeoutMs: 2000, fetchImpl: upstream.fetchImpl });
  const deps: AcceptFindingDeps = { ingest };
  const agentOptions = { workspaceDir, grantAllTools: true, acceptFinding: deps };
  const mounted = createAgentTools(agentOptions) as unknown as ToolLike[];
  const tool = mounted.find((candidate) => candidate.name === "accept_finding");
  assert.ok(tool, "accept_finding must be mounted when the write grant is on and deps are supplied");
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

test("the write gate mounts accept_finding only with grantAllTools and deps, in createAgentTools, agentToolNames and TenantRuntime (S3/S5/S11)", async () => {
  const defaults = (createAgentTools({ workspaceDir }) as unknown as ToolLike[]).map((t) => t.name);
  assert.deepEqual(defaults, ["read", "grep", "find", "ls"]);
  assert.equal(agentToolNames({ workspaceDir }).includes("accept_finding"), false);

  const { deps, agentOptions, tool } = setup();
  assert.equal(tool.name, "accept_finding");
  const grantOnly = (createAgentTools({ workspaceDir, grantAllTools: true }) as unknown as ToolLike[]).map((t) => t.name);
  assert.equal(grantOnly.includes("accept_finding"), false, "the grant alone mounts nothing without deps");
  const depsOnly = (createAgentTools({ workspaceDir, acceptFinding: deps }) as unknown as ToolLike[]).map((t) => t.name);
  assert.equal(depsOnly.includes("accept_finding"), false, "deps alone mount nothing without the grant");
  assert.equal(agentToolNames({ workspaceDir, acceptFinding: deps }).includes("accept_finding"), false);
  assert.equal(agentToolNames(agentOptions).includes("accept_finding"), true);

  const offOptions = { ...agentOptions, grantAllTools: false };
  assert.equal((createAgentTools(offOptions) as unknown as ToolLike[]).some((t) => t.name === "accept_finding"), false);
  assert.equal(agentToolNames(offOptions).includes("accept_finding"), false);

  const agentDir = tempDir("accept-finding-agent-");
  mkdirSync(agentDir, { recursive: true });
  writeFileSync(join(agentDir, "models.json"), JSON.stringify({ providers: {} }), "utf8");
  writeFileSync(join(agentDir, "auth.json"), JSON.stringify({}), "utf8");
  const runtimeWs = tempDir("accept-finding-ws-");

  const tenant = { id: "gate-tenant", mcpServers: [], exposedMcpTools: [], scopes: [] };
  const shared = {
    tenant,
    agentDir,
    workspaceDir: runtimeWs,
    systemPrompt: "test",
    capabilities: { readTools: true, skills: false },
    acceptFinding: deps,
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
    assert.equal(granted.toolNames.includes("accept_finding"), true);
    assert.equal(granted.builtinTools.some((t) => t.name === "accept_finding"), true);
    assert.equal(readOnly.toolNames.includes("accept_finding"), false, "read-only grant hides it");
    assert.equal(readOnly.builtinTools.some((t) => t.name === "accept_finding"), false);
    assert.equal(defaulted.toolNames.includes("accept_finding"), false, "the gate defaults off");
    assert.equal(noDeps.toolNames.includes("accept_finding"), false, "missing deps mount nothing");
  } finally {
    await Promise.all([granted.close(), readOnly.close(), defaulted.close(), noDeps.close()]);
  }

  assert.equal(TOOLS_WITH_OBSERVABLE_RESULT.has("accept_finding"), true);
  assert.equal(toolLabel("accept_finding"), "Accepting a finding");
  assert.notEqual(toolLabel("accept_finding"), "Using a tool");

  const props = Object.keys(tool.parameters?.properties ?? {});
  assert.equal(props.includes("stackId"), false);
  assert.equal(props.includes("userId"), false);
  assert.deepEqual(props.sort(), ["confirm", "findingId", "previewSha256"]);
  assert.deepEqual([...(tool.parameters?.required ?? [])].sort(), ["findingId"]);
});

test("missing or blank ALS identity refuses preview and confirm with zero upstream calls (S3/S11)", async () => {
  const { tool, upstream } = setup();
  const contexts: Array<Context | null> = [
    null,
    { stackId: STACK },
    { userId: USER },
    { stackId: "   ", userId: USER },
    { stackId: STACK, userId: "  " },
    { stackId: "", userId: "" },
  ];
  for (const context of contexts) {
    const preview = await callWith(tool, { findingId: FINDING_ID }, context);
    assert.equal(preview.isError, true, `preview ctx=${JSON.stringify(context)}`);
    assert.match(textOf(preview), /nothing was written or sent/i);
    const confirm = await callWith(
      tool,
      { findingId: FINDING_ID, confirm: true, previewSha256: ACCEPT_SHA },
      context,
    );
    assert.equal(confirm.isError, true, `confirm ctx=${JSON.stringify(context)}`);
    assert.match(textOf(confirm), /nothing was written or sent/i);
  }
  assert.deepEqual(upstream.requests, []);
});

test("preview without confirm reads the listing only, writes nothing, and returns the exact preview JSON with digest (S3/S11)", async () => {
  for (const extra of [{}, { confirm: false }]) {
    const { upstream, tool } = setup();
    const result = await callWith(tool, { findingId: FINDING_ID, ...extra });
    assert.notEqual(result.isError, true, textOf(result));
    assert.equal(upstream.requests.some((r) => r.method === "POST"), false, "preview sends no POST");
    assert.deepEqual(
      upstream.requests.map((r) => `${r.method} ${r.path}`),
      [`GET /stacks/${STACK}/contradictions`],
      "preview reads the listing once",
    );
    const payload = {
      requires_confirmation: true,
      preview: {
        findingId: FINDING_ID,
        finding: FINDING_SUMMARY,
        effect: "Accepting records the acceptance decision for this finding; no graph edges are retired.",
        sha256: ACCEPT_SHA,
      },
    };
    assert.equal(textOf(result), JSON.stringify(payload, null, 2));
    assert.equal(result.content.length, 1);
    assert.deepEqual(JSON.parse(textOf(result)), payload);
    assert.deepEqual(result.details, payload);
    assert.equal((payload.preview.finding as Record<string, unknown>).providerExtraField, undefined);
  }
});

test("preview finding lookup errors: 404 finding_not_found with zero writes, listing errors mapped (S3/S11)", async () => {
  const missing = setup({ answers: { listing: { kind: "response", status: 200, body: [{ ...FINDING, findingId: "other" }] } } });
  const r404 = await callWith(missing.tool, { findingId: FINDING_ID });
  assert.equal(r404.isError, true);
  assert.deepEqual(JSON.parse(textOf(r404)), {
    status: 404,
    code: "finding_not_found",
    detail:
      `Finding '${FINDING_ID}' is not in this Stack's contradiction listing, so accept_finding has ` +
      "nothing to accept. Pass a findingId from the listing and ask again; nothing was written or sent.",
  });
  assert.equal(missing.upstream.requests.some((r) => r.method === "POST"), false);

  const listing404 = setup({ answers: { listing: { kind: "response", status: 404, body: { code: "stack_not_found", detail: "no stack" } } } });
  const rl404 = await callWith(listing404.tool, { findingId: FINDING_ID });
  assert.equal(rl404.isError, true);
  assert.deepEqual(JSON.parse(textOf(rl404)), { status: 404, code: "stack_not_found", detail: "no stack" });

  const listing503 = setup({ answers: { listing: { kind: "response", status: 503, body: { code: "busy", detail: "try later" } } } });
  const rl503 = await callWith(listing503.tool, { findingId: FINDING_ID });
  assert.equal(rl503.isError, true);
  assert.deepEqual(JSON.parse(textOf(rl503)), { status: 503, code: "busy", detail: "try later" });

  const listing500 = setup({ answers: { listing: { kind: "response", status: 500, body: { error: "boom" } } } });
  const rl500 = await callWith(listing500.tool, { findingId: FINDING_ID });
  assert.equal(rl500.isError, true);
  assert.deepEqual(JSON.parse(textOf(rl500)), {
    status: 502,
    code: "ingest_service_error",
    detail: "the ingest service answered 500",
  });

  const net = setup({ answers: { listing: { kind: "throw", error: new TypeError("fetch failed") } } });
  const rnet = await callWith(net.tool, { findingId: FINDING_ID });
  assert.equal(rnet.isError, true);
  assert.equal(JSON.parse(textOf(rnet)).status, 502);
  assert.equal(JSON.parse(textOf(rnet)).code, "ingest_service_network");
});

test("digest binds stackId and findingId; missing, blank or wrong previewSha256 refuses with zero upstream calls (S3/S11)", async () => {
  const stackVariant = setup({
    answers: { listing: { kind: "response", status: 200, body: [{ ...FINDING, stackId: "stack-other" }] } },
  });
  const otherStack = await callWith(stackVariant.tool, { findingId: FINDING_ID }, { stackId: "stack-other", userId: USER });
  assert.notEqual(otherStack.isError, true, textOf(otherStack));
  assert.equal(JSON.parse(textOf(otherStack)).preview.sha256, digestOf({ stackId: "stack-other", findingId: FINDING_ID }));
  assert.notEqual(JSON.parse(textOf(otherStack)).preview.sha256, ACCEPT_SHA);

  const findingVariant = setup({
    answers: { listing: { kind: "response", status: 200, body: [{ ...FINDING, findingId: "f2" }] } },
  });
  const otherFinding = await callWith(findingVariant.tool, { findingId: "f2" });
  assert.notEqual(otherFinding.isError, true, textOf(otherFinding));
  assert.notEqual(JSON.parse(textOf(otherFinding)).preview.sha256, ACCEPT_SHA);

  const cases: Array<[string, Record<string, unknown>, string]> = [
    ["missing", {}, "(missing)"],
    ["blank", { previewSha256: "   " }, "(missing)"],
    ["wrong", { previewSha256: "f".repeat(64) }, "f".repeat(64)],
    ["non-string", { previewSha256: 7 }, "(missing)"],
    ["other-action", { previewSha256: digestOf({ stackId: STACK, findingId: "f2" }) }, digestOf({ stackId: STACK, findingId: "f2" })],
  ];
  for (const [label, extra, received] of cases) {
    const { tool, upstream } = setup();
    const result = await callWith(tool, { findingId: FINDING_ID, confirm: true, ...extra });
    assert.equal(result.isError, true, label);
    const message = textOf(result);
    assert.ok(message.includes(ACCEPT_SHA), `${label}: names the expected digest`);
    assert.ok(message.includes(received), `${label}: names the received digest`);
    assert.match(message, /Call it without confirm to get the preview/i);
    assert.match(message, /nothing was written or sent/i);
    assert.deepEqual(upstream.requests, [], `${label}: zero upstream calls`);
  }
});

test("confirm POSTs to /stacks/:stackId/findings/:findingId/accept with zero body bytes and returns the real payload (S3/S11)", async () => {
  for (const body of [ACCEPTED_BODY, REFUSED_BODY]) {
    const { tool, upstream } = setup({ answers: { accept: { kind: "response", status: 200, body } } });
    const result = await callWith(tool, { findingId: FINDING_ID, confirm: true, previewSha256: ACCEPT_SHA });
    assert.notEqual(result.isError, true, textOf(result));
    const posts = upstream.requests.filter((r) => r.method === "POST");
    assert.equal(posts.length, 1);
    assert.equal(posts[0]!.path, `/stacks/${STACK}/findings/${FINDING_ID}/accept`);
    assert.equal(posts[0]!.headers["content-type"], undefined, "no JSON content-type is invented");
    assert.equal(posts[0]!.bodyText, undefined, "the accept POST carries zero body bytes");
    assert.equal(upstream.requests.length, 1, "confirm never re-reads the listing");
    assert.deepEqual(JSON.parse(textOf(result)), body);
    assert.deepEqual(result.details, body);
    assert.equal(textOf(result), JSON.stringify(body, null, 2));
    assert.equal(result.content.length, 1);
  }
});

test("confirm encodes the findingId as one path segment (S3/S11)", async () => {
  const odd = "kgf:row/with space";
  const requests: RecordedRequest[] = [];
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = input instanceof Request ? input.url : String(input);
    const method = init?.method ?? "GET";
    const parsed = new URL(url);
    requests.push({
      method,
      url,
      path: parsed.pathname,
      headers: {},
      bodyText: typeof init?.body === "string" ? init.body : undefined,
    });
    if (method === "GET" && parsed.pathname === `/stacks/${STACK}/contradictions`) {
      return new Response(JSON.stringify([{ ...FINDING, findingId: odd }]), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    if (method === "POST" && parsed.pathname === `/stacks/${STACK}/findings/${encodeURIComponent(odd)}/accept`) {
      return new Response(JSON.stringify({ ...ACCEPTED_BODY, findingId: odd }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    throw new Error(`unexpected ${method} ${url}`);
  }) as typeof fetch;
  const ingest = new IngestClient({ baseUrl: "http://ingest.test", timeoutMs: 2000, fetchImpl });
  const mounted = createAgentTools({
    workspaceDir,
    grantAllTools: true,
    acceptFinding: { ingest },
  }) as unknown as ToolLike[];
  const tool = mounted.find((candidate) => candidate.name === "accept_finding");
  assert.ok(tool);
  const preview = await callWith(tool, { findingId: odd });
  assert.notEqual(preview.isError, true, textOf(preview));
  const digest = JSON.parse(textOf(preview)).preview.sha256 as string;
  const confirm = await callWith(tool, { findingId: odd, confirm: true, previewSha256: digest });
  assert.notEqual(confirm.isError, true, textOf(confirm));
  const post = requests.find((r) => r.method === "POST");
  assert.ok(post);
  assert.equal(post.url, `http://ingest.test/stacks/${STACK}/findings/${encodeURIComponent(odd)}/accept`);
});

test("confirm upstream errors map like resolve_contradiction: 422/409/503 passthrough, 500 -> 502, unreachable -> 502 (S3/S11)", async () => {
  const run = async (answer?: FetchAnswer) => {
    const t = setup(answer === undefined ? {} : { answers: { accept: answer } });
    return callWith(t.tool, { findingId: FINDING_ID, confirm: true, previewSha256: ACCEPT_SHA });
  };

  const r422 = await run({ kind: "response", status: 422, body: { code: "invalid_request", detail: "no such finding" } });
  assert.equal(r422.isError, true);
  assert.deepEqual(JSON.parse(textOf(r422)), { status: 422, code: "invalid_request", detail: "no such finding" });

  const r409 = await run({ kind: "response", status: 409, body: { detail: "already accepted" } });
  assert.equal(r409.isError, true);
  assert.deepEqual(JSON.parse(textOf(r409)), { status: 409, detail: "already accepted" });

  const r503 = await run({ kind: "response", status: 503, body: { code: "busy", detail: "try later" } });
  assert.equal(r503.isError, true);
  assert.deepEqual(JSON.parse(textOf(r503)), { status: 503, code: "busy", detail: "try later" });

  const r500 = await run({ kind: "response", status: 500, body: { code: "boom", detail: "internal" } });
  assert.equal(r500.isError, true);
  assert.deepEqual(JSON.parse(textOf(r500)), {
    status: 502,
    code: "ingest_service_error",
    detail: "the ingest service answered 500",
  });

  const net = await run({ kind: "throw", error: new TypeError("fetch failed") });
  assert.equal(net.isError, true);
  assert.equal(JSON.parse(textOf(net)).status, 502);
  assert.match(JSON.parse(textOf(net)).code, /^ingest_service_/);
  assert.equal(JSON.parse(textOf(net)).code, "ingest_service_network");

  const timeoutErr = new Error("timed out");
  timeoutErr.name = "TimeoutError";
  const timeout = await run({ kind: "throw", error: timeoutErr });
  assert.equal(timeout.isError, true);
  assert.equal(JSON.parse(textOf(timeout)).status, 502);
  assert.equal(JSON.parse(textOf(timeout)).code, "ingest_service_timeout");

  // The confirmed 2xx result is returned even when the body is not a record.
  const scalar = setup({ answers: { accept: { kind: "response", status: 200, body: "ok" } } });
  const rs = await callWith(scalar.tool, { findingId: FINDING_ID, confirm: true, previewSha256: ACCEPT_SHA });
  assert.notEqual(rs.isError, true);
  assert.deepEqual(rs.details, { body: "ok" });
});

test("local validation: blank findingId refuses readably with zero calls; extra stackId/userId are ignored (S3/S11)", async () => {
  for (const findingId of [undefined, "", "   ", 42]) {
    const { tool, upstream } = setup();
    const params: Record<string, unknown> = {};
    if (findingId !== undefined) params.findingId = findingId;
    const result = await callWith(tool, params);
    assert.equal(result.isError, true, String(findingId));
    assert.match(textOf(result), /findingId/i);
    assert.match(textOf(result), /nothing was written or sent/i);
    assert.deepEqual(upstream.requests, [], `${String(findingId)}: zero upstream calls`);
  }

  const injected = setup();
  const preview = await callWith(injected.tool, { findingId: FINDING_ID, stackId: "evil", userId: "mallory" });
  assert.notEqual(preview.isError, true, textOf(preview));
  assert.equal(injected.upstream.requests[0]!.path, `/stacks/${STACK}/contradictions`);
  const confirm = await callWith(injected.tool, {
    findingId: FINDING_ID,
    stackId: "evil",
    userId: "mallory",
    confirm: true,
    previewSha256: ACCEPT_SHA,
  });
  assert.notEqual(confirm.isError, true, textOf(confirm));
  assert.equal(injected.upstream.requests.filter((r) => r.method === "POST")[0]!.path, `/stacks/${STACK}/findings/${FINDING_ID}/accept`);
});

test("no ingest client configured refuses preview and confirm with 503 ingest_not_configured and zero calls (S3/S11)", async () => {
  const { tool, upstream } = setup({ withoutIngest: true });
  const preview = await callWith(tool, { findingId: FINDING_ID });
  assert.equal(preview.isError, true);
  assert.deepEqual(JSON.parse(textOf(preview)), {
    status: 503,
    code: "ingest_not_configured",
    detail: NOT_CONFIGURED_DETAIL,
  });
  const confirm = await callWith(tool, { findingId: FINDING_ID, confirm: true, previewSha256: ACCEPT_SHA });
  assert.equal(confirm.isError, true);
  assert.deepEqual(JSON.parse(textOf(confirm)), {
    status: 503,
    code: "ingest_not_configured",
    detail: NOT_CONFIGURED_DETAIL,
  });
  assert.deepEqual(upstream.requests, []);
});
