import { describe, it, expect } from "vitest";
import {
  CONTRADICTION_BLOCK_RESOLUTIONS,
  CONTRADICTION_BLOCK_STATUSES,
  CONTRADICTION_RESOLVE_STATUSES,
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
  it("names the R2 resolve statuses in the contract's order", () => {
    expect(CONTRADICTION_RESOLVE_STATUSES).toEqual([
      "keep_both",
      "mark_disputed",
      "supersede",
      "reject_claim",
      "request_more_evidence",
      "human_review",
    ]);
  });

  it("names the R4 block statuses in the contract's order", () => {
    expect(CONTRADICTION_BLOCK_STATUSES).toEqual(["open", "justified", "rejected"]);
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
