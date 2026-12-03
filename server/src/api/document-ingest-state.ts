/**
 * @file src/api/document-ingest-state.ts
 * @description The ONE place that answers "are these bytes the bytes the wiki compiled?"
 *
 * ## Why this is a comparison and not a flag
 *
 * A stored boolean would say "ingested" until something remembered to clear it, and
 * nothing ever would: the file can be replaced and the flag would keep claiming a
 * compile of bytes the wiki never saw. The wiki publishes a `source_hash` per source it
 * compiled, so the mark is the answer to an equality between our `documents.content_hash`
 * and one of those rows — and it drops by itself the moment the file changes.
 *
 * That equality lives in {@link matchingWikiSource} and nowhere else. Changing what
 * identifies "the same content" (a normalised hash, a size-and-hash pair, a different
 * upstream field) is therefore one local edit instead of a search for every comparison.
 *
 * ## Two axes, two questions, and they are NOT interchangeable
 *
 * The wiki publishes two listings, and they answer different questions:
 *
 *  - `GET /stacks/:stackId/documents` publishes `source_hash`. Comparing it to our
 *    `content_hash` answers "are these THE BYTES the wiki compiled?" — the mark above. It is
 *    the only axis that DROPS when the file is replaced, so the mark cannot use anything
 *    else without turning into a stored flag.
 *  - `GET /stacks/:stackId/sources` publishes `{ documentId, storagePath, sourceIdentity,
 *    state }`. Comparing `documentId` to OUR document id answers "which of the wiki's
 *    sources came from THIS document?" — the identity a deletion must address
 *    ({@link selectWikiSource}).
 *  - The SAME listing's `storagePath` IS the capability URL we built at ingest, so
 *    anchoring on `/documents/<id>/<secret>/` inside it answers the same question by
 *    LOOKUP of a row we already built, with no derivation on our side
 *    ({@link selectWikiSourceByCapability}). Two rows can share one capability path, which
 *    is why that answer can also be `ambiguous`.
 *
 * The second question used to be answered with the first axis' hash, and that was a guess
 * dressed as an identity: the hash chose the ROW while `storage_path` was the argument sent,
 * and two producers wrote two preimages into that column. An exact id match needs no
 * reconstruction at all, so it replaces the hash as the SELECTOR. The hash comparison stays
 * where it is genuinely needed — the mark — and is marked deprecated as a selector.
 *
 * ## Absent is UNKNOWN, never "no source"
 *
 * Three shapes leave the selector without an answer: the read failed, the answer could not be
 * read, or no row carries a `documentId` at all. None of them establishes that the wiki holds
 * no source for the document, and none of them may fall back to the hash, so all three refuse
 * with a sentence about OUR search. "We could not tie this document to a source" is a fact;
 * "there is no source" is a claim we did not earn.
 *
 * ## The three answers, and why "no data" is not a fourth kind of "no"
 *
 * `current: true` — the wiki holds exactly these bytes.
 * `current: false` — the wiki answered, and does not.
 * `known: false` with NO `current` KEY — the wiki could not be read.
 *
 * The third is not a detail of wording: a UI told `current: false` renders "not
 * ingested", which is a statement about the user's data that nothing verified. Omitting
 * the key makes that mistake impossible to write by accident, so the field is built
 * conditionally rather than set to `null`.
 *
 * ## Why the listing is cached per Stack
 *
 * The panel asks once per document, and the wiki answers once per STACK. Reading it per
 * document would turn opening one page into N calls to another service for a single
 * identical answer. {@link WIKI_DOCUMENTS_TTL_MS} bounds how stale that answer may be,
 * which is the whole risk of caching here: a mark that lags behind a compile by a few
 * seconds is invisible, a mark frozen until restart is a lie.
 *
 * A FAILURE IS NEVER CACHED AS SUCCESS. An unreadable answer is not stored at all, so
 * the next request asks again instead of inheriting a fault; and a cached success that
 * has expired is dropped before a failed re-read can leave it standing.
 */

import type { DocumentIngest } from "../db/document-store.ts";
import type { UpstreamResponse } from "../ingest/client.ts";
import {
  isCapabilityPath as capabilityPathMatches,
  selectSourceByCapability,
} from "../ingest/source-capability.ts";

