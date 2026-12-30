import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fauxAssistantMessage, fauxProvider, fauxToolCall } from "@earendil-works/pi-ai";
import { MemoryEntryStore, TOOLS_WITH_OBSERVABLE_RESULT, runTurn } from "../src/pi/session-factory.ts";
import { TenantRuntime } from "../src/pi/tenant-runtime.ts";
import { withRequestContext } from "../src/pi/stack-context.ts";
import { IngestClient } from "../src/ingest/client.ts";

const MARKDOWN = "# Informe\n\nAño 2026 — ñandú\n";

test("P1 (S2/S11): the observable allowlist is list_stacks, ingest_markdown, replace_document, resolve_contradiction, accept_finding and resolve_contradiction_block", () => {
  assert.deepEqual([...TOOLS_WITH_OBSERVABLE_RESULT].sort(), [
    "accept_finding",
    "ingest_markdown",
    "list_stacks",
    "replace_document",
    "resolve_contradiction",
    "resolve_contradiction_block",
  ]);
});

test("P2 (S2/S18): a replace_document preview reaches onToolResult whole with zero upstream writes", async () => {
  const agentDir = mkdtempSync(join(tmpdir(), "rd-preview-agent-"));
  const runtimeWs = mkdtempSync(join(tmpdir(), "rd-preview-ws-"));
  mkdirSync(agentDir, { recursive: true });
  writeFileSync(join(agentDir, "models.json"), JSON.stringify({ providers: {} }), "utf8");
  writeFileSync(join(agentDir, "auth.json"), JSON.stringify({}), "utf8");

  const requests: Array<{ method: string; path: string }> = [];
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = input instanceof Request ? input.url : String(input);
    const method = init?.method ?? "GET";
    requests.push({ method, path: new URL(url).pathname });
    throw new Error(`unexpected upstream request: ${method} ${url}`);
  }) as typeof fetch;

  const runtime = await TenantRuntime.create({
    tenant: { id: "rd-preview", mcpServers: [], exposedMcpTools: [], scopes: [] },
    agentDir,
    workspaceDir: runtimeWs,
    systemPrompt: "You are a test assistant.",
    capabilities: { readTools: true, skills: false },
    grantAllTools: true,
    replaceDocument: {
      documents: {
        findOwned: async () => undefined,
        listForUser: async () => [],
      },
      ingest: new IngestClient({ baseUrl: "http://ingest.test", timeoutMs: 2000, fetchImpl }),
    },
  });

  const providerId = "rd-preview-faux";
  const faux = fauxProvider({
    provider: providerId,
    models: [{ id: "rd-preview-1", contextWindow: 100_000, maxTokens: 4096 }],
  });
  runtime.modelRuntime.registerNativeProvider(faux.provider);
  const model = runtime.modelRuntime.getModel(providerId, "rd-preview-1");
  assert.ok(model);
  faux.setResponses([
    fauxAssistantMessage(
      fauxToolCall("replace_document", { documentId: "up-42", content: MARKDOWN }),
      { stopReason: "toolUse" },
    ),
    fauxAssistantMessage("done"),
  ]);

  const observed: Array<{ tool: string; text: string; isError: boolean }> = [];
  try {
    const result = await withRequestContext({ stackId: "stack-a", userId: "alice" }, () =>
      runTurn({
        runtime,
        store: new MemoryEntryStore(),
        conversationId: "conv-rd-preview",
        message: "preview the replacement",
        workspaceDir: runtimeWs,
        agentDir,
        model,
        thinkingLevel: "off",
        hooks: { onToolResult: (tool, text, isError) => observed.push({ tool, text, isError }) },
      }),
    );
    assert.equal(result.outcome, "ok", `the turn failed: ${result.errorMessage}`);
    assert.equal(observed.length, 1);
    assert.equal(observed[0]!.tool, "replace_document");
    assert.equal(observed[0]!.isError, false);
    const payload = JSON.parse(observed[0]!.text) as {
      requires_confirmation: boolean;
      preview: { documentId: string; upstreamDocumentId: string; filename: string; bytes: number; sha256: string; content: string };
    };
    assert.equal(payload.requires_confirmation, true);
    assert.equal(payload.preview.documentId, "up-42");
    assert.equal(payload.preview.upstreamDocumentId, "up-42");
    assert.equal(payload.preview.filename, "document.md");
    assert.equal(payload.preview.content, MARKDOWN);
    assert.equal(payload.preview.bytes, Buffer.byteLength(MARKDOWN, "utf8"));
    assert.equal(requests.length, 0, "a preview must not touch upstream at all");
  } finally {
    await runtime.close();
  }
});

