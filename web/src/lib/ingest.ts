/**
 * @file src/lib/ingest.ts
 * @description The ingest-job contract as the UI sees it, plus the polling loop.
 *
 * ## Two dimensions, never one status
 *
 * `ingest` and `compile` are independent state machines that fail separately. A
 * job whose ingest succeeded and whose compile is `busy` is a normal, common
 * state — the source IS on disk and only the compile needs a retry. Collapsing
 * that into one "failed" would send a user to re-upload a file that already
 * landed, so nothing in this module produces a single status.
 *
 * `ingest.unchanged` is likewise NOT `succeeded`: identical content was re-sent,
 * nothing was written and nothing was journalled. Both are terminal, but they
 * answer different questions, so both are kept.
 *
 * ## Progress is never invented
 *
 * There is no percentage anywhere in this file's inputs, and none is computed on
 * the way out. `progress` is either `null` — the pipeline does not know its
 * denominator, so the UI shows an indeterminate indicator and the stage name — or
 * an exact `{completed, total}` pair. Only `page_generation` and `finalize` carry
 * a real total today.
 *
 * ## No stream exists, so this polls
 *
 * There is no SSE and no WebSocket. Polling starts at 250 ms and backs off to at
 * most 2 s, and it stops only when BOTH dimensions are terminal-or-absent.
 *
 * ## A blip is not an ending
 *
 * A read that throws, or that answers a status this contract does not name, is retried on
 * the same backoff instead of ending the follow: one dropped connection must not freeze a
 * panel on a job the server is still running, which is exactly what it used to do. The
 * retry is bounded by EVIDENCE rather than hope — the same `STALL_AFTER_MS` window that
 * decides a job stopped moving also decides that nothing has answered for too long, so
 * this module keeps one notion of dead, not two.
 *
 * `404` and `503` are not blips. They are answers, they keep their meanings, and folding
 * them into the retry would turn "this job expired" or "this host does not track jobs"
 * into a spinner.
 * *
 * ## The payload's `dimensions` array is a report, not a lifecycle
 *
 * The producer also publishes per-dimension results (`wiki`, `kg`, …). Those are RENDERED
 * — `dimensionRows` narrows them to rows the panel can show — and they deliberately do not
 * feed `isJobSettled`, which keeps reading the `ingest`/`compile` pair.
 *
 * ## Lint lives inside that snapshot, and a missing lint is not an empty one
 *
 * Lint travels in the ingest-job snapshot and is always POST-HOC: a verdict about a run that
 * already closed, never a per-stage progress report. There is no stream, so it arrives by
 * polling like everything else here, and there is no lint percentage to invent for the same
 * reason there is none anywhere else in this file.
 *
 * `lint` is optional on the job, and absent is NOT clean: "linted and found nothing" and
 * "never linted" complete the same empty panel, and drawing the second as the first is a claim
 * about work that never happened. A zero `findingCount` cannot tell them apart either, so the
 * PRESENCE of the key is the only discriminant — `jobLintPresence` is the ONE entry point that
 * answers it, and it does not trust its input: `readJobLint`, the untyped guard, runs first and
 * answers `absent`, `reported` or `unreadable`, so a payload nothing has checked can never be
 * read as `clean`. An absent lint has TWO meanings: PENDING while the ingest is still moving,
 * "did not run" once it has settled. `blocked` is never used as a proxy for "it ran", and
 * `unreadable` is not an outcome about the run — it is this build failing to read the answer.
 *
 * ## Lint is one value, not a history
 *
 * `lint` is a single key, written when the run settles and replaced afterwards. Nothing here
 * keeps a list of past lints and no surface may render "previous lints": a retry shows the
 * latest verdict and only that.
 *
 * The report's per-finding shape is the blocked detail phase's business and is deliberately not
 * declared here: typing it from a screenshot would typecheck exactly as well as the real thing.
 *
 * ## Per dimension is a CONTRIBUTION, never a second verdict
 *
 * `lint.byDimension` carries what each output contributed to the job's verdict: its own count, its
 * own buckets, and the reason it did not run when it did not. It carries no verdict, because the
 * verdict is the JOB's, and inventing one per dimension would be a second verdict nobody computed.
 *
 * Four facts live under that key and none may be drawn as another: the key ABSENT (this build does
 * not carry the field, so there is nothing to draw), `{}` (nothing was measured), a reason (it did
 * not run, and each reason sends an operator somewhere different) and counts (it ran). One further
 * state is unexpected rather than expected - a dimension with no entry at all while the payload
 * reports others - and it is declared rather than painted as one of the four.
 *
 * ## The arithmetic is the CLIENT's rule, not the producer's
 *
 * The dimensions plus the findings nobody attributed must add up to the job total, and every
 * threat bucket has to close too. That rule lives in `lintReconciliation`, the ONE function that
 * does it, so no panel adds these numbers inline and a payload that contradicts itself is declared
 * with both of its numbers instead of drawn as data.
 */

import { ingestText } from "./ingest-texts.ts";

/** Terminal `ingest.status` values: nothing will change these again. */
const SETTLED_INGEST = new Set(["succeeded", "unchanged", "failed"]);

/** Terminal `compile.status` values. `busy` is terminal: the source is on disk. */
const SETTLED_COMPILE = new Set(["succeeded", "busy", "failed", "skipped"]);

/** Stages an ingest passes through, in execution order. */
export const INGEST_STAGES = [
  "detecting",
  "fetching",
  "extracting",
  "preparing",
  "committing",
  "projecting",
  "journaling",
] as const;

/** Stages a compile passes through, in the pipeline's own measured order. */
export const COMPILE_STAGES = [
  "detect_changes",
  "extraction",
  "page_generation",
  "finalize",
  "embeddings",
] as const;

export type IngestStatus = "queued" | "running" | "succeeded" | "unchanged" | "failed";
export type IngestStage = (typeof INGEST_STAGES)[number];
export type CompileStatus = "skipped" | "busy" | "queued" | "running" | "succeeded" | "failed";
export type CompileStage = (typeof COMPILE_STAGES)[number];

/**
 * One attempt at the transaction.
 *
 * No `endedAt` means the attempt is in flight. An `error` means that attempt
 * rolled back — the pipeline's existing retry loop made visible, not a new
 * retry policy.
 */
export interface AttemptRecord {
  attempt: number;
  /** When THIS attempt started. Attempts carry it; the dimension-level `startedAt` does not. */
  startedAt: string;
  endedAt?: string;
  error?: string;
}

/**
 * The ingest half of a job: one state machine, reported as it is.
 *
 * `unchanged` lives here and stays distinct from `succeeded`: identical content was re-sent,
 * nothing was written and nothing was journalled. Both are terminal, and they answer different
 * questions, so both are kept.
 */
export interface IngestDimensionState {
  readonly status: IngestStatus;
  /**
   * The stage it is in RIGHT NOW.
   *
   * There is no history. The snapshot carries the current stage and nothing before it, so no
   * renderer can draw a trail of completed stages from this field, and none may pretend to.
   */
  readonly stage?: IngestStage;
  /**
   * Declared by the contract and NEVER written — not by the producer, not by this module.
   *
   * Nothing may read its absence as "did not start" and no surface may render it: a start
   * time nobody wrote would be an invented one. There is also no `completedAt`: the contract's
   * closing field is `endedAt`, and a second ending under another name would be a second
   * spelling of the same fact.
   */
  readonly startedAt?: string;
  /** When it closed. Absent while it is still moving. */
  readonly endedAt?: string;
  /**
   * Every attempt at the transaction, in order.
   *
   * An attempt with no `endedAt` is in flight; one with `error` rolled back.
   */
  readonly attempts: readonly AttemptRecord[];
  readonly message?: string;
  readonly error?: string;
}

/** A real `completed` of `total` pair, or `null` when the denominator is unknown. */
export interface JobProgress {
  completed: number;
  total: number;
}

/** Counts that do NOT fit in `progress`, when the producer publishes them. */
export interface CompileDetail {
  chunks?: number;
  requests?: number;
}

/**
 * The compile half of a job: the second state machine, which fails on its own.
 *
 * A job whose ingest succeeded and whose compile is `busy` is normal and common — the source IS
 * on disk and only the compile needs a retry.
 */
export interface CompileDimensionState {
  readonly status: CompileStatus;
  /**
   * The stage it is in RIGHT NOW.
   *
   * Current stage only: no history, so nothing here says which stages already finished.
   */
  readonly stage?: CompileStage;
  /**
   * Declared by the contract and NEVER written — see `IngestDimensionState.startedAt`.
   *
   * Its absence is not evidence that the compile never started, and there is no `completedAt`:
   * the closing field is `endedAt`.
   */
  readonly startedAt?: string;
  /** When it closed. Absent while it is still moving. */
  readonly endedAt?: string;
  /**
   * The payload's own pair, or `null` when the pipeline does not know its denominator.
   *
   * `null` means an indeterminate indicator beside the stage name, never a percentage computed
   * here: the pipeline knows its total only on `page_generation` and `finalize`.
   */
  readonly progress: JobProgress | null;
  /**
   * Counts that do NOT fit in `progress`, when the producer publishes them.
   *
   * The embeddings stage embeds PAGES and, separately, CHUNKS of those pages - one
   * page yields several chunks, so 93 pages produced 442 chunks. A single
   * `{completed, total}` pair cannot carry both, and merging them into one number
   * would be fabricated progress. So the ratio stays pages and anything else arrives
   * here, where it informs without corrupting what the bar means.
   *
   * Optional because the producer does not emit it yet; absent means simply absent,
   * never zero, so a renderer must not infer "no chunks" from a missing field.
   */
  readonly detail?: CompileDetail;
  readonly message?: string;
  readonly error?: string;
  /**
   * Whether the service says this compile can be retried as it stands.
   *
   * Absent means the service said nothing, and that is not a `false`. It also does not replace
   * `compileRetryable` below, which answers a different question — whether the SOURCE is on
   * disk, so a retry would not send a user back to re-upload a file that already landed.
   */
  readonly retryable?: boolean;
}

/**
 * One dimension's result in the payload's `dimensions` array.
 *
 * Closed on `status`, so a renderer that handles a success is made to answer for the failure
 * and the skip instead of defaulting both to a blank row, and each variant carries exactly the
 * payload that variant can have: a summary, an error, or a reason. None of the three is
 * optional, because a `succeeded` with no summary is not a shape the producer sends, and an
 * optional one would let a panel draw a success it cannot describe.
 *
 * `name` identifies WHICH dimension; `status` identifies which variant. They answer different
 * questions and neither substitutes for the other.
 */
export type DimensionOutcome =
  | { readonly name: DimensionName; readonly status: "succeeded"; readonly summary: string }
  | { readonly name: DimensionName; readonly status: "failed"; readonly error: string }
  | { readonly name: DimensionName; readonly status: "skipped"; readonly reason: DimensionSkipReason };

export interface IngestJob {
  readonly id: string;
  readonly source: string;
  readonly createdAt: string;
  readonly updatedAt: string;
  /** The ingest half. */
  readonly ingest: IngestDimensionState;
  readonly compile: CompileDimensionState;
  /**
   * The ontology contract the service reports this job RUNS under.
   *
   * Absent on a legacy row written before the field existed: such a row runs and retries
   * as `persist`, and this module does not invent the value the snapshot did not send.
   * The service's answer, never the caller's request.
   */
  readonly ontologyContract?: OntologyContract;
  /**
   * The lint half, when the run was linted at all.
   *
   * Optional, and absent is NOT clean: read it through `jobLintPresence`, which is the one place
   * that answers the difference, and never by testing `findingCount` or `blocked`.
   */
  readonly lint?: JobLintState;
  /**
   * Per-dimension results, as the producer publishes them.
   *
   * Typed here, and the tolerance stays where reading happens: `dimensionRows` below takes
   * `unknown` on its own signature and narrows entry by entry. Typing this field is what makes
   * a dropped result a compile error at the panel; keeping the reader's parameter loose is what
   * keeps a payload that lies about its shape from throwing inside render, and it is also what
   * lets the tolerance be tested with values this wire type forbids.
   */
  readonly dimensions?: readonly DimensionOutcome[];
  /**
   * Why the job is in the state it is in, and whether the reason was seen or inferred.
   *
   * `kind` is the honest half: `observed` is what the service reported, `derived` is something
   * inferred. Declared from the contract and not read here yet — nothing in this module consumes
   * it, and a surface must not present a `derived` reason as the service's own words.
   */
  readonly statusReason?: { reason: string; kind: "observed" | "derived" };
  /**
   * When the service first noticed the job was not moving.
   *
   * Declared and NOT read here, in particular not by the stall check: `pollJob` decides
   * `stalled` from this client's own window on an unchanged snapshot, which answers a different
   * question (how long has THIS tab watched it) and must not be replaced by a server timestamp.
   */
  readonly stalledSince?: string;
  /**
   * When the job was abandoned, when the service says it was.
   *
   * Declared and not read: an abandoned job's last snapshot still renders, and this module has
   * no verdict that uses the field yet.
   */
  readonly abandonedAt?: string;
}

/**
 * The ontology contract a job runs under, as the service names it.
 *
 * Three literals only: `open`, `strict` and `persist`. Absent on the request is the
 * caller stating nothing, which the service's effective default settles as `persist`.
 */
export type OntologyContract = "open" | "strict" | "persist";

/** The `202` answer: the job identity plus both dimensions as they started. */
export interface IngestJobAccepted {
  jobId: string;
  status: IngestStatus;
  stage: IngestStage | "queued";
  ingest: IngestDimensionState;
  compile: CompileDimensionState;
  /** The EFFECTIVE contract the service accepted this job under, always reported. */
  ontologyContract: OntologyContract;
}

// ---------------------------------------------------------------------------
// Lint, as the ingest-job snapshot carries it
//
// Lint is POST-HOC. A snapshot carries a finished verdict about a run that already
// closed - never a per-stage progress report, and never a percentage to invent.
// The per-finding report is the blocked detail phase's business and is deliberately
// NOT declared here: typing it from a screenshot would typecheck exactly as well as
// the real thing, and nothing at a call site could tell the difference.
// ---------------------------------------------------------------------------

/** What the lint decided about the run. */
export type LintDecision = "proceed" | "review" | "dismiss";

/** The three buckets a finding count is reported under. */
export type Threat = "HIGH" | "MEDIUM" | "LOW";

/** The dimensions this contract names today. */
export type DimensionName = "wiki" | "kg";