/**
 * How long one Stack's wiki listing is reused before it is read again.
 *
 * Five seconds: shorter than a human refresh, long enough that one page's worth of
 * documents costs one upstream call, and short enough that a compile finishing now is
 * visible without a reload trick.
 */
export const WIKI_DOCUMENTS_TTL_MS = 5_000;

/** One source the wiki holds, reduced to what the mark and its two datetimes need. */
export interface WikiSourceRow {
  /** The wiki's identity for the compiled content: plain hex, comparable to ours. */
  sourceHash: string;
  /** When the wiki compiled it, verbatim as reported. Not a date we invented. */
  ingestedAt: string | null;
  /**
   * The wiki's own handle for the source. Not used by the mark; carried because it is
   * the identity a retraction addresses, and reading it here keeps that knowledge in
   * one place instead of a second listing call later.
   */
  storagePath: string | null;
}

/** The one wiki call this module needs, so it can be given a client or a stand-in. */
export interface WikiDocumentsClient {
  listStackDocuments(stackId: string): Promise<UpstreamResponse>;
}

/** The one store call this module needs: our own record for one document in one Stack. */
export interface IngestStateStore {
  ingestFor(documentId: string, userId: string, stackId: string): Promise<DocumentIngest | undefined>;
}

/** What the API says about one document in one Stack. */
export interface DocumentIngestStateView {
  jobId: string | null;
  /** When the ingest was FIRST requested. Our row owns this; the wiki does not. */
  requestedAt: string;
  /** When the wiki compiled these exact bytes, or null when nothing matched. */
  ingestedAt: string | null;
  /** Whether the wiki answered at all. */
  known: boolean;
  /**
   * Present ONLY when `known` is true. An absent key means "no data", which a client
   * must render differently from a `false`.
   */
  current?: boolean;
}

/** Keys a collection may arrive under. Read tolerant, because the envelope is not ours. */
const COLLECTION_KEYS = ["documents", "sources", "items", "data"] as const;

function text(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() !== "" ? value.trim() : undefined;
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
  for (const key of COLLECTION_KEYS) {
    const candidate = record[key];
    if (Array.isArray(candidate)) return candidate;
  }
  return undefined;
}

/**
 * Read the wiki's listing into rows, tolerantly.
 *
 * The envelope belongs to the other service: it may be a bare array, or an object that
 * carries the collection under one of a few plausible keys. What is NOT tolerant is the
 * per-row identity — a row with no `source_hash` cannot identify content, so it is
 * dropped rather than matched against everything. An unrecognisable body is `undefined`
 * (unreadable) and never an empty list: `[]` would mean "the wiki holds nothing", which
 * is a much stronger claim than "I did not understand the answer".
 *
 * Both spellings of each field are read. A rename on the upstream side should be a local
 * change here, not a silent `current: false` for every document.
 */
export function readWikiRows(body: unknown): WikiSourceRow[] | undefined {
  const entries = collectionEntries(body);
  if (!entries) return undefined;

  const rows: WikiSourceRow[] = [];
  for (const entry of entries) {
    if (typeof entry !== "object" || entry === null) continue;
    const record = entry as Record<string, unknown>;
    const sourceHash = text(record.source_hash) ?? text(record.sourceHash);
    if (!sourceHash) continue;
    rows.push({
      sourceHash,
      ingestedAt: text(record.ingested_at) ?? text(record.ingestedAt) ?? null,
      storagePath: text(record.storage_path) ?? text(record.storagePath) ?? null,
    });
  }
  return rows;
}

