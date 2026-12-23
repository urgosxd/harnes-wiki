/**
 * @file src/api/document-id-resolution.ts
 * @description The ONE place that maps a BFF document id (`documents.id`, our own UUID) to
 * the upstream document id (`stack_documents.id`, the row `GET /stacks/:stackId/documents`
 * publishes).
 *
 * ## Why a mapping is needed at all
 *
 * The two id spaces are DIFFERENT. `GET /api/documents` answers `documents.id`, a UUID this
 * server mints (`db/document-store.ts`), while the source replacement
 * `PUT /stacks/:stackId/documents/:documentId` addresses the compilation backend's
 * `stack_documents.id`. This server stores no upstream id anywhere: `documents` has no such
 * column, `document_ingests` holds only our own `document_id` and `job_id`, and an accepted
 * ingest job does not return one. No column is added and no link is invented — the mapping
 * is resolved per request from the only link both sides publish: `filename` plus
 * `content_hash` here against `filename` plus `source_hash` there.
 *
 * ## Capability path FIRST, filename as the FALLBACK
 *
 * The two upstream listings do not share an axis. `GET /stacks/:stackId/sources` publishes
 * `{ documentId, storagePath, sourceIdentity, state }` — it is the only listing carrying the
 * capability path our own server built at ingest (`capabilityPath()`), and it publishes no
 * upstream document id and no timestamps. `GET /stacks/:stackId/documents` publishes
 * `{ id, filename, source_hash, ingested_at }` — it is the only listing carrying the upstream
 * id the PUT addresses, and it publishes no path.
 *
 * So a filename can never be matched against a path: the PUT resolves the capability path in
 * `/sources` (the matching and duplicate rules live in `ingest/source-capability.ts` and
 * nowhere else), takes the winner's two links (`sourceIdentity` and `documentId`) and looks
 * for exactly ONE `/documents` row that matches either; that row's `id` is the upstream id.
 * Only when the capability path finds nothing, or links 0 or 2+ rows, the filename rule below
 * decides over the same `/documents` rows — unchanged, including its 409 codes and detail
 * literals. `source_hash` vs our `content_hash` stays INFORMATIONAL: it only ever
 * disambiguates the filename fallback, never the capability path.
 *
 * ## Tolerant reader, exact selector
 *
 * The envelope belongs to the other service: a bare array or an object carrying the
 * collection under one of a few plausible keys, with snake_case and camelCase spellings of
 * the fields. What is NOT tolerant is the decision:
 *
 *  - candidates are rows whose `filename` equals the BFF document's filename EXACTLY;
 *  - when the BFF record has a content hash, candidates whose `source_hash` equals it
 *    (hex, case-insensitive) are preferred; exactly one hash match wins;
 *  - with no hash match, a single filename candidate still resolves;
 *  - 2+ hash matches, or 2+ filename candidates without a hash match, is AMBIGUOUS — nothing
 *    is picked by position, because a wrong pick would overwrite a different document's
 *    source (the whole reason this module exists).
 *
 * ## Unreadable is never "0 matches"
 *
 * `readWikiDocumentRows` answers `undefined` for an unrecognizable body, never `[]`: an empty
 * list is the far stronger claim "the Stack holds no documents", and a caller must be able to
 * tell "the wiki answered nothing" from "I could not read the answer". "Absent is unknown" is
 * the same rule `api/document-ingest-state.ts` applies to its own listing readers.
 */

import {
  resolveCapabilityRows,
  type CapabilityCandidateRow,
  type SourceCapabilityReason,
} from "../ingest/source-capability.ts";

/** One upstream document row, reduced to what the mapping reads. */
export interface WikiDocumentRow {
  /** The upstream `stack_documents.id`: the id the source replacement addresses. */
  id: string;
  filename: string;
  /** Plain hex as published, or `null` when the row carries none. */
  sourceHash: string | null;
}

/** What the selector needs from the BFF record; the narrow shape the route port returns. */
export interface BffDocumentIdentity {
  id: string;
  filename: string;
  contentHash: string | null;
  /**
   * The capability half of the URL we built at ingest. Required to form the capability path
   * the `/sources` listing publishes back; it never leaves this server in a response or a log.
   */
  secret: string;
}