/**
 * The threats, DESCENDING, and the ONE declaration of that order in this build.
 *
 * It is the producer's threat order and the order guarantee of every tier row on this surface: the
 * strip, each dimension's boxes and the findings list itself all walk THIS list and only filter it,
 * so no layout rule can reorder what a screen reader reads or a copy-paste carries. Declared beside
 * the `Threat` type it orders, because two copies of an order are two orders the day one is edited.
 */
export const THREAT_ORDER: readonly Threat[] = ["HIGH", "MEDIUM", "LOW"];

/**
 * What one `threat` slot says about a finding's tier, in THREE facts and no fourth.
 *
 *  - `tier`: a threat in `THREAT_ORDER`;
 *  - `unknown`: a non-blank string OUTSIDE `THREAT_ORDER`, kept verbatim as the producer's own token
 *    (never merged, never softened into `LOW`);
 *  - `none`: the wire said nothing - absent, `null` or blank.
 *
 * `readThreatTier` answers `undefined` for a value that is not even a tier slot (a number, an
 * array), which is malformedness and a different fact from a missing or unknown tier.
 */
export type ThreatTierReading =
  | { readonly kind: "tier"; readonly threat: Threat }
  | { readonly kind: "unknown"; readonly token: string }
  | { readonly kind: "none" };

/**
 * THE ONE tier validator shared by the ingest render (`dimension-findings.tsx`) and the compile-job
 * reader (`compile-job.ts`), so both place a finding in the same bucket for the same wire value.
 *
 * `THREAT_ORDER` stays the ONE order declaration: membership is checked against it, not a copy.
 */
export function readThreatTier(value: unknown): ThreatTierReading | undefined {
  if (value === undefined || value === null) return { kind: "none" };
  if (typeof value !== "string") return undefined;
  // Blank is the wire saying nothing, not a token: `sin tier (): 2` would claim a word nobody sent.
  if (value.trim() === "") return { kind: "none" };
  return THREAT_ORDER.includes(value as Threat)
    ? { kind: "tier", threat: value as Threat }
    : { kind: "unknown", token: value };
}

/**
 * The severity axis of ONE finding.
 *
 * A different axis from `Threat`, and it is here because the wire carries it: the corpus panel's
 * counts are keyed `errors` / `warnings` / `info` while the job's are HIGH / MEDIUM / LOW. NO
 * DIMENSION BOX DRAWS THIS FIELD - the box speaks `threat`, and a row that carried both axes would
 * ask a reader to compare two measurements nobody compared.
 */
export type FindingSeverity = "error" | "warning" | "info";

/**
 * One finding, exactly as the producer reports it.
 *
 * THERE IS NO `location` AND NO `entityType`: the producer names a `file` and, sometimes, a `line`,
 * and anything else a renderer printed would be a location nobody published. `rule` and `message`
 * are wire values - an identifier and the producer's own sentence - so they reach the screen
 * verbatim and are never translated.
 *
 * `severity` AND `threat` ARE OPTIONAL: the ingest render never reads `severity`, and rules that
 * produce untiered findings (provider judgement / derived view) publish no `threat` at all. A tier
 * in `THREAT_ORDER` is kept in `threat`; a non-blank token outside it is kept VERBATIM in
 * `unknownThreat` (see `readThreatTier`), never softened into `LOW`; and an untiered finding has
 * NEITHER key. Optional keys are omitted, never set to `undefined` (`exactOptionalPropertyTypes`).
 */
export interface JobLintFinding {
  readonly rule: string;
  /** Absent when the payload carried no readable `error|warning|info` token; never drawn. */
  readonly severity?: FindingSeverity;
  /** One of `THREAT_ORDER`; absent for an untiered finding or an out-of-vocabulary token. */
  readonly threat?: Threat;
  /** The producer's own tier token when it is outside `THREAT_ORDER`, preserved verbatim. */
  readonly unknownThreat?: string;
  readonly message: string;
  /** The file the finding is about, when the producer named one. Absent is absent. */
  readonly file?: string;
  /** The line inside `file`, when the producer named one. Only ever read beside a `file`. */
  readonly line?: number;
  /**
   * The questions the lint needs a human to settle about THIS finding, when it publishes any.
   *
   * OPTIONAL, AND ABSENT IS NOT EMPTY: whether the member is there at all is the difference between
   * "unknown" and "the producer looked and asks nothing", so a reader tells them apart with
   * `"questions" in finding` (or `Object.hasOwn`) and never with falsiness.
   *
   * There is no kind discriminator: an item is EXACTLY `{ findingId, text }`, and `text` is the
   * finding's own `message` sentence verbatim. The member is NOT emitted for every HIGH finding -
   * a HIGH that publishes no `questions` key is legitimate - so nothing may gate on its presence.
   */
  readonly questions?: ReadonlyArray<{ findingId: string; text: string }>;
  /**
   * The run token (`res_…`) of the run that published the finding.
   *
   * Its OWN member on the finding, never a member of a question item. Read and kept, never sent
   * anywhere: no route answers a question today.
   */
  readonly token?: string;
}

/**
 * One dimension's page of findings, as `lint.findingsByDimension[name]` reports it.
 *
 * ALL THREE FIELDS ARE REQUIRED on the wire, and they are the declaration this client refuses to
 * reconstruct: the producer caps a page at 200 entries and says how many it left out, so
 * `findings.length + omittedCount` IS the dimension's `findingCount`. This build never caps and
 * never counts on the producer's behalf - it declares what was declared, and refuses to draw a list
 * whose length contradicts the count above it.
 *
 * Producer reference: `llm-wiki-compiler`, `main` at `426dffd5` (that tree is NOT in this
 * repository, so nothing here can verify it - the same declared coupling every other producer
 * citation on this surface carries).
 */
export interface DimensionFindingsPage {
  /** The entries the producer shipped, in ITS order: threat, then rule, then file. Never re-sorted. */
  readonly findings: readonly JobLintFinding[];
  /** Whether the producer cut the page. Either flag alone is a declaration of an incomplete list. */
  readonly truncated: boolean;
  /** How many entries the producer left out of this page. */
  readonly omittedCount: number;
}

/**
 * Why a dimension did not run.
 *
 * Four different facts, and each sends a reader somewhere else: `not-in-route` is a
 * configuration answer, `disabled` is the service's, `declined` is the caller's, and
 * `not-attempted` is the pipeline admitting it never got there. One shared "skipped" would
 * erase the reason the operator needs in order to act.
 */
export type DimensionSkipReason = "not-in-route" | "disabled" | "declined" | "not-attempted";

/**
 * Why a DIMENSION'S LINT did not run.
 *
 * Four values, the same four the producer emits at `byDimension[].skippedReason`, and each sends a
 * reader somewhere else: `not-in-route` is a TOPOLOGY fact (this dimension is not on this job's
 * route, so there was nothing to run), `disabled` is the service's answer, `declined` is the
 * caller's, and `not-attempted` is the pipeline admitting it never got there. The first is not a
 * decision anybody made and must never borrow the words of the three that are.
 *
 * It stays a UNION OF THE FOUR KNOWN values and never widens to `string`: a fifth value the producer
 * has not published is not guessed at here — the renderer carries it raw and marks it as unknown.
 */
export type DimensionLintSkipReason =
  | "not-in-route"
  | "disabled"
  | "declined"
  | "not-attempted";

/**
 * How a dimension's counts were MEASURED: the RECORD the producer publishes, with its three statuses.
 *
 * THE WIRE SHAPE IS AN OBJECT, and this type is a transcription of it, not a design of ours. It used
 * to be the string `"complete" | "not-measured"` beside a sibling `measurementReason`, which was an
 * encoding this build invented and the producer never sent: the real payload is
 * `{"status":"not-measured","reason":"lint-timeout","detail":"…"}`, so a reader that expected a
 * string answered "unreadable" for a legal payload and dropped the whole per-dimension breakdown.
 *
 * `${undefined}` is the fourth state and it is NOT one of the three statuses: the field is absent,
 * which is a job produced before the producer published it. It is never filled in - an old job is
 * UNKNOWN, and this reader does not invent `complete` for a payload that does not say it.
 *
 * `detail` is CARRIED and NEVER DRAWN. It is free text the producer attached to its reason, with no
 * reviewed wording of ours, so it travels with the reading and never becomes a token on the screen.
 */
export type DimensionMeasurementRecord =
  | { readonly status: "complete" }
  | { readonly status: "not-run" }
  | {
      readonly status: "not-measured";
      readonly reason: string;
      readonly detail?: string;
    };

/**
 * Why the counts are a FLOOR instead of a value: the lint did not finish its sweep.
 *
 * Two ways to be cut, and the operator's next step differs, so they stay apart. A value this build
 * does not know is still carried (`DimensionMeasurement.reason` is a string) rather than deleted:
 * dropping a reported reason hides the one thing the payload was explaining.
 */
export type DimensionMeasurementReason = "lint-failed" | "lint-timeout";

/**
 * A dimension's measurement, NORMALISED out of the producer's record into ONE tagged shape.
 *
 * FOUR ANSWERS AND NO DEFAULT: `undefined` means the payload does not say (unknown), `complete`
 * means the counts are values, `not-measured` means the run was cut so the counts are a FLOOR, and
 * `not-run` means the measurement itself never ran. The floor is the state this type exists for:
 * `HIGH 2` from a run that was cut is NOT the number two, it is "at least two", and a surface that
 * draws it bare is lying with a published number.
 *
 * `not-run` is NOT a floor and NOT a value: nothing was counted at all, so a minimum would claim
 * more than the payload did and a bare count would claim a measurement nobody made. `reason` is
 * absent there for the same reason - a cut is explained, a non-run is not a cut.
 *
 * `detail` rides along on a floor and is never drawn: see `DimensionMeasurementRecord`.
 */
export type DimensionMeasurement =
  | { readonly kind: "complete" }
  | { readonly kind: "not-run" }
  | {
      readonly kind: "not-measured";
      readonly reason: string | undefined;
      readonly detail?: string;
    };

/**
 * One contradiction the producer's lint found, exactly as it reports it.
 *
 * `message` QUOTES BOTH ASSERTIONS verbatim - it is the producer's own sentence, shipped to the
 * screen as bytes. This build never parses it, never re-quotes it and never reconstructs one: a
 * parser over prose would answer a claim the producer did not make, and the two assertions are
 * already in the payload as prose nobody here can split reliably.
 *
 * `threat` is a `Threat`, so `LOW` is legal on the wire even though this engine answers `HIGH` or
 * `MEDIUM` today. Narrowing it here would make a legal future payload unreadable over vocabulary.
 */
export interface JobContradictionFinding {
  /** The rule that fired, an identifier. Never translated. */
  readonly rule: string;
  /** What the contradiction is about, as the producer names it. */
  readonly subject: string;
  /** The producer's sentence, quoting both assertions verbatim. Never parsed, never rewritten. */
  readonly message: string;
  readonly threat: Threat;
}

/**
 * A contradiction the lint could not settle and a human has to.
 *
 * A finding PLUS the identity of the question: `findingId` is REQUIRED, because an answer has to be
 * attributable to one finding, and `token` is OPTIONAL because it is ABSENT once a human answered -
 * and the question is still listed, so its absence is a state and not a deletion.
 */
export interface JobContradictionQuestion extends JobContradictionFinding {
  readonly findingId: string;
  /** The answer token, while the question is unanswered. Absent after an answer, never invented. */
  readonly token?: string;
}

/**
 * What a dimension's `contradictions` member read as: FOUR states, and only `status` tells them apart.
 *
 * The states are not decoration - two of them carry BYTE-IDENTICAL empty lists and mean opposite
 * things:
 *
 *  - `absent`: the member is not there at all. The payload says nothing, which is UNKNOWN;
 *  - `unevaluated`: the member is there WITHOUT a `status`. This is the durability arm, a record
 *    written before the field existed. It CARRIES the published lists - they are data the payload
 *    really shipped - and it renders them under an UNKNOWN strip: its empty lists are byte-identical
 *    to `evaluated`'s, so its VERDICT stays UNKNOWN and is never "verified clear";
 *  - `evaluated`: the lint ran and judged. Empty lists here ARE the verified clear answer, and that
 *    is the only place they may be read that way;
 *  - `failed`: nothing was judged. `reason` names the cause class (`credentials`, `timeout`) and is
 *    REQUIRED on this arm, because the cause is the entire content of the record.
 *
 * THE WIRE WINS OVER PRUDENCE: what was READ is shown with its honest label, and only what could
 * not be read at all falls out. So the durability arm degrades the ASSERTION (unknown), never the
 * DATA (the lists). The three arms differ by their verdict and by nothing else - the producer puts
 * the same three keys on every one of them.
 *
 * `unreadable` is not a fifth state of the run: it is this build failing to read the answer, which
 * is why it keeps the raw value instead of choosing one of the four.
 *
 * `omittedCount` counts the `reported` page ONLY. `omittedQuestions` counts how many MEDIUM
 * questions the producer's questions cap WITHHELD, and it is a different member about a different
 * list: neither number is compared to the other's length, and neither enters any total here. Both
 * are OPTIONAL in the sense that an absent member is UNKNOWN, never `0` - a payload written before
 * the questions cap existed does not say how many questions it dropped.
 *
 * NO ARM IS A MEASUREMENT: a contradiction is a question about two assertions, not a finding with a
 * tier, so none of these lists enters `findingCount` or any reconciliation leg. The durability arm
 * in particular is AGE, not measurement.
 */
export type DimensionContradictionsReading =
  | { readonly kind: "absent" }
  | { readonly kind: "unreadable"; readonly raw: unknown }
  | {
      readonly kind: "unevaluated";
      readonly questions: readonly JobContradictionQuestion[];
      readonly reported: readonly JobContradictionFinding[];
      readonly omittedCount: number;
      readonly omittedQuestions?: number;
    }
  | {
      readonly kind: "evaluated";
      readonly questions: readonly JobContradictionQuestion[];
      readonly reported: readonly JobContradictionFinding[];
      readonly omittedCount: number;
      readonly omittedQuestions?: number;
    }
  | {
      readonly kind: "failed";
      readonly reason: string;
      readonly questions: readonly JobContradictionQuestion[];
      readonly reported: readonly JobContradictionFinding[];
      readonly omittedCount: number;
      readonly omittedQuestions?: number;
    };

/**
 * One dimension's contribution to the job's lint, as `lint.byDimension[name]` reports it.
 *
 * `blocked` is carried because the wire carries it, and it decides NOTHING: whether a dimension's
 * findings count towards blocking the run is not evidence that the dimension was measured, exactly
 * as the job-level `blocked` is not evidence that the job's lint ran.
 *
 * No `verdict` here, deliberately. There is one verdict per job; a dimension reports what it
 * contributed to it.
 */