/**
 * THE comparison: the wiki row that holds exactly this content, if any.
 *
 * One function, so "what counts as the same content" can change in one place. Comparing
 * case-insensitively costs nothing and removes a whole class of false negative: both
 * sides are hex, and hex has no meaningful case.
 *
 * A NULL or blank hash never matches. That is a legacy row uploaded before hashing
 * existed: there is nothing to compare, and "nothing to compare" is not a match.
 *
 * ## DEPRECATED AS A SELECTOR — retained for the MARK, which still needs it
 *
 * This function USED to choose the `storage_path` a retraction deletes. It no longer does:
 * the hash picks a ROW, and the row's `storage_path` is the argument sent, while two
 * producers wrote two preimages into that column — so a hash match was never an identity
 * for the file to delete. {@link selectWikiSource} answers that question now, by exact
 * `documentId`.
 *
 * The comparison STAYS because one family genuinely needs it and only one: the ingest MARK
 * (`DocumentIngestState.forDocument` -> `current`), which asks whether the wiki compiled
 * exactly THESE BYTES. That is a content question by definition, and the `/documents`
 * listing is the only place a hash is published. Answering it by `documentId` would say
 * "current" forever for a document whose file was replaced, which is the stored flag this
 * whole module exists to avoid.
 *
 * So: not deleted, not generalised to other callers, deprecated in place as a selector.
 *
 * ## The one normalisation this REFUSES, on purpose
 *
 * The wiki may publish `sha256:<hex>` where we hold a bare `<hex>`, so these bytes then
 * fail to match and the mark reads "not ingested" for content the wiki holds. That refusal
 * is LEFT AS IT IS, and the mismatch is pinned by a test, because the tempting fix makes
 * the wrong thing true: stripping a `sha256:` prefix would turn OUR GUESS into a silent
 * success and make two independently written strings look like one identity. A guess that
 * succeeds is indistinguishable from an identity on every screen that reads it.
 *
 * So the durable fix is upstream and contractual: a PUBLISHED identity both sides agree on
 * (one hash format, written down), not a smarter reader here. Until it exists, the loud
 * failure is the honest answer, because it is an absence we can see instead of a match we
 * invented.
 */
export function matchingWikiSource(
  contentHash: string | null | undefined,
  rows: readonly WikiSourceRow[],
): WikiSourceRow | undefined {
  const wanted = text(contentHash ?? undefined)?.toLowerCase();
  if (!wanted) return undefined;
  return rows.find((row) => row.sourceHash.toLowerCase() === wanted);
}

/**
 * One source as `GET /stacks/:stackId/sources` publishes it (producer `main` `7d7860e1`).
 *
 * Nothing is reshaped and nothing is invented: a field the wiki did not send is `null`, so
 * "it named none" stays distinguishable from "it named an empty string".
 */
export interface WikiSourceEntry {
  /** The document id the wiki says this source came from, or null when it names none. */
  documentId: string | null;
  /** The handle a deletion addresses. Not derivable from anything else here. */
  storagePath: string | null;
  /** The wiki's own identity for the source, carried verbatim. Not used to select. */
  sourceIdentity: string | null;
  /** The wiki's state word for the source, carried verbatim. Not interpreted here. */
  state: string | null;
}

/**
 * A sources listing, split by what a selection may actually consider.
 *
 * The split is the point: a row with no usable `storagePath` cannot be the identity a
 * deletion addresses, so it is NOT a candidate — and it is NOT gone either. It is listed in
 * `unusable`, because a row we received and could not use is a fact about our search, while
 * a row that vanished is a fact nobody verified.
 */
export interface WikiSourcesListing {
  /** Every row we could read as an object, whether or not it can be addressed. */
  entries: WikiSourceEntry[];
  /** The rows a selection may choose from: they carry a usable `storagePath`. */
  candidates: WikiSourceEntry[];
  /** The rows that name no usable `storagePath`: reported, never silently dropped. */
  unusable: WikiSourceEntry[];
  /** Collection entries that were not objects at all: reported, not considered. */
  notRows: number;
}

/**
 * Read the wiki's sources listing, tolerantly — the same style as {@link readWikiRows}.
 *
 * Both spellings of every field are read (`documentId`/`document_id`,
 * `storagePath`/`storage_path`, `sourceIdentity`/`source_identity`), and the collection may
 * arrive as a bare array or under one of {@link COLLECTION_KEYS}. A rename upstream should
 * be one local edit here, not a silent "cannot determine" for every document.
 *
 * Two tolerances differ from `readWikiRows` on purpose:
 *  - a row WITHOUT a usable `storagePath` is kept and counted in `unusable` instead of being
 *    dropped, because it is evidence about our search that a report has to be able to show;
 *  - nothing here decides anything. An unreadable body is `undefined` (never an empty
 *    listing), and interpreting what came back is {@link selectWikiSource}'s job.
 */
