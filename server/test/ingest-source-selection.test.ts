import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { createHash } from "node:crypto";
import { IngestClient } from "../src/ingest/client.ts";
import {
  readWikiSources,
  selectWikiSource,
  selectWikiSourceByCapability,
  type WikiSourcesListing,
} from "../src/api/document-ingest-state.ts";

/**
 * WHY THIS FILE EXISTS, AND WHY IT HAS NO HTTP IN THE SELECTION CASES
 *
 * A retraction deletes the file the wiki stored, and the identity of that file used to be
 * chosen by a CONTENT HASH: the hash picked the row, the row's `storage_path` was the
 * argument sent. Two producers wrote two preimages into that column, so a hash match was
 * never an identity for a file — a listing could answer with a capability URL, a bare
 * filename, or nothing we hold, for the same bytes.
 *
 * The published read (`GET /stacks/:stackId/sources`, producer `main` `7d7860e1`) names the
 * document each source came from, so the selection is now an EXACT id comparison. That
 * mapping is the thing a retraction hangs on, and it is asserted here DIRECTLY — as a
 * function of the listing, with no server, no database and no route — so a future change to
 * the row -> document mapping fails in this file rather than in a round trip where the
 * actual question is buried in a status code.
 *
 * Four ways of getting it wrong are invisible on screen, and each has a case below:
 *
 *  1. FALLING BACK TO THE HASH when the id axis says nothing. A row that carries a matching
 *     `sourceIdentity` (the wiki's hash-shaped identity) and a DIFFERENT `documentId` must
 *     not be selected: it is another document's source with our bytes' hash.
 *  2. ANSWERING ABSENCE for an unread answer. A body that cannot be read is `undefined`
 *     (unreadable), the extreme case of "no `documentId` anywhere" is `cannot-determine`,
 *     and neither is `not-listed`.
 *  3. DROPPING A ROW WE COULD NOT USE. A row with no `storagePath` is not a candidate, and it
 *     must be REPORTED as unusable instead of vanishing, because "we could not use this row"
 *     and "this row was not there" are different facts.
 *  4. PICKING ONE OF TWO. Two rows claiming our document with different handles is a
 *     question only the wiki can answer; choosing by position is how the wrong file gets
 *     deleted.
 *
 * The last test does go over HTTP, for the one thing that only the wire can show: the path
 * the adapter builds for the new read (`/stacks/<stackId>/sources`, one encoded segment).
 */

/** Our document id, as the API hands it to the retraction. */
const OUR_DOCUMENT = "3f1c2a4e-0000-4b7e-9d59-2f7f6a1b0c11";
/** Somebody else's document id, in the same Stack. */
const OTHER_DOCUMENT = "9a8b7c6d-1111-4c3d-8e2f-5a4b3c2d1e00";
/** The wiki's handle for a source. Not derivable from anything on this side. */
const STORAGE_PATH = "wiki/sources/informe.md";
/** Our own content hash, the value the retired selector compared against. */
const CONTENT_HASH = createHash("sha256").update("%PDF-1.4 content").digest("hex");
/** The capability secret this server minted for OUR document. It is the discriminator. */
const OUR_SECRET = "b7Yk2Qq0Xc1mG4tR8vN3sZ5wL9dH6pJk";
/** A different document's secret: the same id with this secret is NOT our source. */
const OTHER_SECRET = "Zx8Cv3Bn1Mq7Ty5Wp2Rs6Uf0Gh4Jk9Ld";

/**
 * The capability path OUR server builds at ingest, mirrored here.
 *
 * The production builder is `capabilityPath` in `server/src/api/document-routes.ts`:
 * `/documents/<id>/<secret>/<encodeURIComponent(filename)>`. It is mirrored rather than
 * imported so this file stays a function of a listing and nothing else — a route import
 * would drag a router, a store and a database into a selection test.
 */
const ourCapability = (filename: string, secret = OUR_SECRET, id = OUR_DOCUMENT): string =>
  `/documents/${id}/${secret}/${encodeURIComponent(filename)}`;