export interface DimensionLintState {
  /** Findings this dimension produced. `0` is a measurement, never a stand-in for "not run". */
  readonly findingCount: number;
  /**
   * This dimension's buckets.
   *
   * Partial for the same reason the job's are: a bucket the producer did not report is not a zero
   * anyone measured.
   */
  readonly findingsByThreat: Readonly<Partial<Record<Threat, number>>>;
  /** Whether this dimension's findings count towards blocking the run. NEVER a state selector. */
  readonly blocked: boolean;
  /** Present when it did not run, and then it decides the state whatever the counts say. */
  readonly skippedReason?: DimensionLintSkipReason;
  /**
   * How this dimension's counts were measured, when the producer says: the record, in its own shape.
   *
   * ONE FIELD, ONE OWNER. There is no sibling `measurementReason`: the reason lives inside the
   * record that publishes it, because two fields describing one fact are two owners of it - and the
   * sibling version of this pair was ours, never the wire's.
   *
   * OPTIONAL, and the absence is a state, not a default: a job older than this field is UNKNOWN,
   * and filling in `complete` here would upgrade "nobody told me" into "it measured everything" - the
   * family of lies (absent / empty / zero / floor) this surface keeps apart.
   */
  readonly measurement?: DimensionMeasurementRecord;
  /**
   * What this dimension's lint found contradictory, when the producer evaluated for it.
   *
   * OPTIONAL because the producer made it optional, and the absence is a state: see
   * `DimensionContradictionsReading`. It travels BESIDE `findingCount` and the buckets, never inside
   * them: a contradiction is a question about two assertions, not a finding with a tier, so it adds
   * no addend to any count and no reconciliation reads it. Read it through
   * `readDimensionContradictions`, never directly.
   */
  readonly contradictions?: DimensionContradictionsReading;
}

/**
 * The scopes ONE lint run can cover, as the wire names them.
 *
 * The threat classifier over a single document, the KG stack lint inside the transaction, and the
 * wiki corpus lint after the compile. These are three INVOCATIONS OF ONE LINT, not three systems -
 * which is why they share a record shape and a renderer.
 */
export type LintRunScope = "page-local" | "corpus" | "threat-classifier";

/** How one run of the lint ended. A run that did not measure is never drawn as one that measured 0. */
export type LintRunOutcome = "completed" | "skipped-budget" | "failed";

/**
 * ONE run of the lint, as `lint.lintRuns[]` reports it.
 *
 * A RUN REPORTS WHAT RAN. It carries NO verdict and NO blocking flag, deliberately and permanently:
 * whether a run's findings block the job is the JOB's decision, already published as
 * `lint.verdict` and `lint.blocked`. A per-run verdict would be a second opinion this build would
 * have to derive, and deriving it is the fabrication `wikiGateParticipation` exists to prevent.
 *
 * ## The three fields that are not a closed union, and why
 *
 * `scope` and `outcome` are typed as `string`, not as `LintRunScope` / `LintRunOutcome`: the
 * reader below is the gate between the wire and this type, and it keeps a token it does not know AS
 * ITSELF instead of deleting the run over vocabulary - the same rule `skippedReason` follows. The
 * closed unions are exported beside this type so a renderer can name the values it does translate.
 *
 * ## Why `endedAt` and `durationMs` are optional although the producer publishes them
 *
 * A FAILED run may never have closed its window. Requiring an end stamp would make the record
 * unreadable, and the failure - with the reason that is the whole point of the record - would
 * vanish into "this payload cannot be read". Optional means the header draws the time it has and
 * no line for the one it does not, which is the rule every other timestamp on this surface follows.
 */
export interface LintRun {
  /** Which dimension this invocation belongs to, exactly as the wire names it. Matched exactly. */
  readonly dimension: string;
  /** `page-local` | `corpus` | `threat-classifier`, or a token this build does not translate. */
  readonly scope: string;
  /** `completed` | `skipped-budget` | `failed`, or a token this build does not translate. */
  readonly outcome: string;
  /** How many rules this invocation executed before it ended. */
  readonly rulesRun: number;
  /** When it started, verbatim: never reformatted, so it cannot disagree with the payload. */
  readonly startedAt: string;
  /** When it ended, when it published an end. Absent draws no end line, never a placeholder. */
  readonly endedAt?: string;
  /** What it measured as its own duration, in milliseconds. Never derived from two stamps. */
  readonly durationMs?: number;
  /** Findings this run reported at the time it ended. A number it published, floor or not. */
  readonly findings: number;
  /** Why a `skipped-budget` or `failed` run did not complete, verbatim from the payload. */
  readonly reason?: string;
}

/**
 * What a job's run records read as.
 *
 * `absent` (no `lintRuns` key at all) and `runs: []` (a job that ran no lint) are two different
 * facts of the same family as `absent` / `{}` in `readDimensionLint`, and neither draws a node.
 * `unreadable` is the third and it is DECLARED, never drawn as an absence: a payload whose runs
 * cannot be read would otherwise become "this job ran nothing", which is a claim. One unreadable
 * entry spoils the list - the remaining ones would be a subset presented as the payload's.
 */
export type LintRunsReading =
  | { readonly kind: "absent" }
  | { readonly kind: "unreadable"; readonly raw: unknown }
  | { readonly kind: "runs"; readonly runs: readonly LintRun[] };

/**
 * The lint half of an ingest-job snapshot.
 *
 * The four aggregate fields are all required, because the producer publishes the whole object or
 * nothing: a partially-filled lint is a state nobody wrote and nobody can read. The two
 * per-dimension fields are OPTIONAL, and each absence is a fact of its own.
 */
export interface JobLintState {
  /** What the lint decided: carry on, send it to review, or dismiss it. */
  readonly verdict: LintDecision;
  /**
   * The counts, bucketed by threat.
   *
   * Partial on purpose: the producer reports a bucket it has something to say about. A
   * missing `HIGH` is a bucket with nothing in it, not a zero anyone measured - the total is
   * `findingCount`, and this is the breakdown beneath it.
   */
  readonly findingsByThreat: Readonly<Partial<Record<Threat, number>>>;
  /** Total findings. `0` is an answer about the run, never a stand-in for "not run". */
  readonly findingCount: number;
  /**
   * Findings the lint could not tier, as the JOB's OWN aggregate reports it.
   *
   * REQUIRED BY THE PRODUCER'S TYPE AND OPTIONAL HERE, because a record written before the field
   * existed does not carry it. ABSENT IS UNKNOWN AND NEVER ZERO, and a present value that is not a
   * finite non-negative INTEGER makes the payload unreadable, never rounded or truncated.
   *
   * NEVER RECOMPOSED FROM THE DIMENSIONS. Each dimension reports its own untiered count and this is
   * the producer's aggregate, not a total this build is entitled to compute: adding the dimensions
   * up would answer a number the wire never published, and it would make the aggregate's own
   * invariant unfalsifiable - a check that reads a value it computed itself can only agree with
   * itself. So an absent value here never becomes a summed one: `lintReconciliation` answers
   * `incomplete` when the buckets fall short of the total, and `mismatch` when they already exceed
   * it, because no non-negative addend could close an over-count.
   */
  readonly untieredCount?: number;
  /** Whether the lint stopped the run. A verdict about the run, NEVER a proxy for "it ran". */
  readonly blocked: boolean;
  /**
   * Each dimension's own contribution, when this build's producer reports one.
   *
   * ABSENT is not empty and empty is not absent: absent means the build does not carry the field
   * at all (draw nothing, say nothing), `{}` means the payload measured no dimension (say exactly
   * that). Read it through `readDimensionLint`, never directly, and never give it a verdict.
   */
  readonly byDimension?: Readonly<Partial<Record<DimensionName, DimensionLintState>>>;
  /**
   * Each dimension's own findings, when this build's producer reports them.
   *
   * `byDimension[name].findingCount` is the AUTHORITATIVE total and this page has to account for
   * it: `findings.length + omittedCount` must equal it, or the list is not drawn at all. Absent is
   * not empty and empty is not absent - absent means the payload ships no list, which is said in
   * words rather than drawn as a clean dimension.
   */
  readonly findingsByDimension?: Readonly<Partial<Record<DimensionName, DimensionFindingsPage>>>;
  /**
   * Findings the producer could not attribute to a dimension.
   *
   * `0` is a measurement - there are none - and ABSENT is a different claim: this build does not
   * report the field at all. Both render no block, and neither may be drawn as the other.
   */
  readonly unstampedCount?: number;
  /**
   * The lint's invocations, when the producer reports them: 0 to 3 runs per job.
   *
   * Additive and optional, like every other field below the aggregates. Read it through
   * `readLintRuns`, never directly, and never give a run a verdict - see `LintRun`.
   */
  readonly lintRuns?: readonly LintRun[];
}

/**
 * How a job's `lint` key can read, and the only honest way to tell the cases apart.
 *
 * Present with `findingCount === 0` -> `"clean"`; present with `findingCount > 0` ->
 * `"reported"`. Absent splits in two, and which half depends on the INGEST: a job whose ingest
 * has not settled yet gets `"pending"`, one whose ingest has settled gets `"not-run"`. A value
 * this build cannot read is `"unreadable"`, and it is NOT an outcome of the lint - it is this
 * build failing to hear what the lint said.
 *
 * ## Presence is the discriminant, and a zero count cannot be one
 *
 * A zero count is indistinguishable from an observed nothing: nothing in the payload says
 * whether `findingCount: 0` means "linted and found nothing" or "no lint was ever attempted",
 * so a zero-count test would render silence as a clean bill of health - a claim about work that
 * never happened, made in the one place a reader cannot check it. Presence of the key on
 * `IngestJob.lint` is therefore the ONLY discriminant, and it has to be tested as presence.
 *
 * ## One absence, two meanings, derived from a field that is already there
 *
 * Lint is POST-HOC: it is a verdict about a run that already closed, so a run that has not
 * closed cannot have one yet. That makes an absent key mean opposite things on two jobs:
 *
 *   - ingest `queued` or `running` -> `"pending"`. The lint is still coming. Reporting "did not
 *     run" here would answer a question whose answer has not been written yet;
 *   - ingest `succeeded`, `unchanged` or `failed` -> `"not-run"`. The ingest has an answer and the
 *     lint does not, which is a fact about this run and not a promise about a later one.
 *
 * That is the ONLY inference this module makes, and it is a reading of two fields the wire
 * already carries - never a guess about what happened. It is also why the ingest status is part
 * of this function's parameter: asking "did lint run" without knowing whether the job settled is
 * unanswerable, and an answerable function that skipped the status would have to invent one.
 *
 * ## `blocked` never decides presence
 *
 * `blocked` must never be used as a proxy for "it ran": it is the lint's verdict about the run,
 * so `blocked: false` beside an absent lint is a default and not an observation. `blocked: true`
 * with `findingCount: 0` stays `"clean"` for exactly that reason: the run WAS linted, it found
 * nothing, and the block came from something else.
 *
 * ## `unreadable` is not an outcome, and not an absence either
 *
 * A payload this build cannot read and a payload that never arrived are different facts: the
 * first is a broken contract, the second is the producer saying nothing. Reporting the first as
 * `"clean"` clears a run nobody checked; reporting it as `"not-run"` states a measured absence
 * that was never measured. So `"unreadable"` is its own state, and it is the ONLY state that
 * means "this build could not read the answer" rather than "this is the answer".
 *
 * `lint` is also a single value, not a history: it is written when the run settles and replaced
 * afterwards, so a retry reads as the latest verdict and nothing accumulates per job.
 */
export type JobLintPresence = "pending" | "not-run" | "clean" | "reported" | "unreadable";

/**
 * Which of the five states this job's lint is in - and the ONE entry point that answers it.
 *
 * It does NOT trust its parameter's type. `job.lint` is typed `JobLintState`, which describes
 * what the producer SHOULD send; a payload that lies about its shape reaches this function
 * through a cast, and a version of this function that read `findingCount` directly answered
 * `"clean"` for `{verdict: "nope"}` - a lint nobody could read, rendered as a clean bill of
 * health. So the first thing it does is hand the key to `readJobLint`, the untyped guard:
 *
 *   - `unreadable` -> `"unreadable"`. Garbage is never an outcome, never pending and never
 *     "did not run";
 *   - `absent` -> `"pending"` or `"not-run"`, by whether the ingest has settled. This is the
 *     only inference here, and it reads a field the wire already carries;
 *   - `reported` -> `"clean"` or `"reported"`, by `findingCount`. `blocked` decides nothing.
 *
 * One function, so a surface asks instead of re-deriving the rule from the fields and getting
 * one of the five cases wrong. `readJobLint` stays exported for a caller that needs the readable
 * payload's fields - the presence rule itself is this function's, not that one's.
 */
export function jobLintPresence(job: Pick<IngestJob, "lint" | "ingest">): JobLintPresence {
  // The guard FIRST, so garbage can never reach the branches below. Reading the key's presence
  // without this would make an unreadable payload indistinguishable from an observed nothing.
  const reading = readJobLint(job.lint);
  if (reading.kind === "unreadable") return "unreadable";
  if (reading.kind === "absent") {
    // Lint is post-hoc, so an ingest that has not settled has no verdict to report yet - and an
    // ingest that has settled and still carries none never ran one.
    return SETTLED_INGEST.has(job.ingest.status) ? "not-run" : "pending";
  }
  return reading.state.findingCount > 0 ? "reported" : "clean";
}

/**
 * What an untyped `lint` key actually read as.
 *
 * `absent` and `unreadable` are kept apart on purpose: `undefined` is the producer saying
 * nothing, and garbage is a payload this build cannot read. Collapsing both into "not run"
 * would report a broken contract as a measured absence.
 */
export type JobLintReading =
  | { readonly kind: "absent" }
  | { readonly kind: "unreadable"; readonly raw: unknown }
  | { readonly kind: "reported"; readonly state: JobLintState };

const LINT_DECISIONS: ReadonlySet<string> = new Set<LintDecision>(["proceed", "review", "dismiss"]);

/** The dimensions this contract names today, in the order a panel draws them. */
export const DIMENSIONS: readonly DimensionName[] = ["wiki", "kg"];

/**
 * Read a job's `lint` key from a payload the compiler has NOT checked.
 *
 * This is the guard a surface needs before it draws a verdict: the wire type says what the
 * producer sends, and a decoder that trusts it would render `{verdict: "nope"}` as a lint that
 * ran, found nothing and cleared the job. So the checks are positive and complete - the verdict
 * is one of the three, the count is a non-negative INTEGER, `blocked` is a boolean, and
 * `findingsByThreat` is either absent or an object of non-negative INTEGER counts - and anything
 * that fails one of them is `unreadable` with the raw value attached, NEVER coerced into `clean`.
 *
 * `undefined` is not garbage: it is the absence `jobLintPresence` reasons about.
 */
