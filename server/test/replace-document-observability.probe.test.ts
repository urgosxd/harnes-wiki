import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fauxAssistantMessage, fauxProvider, fauxToolCall } from "@earendil-works/pi-ai";
import { MemoryEntryStore, TOOLS_WITH_OBSERVABLE_RESULT, runTurn } from "../src/pi/session-factory.ts";
import { TenantRuntime } from "../src/pi/tenant-runtime.ts";
import { withRequestContext } from "../src/pi/stack-context.ts";
import { IngestClient } from "../src/ingest/client.ts";

const MARKDOWN = "# Informe\n\nAño 2026 — ñandú\n";

test("P1 (S2): the observable allowlist is list_stacks, ingest_markdown and replace_document", () => {
  assert.deepEqual([...TOOLS_WITH_OBSERVABLE_RESULT].sort(), [
    "ingest_markdown",
    "list_stacks",
    "replace_document",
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
