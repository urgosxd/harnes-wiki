import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { isCapabilityPath, selectSourceByCapability } from "../src/ingest/source-capability.ts";

/**
 * WHY THIS FILE EXISTS, AND WHY IT HAS NO HTTP IN IT
 *
 * A retraction deletes the file the wiki stored, and the identity of that file is decided
 * HERE: the row whose `storagePath` is the capability path we built at ingest. Everything
 * upstream of this decision is transport; everything downstream is an irreversible
 * deletion. So the rule is asserted as a pure function of a published listing — no server,
 * no database, no route — and it is asserted by MUTATING the rule: relax the anchor or drop
 * the secret comparison and a case below goes red by name.
 *
 * Three ways of getting it wrong are invisible on screen, and each has a case here:
 *
 *  1. A SUBSTRING ANCHOR. `includes(documentId)` matches `/documents/<id>x/...` too, so a
 *     retraction would hand the wiki a handle for someone else's file.
 *  2. DROPPING THE SECRET. The same document ingested twice yields two rows under one id
 *     and two secrets; matching on the id alone cannot tell which file to delete.
 *  3. READING A FAILED READ AS AN ABSENCE. `undefined` (or nothing readable) must be
 *     `cannot-determine`, never an empty listing and never `not-listed`.
 */

const OUR_DOCUMENT = "doc-7f3a";
const OUR_SECRET = "s3cr3t-9c1d";
const OTHER_DOCUMENT = "doc-1100";
const OTHER_SECRET = "s3cr3t-0000";

/** The capability path our own server builds for a document: id, secret, filename. */
function ourCapability(
  filename: string,
  secret: string = OUR_SECRET,
  documentId: string = OUR_DOCUMENT,
): string {
  return `/documents/${documentId}/${secret}/${encodeURIComponent(filename)}`;
}

describe("isCapabilityPath: the anchor is structural, never a substring", () => {
  test("our own capability path matches", () => {
    assert.equal(isCapabilityPath(ourCapability("informe.md"), OUR_DOCUMENT, OUR_SECRET), true);
    // Whatever host the producer puts in front is not part of the structure we read.
    assert.equal(
      isCapabilityPath(`http://127.0.0.1:5173${ourCapability("informe.md")}`, OUR_DOCUMENT, OUR_SECRET),
      true,
    );
  });

  test("a LONGER id that STARTS WITH ours is another id: the anchoring pin", () => {
    const longerId = `${OUR_DOCUMENT}x`;
    assert.equal(ourCapability("informe.md", OUR_SECRET, longerId).includes(OUR_DOCUMENT), true);
    assert.equal(
      isCapabilityPath(ourCapability("informe.md", OUR_SECRET, longerId), OUR_DOCUMENT, OUR_SECRET),
      false,
    );
  });

  test("the same id with the WRONG secret is not our path", () => {
    assert.equal(isCapabilityPath(ourCapability("informe.md", OTHER_SECRET), OUR_DOCUMENT, OUR_SECRET), false);
  });

  test("the filename decides nothing: a different name still matches", () => {
    assert.equal(isCapabilityPath(ourCapability("otro nombre.md"), OUR_DOCUMENT, OUR_SECRET), true);
  });

  test("an ENCODED filename matches an unencoded one", () => {
    const encoded = ourCapability("informe final.md");
    assert.ok(encoded.endsWith("/informe%20final.md"), "the segment is encoded, as we built it");
    assert.equal(isCapabilityPath(encoded, OUR_DOCUMENT, OUR_SECRET), true);
  });
});

