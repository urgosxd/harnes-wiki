import { describe, it, expect } from "vitest";
import {
  CONTRADICTION_BLOCK_RESOLUTIONS,
  CONTRADICTION_BLOCK_STATUSES,
  CONTRADICTION_RESOLVE_STATUSES,
  isNonActionableStatus,
  readContradictionBlockResolveResult,
  readContradictionBlocks,
  readContradictionFindings,
  readContradictionResolveResult,
  readFindingAcceptResult,
} from "./contradictions.ts";

/**
 * WHY THESE ASSERTIONS
 *
 * The readers are the only gate between the wire and the screens that act on it. Two
 * properties matter beyond the happy path: the enum vocabularies must be the contract's
 * exact strings in the contract's order, because the UI enumerates them; and a legacy or
 * partial payload must neither throw nor have a field FABRICATED for it - an absent key
 * stays absent, a `null` stays `null`, and a key the contract does not carry (`token`,
 * `relationshipId` on a finding) never appears.
 */
describe("contract enums", () => {
  it("names the R2 resolve statuses in the contract's order, refuted last", () => {
    // The refuted literal is the PROVISIONAL addition (S2/S5): it is appended at the END so the
    // six statuses the R2 contract already published keep their values and their order.
    expect(CONTRADICTION_RESOLVE_STATUSES).toEqual([
      "keep_both",
      "mark_disputed",
      "supersede",
      "reject_claim",
      "request_more_evidence",
      "human_review",
      "refuted",
    ]);
  });

  it("names the R4 block statuses in the contract's order", () => {
    expect(CONTRADICTION_BLOCK_STATUSES).toEqual(["open", "justified", "rejected"]);
  });

  it("recognises auto_retired as non-actionable without widening the resolve enum", () => {
    // The backend retires a finding on its own (S1): the literal is outside the R2 enum, so the
    // helper names it without adding a member the POST resolve body would then accept.
    expect(isNonActionableStatus("auto_retired")).toBe(true);
    expect(CONTRADICTION_RESOLVE_STATUSES).not.toContain("auto_retired");
    expect(
      [...CONTRADICTION_RESOLVE_STATUSES].filter((status) => isNonActionableStatus(status)),
    ).toEqual([]);
    expect(isNonActionableStatus("open")).toBe(false);
    expect(isNonActionableStatus("reported")).toBe(false);
    expect(isNonActionableStatus(undefined)).toBe(false);
  });

  it("names the R5 block resolutions in the contract's order", () => {
    expect(CONTRADICTION_BLOCK_RESOLUTIONS).toEqual(["justified", "rejected"]);
  });
});

const FULL_FINDING = {
  stackId: "stack-1",
  findingId: "f-1",
  rule: "contradicts-command",
  threat: "MEDIUM",
  tier: "tier-1",
  class: "entity",
  subject: "install",
  message: '"a" contradicts "b"',
  confidence: 0.9,
  classification: "direct",
  severityBand: "medium",
  explanation: "both cannot hold",
  evidenceFingerprint: "fp-1",
  status: "reported",
  resolvedAt: null,
  runs: 2,
  firstSeenAt: "2026-01-01T00:00:00.000Z",
  lastSeenAt: "2026-01-02T00:00:00.000Z",
};