/** A listing of rows, read through the real reader so every case starts from the wire shape. */
const listing = (entries: unknown[]): WikiSourcesListing => {
  const read = readWikiSources({ sources: entries });
  assert.ok(read, "a collection under `sources` must be readable");
  return read;
};

describe("selectWikiSource: the row -> document mapping a retraction depends on", () => {
  test("our document id selects THAT row's storagePath, exactly as published", () => {
    const selection = selectWikiSource(
      OUR_DOCUMENT,
      listing([
        { documentId: OTHER_DOCUMENT, storagePath: "wiki/sources/otro.md" },
        { documentId: OUR_DOCUMENT, storagePath: STORAGE_PATH },
      ]),
    );

    assert.equal(selection.outcome, "selected");
    assert.equal(selection.outcome === "selected" && selection.storagePath, STORAGE_PATH);
    // The entry travels whole, so a caller can report the wiki's own `state` instead of
    // inventing one. Nothing here is derived from a path.
    assert.equal(
      selection.outcome === "selected" && selection.entry.documentId,
      OUR_DOCUMENT,
      "the selected row is the one whose documentId matched",
    );
  });

  test("a matching HASH on another document's row is NOT selected: no hash fallback", () => {
    // `sourceIdentity` is the wiki's own identity for the content, and it may well be our
    // content hash. It must not be a way in: this row is another document's source.
    const selection = selectWikiSource(
      OUR_DOCUMENT,
      listing([{ documentId: OTHER_DOCUMENT, sourceIdentity: CONTENT_HASH, storagePath: STORAGE_PATH }]),
    );

    assert.equal(selection.outcome, "not-listed", "the id axis is complete, and ours is absent");
  });

  test("OUR id on a row whose handle differs from the hash-shaped identity still selects", () => {
    const selection = selectWikiSource(
      OUR_DOCUMENT,
      listing([
        {
          documentId: OUR_DOCUMENT,
          sourceIdentity: CONTENT_HASH,
          storagePath: STORAGE_PATH,
          state: "compiled",
        },
      ]),
    );

    assert.equal(selection.outcome === "selected" && selection.storagePath, STORAGE_PATH);
    assert.equal(
      selection.outcome === "selected" && selection.entry.state,
      "compiled",
      "the wiki's state word is carried verbatim",
    );
  });

  test("NO row carries a documentId: unknown, NOT 'the wiki holds no source'", () => {
    // The exact shape that used to be reported as an absence: rows exist, nothing matched,
    // and the field that would have decided was never published. Answering `not-listed`
    // here is a claim about the wiki's inventory that the answer never made.
    const selection = selectWikiSource(
      OUR_DOCUMENT,
      listing([{ storagePath: STORAGE_PATH }, { storagePath: "wiki/sources/otro.md" }]),
    );

    assert.equal(selection.outcome, "cannot-determine");
    assert.equal(selection.outcome === "cannot-determine" && selection.reason, "id-axis-absent");
  });

  test("ONE row without a documentId is enough to make a non-match unknown", () => {
    // A row that names no document could be ours. Absence is only established when every
    // row published the axis this selector reads on.
    const selection = selectWikiSource(
      OUR_DOCUMENT,
      listing([{ documentId: OTHER_DOCUMENT, storagePath: "wiki/sources/otro.md" }, { storagePath: "x.md" }]),
    );

    assert.equal(selection.outcome, "cannot-determine");
    assert.equal(selection.outcome === "cannot-determine" && selection.reason, "id-axis-absent");
  });

  test("a row of OURS with no usable storagePath: unusable, reported, and not an absence", () => {
    const read = listing([
      { documentId: OUR_DOCUMENT, storagePath: null },
      { documentId: OTHER_DOCUMENT, storagePath: "wiki/sources/otro.md" },
    ]);

    // Reported, never silently dropped: the row WAS there, it just cannot be addressed.
    assert.equal(read.unusable.length, 1, "the row we could not use is counted");
    assert.equal(read.unusable[0]?.documentId, OUR_DOCUMENT);
    assert.equal(read.candidates.length, 1, "and it is not a candidate");
    assert.equal(read.entries.length, 2, "while both rows were read");

    const selection = selectWikiSource(OUR_DOCUMENT, read);
    assert.equal(selection.outcome, "cannot-determine");
    assert.equal(selection.outcome === "cannot-determine" && selection.reason, "matched-row-unusable");
    assert.equal(
      selection.outcome === "cannot-determine" && selection.unusable.length,
      1,
      "and the unusable row travels with the outcome, so it can be reported",
    );
  });

  test("a blank storagePath is unusable too: `.../sources/` names a collection, not a source", () => {
    const read = listing([{ documentId: OUR_DOCUMENT, storagePath: "   " }]);
    assert.equal(read.candidates.length, 0);
    assert.equal(read.unusable.length, 1);
    assert.equal(selectWikiSource(OUR_DOCUMENT, read).outcome, "cannot-determine");
  });

  test("the SAME document twice with the same handle is one identity: selected", () => {
    const selection = selectWikiSource(
      OUR_DOCUMENT,
      listing([
        { documentId: OUR_DOCUMENT, storagePath: STORAGE_PATH },
        { documentId: OUR_DOCUMENT, storagePath: STORAGE_PATH },
      ]),
    );

    // Nothing is being chosen between: both rows name the same file.
    assert.equal(selection.outcome === "selected" && selection.storagePath, STORAGE_PATH);
  });

  test("the same documentId with TWO different handles: ambiguous, and nothing is picked", () => {
    const selection = selectWikiSource(
      OUR_DOCUMENT,
      listing([
        { documentId: OUR_DOCUMENT, storagePath: STORAGE_PATH },
        { documentId: OUR_DOCUMENT, storagePath: "wiki/sources/informe-final.md" },
      ]),
    );

    // A retraction deletes a file. Choosing by position (the first row, the shortest path,
    // the newest `state`) would be a rule this side invented, and the wrong choice is not
    // reversible.
    assert.equal(selection.outcome, "cannot-determine");
    assert.equal(selection.outcome === "cannot-determine" && selection.reason, "ambiguous-id");
  });

  test("EVERY row published an id and none is ours: the one shape that IS an absence", () => {
    const selection = selectWikiSource(
      OUR_DOCUMENT,
      listing([
        { documentId: OTHER_DOCUMENT, storagePath: "wiki/sources/otro.md" },
        { documentId: "a-third-document", storagePath: "wiki/sources/tercero.md" },
      ]),
    );

    assert.equal(selection.outcome, "not-listed");
  });

  test("an empty listing is not-listed: every row (none) published the axis", () => {
    // Deliberate, and narrow: an EMPTY listing is the wiki saying it holds no sources in
    // this Stack. It is only safe because an unreadable body never reaches here — that is
    // `undefined` from the reader, which the caller answers as unknown.
    assert.equal(selectWikiSource(OUR_DOCUMENT, listing([])).outcome, "not-listed");
  });

  test("a collection entry that is not an object makes a non-match unknown", () => {
    const read = listing([null, { documentId: OTHER_DOCUMENT, storagePath: "wiki/sources/otro.md" }]);
    assert.equal(read.notRows, 1, "counted, not skipped");

    const selection = selectWikiSource(OUR_DOCUMENT, read);
    assert.equal(selection.outcome, "cannot-determine");
    assert.equal(selection.outcome === "cannot-determine" && selection.reason, "unreadable-row");
  });

  test("no document id to compare with is unknown, never a guess", () => {
    const read = listing([{ documentId: OUR_DOCUMENT, storagePath: STORAGE_PATH }]);
    for (const absent of [undefined, null, "", "  "]) {
      const selection = selectWikiSource(absent, read);
      assert.equal(selection.outcome, "cannot-determine", `id ${JSON.stringify(absent)}`);
      assert.equal(selection.outcome === "cannot-determine" && selection.reason, "no-document-id");
    }
  });
});

