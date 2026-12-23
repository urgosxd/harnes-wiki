import { test, describe } from "node:test";
import assert from "node:assert/strict";
import {
  isCapabilityPath,
  isRetiredState,
  orderCapabilityRows,
  resolveCapabilityRows,
  selectSourceByCapability,
  type CapabilityCandidateRow,
} from "../src/ingest/source-capability.ts";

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

// ---------------------------------------------------------------------------
// Rule D — the ONE deterministic rule for duplicate capability-path rows (S3)
// ---------------------------------------------------------------------------

/** One matched row as a listing publishes it, with the rule-D fields named for the test. */
interface CandidateSpec {
  documentId?: string | null;
  storagePath?: string;
  sourceIdentity?: string | null;
  state?: string | null;
  timestamp?: string | null;
  hashLike?: string | null;
}
const candidate = (overrides: CandidateSpec = {}) => ({
  documentId: overrides.documentId === undefined ? OUR_DOCUMENT : overrides.documentId,
  storagePath: overrides.storagePath ?? ourCapability("informe.md"),
  sourceIdentity: overrides.sourceIdentity ?? null,
  state: overrides.state === undefined ? "compiled" : overrides.state,
  // A timestamp is published as `ingested_at` on the /documents axis (and is absent on
  // /sources), so the fixture publishes the raw listing field the tolerant reader reads.
  ...(overrides.timestamp ? { ingested_at: overrides.timestamp } : {}),
  // `hashLike` is `sourceIdentity` on /sources and `source_hash` on /documents.
  ...(overrides.sourceIdentity === undefined && overrides.hashLike
    ? { source_hash: overrides.hashLike }
    : {}),
});

const pathOf = (name: string) => `wiki${ourCapability(name)}`;

const matchedOf = (rows: readonly unknown[], wanted = ourCapability("informe.md")) => {
  const decision = resolveCapabilityRows(rows, OUR_DOCUMENT, OUR_SECRET, wanted);
  assert.equal(decision.outcome, "matched", "these rows all carry our capability path");
  if (decision.outcome !== "matched") throw new Error("unreachable");
  return decision;
};

describe("rule D: K1 alive beats retired (RETIRED_STATES is a tolerant read)", () => {
  test("an alive row wins over a retired one even when the retired path sorts first", () => {
    const retired = candidate({ storagePath: pathOf("a.md"), state: "retired" });
    const alive = candidate({ storagePath: pathOf("z.md"), state: "compiled" });
    const decision = matchedOf([retired, alive]);
    assert.equal(decision.winner.storagePath, pathOf("z.md"));
    assert.deepEqual(
      decision.ordered.map((row) => row.storagePath),
      [pathOf("z.md"), pathOf("a.md")],
      "the whole set is ordered alive-first, so the retract sweep starts with the live row",
    );
    assert.equal(decision.retiredCount, 1);
  });

  test("every RETIRED_STATES word retires a row, trimmed and case-folded", () => {
    for (const state of ["retired", "forgotten", "deleted", "removed", "gone"]) {
      assert.equal(isRetiredState(state), true, state);
      assert.equal(isRetiredState(`  ${state.toUpperCase()}  `), true, `${state} trimmed and case-folded`);
    }
    for (const state of [null, undefined, "", "compiled", "compiling", "stale", "unknown-word"]) {
      assert.equal(isRetiredState(state), false, `${JSON.stringify(state)} is alive (unknown = alive)`);
    }
  });

  test("when ZERO rows are alive, K1 does not separate and the later keys decide", () => {
    const first = candidate({ storagePath: pathOf("a.md"), state: "retired" });
    const second = candidate({ storagePath: pathOf("z.md"), state: "deleted" });
    const decision = matchedOf([second, first]);
    assert.equal(decision.winner.storagePath, pathOf("a.md"), "K4 path ascending decides");
    assert.equal(decision.retiredCount, 2);
    assert.deepEqual(decision.ordered.map((row) => row.storagePath), [pathOf("a.md"), pathOf("z.md")]);
  });
});