/** What one listing says about the upstream id of one BFF document. */
export type DocumentIdSelection =
  | { outcome: "resolved"; documentId: string }
  /** Zero filename candidates: the listing established no row named this file. */
  | { outcome: "unresolved" }
  /**
   * More than one candidate and no single one can be chosen. `byHash` says whether the
   * ambiguity survived hash disambiguation (2+ rows share the content hash) or came from
   * filename equality alone (2+ rows carry the filename and none carries the hash).
   */
  | { outcome: "ambiguous"; candidateCount: number; byHash: boolean };

/** Keys a collection may arrive under. Read tolerant, because the envelope is not ours. */
const COLLECTION_KEYS = ["documents", "sources", "items", "data"] as const;

/** A non-blank string kept VERBATIM (no trim, no case fold). */
function nonEmptyString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() !== "" ? value : undefined;
}

/** A hex hash normalised for comparison: hex has no meaningful case, and blanks are absent. */
function normalizedHash(value: string | null | undefined): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed === "" ? undefined : trimmed.toLowerCase();
}

/**
 * The collection an upstream body carries, or `undefined` when there is none to find.
 *
 * `undefined` is the UNREADABLE signal and never `[]` — same rule as
 * `collectionEntries` in `api/document-ingest-state.ts`.
 */
function collectionEntries(body: unknown): unknown[] | undefined {
  if (Array.isArray(body)) return body;
  if (typeof body !== "object" || body === null) return undefined;
  const record = body as Record<string, unknown>;
  for (const key of COLLECTION_KEYS) {
    const candidate = record[key];
    if (Array.isArray(candidate)) return candidate;
  }
  return undefined;
}

/**
 * Read the upstream documents listing into rows, tolerantly.
 *
 * The `id` is the backend's own `stack_documents.id`, published as `id` (or `document_id` /
 * `documentId`); `filename` is kept VERBATIM because candidate matching is exact equality;
 * the hash is read from `source_hash` (or `sourceHash`) and may be absent — a row without a
 * hash is still a filename candidate, just not a hash match.
 *
 * A row that carries no usable id or filename is dropped: it can neither match by filename
 * nor be addressed by an id. An unrecognizable BODY is `undefined` (unreadable), never `[]`.
 */
export function readWikiDocumentRows(body: unknown): WikiDocumentRow[] | undefined {
  const entries = collectionEntries(body);
  if (!entries) return undefined;

  const rows: WikiDocumentRow[] = [];
  for (const entry of entries) {
    if (typeof entry !== "object" || entry === null) continue;
    const record = entry as Record<string, unknown>;
    const id =
      nonEmptyString(record.id) ??
      nonEmptyString(record.document_id) ??
      nonEmptyString(record.documentId);
    const filename =
      nonEmptyString(record.filename) ??
      nonEmptyString(record.fileName) ??
      nonEmptyString(record.file_name);
    if (!id || !filename) continue;
    const sourceHash =
      nonEmptyString(record.source_hash) ?? nonEmptyString(record.sourceHash) ?? null;
    rows.push({ id, filename, sourceHash });
  }
  return rows;
}

/**
 * THE SELECTOR: the upstream document id for one BFF record, or an explicit refusal.
 *
 * Pure and deterministic: no HTTP, no clock, no store. Every ambiguous case is refused
 * instead of guessed, because the caller turns `resolved` into a write against the upstream
 * source of that exact document.
 */
export function selectUpstreamDocumentId(
  record: Pick<BffDocumentIdentity, "filename" | "contentHash">,
  rows: readonly WikiDocumentRow[],
): DocumentIdSelection {
  const candidates = rows.filter((row) => row.filename === record.filename);

  const wantedHash = normalizedHash(record.contentHash);
  if (wantedHash !== undefined) {
    const hashMatches = candidates.filter(
      (row) => normalizedHash(row.sourceHash) === wantedHash,
    );
    if (hashMatches.length === 1) {
      return { outcome: "resolved", documentId: hashMatches[0]!.id };
    }
    if (hashMatches.length > 1) {
      return { outcome: "ambiguous", candidateCount: hashMatches.length, byHash: true };
    }
    // No hash match: fall through to the filename-only rule.
  }

  if (candidates.length === 1) {
    return { outcome: "resolved", documentId: candidates[0]!.id };
  }
  if (candidates.length === 0) return { outcome: "unresolved" };
  return { outcome: "ambiguous", candidateCount: candidates.length, byHash: false };
}

/** The two links a capability-matched `/sources` row publishes to the `/documents` axis. */
export interface UpstreamDocumentLinks {
  /** The row's `sourceIdentity`, comparable to a `/documents` row's `source_hash`. */
  identityLink: string | null;
  /** The row's `documentId`, comparable to a `/documents` row's `id`. */
  docLink: string | null;
}