describe("selectWikiSourceByCapability: the row we BUILT, found by anchoring on its path", () => {
  test("our capability path selects THAT row, and the value is its storagePath byte for byte", () => {
    // A full URL, not a bare path: whatever the producer published is what a caller must
    // address, so nothing here is normalised on the way out.
    const published = `http://127.0.0.1:5173${ourCapability("informe final.md")}`;
    const selection = selectWikiSourceByCapability(
      OUR_DOCUMENT,
      OUR_SECRET,
      listing([
        { documentId: OTHER_DOCUMENT, storagePath: `http://127.0.0.1:5173${ourCapability("otro.md", OTHER_SECRET, OTHER_DOCUMENT)}` },
        { documentId: OUR_DOCUMENT, storagePath: published },
      ]),
    );

    assert.equal(selection.outcome, "selected");
    assert.equal(selection.outcome === "selected" && selection.storagePath, published);
    assert.equal(
      selection.outcome === "selected" && selection.entry.storagePath,
      published,
      "the row travels whole: the published string, unchanged",
    );
  });

  test("a LONGER id that STARTS WITH ours is not ours: the anchoring pin", () => {
    // `abc` must never match inside `/documents/abcd/...`. A bare substring test selects
    // this row, and the retraction then hands the wiki a handle for someone else's file.
    const longerId = `${OUR_DOCUMENT}x`;
    const selection = selectWikiSourceByCapability(
      OUR_DOCUMENT,
      OUR_SECRET,
      listing([{ documentId: OUR_DOCUMENT, storagePath: ourCapability("informe.md", OUR_SECRET, longerId) }]),
    );

    assert.equal(selection.outcome, "cannot-determine", "a prefix of our id is another id");
    assert.equal(selection.outcome === "cannot-determine" && selection.reason, "capability-absent");
  });

  test("same id but the WRONG secret is not ours", () => {
    const selection = selectWikiSourceByCapability(
      OUR_DOCUMENT,
      OUR_SECRET,
      listing([{ documentId: OUR_DOCUMENT, storagePath: ourCapability("informe.md", OTHER_SECRET) }]),
    );

    assert.equal(selection.outcome, "cannot-determine");
    assert.equal(selection.outcome === "cannot-determine" && selection.reason, "capability-absent");
  });

  test("the FILENAME is not the discriminator: a different name, our secret, still selects", () => {
    // Re-ingesting the same document under another name is ordinary. Names also collide
    // across Stacks and across documents, which is exactly why they decide nothing.
    const published = ourCapability("informe-renombrado.md");
    const selection = selectWikiSourceByCapability(
      OUR_DOCUMENT,
      OUR_SECRET,
      listing([{ documentId: OUR_DOCUMENT, storagePath: published }]),
    );

    assert.equal(selection.outcome === "selected" && selection.storagePath, published);
  });

  test("an ENCODED filename in the row matches an unencoded one on our side", () => {
    // The producer stores the URL we sent, whose filename segment is percent-encoded. The
    // comparison is on decoded segments, so `informe%20final.md` is `informe final.md`.
    const published = ourCapability("informe final.md");
    assert.ok(published.endsWith("/informe%20final.md"), "the segment is encoded, as we built it");

    const selection = selectWikiSourceByCapability(
      OUR_DOCUMENT,
      OUR_SECRET,
      listing([{ documentId: OUR_DOCUMENT, storagePath: published }]),
    );

    assert.equal(selection.outcome === "selected" && selection.storagePath, published);
  });

  test("ZERO matches is cannot-determine: never not-listed, never the hash selector", () => {
    // The id-axis selector answers `not-listed` from a complete id axis. This one has no
    // axis that can establish absence: every row here is readable and carries a usable
    // path, and still all it earned is "we could not find our capability path".
    const selection = selectWikiSourceByCapability(
      OUR_DOCUMENT,
      OUR_SECRET,
      listing([
        { documentId: OTHER_DOCUMENT, sourceIdentity: CONTENT_HASH, storagePath: ourCapability("otro.md", OTHER_SECRET, OTHER_DOCUMENT) },
        { documentId: OTHER_DOCUMENT, storagePath: "wiki/sources/tercero.md" },
      ]),
    );

    assert.notEqual(selection.outcome, "not-listed");
    assert.equal(selection.outcome, "cannot-determine");
    assert.equal(selection.outcome === "cannot-determine" && selection.reason, "capability-absent");
  });

  test("an EMPTY listing is still cannot-determine: this selector never claims absence", () => {
    const selection = selectWikiSourceByCapability(OUR_DOCUMENT, OUR_SECRET, listing([]));
    assert.equal(selection.outcome, "cannot-determine");
    assert.notEqual(selection.outcome, "not-listed");
  });

  test("TWO rows carrying one capability path: ambiguous, and BOTH candidates travel", () => {
    // Two ingests of the same URL with different bodies: two rows, one storagePath, and a
    // deletion of either deletes the same file (the wiki answers 409, having deleted
    // nothing). Nothing is picked by position here; the caller gets the list.
    const published = ourCapability("informe.md");
    const selection = selectWikiSourceByCapability(
      OUR_DOCUMENT,
      OUR_SECRET,
      listing([
        { documentId: OUR_DOCUMENT, storagePath: published, state: "compiled" },
        { documentId: OUR_DOCUMENT, storagePath: published, state: "stale" },
      ]),
    );

    assert.equal(selection.outcome, "ambiguous");
    if (selection.outcome !== "ambiguous") return;
    assert.equal(selection.candidates.length, 2, "both rows are exposed");
    assert.deepEqual(
      selection.candidates.map((candidate) => candidate.storagePath),
      [published, published],
      "each candidate carries the published path, unchanged",
    );
    assert.deepEqual(
      selection.candidates.map((candidate) => candidate.state),
      ["compiled", "stale"],
      "and the wiki's own state word, so a renderer can show which is which",
    );
  });

  test("a row we received WITHOUT a usable storagePath is unusable, not dropped", () => {
    const read = listing([
      { documentId: OUR_DOCUMENT, storagePath: null },
      { documentId: OTHER_DOCUMENT, storagePath: ourCapability("otro.md", OTHER_SECRET, OTHER_DOCUMENT) },
    ]);

    const selection = selectWikiSourceByCapability(OUR_DOCUMENT, OUR_SECRET, read);

    assert.equal(selection.outcome, "cannot-determine");
    assert.equal(selection.outcome === "cannot-determine" && selection.reason, "unusable-row");
    assert.equal(
      selection.outcome === "cannot-determine" && selection.unusable.length,
      1,
      "the row that could not be anchored travels with the outcome",
    );
  });

  test("an UNREADABLE body or row is unknown, never an absence", () => {
    // The read failed (no body at all): the reader answers `undefined`, which the caller
    // reports as unknown. It never becomes a `not-listed`.
    for (const body of [undefined, null, "text", 42, { unexpected: "shape" }]) {
      assert.equal(readWikiSources(body), undefined, `body ${JSON.stringify(body)}`);
    }

    // A body that ARRIVED but holds an entry we cannot read: also unknown, and the
    // entries we could read are still considered.
    const read = listing([null, { documentId: OTHER_DOCUMENT, storagePath: "wiki/sources/otro.md" }]);
    assert.equal(read.notRows, 1);
    const selection = selectWikiSourceByCapability(OUR_DOCUMENT, OUR_SECRET, read);
    assert.notEqual(selection.outcome, "not-listed");
    assert.equal(selection.outcome, "cannot-determine");
    assert.equal(selection.outcome === "cannot-determine" && selection.reason, "unreadable-row");
  });

  test("no id or no secret to anchor with is unknown, never a guess", () => {
    const read = listing([{ documentId: OUR_DOCUMENT, storagePath: ourCapability("informe.md") }]);
    const cases: Array<[string | null | undefined, string | null | undefined]> = [
      [undefined, OUR_SECRET],
      [null, OUR_SECRET],
      ["  ", OUR_SECRET],
      [OUR_DOCUMENT, undefined],
      [OUR_DOCUMENT, null],
      [OUR_DOCUMENT, "   "],
    ];
    for (const [id, secret] of cases) {
      const selection = selectWikiSourceByCapability(id, secret, read);
      assert.equal(selection.outcome, "cannot-determine", `id ${JSON.stringify(id)} secret ${JSON.stringify(secret)}`);
      assert.equal(
        selection.outcome === "cannot-determine" && selection.reason,
        "no-capability-credentials",
      );
    }
  });
});

