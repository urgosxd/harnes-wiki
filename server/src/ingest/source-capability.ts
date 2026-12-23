/**
 * Capability-path matching: the ONE owner of the question "is this published `storagePath`
 * the row WE built?".
 *
 * A source we ingested carries the capability URL our own server built for it
 * (`/documents/<id>/<secret>/<filename>`), and the wiki publishes that URL back as the
 * row's `storagePath`. So selecting our source is a LOOKUP of a value we already built,
 * never a reconstruction, never a hash, and never a guess.
 *
 * This module holds the anchor rule and the zero/one/many classification. It is
 * DEPENDENCY-FREE on purpose — pure functions, no `fetch`, no I/O — so the rule that a
 * retraction hangs on can be argued about, and mutated, without an HTTP round trip. The
 * route layer reads the listing; this layer decides what a listing means.
 */

/** Why a capability selection could not name a source. Every one of them is UNKNOWN. */
export type SourceCapabilityReason =
  /** Every row was readable and none carried our capability path — still not an absence. */
  | "capability-absent"
  /** A collection entry was not an object, so we cannot say what it named. */
  | "unreadable-row"
  /** A row was received with no usable `storagePath`: an anchor we could not test. */
  | "unusable-row";

/** One candidate when more than one row carries our capability path. */
export interface SourceCapabilityCandidate {
  /** The published path, byte for byte: the caller addresses exactly what was published. */
  storagePath: string;
  /** The wiki's own state word for the row, carried verbatim. Not interpreted here. */
  state: string | null;
}

/**
 * One row that MATCHED our capability path, carrying everything rule D reads.
 *
 * Every field is a TOLERANT READ of the listing: a field the producer did not send is
 * `null`, never invented. Nothing here is chosen by a hash — `hashLike` is INFORMATIONAL
 * (it is `sourceIdentity` on the `/sources` axis and `source_hash` on `/documents`), reported
 * when duplicates disagree and never used to pick or reject.
 */
export interface CapabilityCandidateRow {
  documentId: string | null;
  storagePath: string | null;
  sourceIdentity: string | null;
  state: string | null;
  /** `ingested_at ?? updated_at ?? created_at`, verbatim; the `/sources` axis publishes none. */
  timestamp: string | null;
  /** `sourceIdentity` (sources) or `source_hash` (documents): informational only. */
  hashLike: string | null;
}

/**
 * The states a source can be in and no longer be served. A TOLERANT READ: the repo does not
 * document the upstream semantics of `state`, so a `null` or unknown word is ALIVE — the
 * conservative direction, because treating a live row as retired would choose a ghost.
 */
const RETIRED_STATES: ReadonlySet<string> = new Set([
  "retired",
  "forgotten",
  "deleted",
  "removed",
  "gone",
]);

export function isRetiredState(state: string | null | undefined): boolean {
  if (typeof state !== "string") return false;
  return RETIRED_STATES.has(state.trim().toLowerCase());
}

/** The result of applying rule D to the matched set `C`. */
export interface CapabilityRuleD {
  /** Every matched row, winner first, in the strict order of D (the retract sweeps in it). */
  ordered: CapabilityCandidateRow[];
  /** `ordered[0]`: the row the PUT maps to and the retract sweeps first. */
  winner: CapabilityCandidateRow;
  /** Informational: duplicates disagree on `hashLike` (never chooses, never rejects). */
  hashLikeDiffers: boolean;
  /** How many matched rows carry a retired state word (K1). */
  retiredCount: number;
}

/** What the ONE capability matcher says about a sources listing and our document. */
export type CapabilityResolution =
  | ({ outcome: "matched" } & CapabilityRuleD)
  | { outcome: "cannot-determine"; reason: SourceCapabilityReason };

/**
 * What one sources listing says about ONE of our documents.
 *
 * There is no `not-listed` arm and there never can be: an id axis can establish absence,
 * and a capability path cannot. Zero matches means "we could not find our own anchor",
 * which is a fact about our search, not a claim about what the wiki holds.
 */
export type SourceCapabilityDecision =
  | { outcome: "selected"; storagePath: string }
  /** Several rows carry our capability path: nothing is picked, every row travels. */
  | { outcome: "ambiguous"; candidates: SourceCapabilityCandidate[] }
  | { outcome: "cannot-determine"; reason: SourceCapabilityReason };

