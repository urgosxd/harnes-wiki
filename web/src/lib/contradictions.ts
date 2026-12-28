/**
 * @file src/lib/contradictions.ts
 * @description The contradiction-action contract (R1-R5) as the UI sees it, plus tolerant readers.
 *
 * ## No transport lives here
 *
 * This module declares the wire vocabulary and reads payloads; it never fetches. Every request
 * goes through `ApiClient` in `api.ts`, so base URL, headers, credentials and error mapping stay
 * in one place — the same split `ingest.ts` follows for the ingest snapshot.
 *
 * ## The vocabularies are the contract's, verbatim
 *
 * `threat`, `class`, the R2 resolve statuses, the R4 block statuses and the R5 resolutions are
 * wire tokens and are neither translated nor widened here. The three arrays are exported so a
 * renderer enumerates them instead of restating them: two copies of an enum are two enums the
 * day one is edited.
 *
 * ## A finding the backend already retired is NOT actionable (S1/S2)
 *
 * `auto_retired` is a lifecycle status the backend assigns on its own, outside the R2 resolve enum.
 * {@link isNonActionableStatus} is the single predicate the UI gates on: a non-actionable finding
 * gets no resolve, refute or accept control, its own state badge, and no quarantine request even
 * when its threat is `HIGH`.
 *
 * ## The refuted contract is PROVISIONAL (S1)
 *
 * `refuted` (S2) and the fields it brings — `documentId`, `affectedRelationshipIds`,
 * `refutedRelationshipIds` (S3) — come from a backend branch whose names MAY still change. That is
 * why every one of them is read HERE and nowhere else: this module is the single adjustment point,
 * and a rename upstream is one edit to the readers below instead of a search across the screens.
 * The literal is APPENDED at the end of {@link CONTRADICTION_RESOLVE_STATUSES} so the six statuses
 * the contract already published keep their values and their order.
 *
 * ## Missing is absent, never invented
 *
 * Every field of every wire shape is OPTIONAL here, and the readers write a key only when the
 * payload actually published it with a readable value. That is not looseness: a finding written
 * before a field existed, or a block whose `resolvedAt` has not arrived, must render with the
 * fields it HAS. Filling in `threat: "LOW"` for a payload that named none would be a verdict
 * nobody computed, and filling in `0` for a count nobody sent is the same lie in numeric form.
 *
 * A value whose wire type contradicts the contract — a threat this build does not name, a
 * confidence that is not a number — is left ABSENT rather than coerced, and an entry that is not
 * an object is skipped. Nothing in here throws on a payload shape it did not expect: a listing
 * screen that crashes over one malformed row shows nothing at all.
 *
 * ## What is NOT on a finding
 *
 * A finding here carries NO `token` and NO `relationshipId`: the R1 contract has neither, and a
 * reader that invented one would offer the UI a route the backend does not have. The block's
 * `token` (R4/R5) is a different fact on a different record.
 */

/** The threat vocabulary the lint's contradiction findings use. Closed: a value outside it is not guessed. */
export type ContradictionThreat = "HIGH" | "MEDIUM" | "LOW";

/**
 * What a contradiction is between: one entity, a relationship, or — for a prose contradiction — the
 * wiki prose of a page (provider `db2e29ca`).
 */
export type ContradictionClass = "entity" | "relationship" | "prose";

/**
 * The R2 resolve statuses, in the contract's order.
 *
 * Exported so the MEDIUM surface enumerates THIS list: the enum is the backend's, and a second
 * hand-written copy at a call site is how a value the backend rejects gets a button.
 *
 * `refuted` is the seventh literal, published by the provider's resolve contract (and now
 * forwarded by the BFF too), appended LAST so the six statuses the R2 contract already published
 * keep their values and their order.
 */
export const CONTRADICTION_RESOLVE_STATUSES = [
  "keep_both",
  "mark_disputed",
  "supersede",
  "reject_claim",
  "request_more_evidence",
  "human_review",
  "refuted",
] as const;

/** One R2 resolve status: a member of {@link CONTRADICTION_RESOLVE_STATUSES}. */
export type ContradictionResolveStatus = (typeof CONTRADICTION_RESOLVE_STATUSES)[number];