describe("readWikiSources: tolerant about the envelope, never about what we lost", () => {
  test("both spellings of every published field are read", () => {
    const camel = readWikiSources({
      sources: [
        {
          documentId: OUR_DOCUMENT,
          storagePath: STORAGE_PATH,
          sourceIdentity: CONTENT_HASH,
          state: "compiled",
        },
      ],
    });
    const snake = readWikiSources({
      sources: [
        {
          document_id: OUR_DOCUMENT,
          storage_path: STORAGE_PATH,
          source_identity: CONTENT_HASH,
          state: "compiled",
        },
      ],
    });

    assert.deepEqual(camel, snake, "one row, two spellings, the same reading");
    assert.deepEqual(camel?.entries[0], {
      documentId: OUR_DOCUMENT,
      storagePath: STORAGE_PATH,
      sourceIdentity: CONTENT_HASH,
      state: "compiled",
    });
  });

  test("a bare array and every plausible collection key are read", () => {
    const row = { documentId: OUR_DOCUMENT, storagePath: STORAGE_PATH };
    const bare = readWikiSources([row]);
    for (const key of ["sources", "documents", "items", "data"]) {
      const body = readWikiSources({ [key]: [row] });
      assert.deepEqual(body, bare, `collection under \`${key}\``);
    }
    assert.equal(bare?.entries[0]?.storagePath, STORAGE_PATH);
  });

  test("a body with no collection we recognise is UNREADABLE, not an empty listing", () => {
    // `[]` here would mean "the wiki holds nothing", which is exactly the lie this reader
    // must not be able to tell. The caller answers `undefined` as unknown.
    for (const body of [{ unexpected: "shape" }, { ok: true }, null, undefined, "text", 42]) {
      assert.equal(readWikiSources(body), undefined, `body ${JSON.stringify(body)}`);
    }
  });

  test("an id we cannot read is null, never a reconstructed one", () => {
    // A row with no documentId is the shape that makes the whole listing unable to prove
    // absence. Filling the field from `storagePath`, `sourceIdentity` or the tenant would be
    // the reconstruction this selector exists to remove.
    const read = readWikiSources({ sources: [{ storagePath: "wiki/sources/x.md", sourceIdentity: CONTENT_HASH }] });
    assert.equal(read?.entries[0]?.documentId, null);
    assert.equal(read?.entries[0]?.storagePath, "wiki/sources/x.md", "the other fields still read");
  });
});