export function readJobLint(raw: unknown): JobLintReading {
  if (raw === undefined) return { kind: "absent" };
  if (typeof raw !== "object" || raw === null) return { kind: "unreadable", raw };

  const record = raw as Record<string, unknown>;
  const { verdict, findingCount, blocked, findingsByThreat, untieredCount } = record;

  if (typeof verdict !== "string" || !LINT_DECISIONS.has(verdict)) {
    return { kind: "unreadable", raw };
  }
  if (!isMeasuredCount(findingCount)) {
    return { kind: "unreadable", raw };
  }
  if (typeof blocked !== "boolean") return { kind: "unreadable", raw };

  /*
    `untieredCount` may be ABSENT at runtime even though the producer's type requires it, so the
    check is "readable, or not present at all": a value that is not a finite non-negative number is
    unreadable, and `undefined` is left OUT of the state instead of being written as a `0` - a zero
    nobody measured is a measurement this build would have invented.
  */
  if (untieredCount !== undefined && !isMeasuredCount(untieredCount)) {
    return { kind: "unreadable", raw };
  }

  const buckets: Partial<Record<Threat, number>> = {};
  if (findingsByThreat !== undefined) {
    if (typeof findingsByThreat !== "object" || findingsByThreat === null) {
      return { kind: "unreadable", raw };
    }
    const counts = findingsByThreat as Record<string, unknown>;
    for (const threat of THREAT_ORDER) {
      const value = counts[threat];
      // A bucket the payload did not report stays absent: a zero nobody measured would be a
      // finding count the producer never published.
      if (value === undefined) continue;
      if (!isMeasuredCount(value)) return { kind: "unreadable", raw };
      buckets[threat] = value;
    }
  }

  return {
    kind: "reported",
    state: {
      verdict: verdict as LintDecision,
      findingsByThreat: buckets,
      findingCount,
      blocked,
      ...(untieredCount === undefined ? {} : { untieredCount }),
    },
  };
}

/**
 * The state one dimension's box paints. Decided HERE, never inside a renderer.
 *
 * Four values, and each carries exactly what its sentence needs: a reason for a dimension that did
 * not run, nothing for one that ran and found nothing, the counts for one that found something, and
 * `no-entry` for the dimension the payload says nothing about while it reports others.
 *
 * NO VERDICT VALUE EXISTS HERE. The verdict is the job's; a box shows a contribution to it.
 */
export type DimensionLintBox =
  | {
      readonly kind: "not-run";
      /**
       * WHY it did not run. `string` ON PURPOSE, and a tidy-up must NOT narrow it to the union.
       *
       * The set accepted here is deliberately WIDER than `DimensionLintSkipReason`: this reader stores
       * ANY non-blank string the producer sent, and the dispatch in `IngestJobView` falls back to a
       * declared-ignorance sentence that carries the raw token. So the compatibility property - every
       * value the producer can emit is handled - holds BY THAT UNTYPED FALLBACK, NOT BY THE TYPE.
       *
       * Tightening this to the union would not create a bug in today's data. It would DELETE the
       * property that makes today's data safe: a fifth value would stop being "a value this build
       * admits it cannot name" and become a value nobody decided about. An edit that narrows `reason`
       * must first PROVE every producer value is in the union, and no such proof exists on either side
       * today. The test that keeps the fallback reachable is therefore not a courtesy for one
       * hypothetical fifth value: it is the guarantee for ALL of them.
       */
      readonly reason: string;
    }
  | { readonly kind: "found-nothing" }
  | {
      readonly kind: "found-findings";
      readonly findingCount: number;
      /**
       * This dimension's buckets, when the payload publishes a breakdown at all.
       *
       * Partial for the same reason the job's are, and OPTIONAL because the member itself can be
       * absent: a dimension that reports `findingCount: 3` and no `findingsByThreat` has not told
       * this build which tiers those three belong to. An absent member is NOT `{}` - `{}` is a
       * published (empty) breakdown, while the missing key is a number the payload never published,
       * and every sum that would need it is not computable.
       */
      readonly findingsByThreat?: Readonly<Partial<Record<Threat, number>>>;
      /**
       * Findings this dimension could NOT tier, when the payload carries the field.
       *
       * The producer pins `HIGH + MEDIUM + LOW + untieredCount = findingCount`, so this is the
       * addend that makes the dimension's own sum close, and it is CARRIED here instead of being
       * recomputed by a renderer. ABSENT IS UNKNOWN AND NEVER ZERO: a record written before the
       * field existed says nothing about untiered findings, so the key is left off entirely and no
       * reader may supply a `0` that would turn "nobody told me" into "there are none". A PRESENT
       * `0` is a measurement and is kept as one. Read it through `readDimensionLint`, which makes a
       * present value that is not a non-negative INTEGER `unreadable` - a fractional count is not a
       * measurement.
       */
      readonly untieredCount?: number;
    }
  | { readonly kind: "no-entry" };

/** One named dimension and the box it paints, with the wire's `blocked` carried beside it. */
export interface DimensionLintEntry {
  readonly name: DimensionName;
  readonly box: DimensionLintBox;
  /**
   * The wire's `blocked` for this dimension, when the payload carries an entry at all.
   *
   * `undefined` means there is no entry to read it from - which is not `false` - and no value of
   * it decides `box`, because the block is a contribution and not a measurement.
   */
  readonly blocked?: boolean;
  /**
   * How this dimension's counts were measured, normalised by the reader.
   *
   * `undefined` is the UNKNOWN state and it is NOT `complete`: it means the payload does not say,
   * which is what every job produced before the field existed looks like. Never defaulted here.
   */
  readonly measurement?: DimensionMeasurement;
  /**
   * What this dimension's lint found contradictory, in the producer's own four states.
   *
   * `undefined` is the ABSENT member - this build cannot say whether anything was judged - and it
   * is never flattened into an empty answer. The other states, and the reason `status` and not
   * emptiness decides them, are `DimensionContradictionsReading`'s.
   */
  readonly contradictions?: DimensionContradictionsReading;
}

/**
 * What the per-dimension half of a lint payload actually read as.
 *
 * `absent` and `nothing-measured` are two different facts and the whole reason this type exists:
 * `undefined` is a build that does not carry the field (draw nothing, say nothing), `{}` is a
 * payload that measured no dimension (say so, and draw no box). `unreadable` is neither: it is this
 * build failing to hear what the payload said.
 */
export type DimensionLintReading =
  | { readonly kind: "absent" }
  | { readonly kind: "unreadable"; readonly raw: unknown }
  | { readonly kind: "nothing-measured"; readonly unstampedCount: number | undefined }
  | {
      readonly kind: "measured";
      readonly dimensions: readonly DimensionLintEntry[];
      readonly unstampedCount: number | undefined;
    };

/**
 * Read the per-dimension half of a job's `lint` from a payload the compiler has NOT checked.
 *
 * The guard is here for the same reason `readJobLint` exists: the wire type says what the producer
 * sends, and a renderer that trusted it would paint boxes over counts nobody could read. So every
 * check is positive - a known dimension name, a non-negative INTEGER `findingCount`, a boolean
 * `blocked`, non-negative INTEGER buckets, and a `skippedReason` that is a non-blank string - and
 * anything that fails one of them is `unreadable` with the raw value attached. An unknown
 * `skippedReason` VALUE is carried and spelled out by the renderer rather than deleted here, the
 * same tolerance `dimensionOutcomes` applies to a reason it does not know.
 *
 * A key this build cannot name is `unreadable` rather than ignored, and that is arithmetic, not
 * pedantry: the count of a dimension nobody can name is part of the sum a panel has to reconcile,
 * so dropping it would make the reconciliation silently wrong.
 *
 * A dimension with NO entry while others have one is `no-entry` in the result, not silence: today
 * the producer emits one entry per known dimension, so it should be unreachable, and if it appears
 * the payload is saying something this contract does not describe. Declaring it is the only answer
 * that is not a guess.
 */
export function readDimensionLint(raw: unknown): DimensionLintReading {
  // `undefined` is the producer saying nothing, not garbage - the same distinction `readJobLint`
  // draws, and the one this function's `absent` exists for.
  if (raw === undefined) return { kind: "absent" };
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return { kind: "unreadable", raw };
  }

  const record = raw as Record<string, unknown>;

  // `0` and absent are different claims, so absence is read as `undefined` and never defaulted.
  let unstampedCount: number | undefined;
  const rawUnstamped = record.unstampedCount;
  if (rawUnstamped !== undefined) {
    if (!isMeasuredCount(rawUnstamped)) {
      return { kind: "unreadable", raw };
    }
    unstampedCount = rawUnstamped;
  }

  const byDimension = record.byDimension;
  if (byDimension === undefined) return { kind: "absent" };
  if (typeof byDimension !== "object" || byDimension === null || Array.isArray(byDimension)) {
    return { kind: "unreadable", raw };
  }

  const entries = byDimension as Record<string, unknown>;
  const reported = Object.keys(entries).filter((key) => entries[key] !== undefined);
  for (const key of reported) {
    if (!DIMENSIONS.includes(key as DimensionName)) return { kind: "unreadable", raw };
  }
  // An object with no entry is a measurement of nothing, not an absence to stay quiet about.
  if (reported.length === 0) return { kind: "nothing-measured", unstampedCount };

  const dimensions: DimensionLintEntry[] = [];
  for (const name of DIMENSIONS) {
    if (entries[name] === undefined) {
      dimensions.push({ name, box: { kind: "no-entry" } });
      continue;
    }
    const entry = readDimensionLintEntry(entries[name]);
    if (entry === undefined) return { kind: "unreadable", raw };
    dimensions.push({ name, ...entry });
  }
  return { kind: "measured", dimensions, unstampedCount };
}

/** One entry's box, block and measurement, or `undefined` when the shape cannot be read. */
function readDimensionLintEntry(
  value: unknown,
): {
  readonly box: DimensionLintBox;
  readonly blocked: boolean;
  readonly measurement?: DimensionMeasurement;
} | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  const record = value as Record<string, unknown>;
  const { findingCount, blocked, findingsByThreat, skippedReason } = record;

  if (!isMeasuredCount(findingCount)) {
    return undefined;
  }
  if (typeof blocked !== "boolean") return undefined;

  const buckets: Partial<Record<Threat, number>> = {};
  if (findingsByThreat !== undefined) {
    if (
      typeof findingsByThreat !== "object" ||
      findingsByThreat === null ||
      Array.isArray(findingsByThreat)
    ) {
      return undefined;
    }
    const counts = findingsByThreat as Record<string, unknown>;
    for (const threat of THREAT_ORDER) {
      const bucket = counts[threat];
      // Absent stays absent: a zero nobody measured is a count the producer never published.
      if (bucket === undefined) continue;
      if (!isMeasuredCount(bucket)) return undefined;
      buckets[threat] = bucket;
    }
  }

  /*
    `untieredCount` IS THE SAME FAMILY AS `unstampedCount`: `0` is a measurement and ABSENT is
    UNKNOWN. It is read here, before the state branches, so the found-findings box can carry it.
  */
  const untieredCount = record.untieredCount;
  if (untieredCount !== undefined && !isMeasuredCount(untieredCount)) return undefined;
  /*
    A dimension that reported NO findings cannot have untiered ones, and `found-nothing` is a box
    with no field to carry the number. Dropping it would delete a published count inside a box that
    says nothing about it, so the contradiction is DECLARED as unreadable instead of silently
    swallowed - the same rule this reader applies to every value it cannot represent.
  */
  if (findingCount === 0 && untieredCount !== undefined && untieredCount > 0) return undefined;

  /*
    THE MEASUREMENT IS READ BEFORE THE STATE BRANCHES, so BOTH paths carry it and neither can
    forget it. It is spread in ONLY when the payload carried the field: an object with
    `measurement: undefined` and an object without the key are different shapes under
    `exactOptionalPropertyTypes`, and the absent key is the UNKNOWN state.
  */
  const measured = readMeasurement(record);
  if (measured.kind === "unreadable") return undefined;
  const measurement = measured.kind === "read" ? measured.measurement : undefined;

  /*
    CONTRADICTIONS ARE READ HERE, beside the measurement and for the same reason: BOTH state paths
    carry them and neither can forget one. A payload whose member cannot be read makes the ENTRY
    unreadable rather than being dropped - a dropped member would be a judged run redrawn as one
    nobody described.
  */
  const contradictions = readDimensionContradictions(record.contradictions);
  if (contradictions.kind === "unreadable") return undefined;
  const carriedContradictions = contradictions.kind === "absent" ? undefined : contradictions;

  // A reason decides the state WHATEVER the counts say: a dimension that did not run cannot have
  // measured findings, so counts beside a reason are the contradiction, and the reason explains it.
  if (skippedReason !== undefined) {
    if (typeof skippedReason !== "string" || skippedReason.trim() === "") return undefined;
    return {
      // Stored AS SENT: `skippedReason.trim()` is checked for being non-blank and NOT for membership in
      // `DimensionLintSkipReason`. That is the reader half of the wider-set property documented on
      // `DimensionLintBox["reason"]` - the dispatch's untyped fallback is what handles an outside value,
      // not this check, and removing that fallback is not a tidy-up.
      box: { kind: "not-run", reason: skippedReason.trim() },
      blocked,
      ...(measurement === undefined ? {} : { measurement }),
      ...(carriedContradictions === undefined ? {} : { contradictions: carriedContradictions }),
    };
  }

  return {
    box:
      findingCount === 0
        ? { kind: "found-nothing" }
        : {
            kind: "found-findings",
            findingCount,
            /*
              AN ABSENT MEMBER STAYS ABSENT HERE, and the box says so by not carrying the field.

              The loop above leaves out a bucket the payload did not report, so `{}` and "no member
              at all" were the same shape once written - and a reader that summed them answered
              `0 + 0 + 0`, a total nobody published. Keeping the key off is what lets
              `lintReconciliation` answer `incomplete` for that dimension instead of a zero-sum
              mismatch against the job's buckets.
            */
            ...(findingsByThreat === undefined ? {} : { findingsByThreat: buckets }),
            ...(untieredCount === undefined ? {} : { untieredCount }),
          },
    blocked,
    ...(measurement === undefined ? {} : { measurement }),
    ...(carriedContradictions === undefined ? {} : { contradictions: carriedContradictions }),
  };
}