export function readWikiSources(body: unknown): WikiSourcesListing | undefined {
  const raw = collectionEntries(body);
  if (!raw) return undefined;

  const entries: WikiSourceEntry[] = [];
  let notRows = 0;
  for (const entry of raw) {
    if (typeof entry !== "object" || entry === null) {
      notRows += 1;
      continue;
    }
    const record = entry as Record<string, unknown>;
    entries.push({
      documentId: text(record.documentId) ?? text(record.document_id) ?? null,
      storagePath: text(record.storagePath) ?? text(record.storage_path) ?? null,
      sourceIdentity: text(record.sourceIdentity) ?? text(record.source_identity) ?? null,
      state: text(record.state) ?? null,
    });
  }

  const candidates = entries.filter((entry) => entry.storagePath !== null);
  const unusable = entries.filter((entry) => entry.storagePath === null);
  return { entries, candidates, unusable, notRows };
}

/** Why the selector could not name a source. Every one of them is UNKNOWN, not absence. */
export type SourceSelectionReason =
  /** No row carried a `documentId`, so the id axis this selector reads is not published. */
  | "id-axis-absent"
  /** A row IS ours and names no `storagePath`: the identity is missing, not the source. */
  | "matched-row-unusable"
  /** More than one row claims our document with DIFFERENT handles: no pick without a rule. */
  | "ambiguous-id"
  /** A collection entry was not an object, so we cannot say what it named. */
  | "unreadable-row"
  /** The caller had no document id to compare with. */
  | "no-document-id";

/** What one sources listing says about ONE of our documents. */
export type SourceSelection =
  | { outcome: "selected"; storagePath: string; entry: WikiSourceEntry }
  /** Every row published an id and none is ours: the wiki established no source for it. */
  | { outcome: "not-listed" }
  /** NOT "no source": we could not determine which source this document corresponds to. */
  | {
      outcome: "cannot-determine";
      reason: SourceSelectionReason;
      /** The rows we received and could not use, so a caller can report them. */
      unusable: WikiSourceEntry[];
    };

/**
 * THE SELECTOR: the wiki source that came from THIS document, chosen by EXACT id match.
 *
 * No hash, no path reconstruction, no normalisation: `documentId` is compared to our
document id and nothing else is allowed to look like a match. The provenance of
`documentId` is NOT CONFIRMED — the wiki may store it when it ingests our
`?documentId=`, or parse it back out of the capability path we hand it — and a derivation
would need a drift pin before any panel depends on it: if the derivation changes shape
(an id embedded in a URL, a different casing, a hash where an id used to be), a row
silently stops matching and every retraction of it answers "cannot determine". The test
that pins ROW -> DOCUMENT mapping lives in
`server/test/ingest-source-selection.test.ts` and calls this function directly, with no
HTTP in sight, so the mapping can be argued about independently of the round trip.

## Absent is unknown, never "no source"

`not-listed` is returned ONLY when every row published a `documentId` and none is ours:
that is the one shape in which the wiki's own answer establishes it holds no source for this
document. Anything less — no id axis at all, a row we could not read, a row of ours without
a handle — is `cannot-determine`, and it may never be answered as absence nor resolved by
falling back to the hash.

## Duplicates are reported, never resolved arbitrarily

Two rows may claim the same `documentId`. The same handle twice is one identity listed
twice, so it is selected. Two DIFFERENT handles is a question only the wiki can answer, so
nothing is chosen: `ambiguous-id`, and the retraction refuses rather than deleting a source
picked by position.
 */
export function selectWikiSource(
  documentId: string | null | undefined,
  listing: WikiSourcesListing,
): SourceSelection {
  const wanted = text(documentId ?? undefined);
  if (!wanted) {
    return { outcome: "cannot-determine", reason: "no-document-id", unusable: listing.unusable };
  }

  const mine = listing.entries.filter((entry) => entry.documentId === wanted);
  const paths = [...new Set(mine.flatMap((entry) => (entry.storagePath ? [entry.storagePath] : [])))];

  if (paths.length === 1) {
    const entry = mine.find((candidate) => candidate.storagePath === paths[0])!;
    return { outcome: "selected", storagePath: paths[0]!, entry };
  }
  if (paths.length > 1) {
    return { outcome: "cannot-determine", reason: "ambiguous-id", unusable: listing.unusable };
  }
  if (mine.length > 0) {
    return { outcome: "cannot-determine", reason: "matched-row-unusable", unusable: listing.unusable };
  }

  // NOTHING matched. That is only an absence claim if the listing published the axis we
  // read on every row: one row without a `documentId` could be this document, unnamed.
  if (listing.notRows > 0) {
    return { outcome: "cannot-determine", reason: "unreadable-row", unusable: listing.unusable };
  }
  if (listing.entries.some((entry) => entry.documentId === null)) {
    return { outcome: "cannot-determine", reason: "id-axis-absent", unusable: listing.unusable };
  }
  return { outcome: "not-listed" };
}