describe("readContradictionFindings", () => {
  it("reads a full R1 finding and keeps its exact wire keys", () => {
    const findings = readContradictionFindings([FULL_FINDING]);

    expect(findings).toEqual([FULL_FINDING]);
    const first = findings[0] ?? {};
    expect("token" in first).toBe(false);
    expect("relationshipId" in first).toBe(false);
  });

  it("keeps a legacy partial finding and fabricates nothing", () => {
    // A payload written before the extra keys existed carries only the identity and the
    // sentence. Filling in a threat or a status here would invent a verdict.
    const findings = readContradictionFindings([
      { findingId: "f-1", message: '"a" contradicts "b"' },
    ]);

    expect(findings).toEqual([{ findingId: "f-1", message: '"a" contradicts "b"' }]);
    const first = findings[0] ?? {};
    expect("threat" in first).toBe(false);
    expect("status" in first).toBe(false);
    expect("token" in first).toBe(false);
  });

  it("drops fields whose wire value does not match the contract", () => {
    // A value this build cannot read stays ABSENT instead of being coerced into a
    // vocabulary: an unknown threat is not a LOW one.
    const findings = readContradictionFindings([
      {
        findingId: "f-1",
        threat: "CRITICAL",
        class: "hypothesis",
        confidence: "high",
        runs: "many",
      },
    ]);

    expect(findings).toEqual([{ findingId: "f-1" }]);
  });

  it("keeps resolvedAt null and resolvedAt absent apart", () => {
    const findings = readContradictionFindings([
      { findingId: "a", resolvedAt: null },
      { findingId: "b" },
    ]);

    expect(findings).toEqual([{ findingId: "a", resolvedAt: null }, { findingId: "b" }]);
    expect("resolvedAt" in (findings[1] ?? {})).toBe(false);
  });

  it("skips entries that are not objects and never throws", () => {
    const findings = readContradictionFindings([null, "x", [], 7, { findingId: "f-1" }]);

    expect(findings).toEqual([{ findingId: "f-1" }]);
  });

  it("answers an empty list for a payload that is not an array", () => {
    for (const payload of [undefined, null, "x", 3, {}, { findings: [] }]) {
      expect(readContradictionFindings(payload)).toEqual([]);
    }
  });
});

/**
 * The refuted-claim contract is PROVISIONAL (S1) and its names are read ONLY here (S3/S5).
 *
 * Three keys were appended to the finding (`documentId`, `affectedRelationshipIds`,
 * `refutedRelationshipIds`) and one to the R2 answer. The reader rule is the module's own:
 * a key the payload published with a readable value is kept verbatim; a key it omitted, or a
 * value whose wire type contradicts the contract, stays ABSENT — never invented, never coerced.
 */
describe("provisional refuted contract: new fields (S3/S5)", () => {
  it("reads documentId, affectedRelationshipIds and refutedRelationshipIds on a finding", () => {
    const finding = {
      stackId: "stack-1",
      findingId: "f-1",
      message: '"a" contradicts "b"',
      status: "refuted",
      documentId: "doc-1",
      affectedRelationshipIds: ["rel-1", "rel-2"],
      refutedRelationshipIds: ["rel-1"],
    };

    const findings = readContradictionFindings([finding]);

    expect(findings).toEqual([finding]);
    expect(findings[0]?.documentId).toBe("doc-1");
    expect(findings[0]?.affectedRelationshipIds).toEqual(["rel-1", "rel-2"]);
    expect(findings[0]?.refutedRelationshipIds).toEqual(["rel-1"]);
  });

  it("leaves the three new keys ABSENT when the payload omits them", () => {
    const findings = readContradictionFindings([{ findingId: "f-1" }]);

    expect(findings).toEqual([{ findingId: "f-1" }]);
    const first = findings[0] ?? {};
    expect("documentId" in first).toBe(false);
    expect("affectedRelationshipIds" in first).toBe(false);
    expect("refutedRelationshipIds" in first).toBe(false);
  });

  it("keeps an empty relationship list as an empty list, not as an absent key", () => {
    const findings = readContradictionFindings([
      { findingId: "f-1", affectedRelationshipIds: [], refutedRelationshipIds: [] },
    ]);

    expect(findings).toEqual([
      { findingId: "f-1", affectedRelationshipIds: [], refutedRelationshipIds: [] },
    ]);
    expect("affectedRelationshipIds" in (findings[0] ?? {})).toBe(true);
    expect("refutedRelationshipIds" in (findings[0] ?? {})).toBe(true);
  });

  it("drops a mistyped new value instead of coercing it", () => {
    const findings = readContradictionFindings([
      { findingId: "f-1", documentId: 7, affectedRelationshipIds: "rel-1", refutedRelationshipIds: 3 },
      {
        findingId: "f-2",
        affectedRelationshipIds: ["rel-1", 2, null, "rel-2", { id: "rel-3" }],
        refutedRelationshipIds: [{}],
      },
    ]);

    expect(findings).toEqual([
      { findingId: "f-1" },
      { findingId: "f-2", affectedRelationshipIds: ["rel-1", "rel-2"], refutedRelationshipIds: [] },
    ]);
    const first = findings[0] ?? {};
    expect("documentId" in first).toBe(false);
    expect("affectedRelationshipIds" in first).toBe(false);
    expect("refutedRelationshipIds" in first).toBe(false);
  });

  it("reads a refuted R2 answer with refutedRelationshipIds", () => {
    const said = {
      outcome: "resolved",
      findingId: "f-1",
      status: "refuted",
      reason: "las dos afirmaciones se retiraron",
      resolvedAt: "2026-01-02T00:00:00.000Z",
      message: "finding f-1 refuted",
      refutedRelationshipIds: ["rel-1", "rel-2"],
    };

    expect(readContradictionResolveResult(said)).toEqual(said);
    expect(readContradictionResolveResult(said).refutedRelationshipIds).toEqual(["rel-1", "rel-2"]);
  });

  it("leaves refutedRelationshipIds absent on the R2 answer when omitted or mistyped", () => {
    const omitted = readContradictionResolveResult({ outcome: "resolved", status: "refuted" });
    const mistyped = readContradictionResolveResult({
      outcome: "resolved",
      status: "refuted",
      refutedRelationshipIds: "rel-1",
    });
    const mixed = readContradictionResolveResult({
      status: "refuted",
      refutedRelationshipIds: ["rel-1", 2, null],
    });

    expect(omitted).toEqual({ outcome: "resolved", status: "refuted" });
    expect("refutedRelationshipIds" in omitted).toBe(false);
    expect(mistyped).toEqual({ outcome: "resolved", status: "refuted" });
    expect("refutedRelationshipIds" in mistyped).toBe(false);
    expect(mixed.refutedRelationshipIds).toEqual(["rel-1"]);
  });
});