/**
 * What the per-dimension FINDINGS PAGES of a job's lint actually read as.
 *
 * THE THREE ARMS `readDimensionLint` ALREADY HAS, and that is the whole reason this type exists: the
 * codebase answers "the producer published nothing" (`absent`), "this build cannot read it"
 * (`unreadable`) and "here is what it published" (`pages`) with this vocabulary, and a fourth one
 * here would be a second vocabulary for one distinction. What it replaces is a silent `?.` chain:
 * `job.lint?.findingsByDimension?.[name]` answered `undefined` for the member being ABSENT, for the
 * map being present with no entry for that dimension, AND for a payload that never carried the map
 * at all - three facts, one silence, and no sentence anywhere for any of them.
 *
 * `pages` carries each page AS THE PAYLOAD SENT IT (`unknown`, unread): this reader decides WHICH
 * dimensions published one, and `DimensionFindings`'s own `readPage` decides whether that page can
 * be drawn. Two guards, two questions, and neither answers the other's.
 *
 * A DIMENSION THE MAP DOES NOT LIST GETS NO ENTRY, and this reader does not invent one: the producer
 * publishes PER DIMENSION, so a missing key is not a claim that the dimension has no findings - it is
 * the map saying nothing about it. Inventing an empty page would assert a measured zero nobody
 * measured, and defaulting the whole map (`?? {}`) would delete the difference between "no map was
 * published" and "the map has no entry for this dimension". So `pages` is PARTIAL by construction,
 * an unlisted dimension passes `undefined` down, and the drawer says the one true thing it can: the
 * list is not in this payload.
 */
export type FindingsPagesReading =
  | { readonly kind: "absent" }
  | { readonly kind: "unreadable"; readonly raw: unknown }
  | {
      readonly kind: "pages";
      readonly pages: Readonly<Partial<Record<DimensionName, unknown>>>;
    };

/**
 * Read the per-dimension findings pages out of a job's `lint` key, from a payload the compiler has
 * NOT checked.
 *
 * The guard is here for the same reason `readJobLint` and `readDimensionLint` exist: the wire type
 * says what the producer sends, and a surface that trusted it would draw an absent map, an empty map
 * and an unreadable one with the same silence. So the checks are positive - the lint is an object,
 * the member is an object that is not an array, every key is a dimension this build names (the same
 * rule `readDimensionLint` applies, and for the same reason: a page for a dimension nobody can name
 * belongs to no box, and dropping it would hide a published list), and every entry is a page OBJECT
 * rather than `null`, an array or a scalar - and anything that fails one of them is `unreadable` with
 * the whole raw payload attached, NEVER an empty map.
 *
 * `findingsByDimension: {}` is NOT absent: it is a map that was published and declares no dimension,
 * which is a fact the member being missing does not state. It reads as `pages` with no keys.
 */
export function readFindingsPages(raw: unknown): FindingsPagesReading {
  // `undefined` is the producer saying nothing: the job carries no lint, so it carries no pages.
  if (raw === undefined) return { kind: "absent" };
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return { kind: "unreadable", raw };
  }

  const findingsByDimension = (raw as Record<string, unknown>).findingsByDimension;
  // THE MEMBER IS ABSENT, which is not `[]` and not `{}`: nothing was published to read.
  if (findingsByDimension === undefined) return { kind: "absent" };
  if (
    typeof findingsByDimension !== "object" ||
    findingsByDimension === null ||
    Array.isArray(findingsByDimension)
  ) {
    return { kind: "unreadable", raw };
  }

  const entries = findingsByDimension as Record<string, unknown>;
  const pages: Partial<Record<DimensionName, unknown>> = {};
  for (const [name, page] of Object.entries(entries)) {
    // `undefined` is absent, exactly as `readDimensionLint` treats an entry: JSON cannot carry it,
    // so a key set to `undefined` says nothing and gets no page.
    if (page === undefined) continue;
    if (!DIMENSIONS.includes(name as DimensionName)) return { kind: "unreadable", raw };
    if (typeof page !== "object" || page === null || Array.isArray(page)) {
      return { kind: "unreadable", raw };
    }
    pages[name as DimensionName] = page;
  }
  return { kind: "pages", pages };
}

/**
 * Read ONE dimension's `contradictions` member from a payload the compiler has NOT checked.
 *
 * THE `status` DECIDES AND EMPTINESS NEVER DOES. The durability arm (a record written before
 * `status` existed) carries the SAME EMPTY LISTS as a judged run that found nothing, so a reader
 * that tested `reported.length` would report "verified clear" for a run nobody judged - the exact
 * false clearance this surface exists to prevent. So the checks are positive and the arms are
 * named:
 *
 *  - ABSENT member                -> `absent`, and that is NOT an error: the member is optional;
 *  - `status: "evaluated"`        -> the answer was made. `reason` here is a CONTRADICTION;
 *  - `status: "failed"`           -> nothing was judged, and `reason` is REQUIRED on this arm;
 *  - NO `status` at all           -> the durability arm: `unevaluated`, which reads UNKNOWN while
 *                                   still carrying the lists the payload published;
 *  - any other `status`           -> unreadable, because choosing an arm would invent the policy;
 *  - a `reason` with no `status`  -> unreadable, the same contradiction as a reason beside a pass.
 *
 * In every arm `questions` and `reported` must be ARRAYS whose entries validate positively - a
 * non-blank `rule`, `subject` and `message`, a `threat` this build names, and, for a question, a
 * non-blank `findingId` plus a non-blank `token` WHEN PRESENT - and `omittedCount` must pass
 * `isMeasuredCount`. `omittedQuestions` is held to the SAME family guard WHEN PRESENT (a
 * non-negative integer) and stays `undefined` when ABSENT, because an absent member is UNKNOWN and
 * never the `0` of a cap that withheld nothing. `message` is never parsed: it is prose quoting two
 * assertions verbatim.
 *
 * Anything that fails one of those is `unreadable` WITH THE RAW VALUE ATTACHED, never coerced into
 * `unevaluated` and never into an empty answer.
 */
export function readDimensionContradictions(value: unknown): DimensionContradictionsReading {
  // The producer saying nothing, which is not garbage: this is the optional-member absence.
  if (value === undefined) return { kind: "absent" };
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return { kind: "unreadable", raw: value };
  }

  const record = value as Record<string, unknown>;
  const { status, reason, questions, reported, omittedCount, omittedQuestions } = record;

  if (status !== undefined && status !== "evaluated" && status !== "failed") {
    return { kind: "unreadable", raw: value };
  }
  /*
    A `reason` EXPLAINS A FAILURE and nothing else. Beside `evaluated` it contradicts a made answer,
    and beside no `status` it contradicts a record that predates the field - so both are declared
    unreadable instead of being interpreted into one arm.
  */
  if (status !== "failed" && reason !== undefined) {
    return { kind: "unreadable", raw: value };
  }
  if (!Array.isArray(questions) || !Array.isArray(reported)) {
    return { kind: "unreadable", raw: value };
  }
  /*
    `omittedCount` counts the `reported` page only, and `omittedQuestions` counts the questions
    cap - two members, two lists, two numbers. Each is validated as a count on its own and never
    compared to a length: a payload whose cap numbers do not match the entries it shipped is not
    this reader's arithmetic to fix.
  */
  if (!isMeasuredCount(omittedCount)) return { kind: "unreadable", raw: value };
  if (omittedQuestions !== undefined && !isMeasuredCount(omittedQuestions)) {
    return { kind: "unreadable", raw: value };
  }
  /*
    AN ABSENT CAP STAYS ABSENT, so the three readable arms carry the member only when the payload
    published it: a `omittedQuestions: undefined` key would be indistinguishable from a zero to any
    reader that used `in`, and `exactOptionalPropertyTypes` states the same rule in the type.
  */
  const declaredQuestionsCap = omittedQuestions === undefined ? {} : { omittedQuestions };

  const readReported: JobContradictionFinding[] = [];
  for (const entry of reported) {
    const finding = readContradictionFinding(entry);
    if (finding === undefined) return { kind: "unreadable", raw: value };
    readReported.push(finding);
  }

  const readQuestions: JobContradictionQuestion[] = [];
  for (const entry of questions) {
    const question = readContradictionQuestion(entry);
    if (question === undefined) return { kind: "unreadable", raw: value };
    readQuestions.push(question);
  }

  if (status === "failed") {
    // The cause is the whole content of this arm: a blank one explains nothing.
    if (typeof reason !== "string" || reason.trim() === "") {
      return { kind: "unreadable", raw: value };
    }
    return {
      kind: "failed",
      reason: reason.trim(),
      questions: readQuestions,
      reported: readReported,
      omittedCount,
      ...declaredQuestionsCap,
    };
  }

  if (status === "evaluated") {
    return {
      kind: "evaluated",
      questions: readQuestions,
      reported: readReported,
      omittedCount,
      ...declaredQuestionsCap,
    };
  }

  /*
    THE DURABILITY ARM CARRIES THE LISTS AND WITHHOLDS ONLY THE VERDICT. The producer puts the same
    three keys on every arm, so the data is real and is shown under an UNKNOWN strip; what changes is
    that an EMPTY list here may not be read as "verified clear", because this record predates the
    field that would have said so. Degrade the assertion, never the data.
  */
  return {
    kind: "unevaluated",
    questions: readQuestions,
    reported: readReported,
    omittedCount,
    ...declaredQuestionsCap,
  };
}

/** One finding, or `undefined` for an entry this build cannot read. */
function readContradictionFinding(value: unknown): JobContradictionFinding | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  const record = value as Record<string, unknown>;
  const { rule, subject, message, threat } = record;

  if (typeof rule !== "string" || rule.trim() === "") return undefined;
  if (typeof subject !== "string" || subject.trim() === "") return undefined;
  // Prose, kept verbatim: validated for being text, never for meaning and never parsed.
  if (typeof message !== "string" || message.trim() === "") return undefined;
  // The wire's TYPE allows all three tiers, even though this engine answers HIGH or MEDIUM today.
  if (typeof threat !== "string" || !THREAT_ORDER.includes(threat as Threat)) return undefined;

  return { rule, subject, message, threat: threat as Threat };
}

/** One question: a finding PLUS the identity an answer has to be attributable to. */
function readContradictionQuestion(value: unknown): JobContradictionQuestion | undefined {
  const finding = readContradictionFinding(value);
  if (finding === undefined) return undefined;

  const record = value as Record<string, unknown>;
  const { findingId, token } = record;

  if (typeof findingId !== "string" || findingId.trim() === "") return undefined;
  /*
    `token` is ABSENT once a human answered, and the question is still listed - so absence is a
    state, not a deletion. A present one must say something, and the key is simply not written when
    the payload did not carry it.
  */
  if (token !== undefined && (typeof token !== "string" || token.trim() === "")) return undefined;

  return { ...finding, findingId, ...(typeof token === "string" ? { token } : {}) };
}

/** What one entry's `measurement` reads as. THREE answers, and the third is the absence. */
type MeasurementReading =
  | { readonly kind: "absent" }
  | { readonly kind: "unreadable" }
  | { readonly kind: "read"; readonly measurement: DimensionMeasurement };

/**
 * The producer's `measurement` RECORD, normalised into the internal tagged union.
 *
 * ONE READER, ONE FIELD. The record is `{status}` plus, for a cut run, `reason` and an optional
 * `detail`; there is no sibling field to cross-check against, because the sibling encoding was this
 * build's invention and it is deleted rather than kept as a second accepted arm. Two encodings for
 * one field are two owners, and the wrong one wins the day the producer changes something.
 *
 * The pairs that are read, and the pairs that CONTRADICT themselves and are therefore unreadable
 * instead of interpreted:
 *
 *  - no `measurement` key                         -> UNKNOWN: nothing is filled in;
 *  - `{status:"complete"}`                        -> the counts are values;
 *  - `{status:"not-run"}`                         -> the measurement never ran: neither floor nor value;
 *  - `{status:"not-measured", reason}`            -> the FLOOR, with the reason carried (unknown
 *    vocabularies included: the renderer spells an untranslated one raw rather than deleting it);
 *  - `{status:"not-measured"}` with no reason     -> still a FLOOR. The payload stated the cut and not
 *    why, and dropping the floor to a mere "unknown" would turn a minimum into a value;
 *  - `{status:"not-measured", reason, detail}`    -> the floor, `detail` CARRIED and never drawn;
 *  - an unknown `status`, a status-less object, a bare string, a `reason` beside `complete` or
 *    `not-run`, a blank or non-string `reason`, a non-string `detail` -> unreadable. Each is a
 *    payload nobody wrote, and choosing a reading would be inventing the policy that produced it.
 */
function readMeasurement(record: Record<string, unknown>): MeasurementReading {
  const raw = record.measurement;

  if (raw === undefined) return { kind: "absent" };
  // The retired string encoding lands here, and it is a CONTRADICTION: `measurement` is a record.
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return { kind: "unreadable" };
  }

  const { status, reason, detail } = raw as Record<string, unknown>;

  if (status === "complete") {
    return reason === undefined
      ? { kind: "read", measurement: { kind: "complete" } }
      : { kind: "unreadable" };
  }

  if (status === "not-run") {
    // A reason explains a CUT, and `not-run` is not one: a reason here is the contradiction.
    return reason === undefined
      ? { kind: "read", measurement: { kind: "not-run" } }
      : { kind: "unreadable" };
  }

  if (status !== "not-measured") return { kind: "unreadable" };

  /*
    `detail` is free text the producer attached to its reason, so it is carried verbatim and never
    validated for meaning - only for being text. It is never drawn: see `DimensionMeasurement`.
  */
  if (detail !== undefined && typeof detail !== "string") return { kind: "unreadable" };
  const carried = detail === undefined ? {} : { detail };

  if (reason === undefined) {
    return {
      kind: "read",
      measurement: { kind: "not-measured", reason: undefined, ...carried },
    };
  }
  if (typeof reason !== "string" || reason.trim() === "") return { kind: "unreadable" };
  return {
    kind: "read",
    measurement: { kind: "not-measured", reason: reason.trim(), ...carried },
  };
}

/**
 * Read a job's `lintRuns` from a payload the compiler has NOT checked.
 *
 * The same guard-first doctrine as `readJobLint` and `readDimensionLint`: every check is POSITIVE,
 * `absent` and `[]` are different facts, and a record this build cannot read makes the LIST
 * unreadable instead of being dropped. A dropped run would be an invocation that happened and is
 * not on screen - and nothing else on this surface would say a run was missing.
 *
 * The checks are the fields a header DRAWS or a box needs in order to attribute the run at all:
 * a non-blank `dimension` (exactly matched, like every other dimension comparison here), a
 * non-blank `scope` and `outcome` (kept verbatim, even when unknown), a non-negative INTEGER
 * `rulesRun` and `findings`, a non-blank `startedAt`, and an `endedAt` that is published properly
 * or absent plus a `durationMs` that is a finite non-negative number (milliseconds are measured by
 * a clock, not counted, so a fractional one is legal). `reason` is optional and, when present,
 * must say something.
 *
 * THE WIRE TYPE ON `JobLintState` IS NOT ENOUGH: it promises this shape and the payload is the only
 * thing that can keep the promise, which is why the boxes call this and draw what it returns.
 */