/**
 * The lifecycle statuses the backend assigns on its own, without asking a human.
 *
 * `auto_retired` is the backend's own verdict (llm-wiki-compiler `e4ae36f7`): the finding was
 * retired automatically and is NOT actionable. It is deliberately NOT a member of
 * {@link CONTRADICTION_RESOLVE_STATUSES}: that array is the POST resolve body enum, and a status
 * the backend already decided must never become a button.
 */
export const CONTRADICTION_NON_ACTIONABLE_STATUSES = ["auto_retired"] as const;

/**
 * Whether a finding's wire `status` makes it non-actionable: no resolve, no refute, no accept,
 * and no quarantine surface for it.
 *
 * Only the literals in {@link CONTRADICTION_NON_ACTIONABLE_STATUSES} answer `true`. Every other
 * value — `open`, the resolved statuses, or an absent status — is actionable exactly as it was
 * before this literal existed, so normal findings behave unchanged.
 */
export function isNonActionableStatus(status: string | undefined): boolean {
  return (
    status !== undefined &&
    (CONTRADICTION_NON_ACTIONABLE_STATUSES as readonly string[]).includes(status)
  );
}

/** The R4 block statuses, in the contract's order. `open` is what the listing defaults to. */
export const CONTRADICTION_BLOCK_STATUSES = ["open", "justified", "rejected"] as const;

/** One R4 block status: a member of {@link CONTRADICTION_BLOCK_STATUSES}. */
export type ContradictionBlockStatus = (typeof CONTRADICTION_BLOCK_STATUSES)[number];

/**
 * The R5 resolutions, in the contract's order.
 *
 * The two are not symmetric: `justified` LIFTS the quarantine, `rejected` KEEPS it. That effect
 * is the backend's; this module only carries the two tokens faithfully.
 */
export const CONTRADICTION_BLOCK_RESOLUTIONS = ["justified", "rejected"] as const;

/** One R5 resolution: a member of {@link CONTRADICTION_BLOCK_RESOLUTIONS}. */
export type ContradictionBlockResolution = (typeof CONTRADICTION_BLOCK_RESOLUTIONS)[number];

/**
 * One contradiction finding, as `GET /stacks/:stackId/contradictions` (R1) reports it.
 *
 * The keys are the contract's list and no others: the 21 keys `stackId`, `findingId`, `rule`,
 * `threat`, `tier`, `class`, `subject`, `message`, `confidence`, `classification`,
 * `severityBand`, `explanation`, `evidenceFingerprint`, `status`, `resolvedAt`, `runs`,
 * `firstSeenAt`, `lastSeenAt`, plus the three PROVISIONAL refuted-contract keys `documentId`,
 * `affectedRelationshipIds` and `refutedRelationshipIds` (S1/S3). The optional `prose` provenance
 * object (provider `db2e29ca`) is appended LAST — after `refutedRelationshipIds` — and only when
 * the stored value is not null. There is NO `token` and NO `relationshipId` on a finding.
 *
 * All optional because this is the READER's output, not a promise about the producer: read a
 * payload through {@link readContradictionFindings}, and gate any action on the presence of the
 * field that action needs (`findingId` for R2/R3) instead of assuming it arrived.
 */
export interface ContradictionFinding {
  readonly stackId?: string;
  readonly findingId?: string;
  readonly rule?: string;
  readonly threat?: ContradictionThreat;
  readonly tier?: string;
  /** `class` is a reserved word in JS, and it is the contract's own key name. */
  readonly class?: ContradictionClass;
  readonly subject?: string;
  /** The producer's sentence quoting both assertions. Carried verbatim, never parsed here. */
  readonly message?: string;
  readonly confidence?: number;
  readonly classification?: string;
  readonly severityBand?: string;
  readonly explanation?: string;
  readonly evidenceFingerprint?: string;
  /** The finding's own lifecycle token, kept verbatim: this build does not interpret it. */
  readonly status?: string;
  /** Present with `null` while unresolved; ABSENT when the payload did not publish the key. */
  readonly resolvedAt?: string | null;
  readonly runs?: number;
  readonly firstSeenAt?: string;
  readonly lastSeenAt?: string;
  /**
   * The document the finding's claim is in (PROVISIONAL, S1/S3). ABSENT when the payload did not
   * publish it: a document id nobody sent is not an empty string.
   */
  readonly documentId?: string;
  /**
   * EVERY relationship the finding affects (PROVISIONAL, S1/S3), read-only. ABSENT when the
   * payload did not publish an array; an array keeps only its string entries, and an empty one
   * stays an empty list rather than becoming absent.
   */
  readonly affectedRelationshipIds?: readonly string[];
  /** The relationships already retired for this finding (PROVISIONAL, S1/S3), read-only. */
  readonly refutedRelationshipIds?: readonly string[];
  /**
   * The prose provenance of a prose contradiction (provider `db2e29ca`), ABSENT when the payload
   * did not publish an object. Its six keys are all optional; `documentId` preserves `null` only
   * when the wire sent `null`, and `line` is a finite number (1-based). Appended LAST on the wire.
   */
  readonly prose?: {
    readonly documentId?: string | null;
    readonly page?: string;
    readonly line?: number;
    readonly claim?: string;
    readonly citation?: string;
    readonly fragment?: string;
  };
}