describe("GET /stacks/:stackId/sources: the path the adapter builds", () => {
  let server: Server;
  let baseUrl: string;
  const seen: string[] = [];
  let answer: unknown = { sources: [] };

  before(async () => {
    server = createServer(async (req, res) => {
      for await (const _chunk of req) void _chunk;
      seen.push(req.url ?? "");
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify(answer));
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  after(async () => {
    if (server) await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  test("it reads /stacks/<stackId>/sources and hands the body back unreshaped", async () => {
    const client = new IngestClient({ baseUrl, timeoutMs: 2000 });
    const stackId = "stack con espacio/1";
    const published = {
      sources: [
        { documentId: OUR_DOCUMENT, storagePath: STORAGE_PATH, sourceIdentity: CONTENT_HASH, state: "compiled" },
      ],
    };
    answer = published;

    const response = await client.listStackSources(stackId);

    assert.equal(response.status, 200);
    assert.deepEqual(seen.at(-1), `/stacks/${encodeURIComponent(stackId)}/sources`, "ONE encoded segment");
    // Byte for byte: what the provider publishes is the contract, and reading it is the
    // caller's job (see the selection cases above).
    assert.deepEqual(response.body, published);
    assert.deepEqual(readWikiSources(response.body)?.entries[0]?.documentId, OUR_DOCUMENT);
  });
});
