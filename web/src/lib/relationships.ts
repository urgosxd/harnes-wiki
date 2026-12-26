/**
 * @file src/lib/relationships.ts
 * @description The entity-override contract (S1/S2/S3) as the UI sees it, plus tolerant readers.
 *
 * ## No transport lives here
 *
 * This module declares the wire vocabulary and reads payloads; it never fetches. Every request
 * goes through `ApiClient` in `api.ts`, so base URL, headers, credentials and error mapping stay
 * in one place — the same split `contradictions.ts` follows for the contradiction findings.
 *
 * ## The wire names are isolated here (S12)
 *
 * Every contract field name — the relationship row keys, the document row keys, the two list
 * envelopes and the act acknowledgements — appears as a string in THIS file and nowhere else.
 * If the backend renames a field, the edit is the reader for that shape right below, not a hunt
 * through transport or components. `api.ts` never indexes a wire key: it hands the parsed body
 * to these readers and returns what they read.
 *
 * ## Missing is absent, never invented
 *
 * Every field of every wire shape is OPTIONAL here, and the readers write a key only when the
 * payload published it with a readable value. A `null` is kept ONLY for the keys the contract
 * allows to be null (`fromLabel`, `toLabel`, `retiredAt`, `supersededBy`, `ingested_at`) and only
 * when the wire actually sent `null`: an absent key stays absent instead of becoming a
 * fabricated null, and a wrong-typed value is dropped rather than coerced. Numbers are never
 * read out of strings, `truncated` is never read out of `"false"`, and an entry that is not an
 * object is skipped. Nothing here throws on a shape it did not expect: a listing screen that
 * crashes over one malformed row shows nothing at all.
 *
 * ## Opaque tokens, never a closed allow-list
 *
 * `type`, `polarity` and `modality` are OPAQUE text fields: the contract excerpt published in
 * S1 names no enum for them, so any non-blank string the wire publishes is kept VERBATIM — no
 * allow-list, no coercion, no case change. Dropping a token this build did not anticipate would
 * render the row blank and silently discard a fact the backend published. A non-string or a
 * blank string is unreadable and stays absent.
 *
 * The `KNOWN_RELATIONSHIP_*` arrays below are non-authoritative HINTS (for a badge or styling)
 * taken from the sample rows this repository sees; membership is never required for a value to
 * be read or displayed.
 */

/** Tokens this build has seen for `type`, as a hint for styling. Never an allow-list. */
export const KNOWN_RELATIONSHIP_TYPES = ["depends_on"] as const;

/** Tokens this build has seen for `polarity`, as a hint for styling. Never an allow-list. */
export const KNOWN_RELATIONSHIP_POLARITIES = ["positive", "negative"] as const;

/** Tokens this build has seen for `modality`, as a hint for styling. Never an allow-list. */
export const KNOWN_RELATIONSHIP_MODALITIES = ["asserted"] as const;

/**
 * One relationship as `GET /stacks/:stackId/relationships` (S1) reports it.
 *
 * The keys are the contract's list and no others: `relationshipId`, `fromEntityId`,
 * `toEntityId`, `fromLabel`, `toLabel`, `type`, `polarity`, `modality`, `retiredAt`,
 * `supersededBy`. All optional because this is the READER's output: gate any action on the
 * presence of the field that action needs (`relationshipId`) instead of assuming it arrived.
 */
export interface StackRelationship {
  readonly relationshipId?: string;
  readonly fromEntityId?: string;
  readonly toEntityId?: string;
  /** The contract sends `null` when the endpoint had no label; kept as it arrives. */
  readonly fromLabel?: string | null;
  /** Same contract as `fromLabel`. */
  readonly toLabel?: string | null;
  readonly type?: string;
  readonly polarity?: string;
  readonly modality?: string;
  /** Present with `null` while active; ABSENT when the payload did not publish the key. */
  readonly retiredAt?: string | null;
  /** The superseding relationship's id, or `null` while not superseded. */
  readonly supersededBy?: string | null;
}