/**
 * One contradiction block awaiting a human answer, as `GET /stacks/:stackId/contradiction-blocks`
 * (R4) reports it.
 *
 * The keys are the contract's list and no others: `stackId`, `token`, `findingId`, `status`,
 * `note`, `createdAt`, `resolvedAt`. `token` is the identity R5 resolves by; a block without one
 * cannot be answered, which is why the UI gates the form on the field's presence.
 */
export interface ContradictionBlock {
  readonly stackId?: string;
  readonly token?: string;
  readonly findingId?: string;
  readonly status?: ContradictionBlockStatus;
  /** The contract sends `null`; a note the payload does carry is kept verbatim. */
  readonly note?: string | null;
  readonly createdAt?: string;
  readonly resolvedAt?: string | null;
}

/** How an R2 resolve ended, as the wire names it. */
export type ContradictionResolveOutcome = "resolved" | "refused";

/**
 * The body of one R2 resolve call, as this client accepts it.
 *
 * `status` alone is the whole body for the six statuses the contract published. `reason`, `actor`
 * and `refutedBy` belong to the PROVISIONAL `refuted` status (S1/S2): the first two are required
 * and non-blank on the backend, and `refutedBy` is the subset of the finding's affected
 * relationships to retire — optional when the finding has ONE affected edge, required when it has
 * two or more. Every optional field is left OFF the wire when the caller did not name it, so a
 * `refutedBy` nobody chose is never sent. The non-blank check is the form's job, not the
 * transport's.
 */
export interface ContradictionResolveInput {
  readonly status: ContradictionResolveStatus;
  readonly reason?: string;
  readonly actor?: string;
  readonly refutedBy?: readonly string[];
}

/**
 * What `POST /stacks/:stackId/contradictions/:findingId/resolve` (R2) answers on 200.
 *
 * `outcome: "refused"` is a 200 with a refusal inside it, not an error: the backend answered, and
 * the `message`/`reason` it carries is what the screen shows. That is why every field is optional
 * here — a 200 whose body this build cannot read still has to be renderable as "the server said
 * something we did not read" rather than as a success.
 */
export interface ContradictionResolveResult {
  readonly outcome?: ContradictionResolveOutcome;
  readonly findingId?: string;
  readonly status?: string | null;
  readonly reason?: string;
  readonly resolvedAt?: string | null;
  readonly message?: string;
  /**
   * The relationships retired by a `refuted` resolve (PROVISIONAL, S1/S2), read-only. ABSENT when
   * the answer did not publish an array: an absent key means "the backend did not say", which is
   * a different fact from "it retired none".
   */
  readonly refutedRelationshipIds?: readonly string[];
}

/** How an R3 accept ended, as the wire names it. */
export type FindingAcceptOutcome = "accepted" | "refused";

/**
 * What `POST /stacks/:stackId/findings/:findingId/accept` (R3) answers on 200.
 *
 * A nonexistent Stack also answers 200 `refused` here — the route reports its refusal in the body
 * rather than as a 404 — so the outcome, never the HTTP status, is what tells a caller it worked.
 */
export interface FindingAcceptResult {
  readonly outcome?: FindingAcceptOutcome;
  readonly findingId?: string;
  readonly rule?: string;
  readonly reason?: string;
  readonly findingCount?: number;
  readonly acceptedCount?: number;
  readonly message?: string;
}

/**
 * What `POST /stacks/:stackId/contradiction-blocks/:token/resolve` (R5) answers on 200.
 *
 * `outcome` is kept as a plain string because the contract does not name its values — narrowing
 * it here would be this build inventing a vocabulary the backend never published. `note` is `null`
 * on the contract's answer and is kept as it arrives, never replaced with an empty string.
 */