/** A row as the sources listing publishes it, read tolerantly. */
interface SourceCapabilityRow {
  documentId: string | null;
  storagePath: string | null;
  sourceIdentity: string | null;
  state: string | null;
  timestamp: string | null;
  hashLike: string | null;
}

const ENVELOPE_KEYS = ["documents", "sources", "items", "data"] as const;

/** A trimmed non-blank string, or `undefined`. Blank is absent, not a value. */
function text(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() !== "" ? value.trim() : undefined;
}

/**
 * One segment of a published path, percent-DECODED.
 *
 * The capability path we hand the ingest service encodes the filename segment, but a
 * producer may encode more. Comparing decoded segments costs nothing and removes a whole
 * class of false negative. A segment that is not valid encoding is handed back unchanged:
 * a malformed `%` is not a reason to throw out of a selector, and it cannot become a match
 * it was not.
 */
function decodedSegment(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}

/**
 * Whether one published `storagePath` IS our capability path — matched on STRUCTURE.
 *
 * ## Whole segments, never a substring
 *
 * The path is split and the anchor compared SEGMENT BY SEGMENT, which is what makes `abc`
 * unable to match inside `/documents/abcd/...`: `"abcd" !== "abc"` as a segment even
 * though the short id is its prefix. A bare `includes(documentId)` test would select
 * another document's source, and a retraction would then hand the wiki a handle for a file
 * that is not ours.
 *
 * ## The SEGMENT ORDER is the shape that is pinned
 *
 * `documents` / id / secret / filename, in that order and adjacent. The filename segment
 * must exist and decode to something non-blank: `/documents/<id>/<secret>` with nothing
 * after it names no file, so it is not our capability path.
 */
export function isCapabilityPath(
  storagePath: string,
  documentId: string,
  secret: string,
): boolean {
  const segments = storagePath.split("/");
  for (let index = 0; index + 3 < segments.length; index += 1) {
    if (segments[index] !== "documents") continue;
    if (decodedSegment(segments[index + 1]!) !== documentId) continue;
    // THE SECRET IS THE DISCRIMINATOR, not the filename: a secret is minted per document
    // and never repeats, while filenames collide across Stacks and across re-ingests
    // (`informe.md` is the name anyone would choose twice). Two ingests of the same URL
    // with different bodies differ here and nowhere else visible on this side.
    if (decodedSegment(segments[index + 2]!) !== secret) continue;
    if (decodedSegment(segments[index + 3]!).trim() === "") continue;
    return true;
  }
  return false;
}

/**
 * The collection an upstream body carries, or `undefined` when there is none to find.
 *
 * `undefined` is the UNREADABLE signal and never `[]`: an empty array is the far stronger
 * claim "the wiki holds nothing", which is not what an unrecognised envelope said.
 */
function collectionEntries(body: unknown): unknown[] | undefined {
  if (Array.isArray(body)) return body;
  if (typeof body !== "object" || body === null) return undefined;
  const record = body as Record<string, unknown>;
  for (const key of ENVELOPE_KEYS) {
    const candidate = record[key];
    if (Array.isArray(candidate)) return candidate;
  }
  return undefined;
}

/**
 * Read one listing tolerantly: both spellings of every published field, and either a bare
 * array or one of {@link ENVELOPE_KEYS} as the envelope.
 *
 * A row without a usable `storagePath` is KEPT (with `storagePath: null`) instead of being
 * dropped, because it is evidence about our search that a caller has to be able to report.
 * An entry that is not an object at all is COUNTED, not skipped: it is a row we received
 * and could not read, which is not the same as a row that was never there.
 */
function readRows(
  rows: unknown,
): { rows: SourceCapabilityRow[]; notRows: number } | undefined {
  const entries = collectionEntries(rows);
  if (!entries) return undefined;

  const read: SourceCapabilityRow[] = [];
  let notRows = 0;
  for (const entry of entries) {
    if (typeof entry !== "object" || entry === null) {
      notRows += 1;
      continue;
    }
    const record = entry as Record<string, unknown>;
    const sourceIdentity = text(record.sourceIdentity) ?? text(record.source_identity) ?? null;
    read.push({
      documentId: text(record.documentId) ?? text(record.document_id) ?? null,
      storagePath: text(record.storagePath) ?? text(record.storage_path) ?? null,
      sourceIdentity,
      state: text(record.state) ?? null,
      timestamp:
        text(record.ingested_at) ??
        text(record.ingestedAt) ??
        text(record.updated_at) ??
        text(record.updatedAt) ??
        text(record.created_at) ??
        text(record.createdAt) ??
        null,
      hashLike:
        sourceIdentity ?? text(record.source_hash) ?? text(record.sourceHash) ?? null,
    });
  }
  return { rows: read, notRows };
}