describe("selectSourceByCapability: zero, one, many, and the unknown-safe rule", () => {
  test("ZERO matches is cannot-determine, and absence is never claimed", () => {
    const decision = selectSourceByCapability(
      [
        { documentId: OTHER_DOCUMENT, storagePath: ourCapability("otro.md", OTHER_SECRET, OTHER_DOCUMENT) },
        { documentId: OTHER_DOCUMENT, storagePath: "wiki/sources/tercero.md" },
      ],
      OUR_DOCUMENT,
      OUR_SECRET,
    );

    assert.equal(decision.outcome, "cannot-determine");
    assert.equal(decision.outcome === "cannot-determine" && decision.reason, "capability-absent");
    assert.equal(JSON.stringify(decision).includes("not-listed"), false);
  });

  test("ONE matching row is selected, with its storagePath byte for byte", () => {
    const published = `http://127.0.0.1:5173${ourCapability("informe final.md")}`;
    const decision = selectSourceByCapability(
      [{ documentId: OTHER_DOCUMENT, storagePath: "wiki/sources/otro.md" }, { documentId: OUR_DOCUMENT, storagePath: published }],
      OUR_DOCUMENT,
      OUR_SECRET,
    );

    assert.equal(decision.outcome, "selected");
    assert.equal(decision.outcome === "selected" && decision.storagePath, published);
  });

  test("a row whose id STARTS WITH ours is NOT selected", () => {
    const longerId = `${OUR_DOCUMENT}x`;
    const decision = selectSourceByCapability(
      [{ documentId: longerId, storagePath: ourCapability("informe.md", OUR_SECRET, longerId) }],
      OUR_DOCUMENT,
      OUR_SECRET,
    );

    assert.notEqual(decision.outcome, "selected");
    assert.equal(decision.outcome, "cannot-determine");
    assert.equal(decision.outcome === "cannot-determine" && decision.reason, "capability-absent");
  });

  test("the same id with the WRONG secret is NOT selected", () => {
    const decision = selectSourceByCapability(
      [{ documentId: OUR_DOCUMENT, storagePath: ourCapability("informe.md", OTHER_SECRET) }],
      OUR_DOCUMENT,
      OUR_SECRET,
    );

    assert.notEqual(decision.outcome, "selected");
    assert.equal(decision.outcome, "cannot-determine");
    assert.equal(decision.outcome === "cannot-determine" && decision.reason, "capability-absent");
  });

  test("a different filename with our secret is still selected", () => {
    // Re-ingesting one document under another name is ordinary; names also collide across
    // Stacks and documents, which is exactly why they decide nothing.
    const published = ourCapability("informe-renombrado.md");
    const decision = selectSourceByCapability(
      [{ documentId: OUR_DOCUMENT, storagePath: published }],
      OUR_DOCUMENT,
      OUR_SECRET,
    );

    assert.equal(decision.outcome === "selected" && decision.storagePath, published);
  });

  test("an ENCODED filename in the row matches an unencoded filename", () => {
    const published = ourCapability("informe final.md");
    const decision = selectSourceByCapability(
      [{ documentId: OUR_DOCUMENT, storagePath: published }],
      OUR_DOCUMENT,
      OUR_SECRET,
    );

    assert.equal(decision.outcome === "selected" && decision.storagePath, published);
  });

  test("TWO matching rows are ambiguous, and both candidates travel with their state", () => {
    const published = ourCapability("informe.md");
    const decision = selectSourceByCapability(
      [
        { documentId: OUR_DOCUMENT, storagePath: published, state: "compiled" },
        { documentId: OUR_DOCUMENT, storagePath: published, state: "stale" },
      ],
      OUR_DOCUMENT,
      OUR_SECRET,
    );

    assert.equal(decision.outcome, "ambiguous");
    if (decision.outcome !== "ambiguous") return;
    assert.deepEqual(
      decision.candidates.map((candidate) => candidate.storagePath),
      [published, published],
      "each candidate carries the published path, unchanged",
    );
    assert.deepEqual(
      decision.candidates.map((candidate) => candidate.state),
      ["compiled", "stale"],
      "and the wiki's own state word, so a caller can show which is which",
    );
  });

  test("a row with NO usable storagePath is unusable, not dropped silently", () => {
    const decision = selectSourceByCapability(
      [
        { documentId: OUR_DOCUMENT, storagePath: null },
        { documentId: OTHER_DOCUMENT, storagePath: ourCapability("otro.md", OTHER_SECRET, OTHER_DOCUMENT) },
      ],
      OUR_DOCUMENT,
      OUR_SECRET,
    );

    assert.equal(decision.outcome, "cannot-determine");
    assert.equal(decision.outcome === "cannot-determine" && decision.reason, "unusable-row");
  });

  test("an UNREADABLE body or row is unknown, never an empty list, never not-listed", () => {
    for (const body of [undefined, null, "text", 42, { unexpected: "shape" }, {}]) {
      const decision = selectSourceByCapability(body, OUR_DOCUMENT, OUR_SECRET);
      assert.equal(decision.outcome, "cannot-determine", `body ${JSON.stringify(body)}`);
      assert.equal(decision.outcome === "cannot-determine" && decision.reason, "unreadable-row");
      assert.equal(Array.isArray(decision), false, "never an empty list dressed as a listing");
      assert.equal(JSON.stringify(decision).includes("not-listed"), false);
    }

    // A body that ARRIVED but holds an entry we cannot read: also unknown.
    const decision = selectSourceByCapability(
      [null, { documentId: OTHER_DOCUMENT, storagePath: "wiki/sources/otro.md" }],
      OUR_DOCUMENT,
      OUR_SECRET,
    );
    assert.equal(decision.outcome, "cannot-determine");
    assert.equal(decision.outcome === "cannot-determine" && decision.reason, "unreadable-row");
  });

  test("an EMPTY listing and an UNREADABLE body are DIFFERENT outcomes, never one", () => {
    // The whole point of the unknown-safe rule: `[]` means "the wiki answered and holds
    // nothing addressable here", `undefined` means "we could not read the answer". A failed
    // read that collapses into the empty listing is a fault silently reported as a fact,
    // and the sentence a reader would then see ("there is no source") was never earned.
    const empty = selectSourceByCapability([], OUR_DOCUMENT, OUR_SECRET);
    assert.equal(empty.outcome, "cannot-determine");
    assert.equal(empty.outcome === "cannot-determine" && empty.reason, "capability-absent");

    const unreadable = selectSourceByCapability(undefined, OUR_DOCUMENT, OUR_SECRET);
    assert.equal(unreadable.outcome, "cannot-determine");
    assert.equal(unreadable.outcome === "cannot-determine" && unreadable.reason, "unreadable-row");

    assert.notDeepEqual(empty, unreadable, "a failed read must never look like 'there is no source'");
  });

  test("both spellings of every published field are read, under any envelope", () => {
    const published = ourCapability("informe.md");
    const rows = [{ document_id: OUR_DOCUMENT, storage_path: published, source_identity: "sha256:aa", state: "compiled" }];
    for (const body of [rows, { documents: rows }, { sources: rows }, { items: rows }, { data: rows }]) {
      const decision = selectSourceByCapability(body, OUR_DOCUMENT, OUR_SECRET);
      assert.equal(
        decision.outcome === "selected" && decision.storagePath,
        published,
        `envelope ${JSON.stringify(body).slice(0, 24)}`,
      );
    }
  });
});