export function readLintRuns(raw: unknown): LintRunsReading {
  // `undefined` is the producer saying nothing: a job whose lint never ran has no records to read.
  if (raw === undefined) return { kind: "absent" };
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return { kind: "unreadable", raw };
  }

  const rawRuns = (raw as Record<string, unknown>).lintRuns;
  // The whole lint object is readable and simply carries no records: ABSENT, not empty.
  if (rawRuns === undefined) return { kind: "absent" };
  if (!Array.isArray(rawRuns)) return { kind: "unreadable", raw };

  const runs: LintRun[] = [];
  for (const entry of rawRuns) {
    const run = readLintRun(entry);
    // One unreadable entry spoils the LIST, not the entry: see the type's `unreadable`.
    if (run === undefined) return { kind: "unreadable", raw };
    runs.push(run);
  }
  return { kind: "runs", runs };
}

/** One run, or `undefined` for a record this build cannot attribute or draw. */
function readLintRun(value: unknown): LintRun | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  const record = value as Record<string, unknown>;
  const {
    dimension,
    scope,
    outcome,
    rulesRun,
    startedAt,
    endedAt,
    durationMs,
    findings,
    reason,
  } = record;

  if (typeof dimension !== "string" || dimension.trim() === "") return undefined;
  if (typeof scope !== "string" || scope.trim() === "") return undefined;
  if (typeof outcome !== "string" || outcome.trim() === "") return undefined;
  if (!isMeasuredCount(rulesRun)) return undefined;
  if (!isMeasuredCount(findings)) return undefined;
  if (typeof startedAt !== "string" || startedAt.trim() === "") return undefined;
  if (endedAt !== undefined && (typeof endedAt !== "string" || endedAt.trim() === "")) {
    return undefined;
  }
  if (durationMs !== undefined && !isMeasuredDuration(durationMs)) return undefined;
  if (reason !== undefined && (typeof reason !== "string" || reason.trim() === "")) {
    return undefined;
  }

  /*
    Spread rather than `endedAt: undefined`: with `exactOptionalPropertyTypes` an absent field and a
    field set to `undefined` are different shapes, and "this run published no end" is the former.
    `startedAt`, `scope` and `outcome` are kept EXACTLY as they arrived - this reader validates, it
    does not reformat, and the renderer translates a scope or an outcome through the texts module.
  */
  return {
    dimension: dimension.trim(),
    scope,
    outcome,
    rulesRun,
    startedAt,
    ...(typeof endedAt === "string" ? { endedAt } : {}),
    ...(typeof durationMs === "number" ? { durationMs } : {}),
    findings,
    ...(typeof reason === "string" ? { reason } : {}),
  };
}

/**
 * A COUNT this build can draw: a finite, non-negative INTEGER. A string `"3"` is not one, and
 * neither is `1.5`.
 *
 * WHY THE INTEGER REQUIREMENT: a count is something a counter produced, so a FRACTION is not a
 * measurement this build failed to round - it is a payload this build cannot read. Truncating it
 * would invent a number nobody counted, and drawing it would put "1.5 findings" on screen, a
 * number nothing can have counted. Only this predicate decides, so every count in the payload
 * (`findingCount`, `untieredCount`, `unstampedCount`, the per-threat buckets, and a run's
 * `rulesRun` / `findings`) answers with the same rule instead of its own copy of it.
 */
function isMeasuredCount(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0;
}

/**
 * A DURATION this build can draw: a finite, non-negative number - and deliberately NOT an integer.
 *
 * Milliseconds are measured by a clock, not counted by a counter, so a fractional duration is a
 * measurement. The integer rule above is about counts; applying it here would make a legal run
 * unreadable for reporting `12.5` ms.
 */