/**
 * THE CAPABILITY SELECTOR: the wiki source that IS the row we built, found by anchoring on
 * our capability path inside `storagePath`.
 *
 * Both halves of the anchor are required and neither is optional: the id alone is not an
 * identity for a FILE (one document may be ingested more than once) and the filename is
 * not one either (names repeat). See {@link isCapabilityPath}.
 *
 * ## Zero, one, many
 *
 *  - ZERO matches: `cannot-determine`. Never absence — this selector has no axis that
 *    could establish it — and never a fallback to a content hash, which chooses a ROW
 *    rather than a file.
 *  - ONE match: selected, carrying the row's `storagePath` UNCHANGED, so the caller
 *    addresses exactly what was published.
 *  - MORE THAN ONE: `ambiguous`, carrying every candidate with its own state word. Two
 *    ingests of one URL with different bodies yield two rows sharing a `storagePath`, and
 *    a deletion of either deletes the same file. Picking by position would be a rule
 *    invented here.
 *
 * ## Absent is unknown, never "no source"
 *
 * A body that could not be read is `cannot-determine`, never an empty listing and never
 * absence. A row received without a usable `storagePath` is an anchor we could not test,
 * so it is reported (`unusable-row`) rather than dropped. A caller that cannot name its
 * own id or secret has no anchor to look for, and that is `capability-absent` as well:
 * the capability is not present in this listing because it cannot even be formed.
 */
export function selectSourceByCapability(
  rows: unknown,
  documentId: string | null | undefined,
  secret: string | null | undefined,
): SourceCapabilityDecision {
  const read = readRows(rows);
  if (!read) return { outcome: "cannot-determine", reason: "unreadable-row" };

  const wantedId = text(documentId ?? undefined);
  const wantedSecret = text(secret ?? undefined);
  if (!wantedId || !wantedSecret) {
    return { outcome: "cannot-determine", reason: "capability-absent" };
  }

  const matched = read.rows.filter(
    (row) => row.storagePath !== null && isCapabilityPath(row.storagePath, wantedId, wantedSecret),
  );

  if (matched.length === 1) {
    return { outcome: "selected", storagePath: matched[0]!.storagePath! };
  }
  if (matched.length > 1) {
    return {
      outcome: "ambiguous",
      candidates: matched.map((row) => ({ storagePath: row.storagePath!, state: row.state })),
    };
  }
  if (read.notRows > 0) {
    return { outcome: "cannot-determine", reason: "unreadable-row" };
  }
  if (read.rows.some((row) => row.storagePath === null)) {
    return { outcome: "cannot-determine", reason: "unusable-row" };
  }
  return { outcome: "cannot-determine", reason: "capability-absent" };
}

/**
 * RULE D — the ONE deterministic rule that orders a matched set `C` (|C| >= 1).
 *
 * Duplicates carrying the same capability path are NEVER rejected as ambiguous: legacy
 * re-ingests left them behind, and refusing them is what made a real retraction impossible.
 * Instead the keys below are applied in STRICT order and the first that separates wins:
 *
 *  - K1 ALIVE: rows whose `state` is not retired beat the retired ones. If every row is
 *    retired, K1 separates nothing and the same set continues to the next key.
 *  - K2 TIMESTAMP: only when EVERY matched row publishes a timestamp (`ingested_at ??
 *    updated_at ?? created_at`, which only the `/documents` axis carries) and the maximum is
 *    unique, that row wins. A missing timestamp disables the key for the whole set.
 *  - K3 EXACT PATH: when a capability path was built for the document and exactly one row's
 *    path equals it byte for byte, that row wins.
 *  - K4 IDENTITY ORDER: path ascending lexicographic (nulls last); ties (identical paths)
 *    are indistinguishable and the first is taken — the DELETE addresses that same identity.
 *
 * The comparator is the lexicographic composition of those keys, so the ordered set is a
 * total preorder and `ordered[0]` IS the rule's winner. A retract sweeps `ordered` in this
 * order, so the alive row is removed first and a duplicate with the same path is addressed
 * right after the deletion it already performed.
 *
 * `hashLike` never chooses and never rejects: when the duplicates disagree it is REPORTED in
 * the result, because a differing hash is evidence about the rows and not a selector.
 */