describe("rule D: K2 timestamp decides only when every row publishes one", () => {
  test("the unique newest timestamp wins among alive rows", () => {
    const older = candidate({
      storagePath: pathOf("a.md"),
      timestamp: "2026-01-01T00:00:00.000Z",
    });
    const newer = candidate({
      storagePath: pathOf("z.md"),
      timestamp: "2026-02-01T00:00:00.000Z",
    });
    const decision = matchedOf([older, newer]);
    assert.equal(decision.winner.storagePath, pathOf("z.md"), "newer wins even though its path sorts last");
  });

  test("a tied maximum timestamp does not separate; the next key decides", () => {
    const a = candidate({ storagePath: pathOf("a.md"), timestamp: "2026-02-01T00:00:00.000Z" });
    const z = candidate({ storagePath: pathOf("z.md"), timestamp: "2026-02-01T00:00:00.000Z" });
    const decision = matchedOf([z, a]);
    assert.equal(decision.winner.storagePath, pathOf("a.md"), "K4 path ascending");
  });

  test("when NOT every row publishes a timestamp, K2 is skipped entirely", () => {
    const withTime = candidate({
      storagePath: pathOf("z.md"),
      timestamp: "2026-02-01T00:00:00.000Z",
    });
    const withoutTime = candidate({ storagePath: pathOf("a.md"), timestamp: null });
    const decision = matchedOf([withTime, withoutTime]);
    assert.equal(
      decision.winner.storagePath,
      pathOf("a.md"),
      "the timestamp does not separate because one row never published one",
    );
  });
});

describe("rule D: K3 exact capability path wins when exactly one row carries it", () => {
  test("the row whose path IS the built capability path wins over a lexicographically earlier one", () => {
    const prefixed = candidate({ storagePath: `wiki${ourCapability("a.md")}` });
    const exact = candidate({ storagePath: ourCapability("z.md") });
    const decision = matchedOf([prefixed, exact], ourCapability("z.md"));
    assert.equal(decision.winner.storagePath, ourCapability("z.md"));
  });
});

describe("rule D: K4 identity order is path ascending lexicographic", () => {
  test("the first path ascending wins, and identical paths keep input order (indistinguishable)", () => {
    const b = candidate({ storagePath: pathOf("b.md") });
    const a = candidate({ storagePath: pathOf("a.md") });
    const decision = matchedOf([b, a]);
    assert.equal(decision.winner.storagePath, pathOf("a.md"));

    const first = candidate({ storagePath: pathOf("same.md"), sourceIdentity: "id-1" });
    const second = candidate({ storagePath: pathOf("same.md"), sourceIdentity: "id-2" });
    const tied = matchedOf([first, second]);
    assert.equal(tied.winner.storagePath, pathOf("same.md"));
    assert.equal(tied.winner.sourceIdentity, "id-1", "tied rows are indistinguishable: the first is taken");
    assert.equal(tied.ordered.length, 2, "both rows stay in the set the retract sweeps");
  });
});

describe("rule D: winner is a strict total order (permutation-invariant) (S3)", () => {
  const permutations = <T>(items: readonly T[]): T[][] => {
    if (items.length <= 1) return [[...items]];
    const result: T[][] = [];
    for (let index = 0; index < items.length; index += 1) {
      const rest = [...items.slice(0, index), ...items.slice(index + 1)];
      for (const tail of permutations(rest)) result.push([items[index]!, ...tail]);
    }
    return result;
  };

  test("all 24 permutations of a 4-row set agree on the winner and on the whole order", () => {
    const CAP = ourCapability("informe.md");
    const rows: CapabilityCandidateRow[] = [
      // 1 alive row with the lexicographically EARLIEST path and an older timestamp.
      {
        documentId: OUR_DOCUMENT,
        storagePath: `/a${CAP}`,
        sourceIdentity: null,
        state: "compiled",
        timestamp: "2026-01-01T00:00:00.000Z",
        hashLike: null,
      },
      // 2 alive rows TIED on the newest alive timestamp: K4 decides between them.
      {
        documentId: OUR_DOCUMENT,
        storagePath: `/b${CAP}`,
        sourceIdentity: null,
        state: "compiled",
        timestamp: "2026-02-01T00:00:00.000Z",
        hashLike: null,
      },
      {
        documentId: OUR_DOCUMENT,
        storagePath: `/c${CAP}`,
        sourceIdentity: null,
        state: "compiled",
        timestamp: "2026-02-01T00:00:00.000Z",
        hashLike: null,
      },
      // 1 RETIRED row with the NEWEST timestamp overall: K1 still puts it last.
      {
        documentId: OUR_DOCUMENT,
        storagePath: `/z${CAP}`,
        sourceIdentity: null,
        state: "retired",
        timestamp: "2026-03-01T00:00:00.000Z",
        hashLike: null,
      },
    ];

    const all = permutations(rows);
    assert.equal(all.length, 24, "4 rows have 24 permutations");

    const winners = new Set(
      all.map((permutation) => orderCapabilityRows(permutation, CAP).winner.storagePath),
    );
    assert.deepEqual(
      [...winners],
      [`/b${CAP}`],
      "the winner is '/b' before the capability path, in every one of the 24 permutations",
    );

    const orders = new Set(
      all.map((permutation) =>
        orderCapabilityRows(permutation, CAP)
          .ordered.map((row) => row.storagePath)
          .join("|"),
      ),
    );
    assert.equal(orders.size, 1, "the whole order is permutation-invariant, not just the winner");
  });
});

