import { test, describe } from "node:test";
import assert from "node:assert/strict";
import {
  isUuid,
  readWikiDocumentRows,
  selectLinkedUpstreamDocumentId,
  selectUpstreamDocumentId,
  type WikiDocumentRow,
} from "../src/api/document-id-resolution.ts";

/**
 * WHAT THESE TESTS PIN (S3, S4, S6)
 *
 * The BFF document id space (`documents.id`, a UUID of ours) and the upstream document id
 * space (`stack_documents.id`, the row `GET /stacks/:stackId/documents` publishes) are
 * different. The only link available is `filename` plus `content_hash` against `filename`
 * plus `source_hash`.
 *
 * These are the PURE units of that mapping — no HTTP, no server, no stub:
 *
 *   - `readWikiDocumentRows`: tolerant envelope and field spellings, and an UNREADABLE body
 *     is `undefined` (never an empty list, because "the listing holds nothing" is a much
 *     stronger claim than "I could not read the answer").
 *   - `selectUpstreamDocumentId`: exact-filename candidates, hex case-insensitive hash
 *     disambiguation, and the three outcomes (`resolved` / `unresolved` / `ambiguous`).
 *     An ambiguous case never picks a candidate by position.
 *   - `isUuid`: the gate that keeps a malformed path id from ever reaching a Postgres uuid
 *     column.
 */

const HASH_A = "a".repeat(64);
const HASH_B = "b".repeat(64);

// ---------------------------------------------------------------------------
// readWikiDocumentRows — the tolerant reader
// ---------------------------------------------------------------------------

describe("readWikiDocumentRows", () => {
  test("reads a bare array of snake_case rows as the upstream publishes them", () => {
    const body = [
      {
        id: "doc-1",
        stack_id: "s1",
        filename: "informe.md",
        source_hash: HASH_A,
        ingested_at: "2026-01-01T00:00:00.000Z",
      },
    ];
    assert.deepEqual(readWikiDocumentRows(body), [
      { id: "doc-1", filename: "informe.md", sourceHash: HASH_A },
    ]);
  });

  test("reads camelCase spellings of the id, filename and hash", () => {
    const body = [{ documentId: "doc-2", fileName: "notas.md", sourceHash: HASH_B }];
    assert.deepEqual(readWikiDocumentRows(body), [
      { id: "doc-2", filename: "notas.md", sourceHash: HASH_B },
    ]);
  });

  test("reads the collection under documents, sources, items and data", () => {
    for (const key of ["documents", "sources", "items", "data"]) {
      const body = { [key]: [{ id: "doc-1", filename: "a.md", source_hash: HASH_A }] };
      assert.deepEqual(
        readWikiDocumentRows(body),
        [{ id: "doc-1", filename: "a.md", sourceHash: HASH_A }],
        `collection under ${key}`,
      );
    }
  });

  test("an unrecognizable body is undefined (unreadable), never an empty list", () => {
    for (const body of [
      null,
      undefined,
      "not an object",
      42,
      {},
      { documents: "not an array" },
      { documents: { id: "doc-1" } },
      { unexpected: [{ id: "doc-1", filename: "a.md" }] },
    ]) {
      assert.equal(readWikiDocumentRows(body), undefined, `body ${JSON.stringify(body)}`);
    }
  });

  test("a recognizable empty collection is an empty list", () => {
    assert.deepEqual(readWikiDocumentRows([]), []);
    assert.deepEqual(readWikiDocumentRows({ documents: [] }), []);
  });

  test("drops rows without a usable id or filename, and skips non-object entries", () => {
    const body = [
      null,
      "row",
      { id: "no-filename", source_hash: HASH_A },
      { filename: "no-id.md", source_hash: HASH_A },
      { id: "", filename: "blank-id.md" },
      { id: "doc-ok", filename: "ok.md" },
    ];
    assert.deepEqual(readWikiDocumentRows(body), [
      { id: "doc-ok", filename: "ok.md", sourceHash: null },
    ]);
  });

  test("a row without a hash keeps a null sourceHash (it is still a filename candidate)", () => {
    const body = [{ id: "doc-1", filename: "legacy.md" }];
    assert.deepEqual(readWikiDocumentRows(body), [
      { id: "doc-1", filename: "legacy.md", sourceHash: null },
    ]);
  });
});

