import { describe, expect, it } from "vitest";
import { readDocumentSourceUpdateResult } from "./relationships.ts";
import { entityOverridesUpdateWikiStateMessage } from "./ingest-texts.ts";

const BASE = { documentId: "d1", sourceHash: "ab", chunks: 2, retiredEdges: [] };

describe("readDocumentSourceUpdateResult tolerance (S13)", () => {
  it("keeps a token-only 200 without inventing the boolean", () => {
    for (const token of ["updated", "not_linked", "unchanged"] as const) {
      const r = readDocumentSourceUpdateResult({ ...BASE, wikiSource: token });
      expect(r.wikiSource).toBe(token);
      expect("wikiSourceUpdated" in r).toBe(false);
    }
  });
  it("derives the tri-state from a readable boolean and keeps it", () => {
    expect(readDocumentSourceUpdateResult({ ...BASE, wikiSourceUpdated: true }))
      .toMatchObject({ wikiSource: "updated", wikiSourceUpdated: true });
    expect(readDocumentSourceUpdateResult({ ...BASE, wikiSourceUpdated: false }))
      .toMatchObject({ wikiSource: "not_linked", wikiSourceUpdated: false });
  });
  it("drops an unknown token, then still uses a readable boolean", () => {
    const only = readDocumentSourceUpdateResult({ ...BASE, wikiSource: "pending" });
    expect("wikiSource" in only).toBe(false);
    expect("wikiSourceUpdated" in only).toBe(false);
    expect(readDocumentSourceUpdateResult({ ...BASE, wikiSource: "pending", wikiSourceUpdated: true }))
      .toMatchObject({ wikiSource: "updated", wikiSourceUpdated: true });
  });
  it("drops wrong-typed, null and empty values and writes neither key", () => {
    for (const bad of [
      { wikiSource: 5, wikiSourceUpdated: "yes" },
      { wikiSource: null, wikiSourceUpdated: null },
      { wikiSource: "", wikiSourceUpdated: "" },
      { wikiSourceUpdated: 1 },
    ]) {
      const r = readDocumentSourceUpdateResult({ ...BASE, ...bad });
      expect("wikiSource" in r).toBe(false);
      expect("wikiSourceUpdated" in r).toBe(false);
    }
  });
  it("keeps the tri-state string authoritative when both are present", () => {
    const r = readDocumentSourceUpdateResult({ ...BASE, wikiSource: "not_linked", wikiSourceUpdated: true });
    expect(r.wikiSource).toBe("not_linked");
    expect(r.wikiSourceUpdated).toBe(true);
  });
  it("answers the empty shape for a body it cannot read", () => {
    for (const payload of [null, "x", [], {}]) {
      expect(readDocumentSourceUpdateResult(payload))
        .toEqual({ documentId: "", sourceHash: "", chunks: 0, retiredEdges: [] });
    }
  });
});

describe("entityOverridesUpdateWikiStateMessage (S14)", () => {
  it("gives four distinct sentences and never the not_linked wording for unchanged", () => {
    const msgs = (["updated", "not_linked", "unchanged", undefined] as const)
      .map((s) => entityOverridesUpdateWikiStateMessage(s));
    expect(new Set(msgs).size).toBe(4);
    expect(entityOverridesUpdateWikiStateMessage("unchanged")).not.toContain("no alimenta");
    expect(entityOverridesUpdateWikiStateMessage(undefined))
      .toBe("sin estado informado: la respuesta no dice si el documento alimenta una página wiki");
  });
});