/**
 * Whether one published `storagePath` IS our capability path.
 *
 * The RULE — `documents` / id / secret / filename as adjacent whole segments, compared
 * after percent-decoding, with the SECRET as the discriminator — has exactly ONE owner:
 * `isCapabilityPath` in `src/ingest/source-capability.ts`. This function is the API
 * module's name for it and holds no second copy, because a second copy is how one caller
 * ends up anchored by `includes(documentId)` and hands another document's file to a
 * deletion.
 */
export function isCapabilityPath(
  storagePath: string,
  documentId: string,
  secret: string,
): boolean {
  return capabilityPathMatches(storagePath, documentId, secret);
}

/** Why the capability selector could not name a source. Every one of them is UNKNOWN. */
export type CapabilitySelectionReason =
  /** The caller could not name our id AND secret, so there was no anchor to look for. */
  | "no-capability-credentials"
  /** A row was received with no usable `storagePath`: an anchor we could not test. */
  | "unusable-row"
  /** A collection entry was not an object, so we cannot say what it named. */
  | "unreadable-row"
  /** Every row was readable and none carried our capability path — still not an absence. */
  | "capability-absent";

/** What one sources listing says about ONE of our documents, by capability path. */
export type CapabilitySelection =
  | { outcome: "selected"; storagePath: string; entry: WikiSourceEntry }
  /** Several rows carry our capability path: nothing is picked, both travel to the caller. */
  | { outcome: "ambiguous"; candidates: WikiSourceEntry[]; unusable: WikiSourceEntry[] }
  | {
      outcome: "cannot-determine";
      reason: CapabilitySelectionReason;
      /** The rows we received and could not use, so a caller can report them. */
      unusable: WikiSourceEntry[];
    };

/**
 * THE CAPABILITY SELECTOR: the wiki source that IS the row we built, found by anchoring on
 * the capability path inside `storagePath`.
 *
 * The DECISION is `selectSourceByCapability` in `src/ingest/source-capability.ts` and it is
 * made in one place only: zero matches is `cannot-determine` (never absence, never the hash
 * selector), one match is that row's published `storagePath` unchanged, and more than one is
 * `ambiguous` with every candidate. What lives here is the adaptation to this module's
 * shapes — this listing already split its rows into candidates and unusable entries, and it
 * counted the collection entries it could not read at all.
 *
 * That count is why the outcome is re-ordered on ONE axis: a selection or an ambiguity
 * outranks a sibling row we could not read (it always did), while ZERO matches must report
 * the unreadable row before the unusable one — an entry we could not read is an anchor we
 * could not even test, which is the weaker claim of the two.
 *
 * This is a SIBLING of {@link selectWikiSource} and not a replacement: the id-axis selector
 * keeps its own answer for the ingest mark's question, and switching a caller from one to
 * the other is a deliberate edit, not a side effect of this one.
 */
export function selectWikiSourceByCapability(
  documentId: string | null | undefined,
  secret: string | null | undefined,
  listing: WikiSourcesListing,
): CapabilitySelection {
  const wantedId = text(documentId ?? undefined);
  const wantedSecret = text(secret ?? undefined);
  if (!wantedId || !wantedSecret) {
    return {
      outcome: "cannot-determine",
      reason: "no-capability-credentials",
      unusable: listing.unusable,
    };
  }

  const decision = selectSourceByCapability(listing.entries, wantedId, wantedSecret);

  if (decision.outcome === "selected") {
    const entry = listing.entries.find(
      (candidate) => candidate.storagePath === decision.storagePath,
    )!;
    return { outcome: "selected", storagePath: decision.storagePath, entry };
  }
  if (decision.outcome === "ambiguous") {
    const candidates = listing.entries.filter((entry) =>
      decision.candidates.some((candidate) => candidate.storagePath === entry.storagePath),
    );
    return { outcome: "ambiguous", candidates, unusable: listing.unusable };
  }
  if (listing.notRows > 0) {
    return { outcome: "cannot-determine", reason: "unreadable-row", unusable: listing.unusable };
  }
  return { outcome: "cannot-determine", reason: decision.reason, unusable: listing.unusable };
}

