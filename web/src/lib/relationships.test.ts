import { describe, it, expect } from "vitest";
import {
  KNOWN_RELATIONSHIP_MODALITIES,
  KNOWN_RELATIONSHIP_POLARITIES,
  KNOWN_RELATIONSHIP_TYPES,
  readDocumentSupersedeResult,
  readRelationshipRetireResult,
  readRelationshipSupersedeResult,
  readStackDocuments,
  readStackRelationships,
  relationshipDisplayLabels,
  relationshipState,
} from "./relationships.ts";

/**
 * WHY THESE ASSERTIONS
 *
 * `relationships.ts` is the only gate between the wire and the entity-override screen. The
 * readers are tolerant on SHAPE (legacy rows, extra keys, malformed entries) and strict on
 * MEANING: a field the payload published with a readable value is kept verbatim, `null` is
 * kept only when the wire sent `null`, an opaque token this build does not name — `type`,
 * `polarity`, `modality` — is kept VERBATIM rather than coerced, dropped or allow-listed, and
 * nothing throws on a shape it did not expect.
 */
const FULL_RELATIONSHIP = {
  relationshipId: "rel1",
  fromEntityId: "e1",
  toEntityId: "e2",
  fromLabel: null,
  toLabel: null,
  type: "depends_on",
  polarity: "positive",
  modality: "asserted",
  retiredAt: null,
  supersededBy: null,
} as const;

const FULL_DOCUMENT = {
  id: "doc1",
  stack_id: "s1",
  filename: "informe.md",
  size_bytes: 10,
  content_type: "text/markdown",
  source_hash: "h1",
  truncated: false,
  original_length: 10,
  ingested_at: "2026-01-01T00:00:00.000Z",
  audit: {},
};

describe("known relationship tokens (non-authoritative hints)", () => {
  it("names the tokens this build knows, without narrowing the wire vocabulary", () => {
    expect(KNOWN_RELATIONSHIP_TYPES).toEqual(["depends_on"]);
    expect(KNOWN_RELATIONSHIP_POLARITIES).toEqual(["positive", "negative"]);
    expect(KNOWN_RELATIONSHIP_MODALITIES).toEqual(["asserted"]);
  });
});

describe("readStackRelationships", () => {
  it("reads a full row and keeps its exact wire keys", () => {
    const rows = readStackRelationships({ relationships: [FULL_RELATIONSHIP] });

    expect(rows).toEqual([FULL_RELATIONSHIP]);
    expect(Object.keys(rows[0] ?? {}).sort()).toEqual(Object.keys(FULL_RELATIONSHIP).sort());
  });

  it("reads a bare array as well as the wrapper envelope", () => {
    expect(readStackRelationships([FULL_RELATIONSHIP])).toEqual([FULL_RELATIONSHIP]);
    expect(readStackRelationships({ relationships: [FULL_RELATIONSHIP] })).toEqual([
      FULL_RELATIONSHIP,
    ]);
  });

  it("answers [] for non-array garbage and skips non-object entries", () => {
    expect(readStackRelationships(null)).toEqual([]);
    expect(readStackRelationships("nope")).toEqual([]);
    expect(readStackRelationships({ relationships: "nope" })).toEqual([]);
    expect(readStackRelationships({ other: [] })).toEqual([]);
    expect(readStackRelationships([1, "x", null, [], { relationshipId: "rel2" }])).toEqual([
      { relationshipId: "rel2" },
    ]);
  });

  it("preserves an unknown type, polarity or modality token verbatim", () => {
    const rows = readStackRelationships([
      {
        relationshipId: "rel1",
        type: "teleports_to",
        polarity: "sideways",
        modality: "wished",
      },
    ]);

    expect(rows).toEqual([
      {
        relationshipId: "rel1",
        type: "teleports_to",
        polarity: "sideways",
        modality: "wished",
      },
    ]);
  });

  it("keeps the case and exact spelling of every opaque token", () => {
    const rows = readStackRelationships([
      { relationshipId: "rel1", type: "Belongs-To", polarity: "NEGATIVE", modality: "Conditional" },
    ]);

    expect(rows).toEqual([
      {
        relationshipId: "rel1",
        type: "Belongs-To",
        polarity: "NEGATIVE",
        modality: "Conditional",
      },
    ]);
  });

  it("leaves a non-string or blank type, polarity or modality absent", () => {
    const rows = readStackRelationships([
      { relationshipId: "rel1", type: 7, polarity: null, modality: { token: "asserted" } },
      { relationshipId: "rel2", type: "   ", polarity: "", modality: "\t" },
    ]);

    expect(rows).toEqual([{ relationshipId: "rel1" }, { relationshipId: "rel2" }]);
    expect("type" in (rows[0] ?? {})).toBe(false);
    expect("polarity" in (rows[0] ?? {})).toBe(false);
    expect("modality" in (rows[0] ?? {})).toBe(false);
  });

  it("keeps null only when the wire sent null and drops a wrong-typed value", () => {
    const rows = readStackRelationships([
      { relationshipId: "rel1", fromLabel: 7, retiredAt: null, supersededBy: 4 },
    ]);

    expect(rows).toEqual([{ relationshipId: "rel1", retiredAt: null }]);
    expect("fromLabel" in (rows[0] ?? {})).toBe(false);
    expect("supersededBy" in (rows[0] ?? {})).toBe(false);
  });

  it("reads a legacy partial row and fabricates nothing", () => {
    const rows = readStackRelationships([{ relationshipId: "rel1", fromEntityId: "e1" }]);

    expect(rows).toEqual([{ relationshipId: "rel1", fromEntityId: "e1" }]);
  });
});