export interface ContradictionBlockResolveResult {
  readonly outcome?: string;
  readonly token?: string;
  readonly findingId?: string;
  readonly status?: ContradictionBlockStatus;
  readonly reason?: string;
  readonly note?: string | null;
  readonly resolvedAt?: string | null;
  readonly message?: string;
}

// ---------------------------------------------------------------------------
// Readers
//
// Every reader takes `unknown`, reads positively, and writes a key only when the payload
// published a readable value. None throws.
// ---------------------------------------------------------------------------

const THREATS: readonly ContradictionThreat[] = ["HIGH", "MEDIUM", "LOW"];
const CLASSES: readonly ContradictionClass[] = ["entity", "relationship", "prose"];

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

/** A finite number field. A numeric string is not a number anyone measured. */
function numberField(fields: Record<string, unknown>, key: string): number | undefined {
  const value = fields[key];
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

/**
 * A field the contract allows to be `null` (a timestamp that has not been stamped).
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
function enumField<T extends string>(fields: Record<string, unknown>, key: string, allowed: readonly T[]): T | undefined {
  const value = fields[key];
  return typeof value === "string" && (allowed as readonly string[]).includes(value) ? (value as T) : undefined;
}

/**
 * A string-list field (the PROVISIONAL refuted-contract ids: `affectedRelationshipIds`,
 * `refutedRelationshipIds`).
 *
 * The key is written ONLY when the payload published an ARRAY: an absent key, or a value of
 * another wire type (a bare string, a number, an object), answers `undefined` so the caller
 * leaves the key off instead of inventing a list. Entries that are not strings are dropped
 * without coercion, and an array that keeps no entry stays an EMPTY LIST — the payload did
 * publish a list, and `[]` is what it said.
 */
function stringListField(
  fields: Record<string, unknown>,
  key: string,
): readonly string[] | undefined {
  const value = fields[key];
  if (!Array.isArray(value)) return undefined;
  return value.filter((entry): entry is string => typeof entry === "string");
}

/**
 * The prose provenance object of a finding (provider `db2e29ca`), or `undefined` when the payload
 * did not publish an object at all.
 *
 * Reads ONLY the six declared keys (never a spread of the published object): `documentId` is
 * nullable (a `null` is preserved only when the wire sent `null`), `page`, `claim`, `citation`
 * and `fragment` are strings, and `line` is a finite number. Any other key inside `prose` is
 * dropped, and a published empty object stays `{}`.
 */
function readProse(value: unknown): ContradictionFinding["prose"] | undefined {
  const fields = asFields(value);
  if (fields === undefined) return undefined;

  const prose: {
    -readonly [K in keyof NonNullable<ContradictionFinding["prose"]>]: NonNullable<
      ContradictionFinding["prose"]
    >[K];
  } = {};

  const documentId = nullableTextField(fields, "documentId");
  if (documentId !== undefined) prose.documentId = documentId;
  const page = textField(fields, "page");
  if (page !== undefined) prose.page = page;
  const line = numberField(fields, "line");
  if (line !== undefined) prose.line = line;
  const claim = textField(fields, "claim");
  if (claim !== undefined) prose.claim = claim;
  const citation = textField(fields, "citation");
  if (citation !== undefined) prose.citation = citation;
  const fragment = textField(fields, "fragment");
  if (fragment !== undefined) prose.fragment = fragment;

  return prose;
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
 * One finding, or `undefined` for an entry that is not an object at all.
 *
 * A field the payload sent with an unreadable value (a threat outside the vocabulary, a
 * confidence that is not a number) is simply left off the result. Partial is legal: a legacy
 * finding carrying only `findingId` and `message` reads as exactly those two keys.
 */
function readContradictionFinding(value: unknown): ContradictionFinding | undefined {
  const fields = asFields(value);
  if (fields === undefined) return undefined;

  const finding: { -readonly [K in keyof ContradictionFinding]: ContradictionFinding[K] } = {};

  const stackId = textField(fields, "stackId");
  if (stackId !== undefined) finding.stackId = stackId;
  const findingId = textField(fields, "findingId");
  if (findingId !== undefined) finding.findingId = findingId;
  const rule = textField(fields, "rule");
  if (rule !== undefined) finding.rule = rule;
  const threat = enumField(fields, "threat", THREATS);
  if (threat !== undefined) finding.threat = threat;
  const tier = textField(fields, "tier");
  if (tier !== undefined) finding.tier = tier;
  const klass = enumField(fields, "class", CLASSES);
  if (klass !== undefined) finding.class = klass;
  const subject = textField(fields, "subject");
  if (subject !== undefined) finding.subject = subject;
  const message = textField(fields, "message");
  if (message !== undefined) finding.message = message;
  const confidence = numberField(fields, "confidence");
  if (confidence !== undefined) finding.confidence = confidence;
  const classification = textField(fields, "classification");
  if (classification !== undefined) finding.classification = classification;
  const severityBand = textField(fields, "severityBand");
  if (severityBand !== undefined) finding.severityBand = severityBand;
  const explanation = textField(fields, "explanation");
  if (explanation !== undefined) finding.explanation = explanation;
  const evidenceFingerprint = textField(fields, "evidenceFingerprint");
  if (evidenceFingerprint !== undefined) finding.evidenceFingerprint = evidenceFingerprint;
  const status = textField(fields, "status");
  if (status !== undefined) finding.status = status;
  const resolvedAt = nullableTextField(fields, "resolvedAt");
  if (resolvedAt !== undefined) finding.resolvedAt = resolvedAt;
  const runs = numberField(fields, "runs");
  if (runs !== undefined) finding.runs = runs;
  const firstSeenAt = textField(fields, "firstSeenAt");
  if (firstSeenAt !== undefined) finding.firstSeenAt = firstSeenAt;
  const lastSeenAt = textField(fields, "lastSeenAt");
  if (lastSeenAt !== undefined) finding.lastSeenAt = lastSeenAt;
  const documentId = textField(fields, "documentId");
  if (documentId !== undefined) finding.documentId = documentId;
  const affectedRelationshipIds = stringListField(fields, "affectedRelationshipIds");
  if (affectedRelationshipIds !== undefined)
    finding.affectedRelationshipIds = affectedRelationshipIds;
  const refutedRelationshipIds = stringListField(fields, "refutedRelationshipIds");
  if (refutedRelationshipIds !== undefined)
    finding.refutedRelationshipIds = refutedRelationshipIds;
  // LAST, so the reader's key order is the contract's 21 keys and then `prose`.
  const prose = readProse(fields.prose);
  if (prose !== undefined) finding.prose = prose;

  return finding;
}

/**
 * Read the R1 listing from a payload the compiler has NOT checked.
 *
 * A payload that is not an array answers `[]`: the listing is the whole screen, and throwing
 * here would blank a view over a shape the server is allowed to send before this build knew it.
 * Entries that are not objects are skipped; every readable entry keeps exactly the fields the
 * wire published, with no key fabricated or defaulted.
 */
export function readContradictionFindings(value: unknown): ContradictionFinding[] {
  return readEntries(value, readContradictionFinding);
}

/** One block, or `undefined` for an entry that is not an object at all. */
function readContradictionBlock(value: unknown): ContradictionBlock | undefined {
  const fields = asFields(value);
  if (fields === undefined) return undefined;

  const block: { -readonly [K in keyof ContradictionBlock]: ContradictionBlock[K] } = {};

  const stackId = textField(fields, "stackId");
  if (stackId !== undefined) block.stackId = stackId;
  const token = textField(fields, "token");
  if (token !== undefined) block.token = token;
  const findingId = textField(fields, "findingId");
  if (findingId !== undefined) block.findingId = findingId;
  // Only the three declared statuses are readable: a fourth token is a state this build cannot
  // name, and picking one for it would decide a quarantine nobody decided.
  const status = enumField(fields, "status", CONTRADICTION_BLOCK_STATUSES);
  if (status !== undefined) block.status = status;
  const note = nullableTextField(fields, "note");
  if (note !== undefined) block.note = note;
  const createdAt = textField(fields, "createdAt");
  if (createdAt !== undefined) block.createdAt = createdAt;
  const resolvedAt = nullableTextField(fields, "resolvedAt");
  if (resolvedAt !== undefined) block.resolvedAt = resolvedAt;

  return block;
}

/**
 * Read the R4 block listing from an untyped payload.
 *
 * Same contract as {@link readContradictionFindings}: not an array answers `[]`, non-object
 * entries are skipped, and a field whose value contradicts the contract is left absent rather
 * than coerced into a status the backend never sent.
 */
export function readContradictionBlocks(value: unknown): ContradictionBlock[] {
  return readEntries(value, readContradictionBlock);
}

/**
 * Read the R2 answer from an untyped 200 body.
 *
 * Garbage answers `{}` — an object with no keys — never a throw and never a fabricated
 * `outcome`. A 200 whose body this build cannot read is a fact the caller has to see, and a
 * thrown parse error would turn the server's answer into a transport failure instead.
 */
export function readContradictionResolveResult(value: unknown): ContradictionResolveResult {
  const fields = asFields(value);
  const result: {
    -readonly [K in keyof ContradictionResolveResult]: ContradictionResolveResult[K];
  } = {};
  if (fields === undefined) return result;

  const outcome = enumField(fields, "outcome", ["resolved", "refused"] as const);
  if (outcome !== undefined) result.outcome = outcome;
  const findingId = textField(fields, "findingId");
  if (findingId !== undefined) result.findingId = findingId;
  const status = nullableTextField(fields, "status");
  if (status !== undefined) result.status = status;
  const reason = textField(fields, "reason");
  if (reason !== undefined) result.reason = reason;
  const resolvedAt = nullableTextField(fields, "resolvedAt");
  if (resolvedAt !== undefined) result.resolvedAt = resolvedAt;
  const message = textField(fields, "message");
  if (message !== undefined) result.message = message;
  const refutedRelationshipIds = stringListField(fields, "refutedRelationshipIds");
  if (refutedRelationshipIds !== undefined) result.refutedRelationshipIds = refutedRelationshipIds;

  return result;
}

/**
 * Read the R3 answer from an untyped 200 body.
 *
 * The counts stay absent when the payload did not publish a number: a `0` nobody measured would
 * read on screen as "nothing was accepted".
 */
export function readFindingAcceptResult(value: unknown): FindingAcceptResult {
  const fields = asFields(value);
  const result: { -readonly [K in keyof FindingAcceptResult]: FindingAcceptResult[K] } = {};
  if (fields === undefined) return result;

  const outcome = enumField(fields, "outcome", ["accepted", "refused"] as const);
  if (outcome !== undefined) result.outcome = outcome;
  const findingId = textField(fields, "findingId");
  if (findingId !== undefined) result.findingId = findingId;
  const rule = textField(fields, "rule");
  if (rule !== undefined) result.rule = rule;
  const reason = textField(fields, "reason");
  if (reason !== undefined) result.reason = reason;
  const findingCount = numberField(fields, "findingCount");
  if (findingCount !== undefined) result.findingCount = findingCount;
  const acceptedCount = numberField(fields, "acceptedCount");
  if (acceptedCount !== undefined) result.acceptedCount = acceptedCount;
  const message = textField(fields, "message");
  if (message !== undefined) result.message = message;

  return result;
}

/**
 * Read the R5 answer from an untyped 200 body.
 *
 * `note` is kept exactly as the wire sent it — the contract answers `null` — and an ABSENT note
 * stays absent instead of being written as `null`, because the two are different readings of the
 * same screen.
 */
export function readContradictionBlockResolveResult(value: unknown): ContradictionBlockResolveResult {
  const fields = asFields(value);
  const result: {
    -readonly [K in keyof ContradictionBlockResolveResult]: ContradictionBlockResolveResult[K];
  } = {};
  if (fields === undefined) return result;

  const outcome = textField(fields, "outcome");
  if (outcome !== undefined) result.outcome = outcome;
  const token = textField(fields, "token");
  if (token !== undefined) result.token = token;
  const findingId = textField(fields, "findingId");
  if (findingId !== undefined) result.findingId = findingId;
  const status = enumField(fields, "status", CONTRADICTION_BLOCK_STATUSES);
  if (status !== undefined) result.status = status;
  const reason = textField(fields, "reason");
  if (reason !== undefined) result.reason = reason;
  const note = nullableTextField(fields, "note");
  if (note !== undefined) result.note = note;
  const resolvedAt = nullableTextField(fields, "resolvedAt");
  if (resolvedAt !== undefined) result.resolvedAt = resolvedAt;
  const message = textField(fields, "message");
  if (message !== undefined) result.message = message;

  return result;
}