/**
 * The ingest state of documents in one Stack, with the Stack's wiki listing cached.
 *
 * The cache is keyed by Stack and shared across users on purpose: the listing is a
 * property of the Stack, not of whoever is looking, and the wiki answers the same thing
 * to both. Nothing user-specific is stored here.
 */
export class DocumentIngestState {
  private readonly ingest: WikiDocumentsClient;
  private readonly ingests: IngestStateStore;
  private readonly ttlMs: number;
  private readonly now: () => number;
  private readonly cache = new Map<string, { rows: WikiSourceRow[]; expiresAt: number }>();

  constructor(options: {
    ingest: WikiDocumentsClient;
    ingests: IngestStateStore;
    /** Injection seam for tests. Production uses {@link WIKI_DOCUMENTS_TTL_MS}. */
    ttlMs?: number;
    /** Injection seam for tests. */
    now?: () => number;
  }) {
    this.ingest = options.ingest;
    this.ingests = options.ingests;
    this.ttlMs = options.ttlMs ?? WIKI_DOCUMENTS_TTL_MS;
    this.now = options.now ?? Date.now;
  }

  /**
   * The state of one document, or `null` when there is nothing to describe.
   *
   * `null` has exactly two causes and both are honest: the request named no Stack (the
   * listing is not Stack-scoped, so the state is not either), or we never asked the wiki
   * for these bytes in this Stack. Neither is a refusal, and neither talks to the wiki.
   */
  async forDocument(input: {
    documentId: string;
    contentHash: string | null;
    userId: string;
    stackId: string | undefined;
  }): Promise<DocumentIngestStateView | null> {
    const stackId = input.stackId?.trim();
    if (!stackId) return null;

    const recorded = await this.ingests.ingestFor(input.documentId, input.userId, stackId);
    if (!recorded) return null;

    const base = {
      jobId: recorded.jobId,
      requestedAt: recorded.requestedAt.toISOString(),
    };

    const rows = await this.wikiRows(stackId);
    if (!rows) {
      // No `current` key: the answer is unknown, not negative.
      return { ...base, ingestedAt: null, known: false };
    }

    const matched = matchingWikiSource(input.contentHash, rows);
    return {
      ...base,
      ingestedAt: matched?.ingestedAt ?? null,
      current: matched !== undefined,
      known: true,
    };
  }

  /** Drop one Stack's cached listing, or all of them. */
  forget(stackId?: string): void {
    if (stackId === undefined) this.cache.clear();
    else this.cache.delete(stackId);
  }

  /**
   * The Stack's wiki listing, or `undefined` when it could not be read.
   *
   * `undefined` (not `[]`) is the failure signal, and it is never cached: storing a
   * failure would make the next request inherit a fault it could have recovered from.
   */
  private async wikiRows(stackId: string): Promise<WikiSourceRow[] | undefined> {
    const cached = this.cache.get(stackId);
    if (cached && cached.expiresAt > this.now()) return cached.rows;

    let rows: WikiSourceRow[] | undefined;
    try {
      const response = await this.ingest.listStackDocuments(stackId);
      // Only a 200 is a statement about content. Every other status is the service
      // saying it could not answer, which is not the same as an empty Stack.
      if (response.status === 200) rows = readWikiRows(response.body);
    } catch {
      // Unreachable and timed out arrive here as a thrown error. Both are "cannot read".
      rows = undefined;
    }

    if (!rows) {
      this.cache.delete(stackId);
      return undefined;
    }
    this.cache.set(stackId, { rows, expiresAt: this.now() + this.ttlMs });
    return rows;
  }
}