// ---------------------------------------------------------------------------
// selectUpstreamDocumentId — the pure selector
// ---------------------------------------------------------------------------

describe("selectUpstreamDocumentId", () => {
  const row = (id: string, filename: string, sourceHash: string | null): WikiDocumentRow => ({
    id,
    filename,
    sourceHash,
  });

  test("resolves to the only filename candidate when the record has no content hash", () => {
    const rows = [row("up-1", "informe.md", null), row("up-2", "otro.md", HASH_A)];
    assert.deepEqual(selectUpstreamDocumentId({ filename: "informe.md", contentHash: null }, rows), {
      outcome: "resolved",
      documentId: "up-1",
    });
  });

  test("0 filename candidates is unresolved", () => {
    const rows = [row("up-1", "otro.md", HASH_A)];
    assert.deepEqual(selectUpstreamDocumentId({ filename: "informe.md", contentHash: null }, rows), {
      outcome: "unresolved",
    });
  });

  test("2+ filename candidates without a content hash is ambiguous", () => {
    const rows = [row("up-1", "informe.md", null), row("up-2", "informe.md", null)];
    assert.deepEqual(selectUpstreamDocumentId({ filename: "informe.md", contentHash: null }, rows), {
      outcome: "ambiguous",
      candidateCount: 2,
      byHash: false,
    });
  });

  test("hash disambiguation selects the candidate whose source_hash matches", () => {
    const rows = [
      row("up-1", "informe.md", HASH_A),
      row("up-2", "informe.md", HASH_B),
      row("up-3", "informe.md", null),
    ];
    assert.deepEqual(
      selectUpstreamDocumentId({ filename: "informe.md", contentHash: HASH_B }, rows),
      { outcome: "resolved", documentId: "up-2" },
    );
  });

  test("hash comparison is case-insensitive (hex has no meaningful case)", () => {
    const rows = [row("up-1", "informe.md", HASH_B), row("up-2", "informe.md", HASH_A)];
    assert.deepEqual(
      selectUpstreamDocumentId({ filename: "informe.md", contentHash: HASH_A.toUpperCase() }, rows),
      { outcome: "resolved", documentId: "up-2" },
    );
  });

  test("2+ hash matches is ambiguous, never a blind pick", () => {
    const rows = [row("up-1", "informe.md", HASH_A), row("up-2", "informe.md", HASH_A)];
    assert.deepEqual(
      selectUpstreamDocumentId({ filename: "informe.md", contentHash: HASH_A }, rows),
      { outcome: "ambiguous", candidateCount: 2, byHash: true },
    );
  });

  test("no hash match falls back to a single filename candidate", () => {
    const rows = [row("up-1", "informe.md", HASH_A)];
    assert.deepEqual(
      selectUpstreamDocumentId({ filename: "informe.md", contentHash: HASH_B }, rows),
      { outcome: "resolved", documentId: "up-1" },
    );
  });

  test("no hash match with 2+ filename candidates is ambiguous by filename", () => {
    const rows = [row("up-1", "informe.md", HASH_A), row("up-2", "informe.md", HASH_B)];
    assert.deepEqual(
      selectUpstreamDocumentId({ filename: "informe.md", contentHash: "c".repeat(64) }, rows),
      { outcome: "ambiguous", candidateCount: 2, byHash: false },
    );
  });

  test("filename equality is exact: case and extension differences do not match", () => {
    const rows = [
      row("up-1", "Informe.md", HASH_A),
      row("up-2", "informe.md.bak", HASH_A),
      row("up-3", "informe.mdx", HASH_A),
    ];
    assert.deepEqual(
      selectUpstreamDocumentId({ filename: "informe.md", contentHash: HASH_A }, rows),
      { outcome: "unresolved" },
    );
  });

  test("a blank content hash is treated as absent (no hash axis)", () => {
    const rows = [row("up-1", "informe.md", HASH_A), row("up-2", "informe.md", HASH_B)];
    assert.deepEqual(selectUpstreamDocumentId({ filename: "informe.md", contentHash: "   " }, rows), {
      outcome: "ambiguous",
      candidateCount: 2,
      byHash: false,
    });
  });
});