/**
 * One source document as `GET /stacks/:stackId/documents` (S2) reports it.
 *
 * The keys are the contract's list and no others: `id`, `stack_id`, `filename`, `size_bytes`,
 * `content_type`, `source_hash`, `truncated`, `original_length`, `ingested_at`, `audit`.
 * `audit` is carried as the object the payload published, unreshaped: its inner shape is not
 * part of the contract this module reads.
 */
export interface SourceDocument {
  readonly id?: string;
  readonly stack_id?: string;
  readonly filename?: string;
  readonly size_bytes?: number;
  readonly content_type?: string;
  readonly source_hash?: string;
  readonly truncated?: boolean;
  readonly original_length?: number;
  readonly ingested_at?: string | null;
  readonly audit?: Record<string, unknown>;
}

/** The lifecycle state of a relationship row, derived from the row itself. */
export type RelationshipState = "active" | "retired" | "superseded";

/** The pair of labels the relationship list renders for one row. */
export interface RelationshipLabelPair {
  readonly from: string;
  readonly to: string;
}

/** How an R6 relationship supersede ended, as the wire names it. */
export type RelationshipSupersedeOutcome = "superseded";

/**
 * What `POST /stacks/:stackId/relationships/:relationshipId/supersede` (R6) answers on 200.
 *
 * Every field is optional: a 200 whose body this build cannot read still has to be renderable
 * as "the server said something we did not read" rather than as a success or a transport error.
 */
export interface RelationshipSupersedeResult {
  readonly outcome?: RelationshipSupersedeOutcome;
  readonly relationshipId?: string;
  readonly supersededBy?: string;
  readonly supersededAt?: string;
  readonly message?: string;
}

/**
 * What `POST /stacks/:stackId/relationships/:relationshipId/retire` (R7) answers on 200.
 *
 * The route echoes the retired relationship's own fields (`from`, `to`, `type`, `polarity`,
 * `modality`) beside `retiredAt`. They are read with the same vocabularies as the listing row.
 */
export interface RelationshipRetireResult {
  readonly outcome?: "retired";
  readonly relationshipId?: string;
  readonly from?: string;
  readonly to?: string;
  readonly type?: string;
  readonly polarity?: string;
  readonly modality?: string;
  readonly retiredAt?: string;
  readonly message?: string;
}

/** What `POST /stacks/:stackId/documents/:documentId/supersede` (R8) answers on 200. */
export interface DocumentSupersedeResult {
  readonly outcome?: "superseded";
  readonly documentId?: string;
  readonly supersededBy?: string;
  readonly supersededAt?: string;
  readonly message?: string;
}

/**
 * One graph edge the source update RETIRED because the new bytes no longer support it (S1.1).
 *
 * `polarity` and `modality` are the contract's nullable pair: S1.1 spells them `polarity|null`
 * and `modality|null`, so `null` here is a legal value the reader keeps as `null` rather than
 * dropping. `type` is an opaque token, read with the same rule as the listing row.
 */
export interface RetiredEdge {
  readonly from: string;
  readonly to: string;
  readonly type: string;
  readonly polarity: string | null;
  readonly modality: string | null;
}

/**
 * The closed vocabulary the source update's appended tri-state publishes (S12).
 *
 * A CLOSED union, unlike the opaque relationship tokens above: the wire names exactly these three
 * words, so a value outside them is unreadable rather than an unanticipated token to keep verbatim.
 */
export type DocumentSourceWikiState = "updated" | "not_linked" | "unchanged";

/**
 * What `PUT /stacks/:stackId/documents/:documentId` (S1.1) answers on 200.
 *
 * `documentId` is the SAME document — the bytes were replaced in place — `sourceHash` is the
 * sha256 hex of the new bytes, `chunks` is the chunk count that content produced, and
 * `retiredEdges` is the deterministic list of edges it no longer supports: `[]` when none,
 * including the same-hash idempotent no-op.
 *
 * The four fields above are required because S5 names them that way. The reader below still never
 * throws: a 200 whose keys it cannot read answers the empty shape (`""`, `0`, `[]`) instead of a
 * crash.
 *
 * ## The two appended fields (S12) are OPTIONAL and never invented
 *
 * Every 200 now also carries `wikiSourceUpdated: boolean` and `wikiSource: "updated"|"not_linked"|
 * "unchanged"`, in that order, appended on the real replacement AND on the same-hash no-op. Both
 * are OPTIONAL here because the reader writes a key only when it could READ one: an absent,
 * unknown or wrong-typed value leaves the key off instead of defaulting it, and the surface then
 * shows the neutral unknown copy. When only the boolean is readable the reader derives the
 * tri-state once (true -> `updated`, false -> `not_linked`); when both are readable the tri-state
 * string is authoritative and the boolean is kept as read.
 */
