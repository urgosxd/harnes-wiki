import { after, test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { agentToolNames, createAgentTools } from "../src/pi/agent-tools.ts";
import type { ResolveContradictionBlockDeps } from "../src/pi/resolve-contradiction-block-tool.ts";
import { toolLabel } from "../src/pi/activity.ts";
import { TOOLS_WITH_OBSERVABLE_RESULT } from "../src/pi/session-factory.ts";
import { TenantRuntime } from "../src/pi/tenant-runtime.ts";
import { withRequestContext } from "../src/pi/stack-context.ts";
import { NOT_CONFIGURED_DETAIL } from "../src/api/document-id-resolution.ts";
import { IngestClient } from "../src/ingest/client.ts";

// The local `resolve_contradiction_block` tool driven through real createAgentTools wiring and
// the real IngestClient over a recording fetchImpl (no client method is mocked, no module mocking).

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
  search: string;
  headers: Record<string, string>;
  bodyText: string | undefined;
};

const tempDirs: string[] = [];
function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}
const workspaceDir = tempDir("resolve-contradiction-block-tool-");
after(() => {
  for (const dir of tempDirs) rmSync(dir, { recursive: true, force: true });
});

const USER = "alice";
const STACK = "stack-a";
const TOKEN = "block-token-1";
const FINDING_ID = "f1";

const BLOCK = {
  stackId: STACK,
  token: TOKEN,
  findingId: FINDING_ID,
  status: "open",
  note: "quarantined pending human review",
  createdAt: "2026-01-01T00:00:00.000Z",
  resolvedAt: null,
  providerExtraField: "not-in-summary",
};

const BLOCK_SUMMARY = {
  token: TOKEN,
  findingId: FINDING_ID,
  status: "open",
  note: "quarantined pending human review",
  createdAt: "2026-01-01T00:00:00.000Z",
  resolvedAt: null,
};

const RESOLVED_BODY = {
  outcome: "resolved",
  token: TOKEN,
  findingId: FINDING_ID,
  status: "justified",
  reason: "human confirmed the block",
  note: null,
  resolvedAt: "2026-01-03T00:00:00.000Z",
  message: "Block resolved as justified",
};

const REFUSED_BODY = {
  outcome: "refused",
  token: TOKEN,
  findingId: FINDING_ID,
  status: "rejected",
  reason: "already_resolved",
  note: null,
  resolvedAt: "2026-01-04T00:00:00.000Z",
  message: "Block already resolved",
};

const textOf = (result: ToolResult): string =>
  result.content.filter((b) => b.type === "text").map((b) => b.text ?? "").join("");

const digestOf = (action: Record<string, unknown>): string =>
  createHash("sha256").update(JSON.stringify(action), "utf8").digest("hex");

const ACTION = {
  stackId: STACK,
  token: TOKEN,
  resolution: "justified",
  reason: "human confirmed the block",
  actor: "dr who",
};
const BLOCK_SHA = digestOf(ACTION);

/**
 * The REAL `IngestClient` over a recording `fetchImpl`. Every request is recorded verbatim so
 * the tests prove that preview only reads block listings, confirm never re-reads them, and
 * the POST body is exactly `{resolution, reason, actor}`.
 */