test("P3 (S3/S11): a resolve_contradiction preview reaches onToolResult whole with zero upstream writes", async () => {
  const agentDir = mkdtempSync(join(tmpdir(), "rc-preview-agent-"));
  const runtimeWs = mkdtempSync(join(tmpdir(), "rc-preview-ws-"));
  mkdirSync(agentDir, { recursive: true });
  writeFileSync(join(agentDir, "models.json"), JSON.stringify({ providers: {} }), "utf8");
  writeFileSync(join(agentDir, "auth.json"), JSON.stringify({}), "utf8");

  const requests: Array<{ method: string; path: string }> = [];
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = input instanceof Request ? input.url : String(input);
    const method = init?.method ?? "GET";
    const path = new URL(url).pathname;
    requests.push({ method, path });
    if (method === "GET" && path === "/stacks/stack-a/contradictions") {
      return new Response(
        JSON.stringify([
          {
            stackId: "stack-a",
            findingId: "f1",
            rule: "contradiction",
            threat: "HIGH",
            class: "relationship",
            subject: "ent-a",
            message: "ent-a and ent-b disagree",
            documentId: "doc-up-1",
            affectedRelationshipIds: ["rel-1"],
            refutedRelationshipIds: [],
            status: "reported",
            resolvedAt: null,
          },
        ]),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }
    throw new Error(`unexpected upstream request: ${method} ${url}`);
  }) as typeof fetch;

  const runtime = await TenantRuntime.create({
    tenant: { id: "rc-preview", mcpServers: [], exposedMcpTools: [], scopes: [] },
    agentDir,
    workspaceDir: runtimeWs,
    systemPrompt: "You are a test assistant.",
    capabilities: { readTools: true, skills: false },
    grantAllTools: true,
    resolveContradiction: {
      ingest: new IngestClient({ baseUrl: "http://ingest.test", timeoutMs: 2000, fetchImpl }),
    },
  });

  const providerId = "rc-preview-faux";
  const faux = fauxProvider({
    provider: providerId,
    models: [{ id: "rc-preview-1", contextWindow: 100_000, maxTokens: 4096 }],
  });
  runtime.modelRuntime.registerNativeProvider(faux.provider);
  const model = runtime.modelRuntime.getModel(providerId, "rc-preview-1");
  assert.ok(model);
  faux.setResponses([
    fauxAssistantMessage(
      fauxToolCall("resolve_contradiction", { findingId: "f1", status: "mark_disputed" }),
      { stopReason: "toolUse" },
    ),
    fauxAssistantMessage("done"),
  ]);

  const observed: Array<{ tool: string; text: string; isError: boolean }> = [];
  try {
    const result = await withRequestContext({ stackId: "stack-a", userId: "alice" }, () =>
      runTurn({
        runtime,
        store: new MemoryEntryStore(),
        conversationId: "conv-rc-preview",
        message: "preview the contradiction resolution",
        workspaceDir: runtimeWs,
        agentDir,
        model,
        thinkingLevel: "off",
        hooks: { onToolResult: (tool, text, isError) => observed.push({ tool, text, isError }) },
      }),
    );
    assert.equal(result.outcome, "ok", `the turn failed: ${result.errorMessage}`);
    assert.equal(observed.length, 1);
    assert.equal(observed[0]!.tool, "resolve_contradiction");
    assert.equal(observed[0]!.isError, false);
    const payload = JSON.parse(observed[0]!.text) as {
      requires_confirmation: boolean;
      preview: {
        findingId: string;
        status: string;
        finding: { findingId: string };
        refutedRelationshipIds: string[];
        effect: string;
        sha256: string;
      };
    };
    assert.equal(payload.requires_confirmation, true);
    assert.equal(payload.preview.findingId, "f1");
    assert.equal(payload.preview.status, "mark_disputed");
    assert.equal(payload.preview.finding.findingId, "f1");
    assert.deepEqual(payload.preview.refutedRelationshipIds, []);
    assert.match(payload.preview.effect, /no graph edges are retired/i);
    assert.match(payload.preview.sha256, /^[0-9a-f]{64}$/);
    assert.deepEqual(requests, [{ method: "GET", path: "/stacks/stack-a/contradictions" }]);
  } finally {
    await runtime.close();
    rmSync(agentDir, { recursive: true, force: true });
    rmSync(runtimeWs, { recursive: true, force: true });
  }
});