describe("relationshipDisplayLabels", () => {
  it("falls back to the ids when the labels are null", () => {
    expect(relationshipDisplayLabels(FULL_RELATIONSHIP)).toEqual({ from: "e1", to: "e2" });
  });

  it("prefers readable labels when the payload published them", () => {
    const row = readStackRelationships([
      { ...FULL_RELATIONSHIP, fromLabel: "Ingest", toLabel: "Wiki" },
    ])[0]!;

    expect(relationshipDisplayLabels(row)).toEqual({ from: "Ingest", to: "Wiki" });
  });

  it("treats a blank label as unreadable and falls back to the id", () => {
    const row = readStackRelationships([
      { ...FULL_RELATIONSHIP, fromLabel: "   ", toLabel: "" },
    ])[0]!;

    expect(relationshipDisplayLabels(row)).toEqual({ from: "e1", to: "e2" });
  });

  it("answers empty strings when neither label nor id is readable", () => {
    expect(relationshipDisplayLabels({})).toEqual({ from: "", to: "" });
  });
});

describe("relationshipState", () => {
  it("is active when neither retiredAt nor supersededBy carries a value", () => {
    expect(relationshipState(FULL_RELATIONSHIP)).toBe("active");
    expect(relationshipState({ relationshipId: "rel1" })).toBe("active");
  });

  it("is retired when retiredAt is present", () => {
    expect(relationshipState({ relationshipId: "rel1", retiredAt: "2026-01-02T00:00:00.000Z" })).toBe(
      "retired",
    );
  });

  it("is superseded when supersededBy is present", () => {
    expect(relationshipState({ relationshipId: "rel1", supersededBy: "rel2" })).toBe("superseded");
  });

  it("a blank timestamp or id is not a value", () => {
    expect(relationshipState({ relationshipId: "rel1", retiredAt: "  ", supersededBy: "" })).toBe(
      "active",
    );
  });
});

describe("readStackDocuments", () => {
  it("reads a full document row and keeps its exact wire keys", () => {
    const rows = readStackDocuments([FULL_DOCUMENT]);

    expect(rows).toEqual([FULL_DOCUMENT]);
    expect(Object.keys(rows[0] ?? {}).sort()).toEqual(Object.keys(FULL_DOCUMENT).sort());
  });

  it("accepts a bare array and every tolerated collection key", () => {
    expect(readStackDocuments([FULL_DOCUMENT])).toEqual([FULL_DOCUMENT]);
    for (const key of ["documents", "sources", "items", "data"]) {
      expect(readStackDocuments({ [key]: [FULL_DOCUMENT] })).toEqual([FULL_DOCUMENT]);
    }
  });

  it("answers [] for non-array garbage and skips non-object entries", () => {
    expect(readStackDocuments(null)).toEqual([]);
    expect(readStackDocuments({ documents: "nope" })).toEqual([]);
    expect(readStackDocuments({ unknown: [FULL_DOCUMENT] })).toEqual([]);
    expect(readStackDocuments([1, null, "x", { id: "doc2" }])).toEqual([{ id: "doc2" }]);
  });

  it("never coerces a numeric string into a number", () => {
    const rows = readStackDocuments([
      { id: "doc1", size_bytes: "10", original_length: 10, truncated: "false" },
    ]);

    expect(rows).toEqual([{ id: "doc1", original_length: 10 }]);
    expect("size_bytes" in (rows[0] ?? {})).toBe(false);
    expect("truncated" in (rows[0] ?? {})).toBe(false);
  });
});

describe("act result readers", () => {
  const RETIRED = {
    outcome: "retired",
    relationshipId: "rel1",
    from: "a",
    to: "b",
    type: "depends_on",
    polarity: "positive",
    modality: "asserted",
    retiredAt: "2026-01-02T00:00:00.000Z",
    message: "relationship rel1 retired",
  };

  const SUPERSEDED_RELATIONSHIP = {
    outcome: "superseded",
    relationshipId: "rel1",
    supersededBy: "rel2",
    supersededAt: "2026-01-02T00:00:00.000Z",
    message: "relationship rel1 superseded",
  };

  const SUPERSEDED_DOCUMENT = {
    outcome: "superseded",
    documentId: "doc1",
    supersededBy: "doc2",
    supersededAt: "2026-01-02T00:00:00.000Z",
    message: "document doc1 superseded",
  };

  it("reads the retire acknowledgement and its exact keys", () => {
    expect(readRelationshipRetireResult(RETIRED)).toEqual(RETIRED);
  });

  it("keeps an unknown token echoed by the retire acknowledgement", () => {
    expect(
      readRelationshipRetireResult({ ...RETIRED, type: "teleports_to", polarity: "sideways" }),
    ).toEqual({ ...RETIRED, type: "teleports_to", polarity: "sideways" });
  });

  it("reads both supersede acknowledgements and their exact keys", () => {
    expect(readRelationshipSupersedeResult(SUPERSEDED_RELATIONSHIP)).toEqual(
      SUPERSEDED_RELATIONSHIP,
    );
    expect(readDocumentSupersedeResult(SUPERSEDED_DOCUMENT)).toEqual(SUPERSEDED_DOCUMENT);
  });

  it("answers {} for garbage and drops an outcome this build does not name", () => {
    expect(readRelationshipRetireResult(null)).toEqual({});
    expect(readRelationshipRetireResult("nope")).toEqual({});
    expect(readRelationshipSupersedeResult([])).toEqual({});
    expect(readDocumentSupersedeResult(undefined)).toEqual({});
    expect(readRelationshipRetireResult({ outcome: "refused", relationshipId: "rel1" })).toEqual({
      relationshipId: "rel1",
    });
  });
});