function recordingFetch(
  answers: { open?: FetchAnswer; justified?: FetchAnswer; rejected?: FetchAnswer; resolve?: FetchAnswer } = {},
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
    const record: RecordedRequest = {
      method,
      url,
      path: parsed.pathname,
      search: parsed.search,
      headers,
      bodyText: typeof init?.body === "string" ? init.body : undefined,
    };
    requests.push(record);

    let answer: FetchAnswer | undefined;
    if (method === "GET" && /^\/stacks\/[^/]+\/contradiction-blocks$/.test(parsed.pathname)) {
      if (parsed.search === "") answer = answers.open ?? { kind: "response", status: 200, body: [BLOCK] };
      else if (parsed.search === "?status=justified") answer = answers.justified ?? { kind: "response", status: 200, body: [] };
      else if (parsed.search === "?status=rejected") answer = answers.rejected ?? { kind: "response", status: 200, body: [] };
    } else if (method === "POST" && /^\/stacks\/[^/]+\/contradiction-blocks\/[^/]+\/resolve$/.test(parsed.pathname)) {
      answer = answers.resolve ?? { kind: "response", status: 200, body: RESOLVED_BODY };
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
  const deps: ResolveContradictionBlockDeps = { ingest };
  const agentOptions = { workspaceDir, grantAllTools: true, resolveContradictionBlock: deps };
  const mounted = createAgentTools(agentOptions) as unknown as ToolLike[];
  const tool = mounted.find((candidate) => candidate.name === "resolve_contradiction_block");
  assert.ok(tool, "resolve_contradiction_block must be mounted when the write grant is on and deps are supplied");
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

const VALID_PARAMS = {
  token: TOKEN,
  resolution: "justified",
  reason: "human confirmed the block",
  actor: "dr who",
};

test("the write gate mounts resolve_contradiction_block only with grantAllTools and deps, in createAgentTools, agentToolNames and TenantRuntime (S3/S5/S11)", async () => {
  const defaults = (createAgentTools({ workspaceDir }) as unknown as ToolLike[]).map((t) => t.name);
  assert.deepEqual(defaults, ["read", "grep", "find", "ls"]);
  assert.equal(agentToolNames({ workspaceDir }).includes("resolve_contradiction_block"), false);

  const { deps, agentOptions, tool } = setup();
  assert.equal(tool.name, "resolve_contradiction_block");
  const grantOnly = (createAgentTools({ workspaceDir, grantAllTools: true }) as unknown as ToolLike[]).map((t) => t.name);
  assert.equal(grantOnly.includes("resolve_contradiction_block"), false, "the grant alone mounts nothing without deps");
  const depsOnly = (createAgentTools({ workspaceDir, resolveContradictionBlock: deps }) as unknown as ToolLike[]).map((t) => t.name);
  assert.equal(depsOnly.includes("resolve_contradiction_block"), false, "deps alone mount nothing without the grant");
  assert.equal(agentToolNames({ workspaceDir, resolveContradictionBlock: deps }).includes("resolve_contradiction_block"), false);
  assert.equal(agentToolNames(agentOptions).includes("resolve_contradiction_block"), true);

  const offOptions = { ...agentOptions, grantAllTools: false };
  assert.equal(
    (createAgentTools(offOptions) as unknown as ToolLike[]).some((t) => t.name === "resolve_contradiction_block"),
    false,
  );
  assert.equal(agentToolNames(offOptions).includes("resolve_contradiction_block"), false);

  const agentDir = tempDir("resolve-block-agent-");
  mkdirSync(agentDir, { recursive: true });
  writeFileSync(join(agentDir, "models.json"), JSON.stringify({ providers: {} }), "utf8");
  writeFileSync(join(agentDir, "auth.json"), JSON.stringify({}), "utf8");
  const runtimeWs = tempDir("resolve-block-ws-");

  const tenant = { id: "gate-tenant", mcpServers: [], exposedMcpTools: [], scopes: [] };
  const shared = {
    tenant,
    agentDir,
    workspaceDir: runtimeWs,
    systemPrompt: "test",
    capabilities: { readTools: true, skills: false },
    resolveContradictionBlock: deps,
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
    assert.equal(granted.toolNames.includes("resolve_contradiction_block"), true);
    assert.equal(granted.builtinTools.some((t) => t.name === "resolve_contradiction_block"), true);
    assert.equal(readOnly.toolNames.includes("resolve_contradiction_block"), false, "read-only grant hides it");
    assert.equal(readOnly.builtinTools.some((t) => t.name === "resolve_contradiction_block"), false);
    assert.equal(defaulted.toolNames.includes("resolve_contradiction_block"), false, "the gate defaults off");
    assert.equal(noDeps.toolNames.includes("resolve_contradiction_block"), false, "missing deps mount nothing");
  } finally {
    await Promise.all([granted.close(), readOnly.close(), defaulted.close(), noDeps.close()]);
  }

  assert.equal(TOOLS_WITH_OBSERVABLE_RESULT.has("resolve_contradiction_block"), true);
  assert.equal(toolLabel("resolve_contradiction_block"), "Resolving a contradiction block");
  assert.notEqual(toolLabel("resolve_contradiction_block"), "Using a tool");

  const props = Object.keys(tool.parameters?.properties ?? {});
  assert.equal(props.includes("stackId"), false);
  assert.equal(props.includes("userId"), false);
  assert.deepEqual(props.sort(), ["actor", "confirm", "previewSha256", "reason", "resolution", "token"]);
  assert.deepEqual([...(tool.parameters?.required ?? [])].sort(), ["actor", "reason", "resolution", "token"]);
  const resolutionDescription = (tool.parameters?.properties?.resolution as { description?: string } | undefined)?.description ?? "";
  assert.ok(resolutionDescription.includes('"justified"'), "resolution description enumerates justified");
  assert.ok(resolutionDescription.includes('"rejected"'), "resolution description enumerates rejected");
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
    const preview = await callWith(tool, VALID_PARAMS, context);
    assert.equal(preview.isError, true, `preview ctx=${JSON.stringify(context)}`);
    assert.match(textOf(preview), /nothing was written or sent/i);
    const confirm = await callWith(tool, { ...VALID_PARAMS, confirm: true, previewSha256: BLOCK_SHA }, context);
    assert.equal(confirm.isError, true, `confirm ctx=${JSON.stringify(context)}`);
    assert.match(textOf(confirm), /nothing was written or sent/i);
  }
  assert.deepEqual(upstream.requests, []);
});

test("preview without confirm reads listings only, writes nothing, and returns the exact preview JSON with digest and effect (S3/S11)", async () => {
  const justified = setup();
  const result = await callWith(justified.tool, VALID_PARAMS);
  assert.notEqual(result.isError, true, textOf(result));
  assert.equal(justified.upstream.requests.some((r) => r.method === "POST"), false, "preview sends no POST");
  assert.deepEqual(
    justified.upstream.requests.map((r) => `${r.method} ${r.path}${r.search}`),
    [`GET /stacks/${STACK}/contradiction-blocks`],
    "preview reads the open listing once when the block is open",
  );
  const payload = {
    requires_confirmation: true,
    preview: {
      token: TOKEN,
      resolution: "justified",
      reason: "human confirmed the block",
      actor: "dr who",
      block: BLOCK_SUMMARY,
      effect:
        "justified LIFTS the quarantine: resolving this block as justified lifts it and releases the finding.",
      sha256: BLOCK_SHA,
    },
  };
  assert.equal(textOf(result), JSON.stringify(payload, null, 2));
  assert.equal(result.content.length, 1);
  assert.deepEqual(JSON.parse(textOf(result)), payload);
  assert.deepEqual(result.details, payload);
  assert.equal((payload.preview.block as Record<string, unknown>).providerExtraField, undefined);

  // confirm:false is still preview
  const explicitFalse = setup();
  const rFalse = await callWith(explicitFalse.tool, { ...VALID_PARAMS, confirm: false });
  assert.notEqual(rFalse.isError, true, textOf(rFalse));
  assert.equal(explicitFalse.upstream.requests.some((r) => r.method === "POST"), false);

  // rejected effect sustains the quarantine
  const rejected = setup();
  const rRejected = await callWith(rejected.tool, { ...VALID_PARAMS, resolution: "rejected" });
  assert.notEqual(rRejected.isError, true, textOf(rRejected));
  const rejectedPayload = JSON.parse(textOf(rRejected));
  assert.equal(
    rejectedPayload.preview.effect,
    "rejected SUSTAINS it: resolving this block as rejected sustains the quarantine and the finding stays quarantined.",
  );
  assert.match(rejectedPayload.preview.effect, /SUSTAINS/i);
  assert.equal(
    rejectedPayload.preview.sha256,
    digestOf({ ...ACTION, resolution: "rejected" }),
    "digest binds the resolution",
  );
  assert.equal(rejected.upstream.requests.some((r) => r.method === "POST"), false);
});

test("preview fallback reads justified/rejected listings read-only so a resolved block is visible; absent -> 404 block_not_found (S3/S11)", async () => {
  const resolvedBlock = { ...BLOCK, status: "justified", resolvedAt: "2026-01-02T00:00:00.000Z" };
  const viaJustified = setup({
    answers: {
      open: { kind: "response", status: 200, body: [] },
      justified: { kind: "response", status: 200, body: [resolvedBlock] },
    },
  });
  const r1 = await callWith(viaJustified.tool, VALID_PARAMS);
  assert.notEqual(r1.isError, true, textOf(r1));
  assert.deepEqual(
    viaJustified.upstream.requests.map((r) => `${r.method} ${r.path}${r.search}`),
    [
      `GET /stacks/${STACK}/contradiction-blocks`,
      `GET /stacks/${STACK}/contradiction-blocks?status=justified`,
    ],
    "fallback reads justified listing when the open listing lacks the token",
  );
  assert.deepEqual(JSON.parse(textOf(r1)).preview.block, {
    ...BLOCK_SUMMARY,
    status: "justified",
    resolvedAt: "2026-01-02T00:00:00.000Z",
  });
  assert.equal(viaJustified.upstream.requests.some((r) => r.method === "POST"), false);

  const rejectedBlock = { ...BLOCK, status: "rejected", resolvedAt: "2026-01-05T00:00:00.000Z" };
  const viaRejected = setup({
    answers: {
      open: { kind: "response", status: 200, body: [] },
      rejected: { kind: "response", status: 200, body: [rejectedBlock] },
    },
  });
  const r2 = await callWith(viaRejected.tool, { ...VALID_PARAMS, resolution: "rejected" });
  assert.notEqual(r2.isError, true, textOf(r2));
  assert.deepEqual(
    viaRejected.upstream.requests.map((r) => `${r.method} ${r.path}${r.search}`),
    [
      `GET /stacks/${STACK}/contradiction-blocks`,
      `GET /stacks/${STACK}/contradiction-blocks?status=justified`,
      `GET /stacks/${STACK}/contradiction-blocks?status=rejected`,
    ],
    "fallback reads rejected listing last when still absent",
  );
  assert.deepEqual(JSON.parse(textOf(r2)).preview.block, {
    ...BLOCK_SUMMARY,
    status: "rejected",
    resolvedAt: "2026-01-05T00:00:00.000Z",
  });

  const absent = setup({
    answers: {
      open: { kind: "response", status: 200, body: [] },
      justified: { kind: "response", status: 200, body: [] },
      rejected: { kind: "response", status: 200, body: [] },
    },
  });
  const r3 = await callWith(absent.tool, VALID_PARAMS);
  assert.equal(r3.isError, true);
  assert.deepEqual(JSON.parse(textOf(r3)), {
    status: 404,
    code: "block_not_found",
    detail:
      `Block '${TOKEN}' is not in this Stack's contradiction block listings, so ` +
      "resolve_contradiction_block has nothing to resolve. Pass a token from the listing and ask " +
      "again; nothing was written or sent.",
  });
  assert.equal(absent.upstream.requests.some((r) => r.method === "POST"), false);
});

test("preview listing upstream errors map like resolve_contradiction: 404/503 passthrough, 500 -> 502, unreachable -> 502 (S3/S11)", async () => {
  for (const [label, answer, expected] of [
    ["404", { kind: "response", status: 404, body: { code: "stack_not_found", detail: "no stack" } }, { status: 404, code: "stack_not_found", detail: "no stack" }],
    ["503", { kind: "response", status: 503, body: { code: "busy", detail: "try later" } }, { status: 503, code: "busy", detail: "try later" }],
    ["500", { kind: "response", status: 500, body: { error: "boom" } }, { status: 502, code: "ingest_service_error", detail: "the ingest service answered 500" }],
  ] as Array<[string, FetchAnswer, Record<string, unknown>]>) {
    const t = setup({ answers: { open: answer } });
    const result = await callWith(t.tool, VALID_PARAMS);
    assert.equal(result.isError, true, label);
    assert.deepEqual(JSON.parse(textOf(result)), expected, label);
    assert.equal(t.upstream.requests.some((r) => r.method === "POST"), false, label);
  }

  const net = setup({ answers: { open: { kind: "throw", error: new TypeError("fetch failed") } } });
  const rnet = await callWith(net.tool, VALID_PARAMS);
  assert.equal(rnet.isError, true);
  assert.equal(JSON.parse(textOf(rnet)).status, 502);
  assert.equal(JSON.parse(textOf(rnet)).code, "ingest_service_network");
});

test("digest binds stackId, token, resolution, reason and actor; missing, blank or wrong previewSha256 refuses with zero upstream calls (S3/S11)", async () => {
  const variants: Array<[string, Record<string, unknown>, { stackId: string; userId: string }, Parameters<typeof recordingFetch>[0]]> = [
    ["stack", VALID_PARAMS, { stackId: "stack-other", userId: USER }, { open: { kind: "response", status: 200, body: [{ ...BLOCK, stackId: "stack-other" }] } }],
    ["token", { ...VALID_PARAMS, token: "block-token-2" }, { stackId: STACK, userId: USER }, { open: { kind: "response", status: 200, body: [{ ...BLOCK, token: "block-token-2" }] } }],
    ["resolution", { ...VALID_PARAMS, resolution: "rejected" }, { stackId: STACK, userId: USER }, undefined],
    ["reason", { ...VALID_PARAMS, reason: "another reason" }, { stackId: STACK, userId: USER }, undefined],
    ["actor", { ...VALID_PARAMS, actor: "another actor" }, { stackId: STACK, userId: USER }, undefined],
  ];
  for (const [label, params, context, answers] of variants) {
    const t = setup(answers === undefined ? {} : { answers });
    const result = await callWith(t.tool, params, context);
    assert.notEqual(result.isError, true, `${label}: ${textOf(result)}`);
    const got = JSON.parse(textOf(result)).preview.sha256 as string;
    assert.match(got, /^[0-9a-f]{64}$/, label);
    assert.notEqual(got, BLOCK_SHA, `${label} must change sha256`);
  }

  const cases: Array<[string, Record<string, unknown>, string]> = [
    ["missing", {}, "(missing)"],
    ["blank", { previewSha256: "   " }, "(missing)"],
    ["wrong", { previewSha256: "f".repeat(64) }, "f".repeat(64)],
    ["non-string", { previewSha256: 7 }, "(missing)"],
    ["other-action", { previewSha256: digestOf({ ...ACTION, resolution: "rejected" }) }, digestOf({ ...ACTION, resolution: "rejected" })],
  ];
  for (const [label, extra, received] of cases) {
    const { tool, upstream } = setup();
    const result = await callWith(tool, { ...VALID_PARAMS, confirm: true, ...extra });
    assert.equal(result.isError, true, label);
    const message = textOf(result);
    assert.ok(message.includes(BLOCK_SHA), `${label}: names the expected digest`);
    assert.ok(message.includes(received), `${label}: names the received digest`);
    assert.match(message, /Call it without confirm to get the preview/i);
    assert.match(message, /nothing was written or sent/i);
    assert.deepEqual(upstream.requests, [], `${label}: zero upstream calls`);
  }
});

test("confirm POSTs exact JSON body {resolution, reason, actor} and returns the real payload, refused included (S3/S11)", async () => {
  for (const body of [RESOLVED_BODY, REFUSED_BODY]) {
    const { tool, upstream } = setup({ answers: { resolve: { kind: "response", status: 200, body } } });
    const result = await callWith(tool, { ...VALID_PARAMS, confirm: true, previewSha256: BLOCK_SHA });
    assert.notEqual(result.isError, true, textOf(result));
    const posts = upstream.requests.filter((r) => r.method === "POST");
    assert.equal(posts.length, 1);
    assert.equal(posts[0]!.path, `/stacks/${STACK}/contradiction-blocks/${TOKEN}/resolve`);
    assert.equal(posts[0]!.headers["content-type"], "application/json");
    assert.equal(
      posts[0]!.bodyText,
      JSON.stringify({ resolution: "justified", reason: "human confirmed the block", actor: "dr who" }),
      "exact JSON body with only the three contract fields",
    );
    assert.equal(upstream.requests.length, 1, "confirm never re-reads the listings");
    assert.deepEqual(JSON.parse(textOf(result)), body);
    assert.deepEqual(result.details, body);
    assert.equal(textOf(result), JSON.stringify(body, null, 2));
    assert.equal(result.content.length, 1);
  }
});

test("confirm preserves raw (untrimmed) reason and actor in the body and digest (S3/S11)", async () => {
  const params = { token: TOKEN, resolution: "rejected", reason: "  spaced reason  ", actor: "  spaced actor  " };
  const expectedSha = digestOf({ stackId: STACK, token: TOKEN, resolution: "rejected", reason: "  spaced reason  ", actor: "  spaced actor  " });
  const { tool, upstream } = setup();
  const preview = await callWith(tool, params);
  assert.notEqual(preview.isError, true, textOf(preview));
  const payload = JSON.parse(textOf(preview));
  assert.equal(payload.preview.reason, "  spaced reason  ");
  assert.equal(payload.preview.actor, "  spaced actor  ");
  assert.equal(payload.preview.sha256, expectedSha);
  const confirm = await callWith(tool, { ...params, confirm: true, previewSha256: expectedSha });
  assert.notEqual(confirm.isError, true, textOf(confirm));
  const post = upstream.requests.find((r) => r.method === "POST");
  assert.ok(post);
  assert.equal(post.bodyText, JSON.stringify({ resolution: "rejected", reason: "  spaced reason  ", actor: "  spaced actor  " }));
});

test("local validation mirrors the BFF route before any upstream call (invalid_resolution, invalid_reason, invalid_actor, blank token) (S3/S11)", async () => {
  const resolutionCases: Array<[string, unknown]> = [
    ["uppercase", "JUSTIFIED"],
    ["untrimmed", " justified"],
    ["unknown", "approved"],
    ["empty", ""],
    ["number", 7],
    ["missing", undefined],
  ];
  for (const [label, resolution] of resolutionCases) {
    const { tool, upstream } = setup();
    const params: Record<string, unknown> = { ...VALID_PARAMS };
    if (resolution === undefined) delete params.resolution;
    else params.resolution = resolution;
    const result = await callWith(tool, params);
    assert.equal(result.isError, true, label);
    assert.deepEqual(
      JSON.parse(textOf(result)),
      {
        status: 400,
        code: "invalid_resolution",
        detail:
          `resolution must be exactly "justified" or "rejected" (case-sensitive, untrimmed), got ` +
          `${JSON.stringify(resolution) ?? "undefined"}`,
      },
      label,
    );
    assert.deepEqual(upstream.requests, [], `${label}: zero upstream calls`);
  }

  const fieldCases: Array<[string, Record<string, unknown>, string, string]> = [
    ["missing reason", { resolution: "justified", actor: "a" }, "invalid_reason", "reason must be a non-empty string"],
    ["blank reason", { resolution: "justified", reason: " \t ", actor: "a" }, "invalid_reason", "reason must be a non-empty string"],
    ["non-string reason", { resolution: "justified", reason: 1, actor: "a" }, "invalid_reason", "reason must be a non-empty string"],
    ["missing actor", { resolution: "justified", reason: "r" }, "invalid_actor", "actor must be a non-empty string"],
    ["blank actor", { resolution: "justified", reason: "r", actor: "  " }, "invalid_actor", "actor must be a non-empty string"],
    ["non-string actor", { resolution: "justified", reason: "r", actor: 2 }, "invalid_actor", "actor must be a non-empty string"],
  ];
  for (const [label, extra, code, detail] of fieldCases) {
    const { tool, upstream } = setup();
    const result = await callWith(tool, { token: TOKEN, ...extra });
    assert.equal(result.isError, true, label);
    assert.deepEqual(JSON.parse(textOf(result)), { status: 400, code, detail }, label);
    assert.deepEqual(upstream.requests, [], `${label}: zero upstream calls`);
  }

  // validation precedes the digest check
  const precedence = setup();
  const pre = await callWith(precedence.tool, {
    token: TOKEN,
    resolution: "justified",
    reason: " ",
    actor: "a",
    confirm: true,
    previewSha256: "0".repeat(64),
  });
  assert.equal(pre.isError, true);
  assert.equal(JSON.parse(textOf(pre)).code, "invalid_reason");
  assert.deepEqual(precedence.upstream.requests, []);

  // blank/absent/non-string token refuses readably with zero calls
  for (const token of [undefined, "", "   ", 42]) {
    const { tool, upstream } = setup();
    const params: Record<string, unknown> = { resolution: "justified", reason: "r", actor: "a" };
    if (token !== undefined) params.token = token;
    const result = await callWith(tool, params);
    assert.equal(result.isError, true, String(token));
    assert.match(textOf(result), /token/i);
    assert.match(textOf(result), /nothing was written or sent/i);
    assert.deepEqual(upstream.requests, [], `${String(token)}: zero upstream calls`);
  }

  // extra stackId/userId inputs ignored; ALS scopes the path
  const injected = setup();
  const preview = await callWith(injected.tool, { ...VALID_PARAMS, stackId: "evil", userId: "mallory" });
  assert.notEqual(preview.isError, true, textOf(preview));
  assert.equal(injected.upstream.requests[0]!.path, `/stacks/${STACK}/contradiction-blocks`);
  const confirm = await callWith(injected.tool, {
    ...VALID_PARAMS,
    stackId: "evil",
    userId: "mallory",
    confirm: true,
    previewSha256: BLOCK_SHA,
  });
  assert.notEqual(confirm.isError, true, textOf(confirm));
  assert.equal(
    injected.upstream.requests.filter((r) => r.method === "POST")[0]!.path,
    `/stacks/${STACK}/contradiction-blocks/${TOKEN}/resolve`,
  );
});

test("confirm upstream errors map like resolve_contradiction: 422/409/503 passthrough, 500 -> 502, unreachable -> 502 (S3/S11)", async () => {
  const run = async (answer?: FetchAnswer) => {
    const t = setup(answer === undefined ? {} : { answers: { resolve: answer } });
    return callWith(t.tool, { ...VALID_PARAMS, confirm: true, previewSha256: BLOCK_SHA });
  };

  const r422 = await run({ kind: "response", status: 422, body: { code: "invalid_request", detail: "no such block" } });
  assert.equal(r422.isError, true);
  assert.deepEqual(JSON.parse(textOf(r422)), { status: 422, code: "invalid_request", detail: "no such block" });

  const r409 = await run({ kind: "response", status: 409, body: { detail: "already resolved" } });
  assert.equal(r409.isError, true);
  assert.deepEqual(JSON.parse(textOf(r409)), { status: 409, detail: "already resolved" });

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
  assert.equal(JSON.parse(textOf(net)).code, "ingest_service_network");

  const timeoutErr = new Error("timed out");
  timeoutErr.name = "TimeoutError";
  const timeout = await run({ kind: "throw", error: timeoutErr });
  assert.equal(timeout.isError, true);
  assert.equal(JSON.parse(textOf(timeout)).status, 502);
  assert.equal(JSON.parse(textOf(timeout)).code, "ingest_service_timeout");

  const scalar = setup({ answers: { resolve: { kind: "response", status: 200, body: "ok" } } });
  const rs = await callWith(scalar.tool, { ...VALID_PARAMS, confirm: true, previewSha256: BLOCK_SHA });
  assert.notEqual(rs.isError, true);
  assert.deepEqual(rs.details, { body: "ok" });
});

test("no ingest client configured refuses preview and confirm with 503 ingest_not_configured and zero calls (S3/S11)", async () => {
  const { tool, upstream } = setup({ withoutIngest: true });
  const preview = await callWith(tool, VALID_PARAMS);
  assert.equal(preview.isError, true);
  assert.deepEqual(JSON.parse(textOf(preview)), {
    status: 503,
    code: "ingest_not_configured",
    detail: NOT_CONFIGURED_DETAIL,
  });
  const confirm = await callWith(tool, { ...VALID_PARAMS, confirm: true, previewSha256: BLOCK_SHA });
  assert.equal(confirm.isError, true);
  assert.deepEqual(JSON.parse(textOf(confirm)), {
    status: 503,
    code: "ingest_not_configured",
    detail: NOT_CONFIGURED_DETAIL,
  });
  assert.deepEqual(upstream.requests, []);
});