describe("rule D: hashLike is INFORMATIONAL — it never chooses and never rejects", () => {
  test("differing hashes are reported, and the winner still comes from the path keys", () => {
    const first = candidate({ storagePath: pathOf("a.md"), hashLike: "hash-1" });
    const second = candidate({ storagePath: pathOf("z.md"), hashLike: "hash-2" });
    const decision = matchedOf([second, first]);
    assert.equal(decision.winner.storagePath, pathOf("a.md"), "the hash did not choose");
    assert.equal(decision.hashLikeDiffers, true, "the disagreement is reported");
  });

  test("agreeing hashes are reported as no disagreement", () => {
    const first = candidate({ storagePath: pathOf("a.md"), hashLike: "hash-1" });
    const second = candidate({ storagePath: pathOf("z.md"), hashLike: "hash-1" });
    assert.equal(matchedOf([first, second]).hashLikeDiffers, false);
  });
});

describe("resolveCapabilityRows: the single capability matcher reads both axes tolerantly", () => {
  test("duplicates carrying the same capability path are MATCHED, never rejected as ambiguous", () => {
    const published = ourCapability("informe.md");
    const decision = matchedOf([
      candidate({ storagePath: published, state: "compiled" }),
      candidate({ storagePath: published, state: "compiling" }),
    ]);
    assert.equal(decision.outcome, "matched");
    assert.equal(decision.ordered.length, 2);
    assert.equal(JSON.stringify(decision).includes("ambiguous"), false);
  });

  test("reads an /sources row: hashLike from sourceIdentity, timestamp null, path = storagePath", () => {
    const published = pathOf("informe.md");
    const rows = [
      { documentId: OUR_DOCUMENT, storagePath: published, sourceIdentity: "src-identity-1", state: "compiled" },
      { document_id: OUR_DOCUMENT, storage_path: published, source_identity: "src-identity-2", state: "retired" },
    ];
    const decision = matchedOf(rows);
    assert.equal(decision.winner.sourceIdentity, "src-identity-1");
    assert.equal(decision.winner.hashLike, "src-identity-1");
    assert.equal(decision.winner.timestamp, null, "the /sources axis publishes no timestamp");
    assert.equal(decision.hashLikeDiffers, true);
  });

  test("reads a /documents row: timestamp from ingested_at (then updated_at, then created_at) and hashLike from source_hash", () => {
    const older = {
      id: "up-old",
      storagePath: pathOf("a.md"),
      source_hash: "h-old",
      ingested_at: "2026-01-01T00:00:00.000Z",
      state: "compiled",
    };
    const newer = {
      id: "up-new",
      storagePath: pathOf("z.md"),
      source_hash: "h-new",
      created_at: "2026-03-01T00:00:00.000Z",
      state: "compiled",
    };
    const decision = matchedOf([older, newer]);
    assert.equal(decision.winner.storagePath, pathOf("z.md"));
    assert.equal(decision.winner.timestamp, "2026-03-01T00:00:00.000Z");
    assert.equal(decision.winner.hashLike, "h-new");
    assert.equal(decision.hashLikeDiffers, true);
  });

  test("zero matches and unread bodies stay cannot-determine, never an empty match set", () => {
    const absent = resolveCapabilityRows(
      [{ documentId: OTHER_DOCUMENT, storagePath: ourCapability("otro.md", OTHER_SECRET, OTHER_DOCUMENT) }],
      OUR_DOCUMENT,
      OUR_SECRET,
      ourCapability("informe.md"),
    );
    assert.deepEqual(absent, { outcome: "cannot-determine", reason: "capability-absent" });

    const unreadable = resolveCapabilityRows(undefined, OUR_DOCUMENT, OUR_SECRET, null);
    assert.deepEqual(unreadable, { outcome: "cannot-determine", reason: "unreadable-row" });
  });
});
