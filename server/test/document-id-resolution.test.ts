import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { IngestClient } from "../src/ingest/client.ts";
import {
  isUuid,
  readWikiDocumentRows,
  resolveUpstreamDocumentId,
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

// ---------------------------------------------------------------------------
// resolveUpstreamDocumentId — the shared orchestration (S10 resolution, S11)
// ---------------------------------------------------------------------------

interface RecordedListingRequest {
  method: string;
  url: string;
}

interface FakeOwnedDocument {
  id: string;
  userId: string;
  filename: string;
  contentHash: string | null;
  secret: string;
}

/** The same narrow read port the route takes, scoped by userId like DocumentStore. */
class FakeDocumentsPort {
  readonly lookups: Array<{ documentId: string; userId: string }> = [];
  private readonly records: FakeOwnedDocument[];

  constructor(records: FakeOwnedDocument[] = []) {
    this.records = records;
  }

  async findOwned(
    documentId: string,
    userId: string,
  ): Promise<
    { id: string; filename: string; contentHash: string | null; secret: string } | undefined
  > {
    this.lookups.push({ documentId, userId });
    const found = this.records.find((row) => row.id === documentId && row.userId === userId);
    return found
      ? {
          id: found.id,
          filename: found.filename,
          contentHash: found.contentHash,
          secret: found.secret,
        }
      : undefined;
  }
}

type ListingAnswer = { status: number; body: unknown } | { throws: Error };

/**
 * The REAL `IngestClient` over a recording `fetchImpl` — no client method is mocked — so the
 * recorded requests prove which listings were read and that no write ever happened.
 */
function recordingClient(
  answers: { sources?: ListingAnswer; documents?: ListingAnswer } = {},
): { client: IngestClient; requests: RecordedListingRequest[] } {
  const requests: RecordedListingRequest[] = [];
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = input instanceof Request ? input.url : String(input);
    const method = init?.method ?? "GET";
    requests.push({ method, url });
    const path = new URL(url).pathname;
    let answer: ListingAnswer | undefined;
    if (method === "GET" && path.endsWith("/sources")) answer = answers.sources;
    else if (method === "GET" && path.endsWith("/documents")) answer = answers.documents;
    if (answer === undefined) throw new Error(`unexpected upstream request: ${method} ${url}`);
    if ("throws" in answer) throw answer.throws;
    return new Response(JSON.stringify(answer.body), {
      status: answer.status,
      headers: { "content-type": "application/json" },
    });
  }) as typeof fetch;
  const client = new IngestClient({ baseUrl: "http://ingest.test", timeoutMs: 2000, fetchImpl });
  return { client, requests };
}