/**
 * The FINAL backend contract (S13) types the resolve answer's `status` as `string|null`: a refused
 * answer publishes `status: null` and `resolvedAt: null` alongside an empty
 * `refutedRelationshipIds`. The reader keeps every key the payload published, `null` included,
 * exactly as it already does for `resolvedAt` (nullableTextField).
 */
describe("final backend contract: resolve-result reader (S13)", () => {
  it("keeps a published status: null, resolvedAt: null and empty refutedRelationshipIds on a refused answer", () => {
    const refused = {
      outcome: "refused",
      findingId: "f",
      status: null,
      reason: "already refuted",
      resolvedAt: null,
      message: "already resolved",
      refutedRelationshipIds: [],
    };

    const read = readContradictionResolveResult(refused);

    expect(read).toEqual(refused);
    expect(read.status).toBeNull();
    expect(read.resolvedAt).toBeNull();
    expect(read.refutedRelationshipIds).toEqual([]);
    expect("status" in read).toBe(true);
  });

  it("keeps a published empty refutedRelationshipIds on every non-refuted status", () => {
    const six = [
      "keep_both",
      "mark_disputed",
      "supersede",
      "reject_claim",
      "request_more_evidence",
      "human_review",
    ] as const;

    for (const status of six) {
      const said = {
        outcome: "resolved",
        findingId: "f-1",
        status,
        reason: "chosen",
        resolvedAt: null,
        message: `finding f-1 resolved as ${status}`,
        refutedRelationshipIds: [],
      };

      const read = readContradictionResolveResult(said);

      expect(read).toEqual(said);
      expect(read.refutedRelationshipIds).toEqual([]);
      expect("refutedRelationshipIds" in read).toBe(true);
    }
  });

  it("keeps a string status unchanged", () => {
    const said = {
      outcome: "resolved",
      findingId: "f-1",
      status: "mark_disputed",
      reason: "chosen",
      resolvedAt: "2026-01-02T00:00:00.000Z",
      message: "finding f-1 marked disputed",
      refutedRelationshipIds: [],
    };

    const read = readContradictionResolveResult(said);

    expect(read).toEqual(said);
    expect(read.status).toBe("mark_disputed");
  });
});

const FULL_BLOCK = {
  stackId: "stack-1",
  token: "tok-1",
  findingId: "f-1",
  status: "open",
  note: null,
  createdAt: "2026-01-01T00:00:00.000Z",
  resolvedAt: null,
};