test("P4 (S3/S11): an accept_finding preview reaches onToolResult whole with zero upstream writes", async () => {
  const agentDir = mkdtempSync(join(tmpdir(), "af-preview-agent-"));
  const runtimeWs = mkdtempSync(join(tmpdir(), "af-preview-ws-"));
  mkdirSync(agentDir, { recursive: true });
  writeFileSync(join(agentDir, "models.json"), JSON.stringify({ providers: {} }), "utf8");
  writeFileSync(join(agentDir, "auth.json"), JSON.stringify({}), "utf8");

  const requests: Array<{ method: string; path: string }> = [];
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = input instanceof Request ? input.url : String(input);
    const method = init?.method ?? "GET";
    const path = new URL(url).pathname;
    requests.push({ method, path });
    if (method === "GET" && path === "/stacks/stack-a/contradictions") {
      return new Response(
        JSON.stringify([
          {
            stackId: "stack-a",
            findingId: "f1",
            rule: "contradiction",
            threat: "HIGH",
            class: "relationship",
            subject: "ent-a",
            message: "ent-a and ent-b disagree",
            documentId: "doc-up-1",
            affectedRelationshipIds: ["rel-1"],
            refutedRelationshipIds: [],
            status: "reported",
            resolvedAt: null,
          },
        ]),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }
    throw new Error(`unexpected upstream request: ${method} ${url}`);
  }) as typeof fetch;

  const runtime = await TenantRuntime.create({
    tenant: { id: "af-preview", mcpServers: [], exposedMcpTools: [], scopes: [] },
    agentDir,
    workspaceDir: runtimeWs,
    systemPrompt: "You are a test assistant.",
    capabilities: { readTools: true, skills: false },
    grantAllTools: true,
    acceptFinding: {
      ingest: new IngestClient({ baseUrl: "http://ingest.test", timeoutMs: 2000, fetchImpl }),
    },
  });

  const providerId = "af-preview-faux";
  const faux = fauxProvider({
    provider: providerId,
    models: [{ id: "af-preview-1", contextWindow: 100_000, maxTokens: 4096 }],
  });
  runtime.modelRuntime.registerNativeProvider(faux.provider);
  const model = runtime.modelRuntime.getModel(providerId, "af-preview-1");
  assert.ok(model);
  faux.setResponses([
    fauxAssistantMessage(fauxToolCall("accept_finding", { findingId: "f1" }), { stopReason: "toolUse" }),
    fauxAssistantMessage("done"),
  ]);

  const observed: Array<{ tool: string; text: string; isError: boolean }> = [];
  try {
    const result = await withRequestContext({ stackId: "stack-a", userId: "alice" }, () =>
      runTurn({
        runtime,
        store: new MemoryEntryStore(),
        conversationId: "conv-af-preview",
        message: "preview accepting the finding",
        workspaceDir: runtimeWs,
        agentDir,
        model,
        thinkingLevel: "off",
        hooks: { onToolResult: (tool, text, isError) => observed.push({ tool, text, isError }) },
      }),
    );
    assert.equal(result.outcome, "ok", `the turn failed: ${result.errorMessage}`);
    assert.equal(observed.length, 1);
    assert.equal(observed[0]!.tool, "accept_finding");
    assert.equal(observed[0]!.isError, false);
    const payload = JSON.parse(observed[0]!.text) as {
      requires_confirmation: boolean;
      preview: { findingId: string; finding: { findingId: string }; effect: string; sha256: string };
    };
    assert.equal(payload.requires_confirmation, true);
    assert.equal(payload.preview.findingId, "f1");
    assert.equal(payload.preview.finding.findingId, "f1");
    assert.match(payload.preview.effect, /no graph edges are retired/i);
    assert.match(payload.preview.sha256, /^[0-9a-f]{64}$/);
    assert.deepEqual(requests, [{ method: "GET", path: "/stacks/stack-a/contradictions" }]);
  } finally {
    await runtime.close();
    rmSync(agentDir, { recursive: true, force: true });
    rmSync(runtimeWs, { recursive: true, force: true });
  }
});

