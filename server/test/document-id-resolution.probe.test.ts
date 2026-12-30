import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  NOT_CONFIGURED_DETAIL,
  resolveUpstreamDocumentId,
} from "../src/api/document-id-resolution.ts";
import { IngestClient } from "../src/ingest/client.ts";

const UUID = "5f0c1a2b-3c4d-4e5f-8a9b-0c1d2e3f4a5b";
const HASH = "a".repeat(64);

function port(records: Array<{ id: string; userId: string; filename: string; contentHash: string | null; secret: string }>) {
  const lookups: Array<{ id: string; userId: string }> = [];
  return {
    lookups,
    async findOwned(documentId: string, userId: string) {
      lookups.push({ id: documentId, userId });
      const r = records.find((x) => x.id === documentId && x.userId === userId);
      return r ? { id: r.id, filename: r.filename, contentHash: r.contentHash, secret: r.secret } : undefined;
    },
  };
}

function client(answers: Record<string, { status: number; body: unknown }>) {
  const reqs: string[] = [];
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = input instanceof Request ? input.url : String(input);
    const method = init?.method ?? "GET";
    reqs.push(`${method} ${new URL(url).pathname}`);
    const key = new URL(url).pathname.endsWith("/sources") ? "sources" : "documents";
    const a = answers[key];
    if (!a) throw new Error("unexpected " + method + " " + url);
    return new Response(JSON.stringify(a.body), { status: a.status, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  return { c: new IngestClient({ baseUrl: "http://ingest.test", timeoutMs: 2000, fetchImpl }), reqs };
}

test("PROBE: identity comes only from arguments; foreign user gets verbatim", async () => {
  const p = port([{ id: UUID, userId: "owner", filename: "a.md", contentHash: HASH, secret: "s" }]);
  const b = client({ sources: { status: 200, body: [] }, documents: { status: 200, body: [] } });
  const r = await resolveUpstreamDocumentId({ documents: p, client: b.c }, { userId: "intruder", stackId: "st", documentId: UUID });
  assert.deepEqual(r, { outcome: "resolved", documentId: UUID, via: "verbatim" });
  assert.deepEqual(p.lookups, [{ id: UUID, userId: "intruder" }]);
  assert.deepEqual(b.reqs, []);
});

test("PROBE: non-UUID never touches store/listings", async () => {
  const p = port([{ id: UUID, userId: "u", filename: "a.md", contentHash: HASH, secret: "s" }]);
  const b = client({});
  const r = await resolveUpstreamDocumentId({ documents: p, client: b.c }, { userId: "u", stackId: "st", documentId: "not-a-uuid" });
  assert.deepEqual(r, { outcome: "resolved", documentId: "not-a-uuid", via: "verbatim" });
  assert.equal(p.lookups.length, 0);
  assert.equal(b.reqs.length, 0);
});

test("PROBE: exact refusal detail literals match base route", async () => {
  const p = port([{ id: UUID, userId: "u", filename: "a.md", contentHash: HASH, secret: "s" }]);
  const b = client({
    sources: { status: 200, body: { sources: [] } },
    documents: { status: 200, body: [{ id: "x1", filename: "other.md", source_hash: "b".repeat(64) }] },
  });
  const r = await resolveUpstreamDocumentId({ documents: p, client: b.c }, { userId: "u", stackId: "st", documentId: UUID });
  assert.deepEqual(r, {
    outcome: "refused",
    code: "document_id_unresolved",
    detail: `no document named "a.md" exists in stack "st", so document "${UUID}" cannot be mapped to an upstream document id`,
  });
});

test("PROBE: route's not_configured detail equals requireClient detail", async () => {
  const routeSrc = readFileSync(new URL("../src/api/contradiction-routes.ts", import.meta.url), "utf8");
  assert.ok(
    /\bHttpError\(\s*503,\s*"ingest_not_configured",\s*NOT_CONFIGURED_DETAIL,?\s*\)/.test(routeSrc),
    "requireClient throws the shared NOT_CONFIGURED_DETAIL constant",
  );
  assert.equal(
    routeSrc.includes(NOT_CONFIGURED_DETAIL),
    false,
    "the route does not duplicate the shared literal",
  );
  assert.equal(
    NOT_CONFIGURED_DETAIL,
    "this deployment has no INGEST_API_BASE_URL, so it cannot act on contradictions",
    "the shared literal stays byte-identical",
  );
  const p = port([{ id: UUID, userId: "u", filename: "a.md", contentHash: HASH, secret: "s" }]);
  const r = await resolveUpstreamDocumentId({ documents: p }, { userId: "u", stackId: "st", documentId: UUID });
  assert.deepEqual(r, { outcome: "not_configured", detail: NOT_CONFIGURED_DETAIL });
  const verbatim = await resolveUpstreamDocumentId({ documents: p }, { userId: "u", stackId: "st", documentId: "legacy-id" });
  assert.deepEqual(verbatim, { outcome: "resolved", documentId: "legacy-id", via: "verbatim" });
});