export interface DocumentSourceUpdateResult {
  readonly documentId: string;
  readonly sourceHash: string;
  readonly chunks: number;
  readonly retiredEdges: RetiredEdge[];
  /** The tri-state as read, or derived once from a readable `wikiSourceUpdated` (S13). */
  readonly wikiSource?: DocumentSourceWikiState;
  /** The flag as the wire sent it; ABSENT when it was absent or not a boolean. */
  readonly wikiSourceUpdated?: boolean;
  /**
   * The assessment the update ran afterwards (recompile-todo S1), read tolerantly.
   *
   * ADDITIVE and OPTIONAL: a response from a deployment that does not run an assessment carries no
   * key here at all, and nothing in this build invents one. A `failed` assessment still arrives on
   * a 200 — the source WAS updated — and it is the surface's job to say so.
   */
  readonly assessment?: DocumentSourceAssessment;
}

/** The closed vocabulary of the source update's `assessment.status` (recompile-todo S1). */
const ASSESSMENT_STATES = ["succeeded", "failed"] as const;

/** The status word an assessment reports. */
export type DocumentSourceAssessmentStatus = (typeof ASSESSMENT_STATES)[number];

/**
 * The additive `assessment` of a class-II source update, as the response published it.
 *
 * `status` is always present because an assessment without a readable status is not one this
 * build can read: the whole key stays off instead. `findingsCreated` and `error` are kept only
 * when they were readable too.
 */
export interface DocumentSourceAssessment {
  readonly status: DocumentSourceAssessmentStatus;
  readonly findingsCreated?: number;
  readonly error?: string;
}

// ---------------------------------------------------------------------------
// Readers
//
// Every reader takes `unknown`, reads positively, and writes a key only when the payload
// published a readable value. None throws.
// ---------------------------------------------------------------------------

/** Collection keys the documents listing may arrive under. The envelope is not ours. */
const DOCUMENT_COLLECTION_KEYS = ["documents", "sources", "items", "data"] as const;

/**
 * The CLOSED vocabulary of the source update's tri-state (S12), in the order S12 spells it.
 *
 * The one place in this repository that names these three tokens for reading: a token outside this
 * list is unreadable and is dropped by `enumField` rather than coerced into one of the three.
 */
const WIKI_SOURCE_STATES = ["updated", "not_linked", "unchanged"] as const;

/** The wrapper key the relationships listing arrives under (a bare array is accepted too). */
const RELATIONSHIP_COLLECTION_KEY = "relationships";

/** One payload value as a plain record, or `undefined` when it is not one. */
function asFields(value: unknown): Record<string, unknown> | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  return value as Record<string, unknown>;
}

/** A non-null string field, verbatim. Any other JSON type is unreadable, not coerced. */
function textField(fields: Record<string, unknown>, key: string): string | undefined {
  const value = fields[key];
  return typeof value === "string" ? value : undefined;
}

/**
 * An opaque token field: any NON-BLANK string, verbatim — no allow-list, no coercion, no case
 * change. The contract names no vocabulary for these keys, so dropping a token this build did
 * not anticipate would silently discard a value the wire published. A non-string or a blank
 * string is unreadable and stays absent.
 */
function opaqueTextField(fields: Record<string, unknown>, key: string): string | undefined {
  const value = fields[key];
  return typeof value === "string" && value.trim() !== "" ? value : undefined;
}