describe("readContradictionBlocks", () => {
  it("reads a full R4 block with its exact wire keys", () => {
    expect(readContradictionBlocks([FULL_BLOCK])).toEqual([FULL_BLOCK]);
  });

  it("keeps a partial block and drops values outside the contract", () => {
    const blocks = readContradictionBlocks([
      { token: "tok-1", status: "quarantined", note: 3, createdAt: null },
    ]);

    expect(blocks).toEqual([{ token: "tok-1" }]);
  });

  it("keeps a note verbatim when the block carries one", () => {
    const blocks = readContradictionBlocks([{ token: "tok-1", note: "held for review" }]);

    expect(blocks).toEqual([{ token: "tok-1", note: "held for review" }]);
  });

  it("skips entries that are not objects and answers [] for a non-array payload", () => {
    expect(readContradictionBlocks([null, 2, { token: "tok-1" }])).toEqual([{ token: "tok-1" }]);
    for (const payload of [undefined, null, "x", 3, {}]) {
      expect(readContradictionBlocks(payload)).toEqual([]);
    }
  });
});

describe("readContradictionResolveResult (R2)", () => {
  const FULL = {
    outcome: "resolved",
    findingId: "f-1",
    status: "mark_disputed",
    reason: "both claims stay visible",
    resolvedAt: "2026-01-02T00:00:00.000Z",
    message: "finding f-1 marked disputed",
  };

  it("reads the full R2 answer", () => {
    expect(readContradictionResolveResult(FULL)).toEqual(FULL);
  });

  it("reads a refused answer and keeps its own outcome", () => {
    const refused = { ...FULL, outcome: "refused", message: "already resolved" };

    expect(readContradictionResolveResult(refused)).toEqual(refused);
  });

  it("never throws and never fabricates for garbage", () => {
    for (const payload of [undefined, null, "x", 3, [], ["a"]]) {
      expect(readContradictionResolveResult(payload)).toEqual({});
    }
  });

  it("leaves an unknown outcome and missing fields absent", () => {
    expect(readContradictionResolveResult({ outcome: "later", message: "ok" })).toEqual({
      message: "ok",
    });
  });
});

describe("readFindingAcceptResult (R3)", () => {
  const FULL = {
    outcome: "accepted",
    findingId: "f-1",
    rule: "contradicts-command",
    reason: "the lower-threat claim was kept",
    findingCount: 3,
    acceptedCount: 1,
    message: "accepted 1 of 3",
  };

  it("reads the full R3 answer", () => {
    expect(readFindingAcceptResult(FULL)).toEqual(FULL);
  });

  it("drops non-numeric counts and an unknown outcome", () => {
    expect(
      readFindingAcceptResult({
        outcome: "queued",
        findingCount: "3",
        acceptedCount: 1,
        message: "accepted 1",
      }),
    ).toEqual({ acceptedCount: 1, message: "accepted 1" });
  });

  it("answers an empty object for garbage", () => {
    for (const payload of [undefined, null, "x", 3, [], ["a"]]) {
      expect(readFindingAcceptResult(payload)).toEqual({});
    }
  });
});

describe("readContradictionBlockResolveResult (R5)", () => {
  const FULL = {
    outcome: "resolved",
    token: "tok-1",
    findingId: "f-1",
    status: "justified",
    reason: "checked by hand",
    note: null,
    resolvedAt: "2026-01-02T00:00:00.000Z",
    message: "block tok-1 justified",
  };

  it("reads the full R5 answer, note included", () => {
    const read = readContradictionBlockResolveResult(FULL);

    expect(read).toEqual(FULL);
    expect(read.note).toBeNull();
  });

  it("keeps an absent note absent instead of writing null", () => {
    const read = readContradictionBlockResolveResult({ token: "tok-1", status: "justified" });

    expect(read).toEqual({ token: "tok-1", status: "justified" });
    expect("note" in read).toBe(false);
  });

  it("drops a status outside the block vocabulary and answers {} for garbage", () => {
    expect(readContradictionBlockResolveResult({ token: "tok-1", status: "pending" })).toEqual({
      token: "tok-1",
    });
    for (const payload of [undefined, null, "x", 3, [], ["a"]]) {
      expect(readContradictionBlockResolveResult(payload)).toEqual({});
    }
  });
});

/**
 * THE PROSE PROVENANCE CONTRACT (provider `db2e29ca`).
 *
 * A prose-contradiction finding carries one optional `prose` object after the contract's 21 keys,
 * and only when it stores a value that is not null. The reader copies ONLY the six declared keys
 * of that object (never a spread) and keeps the same rule as every other field: a value whose
 * wire type contradicts the contract stays ABSENT rather than being coerced, and a published
 * object — even an empty one — is the object the payload said.
 */
