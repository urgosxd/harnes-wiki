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
import {
  IngestServiceUnreachable,
  type UpstreamResponse,
} from "../ingest/client.ts";
import { capabilityPath } from "./document-routes.ts";
import { logUpstream502 } from "./upstream-502-log.ts";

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

// ---------------------------------------------------------------------------
// THE ORCHESTRATION: shared by the BFF PUT route and the local replace_document tool
// ---------------------------------------------------------------------------

/** The narrow owned-record read the resolver needs; satisfied by the BFF document store. */
export interface DocumentIdentityLookup {
  findOwned(documentId: string, userId: string): Promise<BffDocumentIdentity | undefined>;
}

/** The two read-only listings the resolver reads; satisfied by `IngestClient`. */
export interface DocumentIdListingClient {
  listStackSources(stackId: string): Promise<UpstreamResponse>;
  listStackDocuments(stackId: string): Promise<UpstreamResponse>;
}

export interface ResolveUpstreamDocumentIdDeps {
  /** Absent -> every id travels verbatim (legacy upstream-id flow). */
  documents?: DocumentIdentityLookup | undefined;
  /** Absent -> an owned UUID answers `not_configured`; a verbatim id needs no listings. */
  client?: DocumentIdListingClient | undefined;
}

/** Identity comes ONLY from these caller arguments: nothing reads headers or global state. */
export interface ResolveUpstreamDocumentIdInput {
  /** The authenticated caller; scopes the owned-record lookup. */
  userId: string;
  /** The selected Stack whose read-only listings are read. */
  stackId: string;
  /** The BFF document id (a UUID) or a legacy upstream id. */
  documentId: string;
}

/** The local refusal codes, with the code literals the route has always answered. */
export type DocumentIdRefusalCode =
  | "document_id_unresolved"
  | "document_id_ambiguous"
  | "document_listing_unreadable";

/**
 * What the shared resolution decided. HTTP-free on purpose: the BFF PUT route maps each arm
 * to its status and envelope, and the local `replace_document` tool maps the same arm to a
 * tool refusal. Every local refusal already carries the exact code and detail literal.
 */
export type DocumentIdResolutionResult =
  | {
      outcome: "resolved";
      /** The id the source replacement addresses upstream. */
      documentId: string;
      /** Which rule produced it; `verbatim` means no owned BFF record was mapped. */
      via: "verbatim" | "capability" | "filename";
    }
  /** A local refusal the route answers as 409 (unresolved/ambiguous) or 502 (unreadable). */
  | { outcome: "refused"; code: DocumentIdRefusalCode; detail: string }
  /** A listing answered non-200 below 500 or 503, forwarded by the route verbatim. */
  | { outcome: "listing_refused"; upstreamStatus: number; body: unknown }
  /** A deployment fault while reading a listing (non-503 5xx or unreachable): route 502. */
  | { outcome: "upstream_failed"; code: string; detail: string }
  /** No ingest client configured while an owned UUID needed listings: route 503. */
  | { outcome: "not_configured"; detail: string };

/**
 * The ONE 503 detail literal for a deployment with no ingest backend configured. Exported so
 * the BFF route's `requireClient()` and the shared resolver use the same bytes, never a copy.
 */
export const NOT_CONFIGURED_DETAIL =
  "this deployment has no INGEST_API_BASE_URL, so it cannot act on contradictions";

/**
 * THE ORCHESTRATION: resolve the upstream document id for one source replacement.
 *
 * The SINGLE owner of the mapping, called by the BFF PUT route and by the local
 * `replace_document` tool.
 *
 * - No documents port, or an id that is not a well-formed UUID -> verbatim (no store, no
 *   listing, no chance of a Postgres uuid error).
 * - A UUID with no owned BFF record (unknown or foreign) -> verbatim (legacy flow).
 * - An owned BFF record -> CAPABILITY PATH FIRST: read `GET /stacks/:stackId/sources`, match
 *   our capability path with the ONE rule in `ingest/source-capability.ts` (duplicates are
 *   ordered by rule D, never rejected as ambiguous), then read `GET /stacks/:stackId/documents`
 *   and link the winner's `sourceIdentity`/`documentId` to exactly ONE row. When the path
 *   finds nothing, or links 0 or 2+ rows, the filename fallback decides over the same rows.
 *
 * Nothing is written here and no HTTP response is produced: every outcome is data for the
 * caller to map. Unexpected errors from a listing call are not swallowed.
 */