/** A finite number field. A numeric string is not a number anyone measured. */
function numberField(fields: Record<string, unknown>, key: string): number | undefined {
  const value = fields[key];
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

/** A boolean field. A `"false"` string is a claim about a flag, not the flag. */
function booleanField(fields: Record<string, unknown>, key: string): boolean | undefined {
  const value = fields[key];
  return typeof value === "boolean" ? value : undefined;
}

/**
 * A field the contract allows to be `null` (an unstamped timestamp, an absent label).
 *
 * `null` is returned ONLY when the wire sent `null`: an absent key and a value of the wrong type
 * both answer `undefined`, so the caller leaves the key off instead of writing a fabricated null.
 */
function nullableTextField(
  fields: Record<string, unknown>,
  key: string,
): string | null | undefined {
  const value = fields[key];
  if (value === null) return null;
  return typeof value === "string" ? value : undefined;
}

/** A field whose wire vocabulary is closed: only a value this build names is readable. */
function enumField<T extends string>(
  fields: Record<string, unknown>,
  key: string,
  allowed: readonly T[],
): T | undefined {
  const value = fields[key];
  return typeof value === "string" && (allowed as readonly string[]).includes(value)
    ? (value as T)
    : undefined;
}

/** A plain object field kept as published, or `undefined` when it is not one. */
function objectField(
  fields: Record<string, unknown>,
  key: string,
): Record<string, unknown> | undefined {
  const value = fields[key];
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  return value as Record<string, unknown>;
}

/** Every readable entry of a payload that should be an array; anything else is an empty list. */
function readEntries<T>(value: unknown, readEntry: (entry: unknown) => T | undefined): T[] {
  if (!Array.isArray(value)) return [];
  const out: T[] = [];
  for (const entry of value) {
    const read = readEntry(entry);
    if (read !== undefined) out.push(read);
  }
  return out;
}

/**
 * The collection an envelope carries: a bare array, or the first named key holding an array.
 *
 * An unrecognised envelope answers `[]`, never a throw: the listing is the whole screen, and a
 * 200 whose shape this build did not expect must render as "nothing to show", not blank the view.
 */
function collectionOf(value: unknown, keys: readonly string[]): unknown[] {
  if (Array.isArray(value)) return value;
  const fields = asFields(value);
  if (fields === undefined) return [];
  for (const key of keys) {
    const candidate = fields[key];
    if (Array.isArray(candidate)) return candidate;
  }
  return [];
}

/**
 * One relationship row, or `undefined` for an entry that is not an object at all.
 *
 * A field the payload sent with an unreadable value (a type or polarity this build does not
 * name, a label that is not a string or null) is simply left off the result.
 */
function readStackRelationship(value: unknown): StackRelationship | undefined {
  const fields = asFields(value);
  if (fields === undefined) return undefined;

  const row: { -readonly [K in keyof StackRelationship]: StackRelationship[K] } = {};

  const relationshipId = textField(fields, "relationshipId");
  if (relationshipId !== undefined) row.relationshipId = relationshipId;
  const fromEntityId = textField(fields, "fromEntityId");
  if (fromEntityId !== undefined) row.fromEntityId = fromEntityId;
  const toEntityId = textField(fields, "toEntityId");
  if (toEntityId !== undefined) row.toEntityId = toEntityId;
  const fromLabel = nullableTextField(fields, "fromLabel");
  if (fromLabel !== undefined) row.fromLabel = fromLabel;
  const toLabel = nullableTextField(fields, "toLabel");
  if (toLabel !== undefined) row.toLabel = toLabel;
  const type = opaqueTextField(fields, "type");
  if (type !== undefined) row.type = type;
  const polarity = opaqueTextField(fields, "polarity");
  if (polarity !== undefined) row.polarity = polarity;
  const modality = opaqueTextField(fields, "modality");
  if (modality !== undefined) row.modality = modality;
  const retiredAt = nullableTextField(fields, "retiredAt");
  if (retiredAt !== undefined) row.retiredAt = retiredAt;
  const supersededBy = nullableTextField(fields, "supersededBy");
  if (supersededBy !== undefined) row.supersededBy = supersededBy;

  return row;
}

/**
 * Read the S1 relationship listing from a payload the compiler has NOT checked.
 *
 * Both envelopes are accepted — the brief's `{ relationships: [...] }` wrapper and a bare array.
 * Non-object entries are skipped; every readable entry keeps exactly the fields the wire
 * published, with no key fabricated or defaulted.
 */
export function readStackRelationships(value: unknown): StackRelationship[] {
  return readEntries(
    collectionOf(value, [RELATIONSHIP_COLLECTION_KEY]),
    readStackRelationship,
  );
}

/** One document row, or `undefined` for an entry that is not an object at all. */
function readSourceDocument(value: unknown): SourceDocument | undefined {
  const fields = asFields(value);
  if (fields === undefined) return undefined;

  const row: { -readonly [K in keyof SourceDocument]: SourceDocument[K] } = {};

  const id = textField(fields, "id");
  if (id !== undefined) row.id = id;
  const stackId = textField(fields, "stack_id");
  if (stackId !== undefined) row.stack_id = stackId;
  const filename = textField(fields, "filename");
  if (filename !== undefined) row.filename = filename;
  const sizeBytes = numberField(fields, "size_bytes");
  if (sizeBytes !== undefined) row.size_bytes = sizeBytes;
  const contentType = textField(fields, "content_type");
  if (contentType !== undefined) row.content_type = contentType;
  const sourceHash = textField(fields, "source_hash");
  if (sourceHash !== undefined) row.source_hash = sourceHash;
  const truncated = booleanField(fields, "truncated");
  if (truncated !== undefined) row.truncated = truncated;
  const originalLength = numberField(fields, "original_length");
  if (originalLength !== undefined) row.original_length = originalLength;
  const ingestedAt = nullableTextField(fields, "ingested_at");
  if (ingestedAt !== undefined) row.ingested_at = ingestedAt;
  const audit = objectField(fields, "audit");
  if (audit !== undefined) row.audit = audit;

  return row;
}

/**
 * Read the S2 documents listing from an untyped payload.
 *
 * A bare array is accepted, as is any of the collection keys this repository already tolerates
 * for the wiki listing (`documents`, `sources`, `items`, `data`). Everything else answers `[]`.
 */
export function readStackDocuments(value: unknown): SourceDocument[] {
  return readEntries(collectionOf(value, DOCUMENT_COLLECTION_KEYS), readSourceDocument);
}

/** Whether a nullable text field carries a value: a non-blank string, not null or absent. */
function hasText(value: string | null | undefined): boolean {
  return typeof value === "string" && value.trim() !== "";
}

/**
 * The lifecycle state of a relationship row, derived from the fields the row carries.
 *
 * `supersededBy` wins when both facts are present: supersession is the more specific statement
 * about the row, and a superseded relationship is superseded even if the backend also stamped
 * it as retired. An absent or blank value is not a fact: the row is active until the wire says
 * otherwise.
 */
export function relationshipState(row: StackRelationship): RelationshipState {
  if (hasText(row.supersededBy)) return "superseded";
  if (hasText(row.retiredAt)) return "retired";
  return "active";
}

/**
 * The label pair the relationship list renders for one row (S6).
 *
 * `fromLabel`/`toLabel` when the wire published a readable (non-blank) label, otherwise the raw
 * ids `fromEntityId`/`toEntityId`. When the payload published neither, the side renders as an
 * empty string: this helper never invents an id or a label, and never returns `null` for a
 * renderer to crash on.
 */
export function relationshipDisplayLabels(row: StackRelationship): RelationshipLabelPair {
  const from = hasText(row.fromLabel)
    ? (row.fromLabel as string)
    : hasText(row.fromEntityId)
      ? (row.fromEntityId as string)
      : "";
  const to = hasText(row.toLabel)
    ? (row.toLabel as string)
    : hasText(row.toEntityId)
      ? (row.toEntityId as string)
      : "";
  return { from, to };
}

/**
 * Read the R6 relationship supersede acknowledgement from an untyped 200 body.
 *
 * Garbage answers `{}` — never a throw and never a fabricated `outcome`.
 */
export function readRelationshipSupersedeResult(value: unknown): RelationshipSupersedeResult {
  const fields = asFields(value);
  const result: {
    -readonly [K in keyof RelationshipSupersedeResult]: RelationshipSupersedeResult[K];
  } = {};
  if (fields === undefined) return result;

  const outcome = enumField(fields, "outcome", ["superseded"] as const);
  if (outcome !== undefined) result.outcome = outcome;
  const relationshipId = textField(fields, "relationshipId");
  if (relationshipId !== undefined) result.relationshipId = relationshipId;
  const supersededBy = textField(fields, "supersededBy");
  if (supersededBy !== undefined) result.supersededBy = supersededBy;
  const supersededAt = textField(fields, "supersededAt");
  if (supersededAt !== undefined) result.supersededAt = supersededAt;
  const message = textField(fields, "message");
  if (message !== undefined) result.message = message;

  return result;
}

/**
 * Read the R7 relationship retire acknowledgement from an untyped 200 body.
 *
 * The echoed relationship fields use the same opaque rule as the listing row: any non-blank
 * string is kept verbatim, never checked against a known-token list.
 */
export function readRelationshipRetireResult(value: unknown): RelationshipRetireResult {
  const fields = asFields(value);
  const result: {
    -readonly [K in keyof RelationshipRetireResult]: RelationshipRetireResult[K];
  } = {};
  if (fields === undefined) return result;

  const outcome = enumField(fields, "outcome", ["retired"] as const);
  if (outcome !== undefined) result.outcome = outcome;
  const relationshipId = textField(fields, "relationshipId");
  if (relationshipId !== undefined) result.relationshipId = relationshipId;
  const from = textField(fields, "from");
  if (from !== undefined) result.from = from;
  const to = textField(fields, "to");
  if (to !== undefined) result.to = to;
  const type = opaqueTextField(fields, "type");
  if (type !== undefined) result.type = type;
  const polarity = opaqueTextField(fields, "polarity");
  if (polarity !== undefined) result.polarity = polarity;
  const modality = opaqueTextField(fields, "modality");
  if (modality !== undefined) result.modality = modality;
  const retiredAt = textField(fields, "retiredAt");
  if (retiredAt !== undefined) result.retiredAt = retiredAt;
  const message = textField(fields, "message");
  if (message !== undefined) result.message = message;

  return result;
}

/**
 * Read the R8 document supersede acknowledgement from an untyped 200 body.
 *
 * Same policy as {@link readRelationshipSupersedeResult}: every readable key kept verbatim,
 * garbage answers `{}` rather than throwing.
 */
export function readDocumentSupersedeResult(value: unknown): DocumentSupersedeResult {
  const fields = asFields(value);
  const result: {
    -readonly [K in keyof DocumentSupersedeResult]: DocumentSupersedeResult[K];
  } = {};
  if (fields === undefined) return result;

  const outcome = enumField(fields, "outcome", ["superseded"] as const);
  if (outcome !== undefined) result.outcome = outcome;
  const documentId = textField(fields, "documentId");
  if (documentId !== undefined) result.documentId = documentId;
  const supersededBy = textField(fields, "supersededBy");
  if (supersededBy !== undefined) result.supersededBy = supersededBy;
  const supersededAt = textField(fields, "supersededAt");
  if (supersededAt !== undefined) result.supersededAt = supersededAt;
  const message = textField(fields, "message");
  if (message !== undefined) result.message = message;

  return result;
}

/** One retired edge, or `undefined` for an entry that cannot be rendered as an edge at all. */
function readRetiredEdge(value: unknown): RetiredEdge | undefined {
  const fields = asFields(value);
  if (fields === undefined) return undefined;

  const from = textField(fields, "from");
  const to = textField(fields, "to");
  // `type` is an opaque token (see the header): any non-blank string, never an allow-list.
  const type = opaqueTextField(fields, "type");
  if (from === undefined || to === undefined || type === undefined) return undefined;

  // `polarity` and `modality` are the contract's nullable pair (S1.1: `polarity|null`,
  // `modality|null`), so `null` is legal here and an absent or wrong-typed value reads as
  // `null` — never as a fabricated token.
  return {
    from,
    to,
    type,
    polarity: nullableTextField(fields, "polarity") ?? null,
    modality: nullableTextField(fields, "modality") ?? null,
  };
}

/**
 * Read the S5 document source update acknowledgement from an untyped 200 body.
 *
 * Never throws. `retiredEdges` that is absent or not an array reads as `[]`; an entry that is not
 * an object, or that lacks a readable `from`/`to`/`type`, is skipped. A body whose keys this
 * build cannot read answers `{documentId: "", sourceHash: "", chunks: 0, retiredEdges: []}` —
 * the empty result a surface renders as "nothing we could read", never a crash on a 200.
 *
 * ## The two appended fields (S13), read tolerantly and derived ONCE here
 *
 * `wikiSource` is read with the closed-vocabulary helper: a token outside the three the contract
 * names is DROPPED, never coerced into one of them. `wikiSourceUpdated` is read with the boolean
 * helper: a non-boolean is dropped. Then, and only here:
 *
 *  - `wikiSource` readable -> keep it, and keep `wikiSourceUpdated` as read when it was readable
 *    too (the tri-state string is authoritative when both are present);
 *  - `wikiSource` absent but `wikiSourceUpdated` readable -> derive once: `true` -> `updated`,
 *    `false` -> `not_linked`, and keep the boolean as read;
 *  - neither readable -> write NEITHER key, so the surface shows its neutral unknown copy instead
 *    of a state nobody reported.
 */
export function readDocumentSourceUpdateResult(value: unknown): DocumentSourceUpdateResult {
  const fields = asFields(value);
  if (fields === undefined) {
    return { documentId: "", sourceHash: "", chunks: 0, retiredEdges: [] };
  }
  const result: {
    -readonly [K in keyof DocumentSourceUpdateResult]: DocumentSourceUpdateResult[K];
  } = {
    documentId: textField(fields, "documentId") ?? "",
    sourceHash: textField(fields, "sourceHash") ?? "",
    chunks: numberField(fields, "chunks") ?? 0,
    retiredEdges: readEntries(fields["retiredEdges"], readRetiredEdge),
  };

  const wikiSource = enumField(fields, "wikiSource", WIKI_SOURCE_STATES);
  const wikiSourceUpdated = booleanField(fields, "wikiSourceUpdated");

  if (wikiSource !== undefined) {
    result.wikiSource = wikiSource;
    if (wikiSourceUpdated !== undefined) result.wikiSourceUpdated = wikiSourceUpdated;
  } else if (wikiSourceUpdated !== undefined) {
    result.wikiSource = wikiSourceUpdated ? "updated" : "not_linked";
    result.wikiSourceUpdated = wikiSourceUpdated;
  }

  const assessment = readAssessment(fields["assessment"]);
  if (assessment !== undefined) result.assessment = assessment;

  return result;
}

/**
 * Read the additive `assessment` of the class-II source update's 200 (recompile-todo S1).
 *
 * Tolerant like every other reader here: a key is written ONLY when it could be read. An absent
 * `assessment`, one that is not an object, or one whose `status` is not a token this build names
 * answers `undefined`, so the surface shows no notice and re-lists nothing instead of acting on a
 * verdict nobody reported. `findingsCreated` and `error` are copied only when readable.
 */
function readAssessment(value: unknown): DocumentSourceAssessment | undefined {
  const fields = asFields(value);
  if (fields === undefined) return undefined;
  const status = enumField(fields, "status", ASSESSMENT_STATES);
  if (status === undefined) return undefined;
  const assessment: {
    -readonly [K in keyof DocumentSourceAssessment]: DocumentSourceAssessment[K];
  } = { status };
  const findingsCreated = numberField(fields, "findingsCreated");
  if (findingsCreated !== undefined) assessment.findingsCreated = findingsCreated;
  const error = textField(fields, "error");
  if (error !== undefined) assessment.error = error;
  return assessment;
}