function isMeasuredDuration(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

/** Which leg of the arithmetic failed: the total, or one of the threat buckets. */
export type LintReconciliationComponent = "findings" | Threat;

/** Which body of counts a reconciliation answer is about: the job's aggregate, or one dimension. */
export type LintReconciliationScope = "job" | DimensionName;

/**
 * A datum the arithmetic NEEDS and the payload does not carry, so no check could be made.
 *
 * This is what `incomplete` names: not a failed check and not a passed one, but a check the
 * payload never made possible. `field` exists so a surface can say WHICH number is missing
 * instead of "inconsistent", and `scope` so it can say whose number.
 *
 * THREE fields, and the two that are not `untieredCount` are what an absent ADDEnd produces:
 * `unstampedCount` (the unattributed total the job-level sum needs while the payload ships a
 * per-dimension half) and `findingsByThreat` (a dimension that published its count and no
 * breakdown, so every bucket sum would be a sum of substituted zeros).
 */
export interface LintMissingDatum {
  /** The body of counts whose arithmetic is unchecked: the job aggregate, or one dimension. */
  readonly scope: LintReconciliationScope;
  /** The field the arithmetic needs and the payload does not carry. */
  readonly field: "untieredCount" | "unstampedCount" | "findingsByThreat";
}

/**
 * Whether a job's counts close against its own aggregate - and the THREE answers that question has.
 *
 * `ok` is the only passing answer, and it means exactly "no mismatch was found" - including the
 * cases where there was nothing this payload could support checking (no `byDimension`, or a lint
 * this build cannot read). It is NOT a statement that the numbers are right, and a surface must not
 * render it as one.
 *
 * `incomplete` is the THIRD answer and it is not either of the other two: the arithmetic is not
 * checkable because a datum is ABSENT (`untieredCount` at the job aggregate, or on a dimension).
 * It is deliberately not `ok`, because `ok` would report an unchecked sum as a checked one, and
 * deliberately not `mismatch`, because nothing in the payload contradicts itself - the number that
 * would have decided it was never published. `missing` names what is absent. A datum being absent
 * does NOT excuse every direction, though: where the present numbers alone already contradict the
 * total (buckets above `findingCount`, which no non-negative `untieredCount` could close), the
 * answer is `mismatch`, because that contradiction is provable without the missing value.
 *
 * `mismatch` carries BOTH numbers, because a warning that says only "inconsistent" leaves a reader
 * with nothing to report to whoever produced the payload: `computed` is what the client added up,
 * `reported` is what the job claims, and `component` names the leg that failed without inventing a
 * field name - `findings` is a body's total, and the other values are the three threat names.
 * `scope` names the DIMENSION whose own sum failed; ABSENT means the job's aggregate.
 */
export type LintReconciliation =
  | { readonly kind: "ok" }
  | { readonly kind: "incomplete"; readonly missing: readonly LintMissingDatum[] }
  | {
      readonly kind: "mismatch";
      readonly component: LintReconciliationComponent;
      readonly computed: number;
      readonly reported: number;
      readonly scope?: DimensionName;
    };

/**
 * The client's own invariants, computed in ONE place so no renderer ever does this arithmetic.
 *
 * THREE LEGS, and they do not share an addend:
 *
 *   total      Sum of `byDimension[*].findingCount` + (`unstampedCount` ?? 0) === `lint.findingCount`
 *   aggregate  `lint.HIGH + lint.MEDIUM + lint.LOW + lint.untieredCount === lint.findingCount`
 *   dimension  `dim.HIGH  + dim.MEDIUM  + dim.LOW  + dim.untieredCount  === dim.findingCount`
 *
 * The total leg is AUTHORITATIVE and STRICTLY equal in every case: it is the one leg where
 * `unstampedCount` is arithmetic instead of a claim about provenance, and no bucket verdict is
 * ever traded against it. An ABSENT `unstampedCount` there is UNKNOWN, never `0` and never
 * `findingCount - attributed`, so that leg answers `incomplete` in BOTH directions - an attributed
 * sum that equals the reported total included, because the equality is what the check TESTS rather
 * than a premise it may read `U = 0` out of. Only a provable over-count keeps its `mismatch`.
 *
 * The aggregate and dimension legs are the producer's own identity, and they are checked ONLY WHEN
 * `untieredCount` IS KNOWN, and one of the two directions is checked even when it is NOT.
 * Because untiered findings are findings, the tiered buckets ALONE never
 * close a total: `HIGH + MEDIUM + LOW + untieredCount` is the whole count, so this sums the buckets
 * that are PRESENT and adds the published `untieredCount`. A bucket the payload did not report is
 * skipped rather than read as a zero. An ABSENT `untieredCount` is UNKNOWN - never `0`, and never
 * `findingCount - buckets` either - so an UNDER-count (buckets below the total) answers `incomplete`
 * instead of guessing. An OVER-count (buckets above the total) is still PROVABLE with the addend
 * absent, because `untieredCount >= 0` makes `buckets` a lower bound of `buckets + untieredCount`:
 * the identity cannot hold while the buckets alone already exceed `findingCount`, whatever the
 * missing value is, so that direction answers `mismatch`. Both legs - the aggregate and every
 * dimension - are checked on that same pair of directions.
 *
 * THE AGGREGATE IS NEVER RECOMPOSED FROM THE DIMENSIONS. Each dimension publishes its own untiered
 * count and the job publishes the aggregate; summing the first to obtain the second would answer a
 * number the wire never published and would make the aggregate's invariant unable to fail. That is
 * why `missing` names the job separately from any dimension.
 *
 * The bucket legs (one per threat) are a SEPARATE claim, and they depend on the VALUE of
 * `unstampedCount`, never on its presence:
 *
 *   Sum of `byDimension[*].findingsByThreat[t]` === `lint.findingsByThreat[t]`   (`unstampedCount` absent)
 *   Sum of `byDimension[*].findingsByThreat[t]` === `lint.findingsByThreat[t]`   (`unstampedCount` = 0)
 *   NOT COMPARABLE                                                            (`unstampedCount` > 0)
 *
 * A declared zero excludes the divergence, so it cannot be the field that excuses one. And a
 * POSITIVE `unstampedCount` buys no relaxation either: unattributed findings may carry any tier
 * and the wire ships no per-tier breakdown for them, so a bucket sum below the job's is not a gap
 * this build can prove and one above it is not a divergence it can prove. `≤` was a middle
 * position that asserted one direction without evidence - it hid real shortfalls (a tier total
 * smaller than the job's answered `ok`) while still accusing payloads of the other direction.
 * Neither verdict is available, so this function ABSTAINS on the buckets and its answer there is
 * `ok`, which `LintReconciliation` already means as "no mismatch was found".
 *
 * A bucket the job never published is compared against 0 rather than skipped: a dimension that
 * reports two HIGH findings under a job that reports no HIGH bucket is exactly the contradiction
 * this function exists to catch.
 *
 * ## The `ok` answers, and why each is DECLARED rather than a fall-through
 *
 * `incomplete` is now available, so `ok` must never be the default of a branch that did not know
 * what to do. Exactly three branches answer `ok` without a check, and each is declared at its
 * `return`:
 *
 *   1. the aggregate is absent or unreadable - there are no numbers here it can trust, and
 *      inventing a verdict out of an unreadable payload would be a second lie on top of the first;
 *   2. the payload carries no per-dimension half at all (`absent` / unreadable `byDimension`) -
 *      nothing is missing from a check this payload was never able to support;
 *   3. `unstampedCount > 0` - the TIER legs abstain, unchanged by the untiered work: the datum
 *      missing there is the per-tier breakdown of the unattributed findings, which this contract
 *      has no field for and which `untieredCount` does not describe.
 *
 * Everything else that cannot be checked answers `incomplete`.
 *
 * It reads its parameter through BOTH guards and never trusts the wire type: `readJobLint` for the
 * aggregate, `readDimensionLint` for the rest.
 */
export function lintReconciliation(job: Pick<IngestJob, "lint">): LintReconciliation {
  const aggregate = readJobLint(job.lint);
  // DECLARED `ok` #1 (see the doc above): no readable aggregate, so no numbers it can trust.
  if (aggregate.kind !== "reported") return { kind: "ok" };

  const perDimension = readDimensionLint(job.lint);
  // DECLARED `ok` #2: no per-dimension half, so there is nothing to reconcile against.
  if (perDimension.kind !== "measured" && perDimension.kind !== "nothing-measured") {
    return { kind: "ok" };
  }

  const entries = perDimension.kind === "measured" ? perDimension.dimensions : [];
  const unstamped = perDimension.unstampedCount;
  const jobState = aggregate.state;

  /*
    THE DATA THE PAYLOAD NEVER PUBLISHED, collected as the legs discover them.

    Declared HERE because the very first leg can add to it: the addends are the fields the wire made
    optional, and every one of them that is absent makes its sum NOT COMPUTABLE rather than zero.
  */
  const missing: LintMissingDatum[] = [];

  /** The buckets this payload actually published, summed: an absent one is skipped, never a zero. */
  const sumBuckets = (buckets: Readonly<Partial<Record<Threat, number>>>): number =>
    THREAT_ORDER.reduce((total, threat) => total + (buckets[threat] ?? 0), 0);

  const counted = (threat: Threat): number =>
    entries.reduce(
      (total, entry) =>
        total +
        (entry.box.kind === "found-findings"
          ? entry.box.findingsByThreat?.[threat] ?? 0
          : 0),
      0,
    );

  /** Dimensions that RAN and published a count but no breakdown at all. */
  const unpublishedBreakdown = entries.filter(
    (entry) => entry.box.kind === "found-findings" && entry.box.findingsByThreat === undefined,
  );
  for (const entry of unpublishedBreakdown) {
    missing.push({ scope: entry.name, field: "findingsByThreat" });
  }

  const attributedTotal = entries.reduce(
    (total, entry) => total + (entry.box.kind === "found-findings" ? entry.box.findingCount : 0),
    0,
  );

  /*
    THE TOTAL LEG, and the one substitution it may never make: `unstampedCount ?? 0`.

    `unstampedCount` is the unattributed half of this sum and the wire made it OPTIONAL, so it
    arrives ABSENT often. Substituting the zero is what made the panel say "las dimensiones suman 3"
    about a job whose five missing findings could perfectly well be the unattributed ones: a sum the
    payload never published, rendered as a mismatch. An absent addend does not license that, and it
    does not license `ok` either - the two directions are not the same:

    - a sum BELOW the reported total is NOT COMPUTABLE without the addend (any non-negative value
      could close it), so it answers `incomplete` and names the field;
    - a sum ABOVE the reported total is still PROVABLE: that addend can only ADD, so nothing it
      could hold makes a larger dimension sum fit. That direction keeps its mismatch;
    - a sum EQUAL to the reported total is NO EXCEPTION, and that is the trap this block exists to
      close: the identity `A + U = T` is what this check TESTS, never a premise it may use. Reading
      `U = 0` off the equality and then reporting the equality as verified is circular - with
      `A = T = 8`, `U = 1` would be a mismatch, so `ok` there is an assumption dressed as a
      measurement. It answers `incomplete` and names the field like any other absent addend.

    A PRESENT `0` is a measurement and takes the unchanged path: the sum is computable, and both
    numbers are stated exactly as before. And `{}` (nothing measured) is exempt on purpose: there is
    no per-dimension sum to add up, and the surface already states that fact in its own words.

    DEFECT RECORD `DR-01` (in `odd/tasks/ingest-lint-ui.md`) is the entry to read before touching
    this leg: what the substitution did, and what is still OPEN. The wording for a `findingCount`
    that arrives AFTER settle is decided by the producer's settle answer, not here - until that
    answer lands, this rendering is DELIBERATELY PROVISIONAL, and it says so there.
  */
  if (unstamped !== undefined || perDimension.kind !== "measured") {
    const computedTotal = attributedTotal + (unstamped ?? 0);
    if (computedTotal !== jobState.findingCount) {
      return {
        kind: "mismatch",
        component: "findings",
        computed: computedTotal,
        reported: jobState.findingCount,
      };
    }
  } else {
    // The two directions are NOT the same answer: over is provable, everything at or below the
    // total is not computable without the addend - equality included, see the block above.
    if (attributedTotal > jobState.findingCount) {
      return {
        kind: "mismatch",
        component: "findings",
        computed: attributedTotal,
        reported: jobState.findingCount,
      };
    }
    missing.push({ scope: "job", field: "unstampedCount" });
  }

  /*
    THE AGGREGATE LEG, at the wire's own value. Collected first and only reported at the end, so a
    provable contradiction below still wins over an unknown number here.
  */
  if (jobState.untieredCount === undefined) {
    /*
      ABSENT IS UNKNOWN, BUT AN OVER-COUNT IS STILL PROVABLE. `untieredCount >= 0`, so
      `buckets <= buckets + untieredCount`, and the identity `buckets + untieredCount ===
      findingCount` can therefore only hold while `buckets <= findingCount`. Buckets that already
      sum to MORE contradict the job whatever the missing value is, so this leg answers `mismatch`
      instead of `incomplete`. The opposite direction stays `incomplete`: a gap BELOW the total
      could be exactly the untiered findings, and this build does not fill it in.
    */
    const tieredOnly = sumBuckets(jobState.findingsByThreat);
    if (tieredOnly > jobState.findingCount) {
      return {
        kind: "mismatch",
        component: "findings",
        computed: tieredOnly,
        reported: jobState.findingCount,
      };
    }
    missing.push({ scope: "job", field: "untieredCount" });
  } else {
    const computed = sumBuckets(jobState.findingsByThreat) + jobState.untieredCount;
    if (computed !== jobState.findingCount) {
      return {
        kind: "mismatch",
        component: "findings",
        computed,
        reported: jobState.findingCount,
      };
    }
  }

  // DECLARED `ok` #3: unattributed findings make every bucket leg undecidable, in BOTH directions.
  // They may carry any tier and the wire gives no per-tier breakdown for them, so this abstains
  // rather than asserting a gap nothing in the payload can settle. Deliberately unchanged.
  if (unstamped !== undefined && unstamped > 0) return { kind: "ok" };

  /*
    EACH DIMENSION'S OWN SUM, on the same rule as the aggregate: checkable only when THAT
    dimension published its `untieredCount`, never repaired with the job's value and never with a
    zero - EXCEPT for the one direction that needs no addend at all. A dimension that reported no
    findings needs no addend (0 + 0 closes by construction) and its box carries no counts at all.
  */
  for (const entry of entries) {
    if (entry.box.kind !== "found-findings") continue;
    /*
      A DIMENSION WITH NO PUBLISHED BREAKDOWN IS CHECKED NOWHERE: already recorded above, and its
      own sum would be `0 + untieredCount` against its count - the same substituted zero one scope
      down. Its count still feeds the total leg, which is the number the payload did publish.
    */
    if (entry.box.findingsByThreat === undefined) continue;
    const tieredOnly = sumBuckets(entry.box.findingsByThreat);
    if (entry.box.untieredCount === undefined) {
      // The same provable direction as the job's leg: an absent addend can only ADD to the buckets,
      // so buckets that already exceed this dimension's own count are a contradiction now.
      if (tieredOnly > entry.box.findingCount) {
        return {
          kind: "mismatch",
          component: "findings",
          scope: entry.name,
          computed: tieredOnly,
          reported: entry.box.findingCount,
        };
      }
      missing.push({ scope: entry.name, field: "untieredCount" });
      continue;
    }
    const computed = tieredOnly + entry.box.untieredCount;
    if (computed !== entry.box.findingCount) {
      return {
        kind: "mismatch",
        component: "findings",
        scope: entry.name,
        computed,
        reported: entry.box.findingCount,
      };
    }
  }

  /*
    THE BUCKET LEGS, on the same asymmetry as the total leg, and skipped entirely when a dimension
    published no breakdown at all.

    Unattributed findings may carry ANY tier, so a bucket sum BELOW the job's is exactly the gap that
    addend would explain: with it absent the comparison is not computable (recorded above, answered
    `incomplete` at the end), and with it positive the leg already abstains. A sum ABOVE the job's is
    provable either way - that addend can only ADD - so the over direction keeps its mismatch in both
    cases, and a DECLARED zero demands the exact comparison, unchanged.

    A dimension with no published `findingsByThreat` makes every one of these sums a sum of
    substituted zeros, so no bucket leg runs: the `incomplete` collected above is the honest answer.
  */
  if (unpublishedBreakdown.length === 0) {
    for (const threat of THREAT_ORDER) {
      const computed = counted(threat);
      const reported = jobState.findingsByThreat[threat] ?? 0;
      if (unstamped === undefined) {
        if (computed > reported) {
          return { kind: "mismatch", component: threat, computed, reported };
        }
        continue;
      }
      if (computed !== reported) {
        return { kind: "mismatch", component: threat, computed, reported };
      }
    }
  }

  // The arithmetic needed an addend no part of the payload published: UNKNOWN, not agreeing.
  if (missing.length > 0) return { kind: "incomplete", missing };

  return { kind: "ok" };
}

/** True when this dimension will not change again. */
export function isIngestSettled(ingest: IngestDimensionState): boolean {
  return SETTLED_INGEST.has(ingest.status);
}

export function isCompileSettled(compile: CompileDimensionState): boolean {
  return SETTLED_COMPILE.has(compile.status);
}

/**
 * True when the WHOLE job is done.
 *
 * Both halves must be terminal. `ingest.succeeded` with `compile.running` is
 * still work in progress, and stopping the poller there would freeze the UI on a
 * compile that is about to finish or fail.
 *
 * ## This reads `ingest`/`compile` and NOT `dimensions`, deliberately
 *
 * The payload's `dimensions` array is RENDERED (`dimensionRows`); it does not decide when
 * the loop stops. Whether a dimension can reach a terminal status before the overall job
 * status does is UNVERIFIED — nothing in this repository observes the producer's
 * scheduler — and a settle rule built on that guess fails in both directions: guess "a
 * settled dimension ends the job" wrongly and the screen freezes on work still happening;
 * guess the ordering the other way and a finished job polls forever. So the lifecycle
 * stays the pair the service documents as two state machines, and the array informs the
 * screen without moving the rule.
 */
export function isJobSettled(job: IngestJob): boolean {
  return isIngestSettled(job.ingest) && isCompileSettled(job.compile);
}

/**
 * One dimension row the panel can render: a name, a status, and optionally a summary.
 *
 * Nothing here is derived. If the payload did not say it, this row does not carry it.
 */
export interface JobDimensionRow {
  name: string;
  /** The dimension's OWN status word, exactly as the producer wrote it (trimmed). */
  status: string;
  /** Only when the payload carried a non-empty string: absent means absent, never "". */
  summary?: string;
}

/**
 * One dimension entry that survived the narrowing, with every per-variant field it carried.
 *
 * `status` decides which of `summary`, `error` and `reason` the wire sends, and this record keeps
 * whichever ones are readable instead of choosing for the caller: a card that could only show a
 * summary would lose a failure's error, and one that rejected an out-of-variant field would
 * delete a reported result over its shape rather than its content.
 */
export interface DimensionOutcomeRecord {
  readonly name: string;
  readonly status: string;
  readonly summary?: string;
  readonly error?: string;
  readonly reason?: string;
}

/**
 * The renderable rows of a job's `dimensions` array, in the producer's order.
 *
 * Tolerance is a rule here, not a defensive habit. The array is external, so a non-array,
 * an entry that is not an object, a missing `name`, or a non-string `status` are all
 * shapes that can arrive, and every one of them must produce a row that is missing rather
 * than a row that lies or a throw that blanks the whole panel.
 *
 * An entry survives when it carries a non-blank string `name` AND a non-blank string
 * `status` — those two are the row. `summary` is the one field a row can live without, so
 * a non-string or blank summary drops the summary line and keeps the dimension: hiding a
 * reported result because of its prose would be the opposite of the rule.
 *
 * An empty result means "nothing to add": the fixed `ingest`/`compile` sections render on
 * every job regardless, as the union the panel is built on - so an empty array and an
 * unusable one are the same fact here: no extra row, and nothing lost.
 *
 * Names are NOT deduplicated and NOT reordered: repetition and order are the payload's.
 *
 * ## Why this parameter is `{ dimensions?: unknown }` and not the payload's own type
 *
 * `IngestJob.dimensions` is typed, so this could take `Pick<IngestJob, "dimensions">` and read a
 * shape the compiler already checked. It takes the loose carrier instead, because the tolerance
 * above is a RULE with its own tests, and those tests have to hand it values the wire type
 * forbids — `42`, `null`, a bare string, an entry whose `name` is a number — to prove they are
 * tolerated rather than merely described. Anything shaped like this is assignable here, a typed
 * `IngestJob` included, so a caller pays nothing for it.
 */
export function dimensionRows(job: { dimensions?: unknown }): JobDimensionRow[] {
  // A projection of the same narrowing `dimensionOutcomes` publishes, so there is one set of
  // tolerance rules rather than two that can drift: a row is a dimension without its
  // per-variant payload, and its shape is what it always was.
  return dimensionOutcomes(job).map((record) =>
    record.summary === undefined
      ? { name: record.name, status: record.status }
      : { name: record.name, status: record.status, summary: record.summary },
  );
}

/**
 * Every usable dimension entry, with the payload its variant carried.
 *
 * Same tolerance as `dimensionRows`, one field wider: the entry is the pair `name` + `status`, and
 * `summary`, `error` and `reason` are each dropped alone when they are not readable strings. An
 * empty result means "nothing to add" - the fixed `ingest`/`compile` sections render on every job
 * regardless. Names are NOT deduplicated and NOT reordered: repetition and order are the payload's.
 */
export function dimensionOutcomes(job: { dimensions?: unknown }): DimensionOutcomeRecord[] {
  const raw = job.dimensions;
  if (!Array.isArray(raw)) return [];

  const records: DimensionOutcomeRecord[] = [];
  for (const entry of raw) {
    if (typeof entry !== "object" || entry === null) continue;
    const record = entry as Record<string, unknown>;
    const name = typeof record.name === "string" ? record.name.trim() : "";
    const status = typeof record.status === "string" ? record.status.trim() : "";
    if (name === "" || status === "") continue;
    records.push({
      name,
      status,
      ...textField("summary", record.summary),
      ...textField("error", record.error),
      ...textField("reason", record.reason),
    });
  }
  return records;
}

/** One optional text field, present only when the payload carried a non-blank string. */
function textField<Key extends "summary" | "error" | "reason">(
  key: Key,
  value: unknown,
): Partial<Record<Key, string>> {
  if (typeof value !== "string") return {};
  const text = value.trim();
  return text === "" ? {} : ({ [key]: text } as Record<Key, string>);
}

/**
 * Whether the compile will never run because the ingest that feeds it failed.
 *
 * Verified against the live service: a job whose ingest fails keeps `compile` at
 * `queued` with a frozen `updatedAt` forever — nothing will ever start it. Rendering
 * that as "Working" is an indeterminate bar animating for a job that is dead, which
 * is the one thing this surface must never do: invent progress.
 *
 * The compile is not "failed", because it never ran. It is blocked by something that
 * already failed, and the honest word is the difference between a user waiting and a
 * user acting.
 */
export function compileBlockedByIngestFailure(job: IngestJob): boolean {
  return (
    job.ingest.status === "failed" &&
    (job.compile.status === "queued" || job.compile.status === "skipped")
  );
}

/**
 * The single line a job reduces to in a list.
 *
 * Deliberately not a status: it names which half is still moving, because
 * "Ingesting", "Compiling" and "Compile failed (source is saved)" lead to
 * different user actions.
 *
 * Every word of the line comes from the texts module, INCLUDING the joins: the `·`, the
 * spacing and the em dash are the format, and a format left at this call site is the first
 * thing a second locale breaks. What stays here is the DECISION — which half is moving —
 * never the sentence that says so.
 */
export function describeJob(job: IngestJob): string {
  if (job.ingest.status === "failed") return ingestText("describeIngestFailed");
  if (job.ingest.status === "queued") return ingestText("describeWaitingToStart");
  if (job.ingest.status === "running") {
    return ingestText("describeIngesting")(stageLabel(job.ingest.stage));
  }

  const ingestDone =
    job.ingest.status === "unchanged"
      ? ingestText("describeUnchanged")
      : ingestText("describeSourceSaved");
  switch (job.compile.status) {
    case "queued":
      return ingestText("describeCompileQueued")(ingestDone);
    case "running":
      return ingestText("describeCompiling")(ingestDone, stageLabel(job.compile.stage));
    case "succeeded":
      return ingestText("describeCompiled")(ingestDone);
    case "busy":
      // Not a failure: the source is on disk, only the compile needs a retry.
      return ingestText("describeCompileBusy")(ingestDone);
    case "skipped":
      return ingestText("describeCompileSkipped")(ingestDone);
    case "failed":
      return ingestText("describeCompileFailed")(ingestDone);
    default:
      return ingestDone;
  }
}

/**
 * Human text for a stage.
 *
 * The stages are the pipeline's own boundaries, so this is a presentation of the
 * same vocabulary rather than a friendlier renaming: a stage that is not measured
 * can never be displayed. The words are the texts module's; the VOCABULARY is the
 * pipeline's, which is why an unknown word is returned as itself.
 */
export function stageLabel(stage: string | undefined): string {
  switch (stage) {
    case "detecting":
      return ingestText("stageDetecting");
    case "fetching":
      return ingestText("stageFetching");
    case "extracting":
      return ingestText("stageExtracting");
    case "preparing":
      return ingestText("stagePreparing");
    case "committing":
      return ingestText("stageCommitting");
    case "projecting":
      return ingestText("stageProjecting");
    case "journaling":
      return ingestText("stageJournaling");
    case "detect_changes":
      return ingestText("stageDetectChanges");
    case "extraction":
      return ingestText("stageExtraction");
    case "page_generation":
      return ingestText("stagePageGeneration");
    case "finalize":
      return ingestText("stageFinalize");
    case "embeddings":
      return ingestText("stageEmbeddings");
    case "queued":
      return ingestText("stageQueued");
    case undefined:
      return ingestText("stageWaiting");
    default:
      // A stage this build does not know is shown as itself rather than hidden:
      // hiding it would describe work that did not happen.
      return stage;
  }
}

/**
 * Whether a compile can be retried WITHOUT re-ingesting.
 *
 * The answer depends on BOTH halves, not on the compile alone. `busy` and `failed`
 * leave the compile work outstanding, but "retry the compile" is only true advice if
 * the ingest actually stored the source — and a job whose ingest failed has nothing on
 * disk to compile. Verified against real jobs: a lock-contention failure reports
 * `ingest: failed` with `compile: busy` and the message "Compile did not start", so a
 * check on the compile status alone tells the user "the source is saved" directly
 * beneath a message saying the compile never started. Reading one half and asserting
 * about both is the same defect this surface already had twice today.
 *
 * `unchanged` counts as stored: the source is already in the wiki, which is why the
 * compile still has work to do.
 */
export function compileRetryable(job: IngestJob): boolean {
  const sourceStored =
    job.ingest.status === "succeeded" || job.ingest.status === "unchanged";
  const compileOutstanding =
    job.compile.status === "busy" || job.compile.status === "failed";
  return sourceStored && compileOutstanding;
}

/** How long a snapshot may stay byte-identical before the job is called stalled. */
export const STALL_AFTER_MS = 90_000;

/**
 * True when `snapshot` has not advanced since `previous`.
 *
 * Compares `updatedAt`, which the service writes on every transition, so a job
 * that is genuinely working always looks different. Anything derived from wall
 * clock on the client would break across a tab being throttled in the background.
 */
export function isUnchanged(previous: IngestJob | undefined, snapshot: IngestJob): boolean {
  if (!previous) return false;
  return previous.updatedAt === snapshot.updatedAt;
}

// ---------------------------------------------------------------------------
// Polling
// ---------------------------------------------------------------------------

/**
 * Leading 404s tolerated before a job is called unknown.
 *
 * Three reads at 250/500/1000 ms; beyond that a 404 is the truth. Bounded on
 * purpose: an unbounded tolerance would make an expired job look like a slow one
 * forever.
 *
 * MEASURED on a live host: the fire-and-forget mirror lands in 71-72 ms (three runs),
 * so the first read at 250 ms already sees it. This tolerance is headroom against a
 * loaded host, not the normal path.
 *
 * ONE BOUNDARY WORTH KNOWING: for a Stack that is NOT the endpoint's bound one, the
 * service serves durable rows only — its live registry is stack-agnostic and merging
 * it would attribute this host's jobs to another Stack. So nothing bridges the gap
 * and this tolerance IS the whole wait. A foreign-Stack job that appears late is that
 * fact showing through, not a bug: another process's memory cannot be read from here.
 */
export const MISSING_TOLERANCE = 3;

/** First delay: fast enough that a short job does not visibly stall. */
export const POLL_INITIAL_MS = 250;

/** Ceiling: a long compile must not hammer the host. */
export const POLL_MAX_MS = 2_000;

/** Next delay in the 250 ms -> 2 s backoff. */
export function nextPollDelay(current: number): number {
  return Math.min(current * 2, POLL_MAX_MS);
}

/**
 * Why a poll loop can stop.
 *
 * `unavailable` and `unknown` are kept apart on purpose. `503` means the service
 * does not track jobs at all — a deployment fact that may change, and the job may
 * well exist regardless. `404` means it tracks jobs and has never seen this id,
 * which is what an expired job looks like under the service's own retention.
 * Treating the first as the second would make the UI declare a live job dead.
 */
export type PollStopReason =
  | "settled"
  | "unavailable"
  | "unknown"
  | "aborted"
  | "error"
  /**
   * The job stopped moving and will not move again.
   *
   * Reachable now that the service persists job state: a process killed mid-job
   * leaves its last snapshot behind, frozen mid-pipeline. The mirror write is
   * fire-and-forget, so nothing ever rewrites that row to a terminal state. This is
   * not `settled` (both dimensions never finished) and not `error` (no request
   * failed); it is a job whose owner died, and the UI must say so rather than
   * spinning forever.
   */
  | "stalled";

export interface PollOutcome {
  reason: PollStopReason;
  /** Last snapshot seen, when one was. */
  job?: IngestJob;
  /** Message for the UI when the reason is a failure. */
  message?: string;
}

/**
 * One read that failed while the loop keeps going.
 *
 * This is the loop's own description of a blip, not a verdict: nothing here says the job
 * is dead, and a surface must not read it that way. `status` is absent when the request
 * never got an answer at all (a thrown transport error), which is a different fact from a
 * host that answered `502`.
 */
export interface PollTransientFailure {
  /** What the failed read said, in the words the loop would otherwise have stopped with. */
  message: string;
  /** The status the host answered, when it answered one. */
  status?: number;
}

export interface PollOptions {
  baseUrl?: string;
  /** Which Stack to read. Absent means the endpoint's own. */
  stackId?: string;
  headers: () => Record<string, string>;
  fetchImpl?: typeof fetch;
  signal?: AbortSignal;
  /** Called with every snapshot, so the UI updates as it polls. */
  onUpdate: (job: IngestJob) => void;
  /**
   * Called for every read that fails while the loop KEEPS GOING.
   *
   * The counterpart of `onUpdate`: that one reports a snapshot, this one reports the
   * absence of one, so a surface can say it is reconnecting without waiting for the loop
   * to end. Never called for the read that exhausts the window (that one becomes the
   * outcome) and never for `404`/`503`, which end the follow with their own reasons.
   */
  onTransient?: (failure: PollTransientFailure) => void;
  /** Injection seam for tests; defaults to a real timer. */
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  /** First delay, exposed so a test can prove the curve without waiting. */
  initialDelay?: number;
  /**
   * How long an unmoving snapshot is tolerated before the job is called stalled.
   * `Infinity` disables it, which is only correct for a test.
   */
  stallAfterMs?: number;
}

/** An error carrying the HTTP status, so the UI can tell 404 from 503. */
export class IngestRequestError extends Error {
  readonly status: number;
  readonly code: string | undefined;

  constructor(status: number, code: string | undefined, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

/**
 * Follow one job until it settles, backing off from 250 ms to 2 s.
 *
 * Returns instead of throwing for every expected stop, because each one is a
 * state the UI must render: an expired job, a host without job tracking, and a
 * settled job are all outcomes, not exceptions.
 */
export async function pollJob(jobId: string, options: PollOptions): Promise<PollOutcome> {
  const baseUrl = options.baseUrl ?? "/api";
  const doFetch = options.fetchImpl ?? fetch.bind(globalThis);
  const sleep = options.sleep ?? defaultSleep;
  let delay = options.initialDelay ?? POLL_INITIAL_MS;
  const stallAfterMs = options.stallAfterMs ?? STALL_AFTER_MS;
  let last: IngestJob | undefined;
  // Monotonic and injected nowhere on purpose: this measures how long THIS loop
  // has watched an unchanged snapshot, which is a client-side fact, not a job
  // property. A job whose timestamp is old but which is still advancing here is
  // working fine.
  let unchangedSince: number | undefined;
  /**
   * How many leading 404s this loop has tolerated.
   *
   * A foreign-Stack read is served from durable rows only, and the mirror write is
   * fire-and-forget, so a job started a moment ago can be missing for a tick. An
   * immediate 404 therefore means "not landed yet" just as plausibly as "expired",
   * and stopping on the first one would report a job that is running as gone. A
   * 404 that PERSISTS is still expired, so the tolerance is bounded.
   */
  let missingReads = 0;
  /**
   * When the current run of failed reads began, and what the last of them said.
   *
   * Measured on this client's clock, like the stall window: how long the panel has been
   * unable to READ the job is not a property of the job. Cleared by the first good
   * snapshot, so a blip costs nothing and a host that never answers ends the follow when
   * the window is up.
   */
  let unansweredSince: number | undefined;
  let lastFailure = "";

  /**
   * Record one failed read and say whether the budget for it is spent.
   *
   * Returns `undefined` to keep trying, or the outcome to stop with. The bound is
   * `stallAfterMs` — the SAME window that decides an unmoving snapshot is orphaned —
   * because "nothing moved for long enough" and "nothing answered for long enough" are
   * the same kind of dead, and a second constant would be a second opinion about it.
   */
  const noteTransient = (failure: PollTransientFailure): PollOutcome | undefined => {
    const now = Date.now();
    if (unansweredSince === undefined) unansweredSince = now;
    const elapsed = now - unansweredSince;
    lastFailure = failure.message;
    if (elapsed < stallAfterMs) {
      options.onTransient?.(failure);
      return undefined;
    }
    return {
      reason: "error",
      message: ingestText("pollNoReadSucceeded")(describeWait(elapsed), lastFailure),
      ...(last ? { job: last } : {}),
    };
  };

  for (;;) {
    if (options.signal?.aborted) return { reason: "aborted", ...(last ? { job: last } : {}) };

    let response: Response;
    try {
      const stack = options.stackId?.trim();
      const query = stack ? `?stackId=${encodeURIComponent(stack)}` : "";
      response = await doFetch(`${baseUrl}/ingest/jobs/${encodeURIComponent(jobId)}${query}`, {
        headers: options.headers(),
        ...(options.signal ? { signal: options.signal } : {}),
      });
    } catch (error) {
      if (isAbort(error)) return { reason: "aborted", ...(last ? { job: last } : {}) };
      // A transport that never answered is a blip, not a verdict: keep the last snapshot
      // on screen and keep asking, until the window above runs out.
      const stop = noteTransient({ message: messageOf(error) });
      if (stop) return stop;
      if (options.signal?.aborted) return { reason: "aborted", ...(last ? { job: last } : {}) };
      await sleep(delay, options.signal);
      delay = nextPollDelay(delay);
      continue;
    }

    if (response.status === 503) {
      // The host does not track jobs. NOT "no such job": that is the whole reason
      // the contract makes these two codes different.
      return {
        reason: "unavailable",
        message: ingestText("pollUnavailable"),
        ...(last ? { job: last } : {}),
      };
    }
    if (response.status === 404) {
      // Tolerated only while NOTHING has been seen on this job: a snapshot that
      // arrived and then vanished is expired, not late. Bounded too, so an unknown id
      // is still reported rather than watched forever.
      const mayLag = last === undefined && missingReads < MISSING_TOLERANCE;
      if (!mayLag) {
        return {
          reason: "unknown",
          message: ingestText("pollUnknown"),
          ...(last ? { job: last } : {}),
        };
      }
      // Wait out the mirror write, then ask again.
      missingReads += 1;
      await sleep(delay, options.signal);
      delay = nextPollDelay(delay);
      continue;
    }

    if (!response.ok) {
      // Any other status is treated as a blip too — a proxy's 502, a 429, a host that is
      // restarting. It is NOT a `404` (this job is gone) and not a `503` (this host does
      // not track jobs), both of which are answered above and stop the follow: those are
      // facts, and retrying them would be pretending not to have heard them.
      const body = await safeJson(response);
      const stop = noteTransient({
        status: response.status,
        message:
          typeof body?.message === "string"
            ? body.message
            : ingestText("pollServerAnswered")(response.status),
      });
      if (stop) return stop;
      if (options.signal?.aborted) return { reason: "aborted", ...(last ? { job: last } : {}) };
      await sleep(delay, options.signal);
      delay = nextPollDelay(delay);
      continue;
    }

    const job = (await response.json()) as IngestJob;
    const moved = !isUnchanged(last, job);
    last = job;
    // A good read is the end of whatever run of failures preceded it.
    unansweredSince = undefined;
    lastFailure = "";
    options.onUpdate(job);

    if (isJobSettled(job)) return { reason: "settled", job };

    // A snapshot that has not advanced for long enough is not slow, it is orphaned:
    // the process that owned it is gone and nothing will ever finish it.
    const now = Date.now();
    if (moved) {
      unchangedSince = undefined;
    } else if (unchangedSince === undefined) {
      unchangedSince = now;
    } else if (now - unchangedSince >= stallAfterMs) {
      return {
        reason: "stalled",
        job,
        message: ingestText("pollStalled"),
      };
    }
    // An abort that arrived while this read was in flight must not schedule
    // another wait: the view it was polling for is gone.
    if (options.signal?.aborted) return { reason: "aborted", job };

    await sleep(delay, options.signal);
    delay = nextPollDelay(delay);
  }
}

function defaultSleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal?.aborted) return resolve();
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

async function safeJson(response: Response): Promise<{ message?: unknown; error?: unknown } | undefined> {
  try {
    return (await response.json()) as { message?: unknown; error?: unknown };
  } catch {
    return undefined;
  }
}

function isAbort(error: unknown): boolean {
  return error instanceof Error && (error.name === "AbortError" || error.message.includes("aborted"));
}

function messageOf(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}

/**
 * How long a read has been failing, in the units a person reads.
 *
 * Exact rather than rounded up to something reassuring: the number is the whole point of
 * the sentence it appears in, since it is the evidence that the retry was bounded. The
 * units themselves are the texts module's, because they are read words and not a number
 * this file owns; only the arithmetic that produces them lives here.
 */
function describeWait(ms: number): string {
  const totalSeconds = Math.max(1, Math.round(ms / 1000));
  if (totalSeconds < 60) return ingestText("durationSeconds")(totalSeconds);
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return seconds === 0
    ? ingestText("durationMinutes")(minutes)
    : ingestText("durationMinutesSeconds")(minutes, seconds);
}