/**
 * THE LINKER: the ONE `/documents` row that is the capability-matched source, or `undefined`.
 *
 * A row qualifies when its `source_hash` equals `identityLink` (hex, case-insensitive) OR its
 * `id` equals `docLink`. The UNION of the two predicates counts ROWS, not matches, so one row
 * satisfying both is ONE linkable row. Exactly one answers its id; 0 or 2+ answer `undefined`
 * so the caller falls back to the filename rule instead of guessing.
 */
export function selectLinkedUpstreamDocumentId(
  rows: readonly WikiDocumentRow[],
  links: UpstreamDocumentLinks,
): string | undefined {
  const identity = normalizedHash(links.identityLink);
  const docLink = nonEmptyString(links.docLink);
  const linked = rows.filter(
    (row) =>
      (identity !== undefined && normalizedHash(row.sourceHash) === identity) ||
      (docLink !== undefined && row.id === docLink),
  );
  return linked.length === 1 ? linked[0]!.id : undefined;
}

/** What the capability-first step says about a sources listing and our document. */
export type CapabilityFirstResolution =
  | {
      outcome: "matched";
      /** The rule D winner and the ordered set it came from (see source-capability.ts). */
      winner: CapabilityCandidateRow;
      ordered: CapabilityCandidateRow[];
      identityLink: string | null;
      docLink: string | null;
      /** Informational: duplicates disagree on `hashLike`; never used to choose. */
      hashLikeDiffers: boolean;
    }
  /** The listing was read and no row carried our capability path (unknown, not absence). */
  | { outcome: "no-match"; reason: SourceCapabilityReason }
  /** The listing answered something that cannot be read as sources at all. */
  | { outcome: "unreadable" };

/**
 * THE CAPABILITY-FIRST RESOLUTION of the PUT: match our capability path in the `/sources`
 * listing and expose the winner's two links to the `/documents` axis.
 *
 * The matching and the duplicate rule are NOT implemented here: they belong to
 * `resolveCapabilityRows` in `ingest/source-capability.ts`, the single owner. This function
 * only adapts its answer to what the route forwards. `capabilityPath` is the value
 * `capabilityPath()` built for the document — never a second construction.
 */
export function resolveCapabilityFirst(
  record: Pick<BffDocumentIdentity, "id" | "secret" | "filename">,
  sourcesBody: unknown,
  capabilityPath: string,
): CapabilityFirstResolution {
  const resolution = resolveCapabilityRows(
    sourcesBody,
    record.id,
    record.secret,
    capabilityPath,
  );
  if (resolution.outcome === "matched") {
    return {
      outcome: "matched",
      winner: resolution.winner,
      ordered: resolution.ordered,
      identityLink: resolution.winner.sourceIdentity,
      docLink: resolution.winner.documentId,
      hashLikeDiffers: resolution.hashLikeDiffers,
    };
  }
  if (resolution.reason === "unreadable-row") return { outcome: "unreadable" };
  return { outcome: "no-match", reason: resolution.reason };
}

/**
 * THE PUT'S DECISION over the `/documents` rows: the capability link first, the filename rule
 * as the fallback. `via` names which one decided, so a caller can log/test the axis.
 */
export function resolveUpstreamDocumentSelection(
  record: Pick<BffDocumentIdentity, "id" | "filename" | "contentHash">,
  links: UpstreamDocumentLinks | undefined,
  rows: readonly WikiDocumentRow[],
): { selection: DocumentIdSelection; via: "capability" | "filename" } {
  if (links !== undefined) {
    const linked = selectLinkedUpstreamDocumentId(rows, links);
    if (linked !== undefined) {
      return { selection: { outcome: "resolved", documentId: linked }, via: "capability" };
    }
  }
  return { selection: selectUpstreamDocumentId(record, rows), via: "filename" };
}

/** Hyphenated UUID, either case — the shape `documents.id` is stored and typed as. */
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Whether a path id can be a BFF document id at all.
 *
 * This gate is what keeps the store lookup safe: a malformed id must never reach a Postgres
 * `uuid` column, where it would raise instead of matching nothing. An id that fails this
 * check is not one of ours and travels verbatim to the upstream, which is the legacy
 * upstream-id flow.
 */
export function isUuid(value: string): boolean {
  return UUID_PATTERN.test(value);
}