export function orderCapabilityRows(
  rows: readonly CapabilityCandidateRow[],
  capabilityPath: string | null | undefined,
): CapabilityRuleD {
  const wanted =
    typeof capabilityPath === "string" && capabilityPath.trim() !== ""
      ? capabilityPath
      : null;
  const timestampsActive = rows.length > 0 && rows.every((row) => row.timestamp !== null);
  const pathOf = (row: CapabilityCandidateRow): string | null =>
    row.storagePath ?? row.sourceIdentity ?? null;

  const compare = (a: CapabilityCandidateRow, b: CapabilityCandidateRow): number => {
    // K1 — alive before retired.
    const aAlive = !isRetiredState(a.state);
    const bAlive = !isRetiredState(b.state);
    if (aAlive !== bAlive) return aAlive ? -1 : 1;

    // K2 — newest timestamp first, only when every row of the set publishes one.
    if (timestampsActive && a.timestamp !== null && b.timestamp !== null) {
      const aTime = Date.parse(a.timestamp);
      const bTime = Date.parse(b.timestamp);
      const diff =
        Number.isFinite(aTime) && Number.isFinite(bTime)
          ? bTime - aTime
          : b.timestamp.localeCompare(a.timestamp);
      if (diff !== 0) return diff;
    }

    // K3 — the exact built capability path, when one row carries it.
    if (wanted !== null) {
      const aExact = pathOf(a) === wanted;
      const bExact = pathOf(b) === wanted;
      if (aExact !== bExact) return aExact ? -1 : 1;
    }

    // K4 — path ascending lexicographic; nulls last; ties keep their input order.
    const aPath = pathOf(a);
    const bPath = pathOf(b);
    if (aPath === null && bPath !== null) return 1;
    if (aPath !== null && bPath === null) return -1;
    if (aPath !== null && bPath !== null && aPath !== bPath) return aPath < bPath ? -1 : 1;
    return 0;
  };

  const ordered = [...rows].sort(compare);
  const hashLikes = new Set(
    rows
      .map((row) => row.hashLike?.trim().toLowerCase())
      .filter((value): value is string => value !== undefined && value !== ""),
  );

  return {
    ordered,
    winner: ordered[0]!,
    hashLikeDiffers: hashLikes.size > 1,
    retiredCount: rows.filter((row) => isRetiredState(row.state)).length,
  };
}

/**
 * THE CAPABILITY MATCHER: the rows of a listing that carry our capability path, ordered by
 * rule D. This is the ONE capability matcher the PUT and the retract share — the matching
 * rule ({@link isCapabilityPath}) and the duplicate rule ({@link orderCapabilityRows}) both
 * live here, and neither caller re-implements either.
 *
 * ZERO matches, an unread body and an unreadable row stay `cannot-determine` with their own
 * reason: absence is never claimed by a selector that has no axis to establish it. Several
 * matches are a NORMAL `matched` result (never `ambiguous`): rule D orders them.
 */
export function resolveCapabilityRows(
  rows: unknown,
  documentId: string | null | undefined,
  secret: string | null | undefined,
  capabilityPath?: string | null,
): CapabilityResolution {
  const read = readRows(rows);
  if (!read) return { outcome: "cannot-determine", reason: "unreadable-row" };

  const wantedId = text(documentId ?? undefined);
  const wantedSecret = text(secret ?? undefined);
  if (!wantedId || !wantedSecret) {
    return { outcome: "cannot-determine", reason: "capability-absent" };
  }

  const matched = read.rows.filter(
    (row) => row.storagePath !== null && isCapabilityPath(row.storagePath, wantedId, wantedSecret),
  );

  if (matched.length >= 1) {
    return { outcome: "matched", ...orderCapabilityRows(matched, capabilityPath ?? null) };
  }
  if (read.notRows > 0) {
    return { outcome: "cannot-determine", reason: "unreadable-row" };
  }
  if (read.rows.some((row) => row.storagePath === null)) {
    return { outcome: "cannot-determine", reason: "unusable-row" };
  }
  return { outcome: "cannot-determine", reason: "capability-absent" };
}