describe("resolveUpstreamDocumentId (shared id-mapping orchestration)", () => {
  const USER_ID = "user-1";
  const STACK_ID = "stack-1";
  const BFF_ID = "5f0c1a2b-3c4d-4e5f-8a9b-0c1d2e3f4a5b";
  const SECRET = "capability-secret-1";
  const HASH_C = "c".repeat(64);

  const owned = (overrides: Partial<FakeOwnedDocument> = {}): FakeOwnedDocument => ({
    id: BFF_ID,
    userId: USER_ID,
    filename: "informe.md",
    contentHash: HASH_A,
    secret: SECRET,
    ...overrides,
  });

  const sourcesListing = (rows: unknown[]): ListingAnswer => ({
    status: 200,
    body: { sources: rows },
  });

  const documentsListing = (rows: unknown[]): ListingAnswer => ({ status: 200, body: rows });

  const pathsOf = (requests: RecordedListingRequest[]): string[] =>
    requests.map((request) => `${request.method} ${new URL(request.url).pathname}`);

  test("returns a non-UUID id verbatim without touching the store or any listing", async () => {
    const documents = new FakeDocumentsPort([owned()]);
    const { client, requests } = recordingClient();

    const result = await resolveUpstreamDocumentId(
      { documents, client },
      { userId: USER_ID, stackId: STACK_ID, documentId: "not-a-uuid" },
    );

    assert.deepEqual(result, { outcome: "resolved", documentId: "not-a-uuid", via: "verbatim" });
    assert.deepEqual(documents.lookups, [], "a malformed id never reaches the store");
    assert.deepEqual(requests, [], "no listing is read for a verbatim id");
  });

  test("returns an unowned UUID verbatim after one scoped lookup and never reads a listing", async () => {
    const documents = new FakeDocumentsPort([owned({ userId: "another-user" })]);
    const { client, requests } = recordingClient();

    const result = await resolveUpstreamDocumentId(
      { documents, client },
      { userId: USER_ID, stackId: STACK_ID, documentId: BFF_ID },
    );

    assert.deepEqual(result, { outcome: "resolved", documentId: BFF_ID, via: "verbatim" });
    assert.deepEqual(
      documents.lookups,
      [{ documentId: BFF_ID, userId: USER_ID }],
      "the lookup is scoped by the caller argument",
    );
    assert.deepEqual(requests, [], "no listing is read for an unowned id");
  });

  test("returns any id verbatim when no documents port is supplied", async () => {
    const { client, requests } = recordingClient();

    const result = await resolveUpstreamDocumentId(
      { client },
      { userId: USER_ID, stackId: STACK_ID, documentId: BFF_ID },
    );

    assert.deepEqual(result, { outcome: "resolved", documentId: BFF_ID, via: "verbatim" });
    assert.deepEqual(requests, []);
  });

  test("resolves an owned UUID capability-first over the two listings", async () => {
    const documents = new FakeDocumentsPort([owned({ filename: "mentra-rrhh.md" })]);
    const { client, requests } = recordingClient({
      sources: sourcesListing([
        {
          documentId: "old-upstream-id",
          storagePath: `/documents/${BFF_ID}/${SECRET}/upstream-name.md`,
          sourceIdentity: HASH_B,
          state: "compiled",
        },
      ]),
      documents: documentsListing([
        // The filename fallback would pick up-99; only the capability link can pick up-42.
        { id: "up-99", filename: "mentra-rrhh.md", source_hash: HASH_A },
        { id: "up-42", filename: "upstream-name.md", source_hash: HASH_B },
      ]),
    });

    const result = await resolveUpstreamDocumentId(
      { documents, client },
      { userId: USER_ID, stackId: STACK_ID, documentId: BFF_ID },
    );

    assert.deepEqual(result, { outcome: "resolved", documentId: "up-42", via: "capability" });
    assert.deepEqual(pathsOf(requests), [
      `GET /stacks/${STACK_ID}/sources`,
      `GET /stacks/${STACK_ID}/documents`,
    ]);
  });

  test("falls back to filename+contentHash when the capability path finds nothing", async () => {
    const documents = new FakeDocumentsPort([owned({ contentHash: HASH_A })]);
    const { client, requests } = recordingClient({
      sources: sourcesListing([]),
      documents: documentsListing([
        { id: "up-1", filename: "informe.md", source_hash: HASH_B },
        { id: "up-2", filename: "informe.md", source_hash: HASH_A },
      ]),
    });

    const result = await resolveUpstreamDocumentId(
      { documents, client },
      { userId: USER_ID, stackId: STACK_ID, documentId: BFF_ID },
    );

    assert.deepEqual(result, { outcome: "resolved", documentId: "up-2", via: "filename" });
    assert.deepEqual(pathsOf(requests), [
      `GET /stacks/${STACK_ID}/sources`,
      `GET /stacks/${STACK_ID}/documents`,
    ]);
  });

  test("answers refused document_id_unresolved with the exact 409 detail and zero writes", async () => {
    const documents = new FakeDocumentsPort([owned({ filename: "nuevo.md" })]);
    const { client, requests } = recordingClient({
      sources: sourcesListing([]),
      documents: documentsListing([{ id: "up-9", filename: "otro.md", source_hash: HASH_B }]),
    });

    const result = await resolveUpstreamDocumentId(
      { documents, client },
      { userId: USER_ID, stackId: STACK_ID, documentId: BFF_ID },
    );

    assert.deepEqual(result, {
      outcome: "refused",
      code: "document_id_unresolved",
      detail:
        `no document named "nuevo.md" exists in stack "${STACK_ID}", so document ` +
        `"${BFF_ID}" cannot be mapped to an upstream document id`,
    });
    assert.deepEqual(pathsOf(requests), [
      `GET /stacks/${STACK_ID}/sources`,
      `GET /stacks/${STACK_ID}/documents`,
    ]);
  });

  test("answers refused document_id_ambiguous with the exact 409 detail for both ambiguities", async () => {
    const cases: Array<{ label: string; contentHash: string; rows: unknown[]; detail: string }> = [
      {
        label: "2+ hash matches",
        contentHash: HASH_A,
        rows: [
          { id: "up-1", filename: "informe.md", source_hash: HASH_A },
          { id: "up-2", filename: "informe.md", source_hash: HASH_A },
        ],
        detail:
          `2 documents named "informe.md" carry the same content hash, so document ` +
          `"${BFF_ID}" cannot be mapped to one upstream document id without guessing which one to overwrite`,
      },
      {
        label: "2+ filename candidates without a hash match",
        contentHash: HASH_C,
        rows: [
          { id: "up-1", filename: "informe.md", source_hash: HASH_A },
          { id: "up-2", filename: "informe.md", source_hash: HASH_B },
        ],
        detail:
          `2 documents in stack "${STACK_ID}" are named "informe.md" and none carries its content hash, ` +
          `so document "${BFF_ID}" cannot be mapped to one upstream document id without guessing which one to overwrite`,
      },
    ];

    for (const entry of cases) {
      const documents = new FakeDocumentsPort([owned({ contentHash: entry.contentHash })]);
      const { client, requests } = recordingClient({
        sources: sourcesListing([]),
        documents: documentsListing(entry.rows),
      });

      const result = await resolveUpstreamDocumentId(
        { documents, client },
        { userId: USER_ID, stackId: STACK_ID, documentId: BFF_ID },
      );

      assert.deepEqual(
        result,
        { outcome: "refused", code: "document_id_ambiguous", detail: entry.detail },
        entry.label,
      );
      assert.equal(requests.length, 2, `${entry.label}: two listing reads and nothing else`);
    }
  });

  test("answers refused document_listing_unreadable with the exact 502 detail for both listings", async () => {
    const sourcesCase = recordingClient({ sources: { status: 200, body: { unexpected: true } } });
    const sourcesResult = await resolveUpstreamDocumentId(
      { documents: new FakeDocumentsPort([owned()]), client: sourcesCase.client },
      { userId: USER_ID, stackId: STACK_ID, documentId: BFF_ID },
    );

    assert.deepEqual(sourcesResult, {
      outcome: "refused",
      code: "document_listing_unreadable",
      detail:
        `the upstream sources listing for stack "${STACK_ID}" could not be read, so document ` +
        `"${BFF_ID}" cannot be mapped to an upstream document id`,
    });
    assert.equal(sourcesCase.requests.length, 1, "an unreadable sources listing stops the resolution");

    const documentsCase = recordingClient({
      sources: sourcesListing([]),
      documents: { status: 200, body: { unexpected: true } },
    });
    const documentsResult = await resolveUpstreamDocumentId(
      { documents: new FakeDocumentsPort([owned()]), client: documentsCase.client },
      { userId: USER_ID, stackId: STACK_ID, documentId: BFF_ID },
    );

    assert.deepEqual(documentsResult, {
      outcome: "refused",
      code: "document_listing_unreadable",
      detail:
        `the upstream documents listing for stack "${STACK_ID}" could not be read, so document ` +
        `"${BFF_ID}" cannot be mapped to an upstream document id`,
    });
    assert.equal(documentsCase.requests.length, 2);
  });

  test("reports a non-200 listing refusal as data and stops before the next listing", async () => {
    const documents = new FakeDocumentsPort([owned()]);
    const listingBody = { detail: `Stack '${STACK_ID}' not found`, code: "stack_not_found" };
    const { client, requests } = recordingClient({
      sources: { status: 404, body: listingBody },
      documents: documentsListing([]),
    });

    const result = await resolveUpstreamDocumentId(
      { documents, client },
      { userId: USER_ID, stackId: STACK_ID, documentId: BFF_ID },
    );

    assert.deepEqual(result, { outcome: "listing_refused", upstreamStatus: 404, body: listingBody });
    assert.equal(requests.length, 1, "the sources refusal stops before the documents listing");
  });

  test("reports a non-503 listing 5xx and an unreachable service as upstream_failed", async () => {
    const failing = recordingClient({
      sources: sourcesListing([]),
      documents: { status: 500, body: { detail: "boom" } },
    });
    const originalError = console.error;
    const logged: string[] = [];
    console.error = (...args: unknown[]) => {
      logged.push(args.map((arg) => String(arg)).join(" "));
    };
    let failedResult;
    try {
      failedResult = await resolveUpstreamDocumentId(
        { documents: new FakeDocumentsPort([owned()]), client: failing.client },
        { userId: USER_ID, stackId: STACK_ID, documentId: BFF_ID },
      );
    } finally {
      console.error = originalError;
    }

    assert.deepEqual(failedResult, {
      outcome: "upstream_failed",
      code: "ingest_service_error",
      detail: "the ingest service answered 500",
    });
    assert.ok(
      logged.some(
        (line) =>
          line.startsWith("[ingest-upstream-502] status=500 ") &&
          line.includes(`path=/stacks/${STACK_ID}/documents `),
      ),
      "the listing fault is logged with method and path",
    );

    const unreachable = recordingClient({ sources: { throws: new TypeError("fetch failed") } });
    const unreachableResult = await resolveUpstreamDocumentId(
      { documents: new FakeDocumentsPort([owned()]), client: unreachable.client },
      { userId: USER_ID, stackId: STACK_ID, documentId: BFF_ID },
    );
    assert.equal(unreachableResult.outcome, "upstream_failed");
    if (unreachableResult.outcome === "upstream_failed") {
      assert.equal(unreachableResult.code, "ingest_service_network");
      assert.match(unreachableResult.detail, /cannot reach the ingest service/);
    }
  });

  test("answers not_configured when an owned UUID needs listings and no client is configured", async () => {
    const documents = new FakeDocumentsPort([owned()]);

    const result = await resolveUpstreamDocumentId(
      { documents },
      { userId: USER_ID, stackId: STACK_ID, documentId: BFF_ID },
    );

    assert.deepEqual(result, {
      outcome: "not_configured",
      detail: "this deployment has no INGEST_API_BASE_URL, so it cannot act on contradictions",
    });
  });
});