// ---------------------------------------------------------------------------
// selectLinkedUpstreamDocumentId — the /sources -> /documents linker (S4)
// ---------------------------------------------------------------------------

describe("selectLinkedUpstreamDocumentId", () => {
  const row = (id: string, sourceHash: string | null): WikiDocumentRow => ({
    id,
    filename: `${id}.md`,
    sourceHash,
  });

  test("links by source_hash == identityLink, hex case-insensitive", () => {
    const rows = [row("up-1", HASH_A), row("up-2", HASH_B)];
    assert.equal(
      selectLinkedUpstreamDocumentId(rows, { identityLink: HASH_B.toUpperCase(), docLink: null }),
      "up-2",
    );
  });

  test("links by id == docLink", () => {
    const rows = [row("up-1", HASH_A), row("up-7", null)];
    assert.equal(selectLinkedUpstreamDocumentId(rows, { identityLink: null, docLink: "up-7" }), "up-7");
  });

  test("one row satisfying BOTH links is ONE linkable row, not two", () => {
    const rows = [row("up-1", HASH_A), row("up-2", HASH_B)];
    assert.equal(
      selectLinkedUpstreamDocumentId(rows, { identityLink: HASH_A, docLink: "up-1" }),
      "up-1",
      "the union of the two predicates counts rows, not matches",
    );
  });

  test("0 linkable rows answers undefined so the caller falls back", () => {
    const rows = [row("up-1", HASH_A)];
    assert.equal(selectLinkedUpstreamDocumentId(rows, { identityLink: HASH_B, docLink: "up-9" }), undefined);
    assert.equal(selectLinkedUpstreamDocumentId([], { identityLink: HASH_A, docLink: "up-1" }), undefined);
  });

  test("2+ linkable rows answers undefined so the caller falls back, never a blind pick", () => {
    const rows = [row("up-1", HASH_A), row("up-2", HASH_B)];
    assert.equal(
      selectLinkedUpstreamDocumentId(rows, { identityLink: HASH_B, docLink: "up-1" }),
      undefined,
    );
    assert.equal(
      selectLinkedUpstreamDocumentId(
        [row("up-1", HASH_A), row("up-2", HASH_A)],
        { identityLink: HASH_A, docLink: null },
      ),
      undefined,
      "2+ rows sharing one hash is also 2+ linkable rows",
    );
  });

  test("null or blank links never match a row", () => {
    const rows = [row("up-1", HASH_A), row("up-2", null)];
    assert.equal(selectLinkedUpstreamDocumentId(rows, { identityLink: "   ", docLink: "" }), undefined);
    assert.equal(selectLinkedUpstreamDocumentId(rows, { identityLink: null, docLink: null }), undefined);
  });
});

// ---------------------------------------------------------------------------
// isUuid — the gate in front of the BFF store lookup
// ---------------------------------------------------------------------------

describe("isUuid", () => {
  test("accepts a hyphenated UUID in either case", () => {
    assert.equal(isUuid("5f0c1a2b-3c4d-4e5f-8a9b-0c1d2e3f4a5b"), true);
    assert.equal(isUuid("5F0C1A2B-3C4D-4E5F-8A9B-0C1D2E3F4A5B"), true);
  });

  test("rejects anything that is not a well-formed hyphenated UUID", () => {
    for (const value of [
      "",
      "doc1",
      "not-a-uuid",
      "5f0c1a2b3c4d4e5f8a9b0c1d2e3f4a5b",
      "5f0c1a2b-3c4d-4e5f-8a9b-0c1d2e3f4a5",
      "5f0c1a2b-3c4d-4e5f-8a9b-0c1d2e3f4a5b-extra",
      "zzzzzzzz-zzzz-zzzz-zzzz-zzzzzzzzzzzz",
    ]) {
      assert.equal(isUuid(value), false, JSON.stringify(value));
    }
  });
});