test("P5 (S3/S11): a resolve_contradiction_block preview reaches onToolResult whole with zero upstream writes", async () => {
  const agentDir = mkdtempSync(join(tmpdir(), "rb-preview-agent-"));
  const runtimeWs = mkdtempSync(join(tmpdir(), "rb-preview-ws-"));
  mkdirSync(agentDir, { recursive: true });
  writeFileSync(join(agentDir, "models.json"), JSON.stringify({ providers: {} }), "utf8");
  writeFileSync(join(agentDir, "auth.json"), JSON.stringify({}), "utf8");

  const requests: Array<{ method: string; path: string }> = [];
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = input instanceof Request ? input.url : String(input);
    const method = init?.method ?? "GET";
    const path = new URL(url).pathname;
    requests.push({ method, path });
    if (method === "GET" && path === "/stacks/stack-a/contradiction-blocks") {
      return new Response(
        JSON.stringify([
          {
            stackId: "stack-a",
            token: "t1",
            findingId: "f1",
            status: "open",
            note: "quarantined",
            createdAt: "2026-01-01T00:00:00.000Z",
            resolvedAt: null,
          },
        ]),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }
    throw new Error(`unexpected upstream request: ${method} ${url}`);
  }) as typeof fetch;

  const runtime = await TenantRuntime.create({
    tenant: { id: "rb-preview", mcpServers: [], exposedMcpTools: [], scopes: [] },
    agentDir,
    workspaceDir: runtimeWs,
    systemPrompt: "You are a test assistant.",
    capabilities: { readTools: true, skills: false },
    grantAllTools: true,
    resolveContradictionBlock: {
      ingest: new IngestClient({ baseUrl: "http://ingest.test", timeoutMs: 2000, fetchImpl }),
    },
  });

  const providerId = "rb-preview-faux";
  const faux = fauxProvider({
    provider: providerId,
    models: [{ id: "rb-preview-1", contextWindow: 100_000, maxTokens: 4096 }],
  });
  runtime.modelRuntime.registerNativeProvider(faux.provider);
  const model = runtime.modelRuntime.getModel(providerId, "rb-preview-1");
  assert.ok(model);
  faux.setResponses([
    fauxAssistantMessage(
      fauxToolCall("resolve_contradiction_block", {
        token: "t1",
        resolution: "justified",
        reason: "human confirmed",
        actor: "alice",
      }),
      { stopReason: "toolUse" },
    ),
    fauxAssistantMessage("done"),
  ]);

  const observed: Array<{ tool: string; text: string; isError: boolean }> = [];
  try {
    const result = await withRequestContext({ stackId: "stack-a", userId: "alice" }, () =>
      runTurn({
        runtime,
        store: new MemoryEntryStore(),
        conversationId: "conv-rb-preview",
        message: "preview resolving the block",
        workspaceDir: runtimeWs,
        agentDir,
        model,
        thinkingLevel: "off",
        hooks: { onToolResult: (tool, text, isError) => observed.push({ tool, text, isError }) },
      }),
    );
    assert.equal(result.outcome, "ok", `the turn failed: ${result.errorMessage}`);
    assert.equal(observed.length, 1);
    assert.equal(observed[0]!.tool, "resolve_contradiction_block");
    assert.equal(observed[0]!.isError, false);
    const payload = JSON.parse(observed[0]!.text) as {
      requires_confirmation: boolean;
      preview: { token: string; resolution: string; block: { token: string }; effect: string; sha256: string };
    };
    assert.equal(payload.requires_confirmation, true);
    assert.equal(payload.preview.token, "t1");
    assert.equal(payload.preview.resolution, "justified");
    assert.equal(payload.preview.block.token, "t1");
    assert.match(payload.preview.effect, /LIFTS the quarantine/i);
    assert.match(payload.preview.sha256, /^[0-9a-f]{64}$/);
    assert.deepEqual(requests, [{ method: "GET", path: "/stacks/stack-a/contradiction-blocks" }]);
  } finally {
    await runtime.close();
    rmSync(agentDir, { recursive: true, force: true });
    rmSync(runtimeWs, { recursive: true, force: true });
  }
});