describe("prose provenance contract (provider db2e29ca)", () => {
  const PROSE = {
    documentId: null,
    page: "policy",
    line: 3,
    claim: "La regla se cumple.",
    citation: "notes.md:4-5",
    fragment: "linea uno\nlinea dos",
  };

  const CONTRACT_KEYS = [
    "stackId",
    "findingId",
    "rule",
    "threat",
    "tier",
    "class",
    "subject",
    "message",
    "confidence",
    "classification",
    "severityBand",
    "explanation",
    "evidenceFingerprint",
    "status",
    "resolvedAt",
    "runs",
    "firstSeenAt",
    "lastSeenAt",
    "documentId",
    "affectedRelationshipIds",
    "refutedRelationshipIds",
  ];

  // The example JSON from the agreed contract (Pair, provider db2e29ca).
  const CONTRACT_FINDING = {
    stackId: "stack-1",
    findingId: "kgf:0123456789abcdef",
    rule: "prose-contradiction",
    threat: "MEDIUM",
    tier: "provider-judgement",
    class: "prose",
    subject: "policy",
    message: '"La regla se cumple." contradicts "la regla no se cumple"',
    confidence: 0.8,
    classification: "contradicted",
    severityBand: "moderate",
    explanation: "both cannot hold",
    evidenceFingerprint: "fp-prose",
    status: "reported",
    resolvedAt: null,
    runs: 1,
    firstSeenAt: "2026-12-28T00:00:00.000Z",
    lastSeenAt: "2026-12-28T00:00:00.000Z",
    documentId: "doc:policy",
    affectedRelationshipIds: [],
    refutedRelationshipIds: [],
    prose: PROSE,
  };

  it("reads the contract example: the 21 keys in order plus prose last, and round-trips every value", () => {
    const [reading] = readContradictionFindings([CONTRACT_FINDING]);

    expect(CONTRACT_KEYS).toHaveLength(21);
    expect(Object.keys(reading ?? {})).toEqual([...CONTRACT_KEYS, "prose"]);
    expect(Object.keys(reading?.prose ?? {})).toEqual([
      "documentId",
      "page",
      "line",
      "claim",
      "citation",
      "fragment",
    ]);
    expect(reading).toEqual(CONTRACT_FINDING);
    expect(reading?.prose).toEqual(PROSE);
  });

  it("keeps the complete prose object and drops unknown keys inside prose", () => {
    const [reading] = readContradictionFindings([
      { findingId: "f-1", prose: { ...PROSE, extra: "drop me", relationshipId: "r-1" } },
    ]);

    expect(reading?.prose).toEqual(PROSE);
    expect("extra" in (reading?.prose ?? {})).toBe(false);
    expect("relationshipId" in (reading?.prose ?? {})).toBe(false);
  });

  it("leaves prose absent when omitted or when the wire value is not an object", () => {
    for (const prose of [undefined, "x", 3, [], null, true]) {
      const [reading] = readContradictionFindings([
        prose === undefined ? { findingId: "f-1" } : { findingId: "f-1", prose },
      ]);
      expect(reading).toEqual({ findingId: "f-1" });
      expect("prose" in (reading ?? {})).toBe(false);
    }
  });

  it("keeps a published empty prose object as an empty object", () => {
    const [reading] = readContradictionFindings([{ findingId: "f-1", prose: {} }]);

    expect(reading).toEqual({ findingId: "f-1", prose: {} });
    expect("prose" in (reading ?? {})).toBe(true);
  });

  it("preserves prose documentId null and drops mistyped prose values", () => {
    const [nullable] = readContradictionFindings([
      { findingId: "f-1", prose: { documentId: null, line: "3" } },
    ]);
    expect(nullable?.prose).toEqual({ documentId: null });
    expect("line" in (nullable?.prose ?? {})).toBe(false);

    const [stringId] = readContradictionFindings([
      { findingId: "f-2", prose: { documentId: "doc:policy" } },
    ]);
    expect(stringId?.prose).toEqual({ documentId: "doc:policy" });

    const [mistyped] = readContradictionFindings([
      {
        findingId: "f-3",
        prose: { documentId: 5, page: 4, line: "3", claim: [], citation: {}, fragment: null },
      },
    ]);
    expect(mistyped?.prose).toEqual({});
    expect("documentId" in (mistyped?.prose ?? {})).toBe(false);
    expect("line" in (mistyped?.prose ?? {})).toBe(false);
  });
});