export async function resolveUpstreamDocumentId(
  deps: ResolveUpstreamDocumentIdDeps,
  input: ResolveUpstreamDocumentIdInput,
): Promise<DocumentIdResolutionResult> {
  const { userId, stackId, documentId } = input;
  const documents = deps.documents;
  if (!documents) return { outcome: "resolved", documentId, via: "verbatim" };
  if (!isUuid(documentId)) return { outcome: "resolved", documentId, via: "verbatim" };

  const record = await documents.findOwned(documentId, userId);
  if (!record) return { outcome: "resolved", documentId, via: "verbatim" };

  const client = deps.client;
  if (!client) return { outcome: "not_configured", detail: NOT_CONFIGURED_DETAIL };

  /**
   * Read one listing: 4xx and 503 return their status/body for verbatim forwarding, any
   * other 5xx is logged and becomes an upstream fault, an unreachable service is an
   * upstream fault too. Returns the body of a 200.
   */
  const fetchListing = async (
    resource: "sources" | "documents",
  ): Promise<
    { outcome: "read"; body: unknown } | { outcome: "stop"; result: DocumentIdResolutionResult }
  > => {
    let listing: UpstreamResponse;
    try {
      listing =
        resource === "sources"
          ? await client.listStackSources(stackId)
          : await client.listStackDocuments(stackId);
    } catch (error) {
      if (error instanceof IngestServiceUnreachable) {
        return {
          outcome: "stop",
          result: {
            outcome: "upstream_failed",
            code: `ingest_service_${error.reason}`,
            detail: error.message,
          },
        };
      }
      throw error;
    }

    if (listing.status !== 200) {
      if (listing.status < 500 || listing.status === 503) {
        return {
          outcome: "stop",
          result: {
            outcome: "listing_refused",
            upstreamStatus: listing.status,
            body: listing.body ?? {},
          },
        };
      }
      logUpstream502({
        status: listing.status,
        body: listing.body,
        method: "GET",
        path: `/stacks/${encodeURIComponent(stackId)}/${resource}`,
      });
      return {
        outcome: "stop",
        result: {
          outcome: "upstream_failed",
          code: "ingest_service_error",
          detail: `the ingest service answered ${listing.status}`,
        },
      };
    }
    return { outcome: "read", body: listing.body };
  };

  // (1)-(3) THE CAPABILITY PATH FIRST. It is the only anchor that names OUR row, and it
  // lives in the ONE builder (`capabilityPath()`): nothing is reconstructed here.
  const wanted = capabilityPath({
    id: record.id,
    secret: record.secret,
    filename: record.filename,
  });
  const sourcesListing = await fetchListing("sources");
  if (sourcesListing.outcome === "stop") return sourcesListing.result;

  const capability = resolveCapabilityFirst(record, sourcesListing.body, wanted);
  if (capability.outcome === "unreadable") {
    // An unreadable listing is UNKNOWN, never "0 capability rows".
    return {
      outcome: "refused",
      code: "document_listing_unreadable",
      detail:
        `the upstream sources listing for stack "${stackId}" could not be read, so document ` +
        `"${documentId}" cannot be mapped to an upstream document id`,
    };
  }
  if (capability.outcome === "matched" && capability.hashLikeDiffers) {
    // INFORMATIONAL only: reported when duplicates disagree on hashLike, never a selector.
    try {
      console.info(
        JSON.stringify({
          time: new Date().toISOString(),
          level: "info",
          message: "capability-matched duplicate rows disagree on hashLike",
          stackId,
          documentId,
          matched: capability.ordered.length,
        }),
      );
    } catch {
      // Observability must never change the answer.
    }
  }

  // (4)-(5) THE DOCUMENTS LISTING links the capability winner, or the filename fallback
  // decides. Both branches read the same rows, so it is always fetched once.
  const documentsListing = await fetchListing("documents");
  if (documentsListing.outcome === "stop") return documentsListing.result;

  const rows = readWikiDocumentRows(documentsListing.body);
  if (rows === undefined) {
    // Unreadable is NOT "0 matches": the listing answered something we could not read, so
    // the upstream id is unknown rather than absent.
    return {
      outcome: "refused",
      code: "document_listing_unreadable",
      detail:
        `the upstream documents listing for stack "${stackId}" could not be read, so document ` +
        `"${documentId}" cannot be mapped to an upstream document id`,
    };
  }

  const { selection, via } = resolveUpstreamDocumentSelection(
    record,
    capability.outcome === "matched"
      ? { identityLink: capability.identityLink, docLink: capability.docLink }
      : undefined,
    rows,
  );
  if (selection.outcome === "resolved") {
    return { outcome: "resolved", documentId: selection.documentId, via };
  }
  if (selection.outcome === "unresolved") {
    return {
      outcome: "refused",
      code: "document_id_unresolved",
      detail:
        `no document named "${record.filename}" exists in stack "${stackId}", so document ` +
        `"${record.id}" cannot be mapped to an upstream document id`,
    };
  }
  const reason = selection.byHash
    ? `${selection.candidateCount} documents named "${record.filename}" carry the same content hash`
    : `${selection.candidateCount} documents in stack "${stackId}" are named "${record.filename}" ` +
      `and none carries its content hash`;
  return {
    outcome: "refused",
    code: "document_id_ambiguous",
    detail:
      `${reason}, so document "${record.id}" cannot be mapped to one upstream document id ` +
      `without guessing which one to overwrite`,
  };
}
