import { Fragment, useEffect, useState } from "react";
import {
  COMPILE_STAGES,
  INGEST_STAGES,
  compileBlockedByIngestFailure,
  compileRetryable,
  dimensionOutcomes,
  isCompileSettled,
  isIngestSettled,
  jobLintPresence,
  lintReconciliation,
  readDimensionLint,
  readJobLint,
  stageLabel,
  THREAT_ORDER,
  type CompileDimensionState,
  type DimensionContradictionsReading,
  type DimensionLintBox,
  type DimensionLintEntry,
  type DimensionLintSkipReason,
  type DimensionMeasurement,
  type DimensionMeasurementReason,
  type DimensionName,
  type DimensionOutcomeRecord,
  type DimensionSkipReason,
  type IngestDimensionState,
  type IngestJob,
  type JobLintPresence,
  type LintDecision,
  type LintReconciliation,
  type Threat,
} from "../lib/ingest.ts";
import { ingestText } from "../lib/ingest-texts.ts";
import { DimensionFindings, dimensionFindingsToggleTestId } from "./dimension-findings.tsx";
import { LintRuns } from "./lint-runs.tsx";
import { SpacedParts } from "./spaced-parts.tsx";

export interface IngestJobViewProps {
  job: IngestJob;
  /**
   * The job the PANEL knows to be running now, when it may not be the one it is showing.
   *
   * Optional and absent by default, because the identity of "the job that is still working" is the
   * job list's fact and not this view's: the panel owns `jobs` and the followed job, and it is the
   * only place that can compare them. This component never derives it from two timestamps - naming
   * a "previous" job is a comparison someone made, not a parse - so an absent value means "nothing
   * was compared" and draws no banner at all. `undefined` is spelled out because this repo
   * compiles with `exactOptionalPropertyTypes`: the panel passes the rule's answer directly, and
   * "nothing running" is a value it hands over rather than a prop it omits.
   */
  runningJob?: IngestJob | null | undefined;
}

/**
 * One job, as two fixed columns PLUS the payload's own breakdown.
 *
 * ## Why two columns and not one status
 *
 * An ingest and its compile fail separately. A job whose source landed and whose
 * compile is `busy` is a normal state: retrying the upload would be wrong, and
 * labelling the job "failed" would cause exactly that. Two columns make the
 * split visible without the reader having to know the contract.
 *
 * ## What this component refuses to do
 *
 *  - It never computes a percentage. `progress: null` renders an indeterminate
 *    bar plus the stage name; an exact pair renders "3 of 8" and a bar. Nothing
 *    is derived from a stage that never counted anything.
 *  - It never hides an attempt. An attempt without `endedAt` is shown as in
 *    flight, and one with `error` is shown as rolled back.
 *  - It never renders an unknown stage as blank: the raw name is shown.
 *  - It never renders a value the payload did not carry: an absent `endedAt`
 *    drops the line instead of showing a placeholder that would read as data.
 *
 * ## The fixed pair ALWAYS renders, and the payload's rows join it
 *
 * `ingest` and `compile` are the job's two state machines - status, stage, attempts,
 * progress - and `dimensions` is a per-output breakdown of what the run produced. They
 * answer different questions, so one does not replace the other: the panel renders the
 * two fixed sections on every job, and appends a row per dimension when the payload
 * carries a usable array.
 *
 * This used to be a branch: when `dimensions` was non-empty the fixed sections were
 * dropped. A real payload ended that rule. `compile` was still `running` on
 * `page_generation` at 0 of 43 pages while `dimensions` already reported `wiki` and `kg`
 * as `succeeded`, so the array - a report about finished outputs - hid the only row that
 * said what the job was doing right then. The user had to reload the page to see it.
 *
 * The one thing NOT shown twice is a dimension that merely repeats a fixed section's name:
 * the fixed section already carries that row, and a second copy would leave the reader
 * choosing which to trust. A dimension's badge stays its OWN status either way, so a
 * failed `kg` under a `succeeded` compile is visibly failed.
 *
 * ## Three layers, in pipeline order, and they are never the same axis
 *
 * The surface reads top to bottom as the pipeline runs:
 *
 *   1. INGEST   - `ingest.status`, `ingest.stage`, attempts;
 *   2. COMPILE  - `compile.status`, `compile.stage`, and the ONLY progress on this screen;
 *   3. LINT     - ONE aggregate strip per job, and it comes AFTER the compile because lint
 *                 runs after compilation. Painting it before, or beside, the compile would
 *                 say the verdict arrived before the work it is a verdict about.
 *
 * Below them, in its own titled layer, comes what the producer reported per output
 * (`dimensions`): a report about wiki/kg, not a phase and not a status of the job.
 *
 * NO LINT HISTORY. `lint` is a single key that is replaced when a run settles, so a retry
 * shows one strip with the latest verdict and nothing accumulates per job.
 *
 * ## Per dimension, in its own block, and never a second strip
 *
 * The strip is the JOB's aggregate result. `lint.byDimension` says what each output contributed to
 * it, and that lives in its own titled block below the strip - never as a second strip, never as a
 * badge on the per-output cards, and never with a verdict of its own: the verdict is the job's.
 * The block draws NOTHING when the payload carries no `byDimension` key, says in one sentence that
 * nothing was measured when the key is empty, and refuses to draw a single box when the counts do
 * not add up against the job total.
 */
export function IngestJobView({ job, runningJob }: IngestJobViewProps) {
  const blockedCompile = compileBlockedByIngestFailure(job);
  // The job's headline verdict, derived from the dimensions the producer reported (see
  // `jobBadgeVerdict`): a SETTLED job whose ingest succeeded is still not a clean success when one
  // of its outputs came back `failed` - while the job is LIVE the badge keeps the live status and
  // the failure is stated by the line below it instead.
  const badge = jobBadgeVerdict(job);
  // The breakdown cards only: the reader has already dropped everything it could not read, and
  // `breakdownOutcomes` drops the names a fixed section owns.
  const breakdown = breakdownOutcomes(job);
  /*
    The one case this view must state instead of drawing: every row below is correct and about a
    DIFFERENT job than the one the user is waiting for, so the reader attributes a closed run's
    lint to the ingest that is still compiling. The banner is additive - it changes no row, no
    count and no verdict, and it never claims the job it describes is finished.
  */
  const staleJob = runningJob && runningJob.id !== job.id ? runningJob : null;

  return (
    <section className="job" aria-label={ingestText("jobSectionLabel")(job.id)}>
      {staleJob && (
        <p className="job__stale" role="status" data-testid="job-stale-banner">
          {ingestText("staleJobBanner")(
            staleJob.id,
            staleJob.ingest.status,
            staleJob.compile.status,
          )}
        </p>
      )}

      <SpacedParts as="header" className="job__header">
        <code className="job__id">{job.id}</code>
        <span className="job__source" title={job.source}>
          {job.source}
        </span>
      </SpacedParts>

      {/*
        WHY THE FAILED DIMENSIONS ARE NAMED AT THE JOB'S LEVEL AND NOT INSIDE A COLUMN: the fact is
        about the job's verdict, not about a phase, and the ingest column would otherwise be the
        one place claiming an ingest failure it did not have. One line, one time, the names the
        wire published - never a second badge and never a claim about the graph.

        AND IT IS UNCONDITIONAL: it is drawn whenever a failed dimension exists, including while the
        run is still moving. The badge is the job's state and it has a live word to show; this line
        is the dimension's fact and it has no other surface. Suppressing it during the run would be
        hiding the failure to avoid a word collision.
      */}
      {badge.failedDimensions.length > 0 && (
        <p className="job__dimension-failure" data-testid="job-failed-dimensions">
          {ingestText("jobFailedDimensions")(badge.failedDimensions.join(", "))}
        </p>
      )}

      <div className="job__dimensions">
        {/*
          ORDER IS MEANING, NOT LAYOUT. Ingest, then Compile, then Lint - the pipeline's own
          order, and lint runs after the compile, so its strip renders after it. A later
          refactor that moves the strip above the compile, or floats it beside the phase
          blocks, changes what the surface claims about when a verdict arrived.
        */}
        <section
          className="dimension"
          aria-label={ingestText("ingestTitle")}
          data-testid="dimension-ingest"
        >
          <SpacedParts as="h3" className="dimension__title">
            {ingestText("ingestTitle")}
            {/*
              THE BADGE IS THE JOB'S, not the ingest's alone: `badge.status` is `jobBadgeVerdict`'s
              answer, which is the ingest's own status until the job SETTLES, and the wire's
              `failed` only then, when a dimension reports `failed`. A live job never wears a
              terminal word. The `settled` flag still describes the ingest state machine, which is
              the only thing it ever claimed.
            */}
            <StatusBadge status={badge.status} settled={isIngestSettled(job.ingest)} />
          </SpacedParts>
          <StageRow stage={job.ingest.stage} status={job.ingest.status} />
          <StageStepper
            label={ingestText("ingestStagesLabel")}
            stages={INGEST_STAGES}
            stage={job.ingest.stage}
            settled={isIngestSettled(job.ingest)}
          />
          {job.ingest.message && <p className="dimension__message">{job.ingest.message}</p>}
          {job.ingest.error && (
            <p className="dimension__error" role="alert">
              {job.ingest.error}
            </p>
          )}
          <FinishedAt endedAt={job.ingest.endedAt} />
          <AttemptList attempts={job.ingest.attempts} />
        </section>

        <section
          className="dimension"
          aria-label={ingestText("compileTitle")}
          data-testid="dimension-compile"
        >
          <SpacedParts as="h3" className="dimension__title">
            {ingestText("compileTitle")}
            {/*
              `skipped` reads as success in the tone map, and usually it is. But a
              compile that never started because the ingest failed is not a success,
              and nothing about the status word says which one this is — only the
              ingestion outcome does. Colour is a second channel saying "fine", so
              leaving it green would contradict the words directly beneath it.
            */}
            <StatusBadge
              status={job.compile.status}
              settled={isCompileSettled(job.compile)}
              tone={blockedCompile ? "idle" : undefined}
            />
          </SpacedParts>
          <StageRow stage={job.compile.stage} status={job.compile.status} />
          <StageStepper
            label={ingestText("compileStagesLabel")}
            stages={COMPILE_STAGES}
            stage={job.compile.stage}
            settled={isCompileSettled(job.compile)}
          />
          {/*
            No progress indicator when the compile can never start: an animated
            indeterminate bar reads as "working", and the ingest that feeds this stage
            already failed. The absence of motion is the message.
          */}
          {blockedCompile ? (
            <p className="dimension__hint" data-testid="compile-blocked">
              {ingestText("compileBlockedHint")}
            </p>
          ) : (
            <ProgressIndicator compile={job.compile} />
          )}
          {/*
            Counts that do not fit the ratio, shown as text beside it and NEVER
            merged into it: `progress` is pages, `detail` is chunks and requests, and
            adding them would be the invented progress this view refuses. Absent means
            absent - a stage that never published chunks says nothing rather than "0".
          */}
          {detailLine(job.compile.detail) && (
            <p className="dimension__hint" data-testid="compile-detail">
              {detailLine(job.compile.detail)}
            </p>
          )}
          {job.compile.message && (
            <p className="dimension__message">{job.compile.message}</p>
          )}
          {job.compile.error && (
            <p className="dimension__error" role="alert">
              {job.compile.error}
            </p>
          )}
          <FinishedAt endedAt={job.compile.endedAt} />
          {compileRetryable(job) && (
            <p className="dimension__hint">
              {job.compile.status === "busy"
                ? ingestText("compileRetryBusyHint")
                : ingestText("compileRetryFailedHint")}
            </p>
          )}
        </section>

        {/*
          (3) LINT - one strip per job, AFTER the compile.
          Lint is a post-hoc verdict about the run that just closed, so its place is after the
          work it judges. It is NOT a phase: it owns no stage, no attempt list and no progress.
        */}
        <LintStrip job={job} />

        {/*
          (3a) WHAT RAN - the job's declared runs, in ONE block for the job.
          "What ran" is information about the JOB: the runs name their own dimension, and one of
          them covers the whole corpus, so a run has no box to belong to. Rendering this inside the
          boxes made a payload carrying runs but no per-dimension breakdown lose them entirely. It
          draws nothing at all when there are no records, and it draws nothing here when the lint
          itself is unreadable, because the strip above already declares that.
        */}
        <LintRuns lint={job.lint} />

        {/*
          (3b) EACH DIMENSION'S CONTRIBUTION - its own block, right after the job-level facts.
          Not a second strip and not part of the per-output cards: a strip is a job's result, a
          contribution is what one output added to it, and mixing them would state a coverage
          nobody measured. It draws nothing at all when the payload carries no `byDimension`.
        */}
        <LintDimensionBoxes job={job} />

        {/*
          (4) COMPILER DIMENSIONS - their own labelled block, after the three phases.
          Not phases and not lint: the producer's report about outputs. Absent before the run
          settles is legal, so an absent array renders NO block and no warning either - saying
          "no dimensions" would report an absence as a result.
        */}
        {breakdown.length > 0 && (
          <section
            className="compiler-dimensions"
            aria-label={ingestText("compilerDimensions")}
            style={{ gridColumn: "1 / -1" }}
          >
            <h3 className="dimension__title">{ingestText("compilerDimensions")}</h3>
            <div className="compiler-dimensions__cards">
              {/* The producer's order is the pipeline's order; the index is only there so
                  two dimensions that share a name cannot collide as keys. */}
              {breakdown.map((dimension, index) => (
                <DimensionCard key={`${index}:${dimension.name}`} dimension={dimension} />
              ))}
            </div>
          </section>
        )}
      </div>
    </section>
  );
}

/**
 * The names the two fixed sections own.
 *
 * Compared trimmed and case-insensitively, because the producer's capitalisation is not a
 * promise: `Ingest`, `ingest` and ` INGEST ` are the same row to a reader.
 */
const FIXED_SECTION_NAMES = new Set(["ingest", "compile"]);

/**
 * The dimensions that are NOT already covered by a fixed section.
 *
 * `dimensionOutcomes` narrows the payload entry by entry; this drops only the entries whose name
 * a fixed section already renders. Nothing else is filtered, reordered or merged - order and
 * repetition among the remaining entries stay the payload's.
 */
function breakdownOutcomes(job: IngestJob): DimensionOutcomeRecord[] {
  return dimensionOutcomes(job).filter(
    (dimension) => !FIXED_SECTION_NAMES.has(dimension.name.toLowerCase()),
  );
}

/** What a job's headline badge says, and WHICH dimensions made it say it. */
export interface JobBadgeVerdict {
  /** The word the badge renders: the ingest's own status, or the wire's `failed`. */
  readonly status: string;
  /** The dimensions the wire reported as `failed`, in the payload's order. Empty means none. */
  readonly failedDimensions: readonly string[];
}

/**
 * The job's headline verdict, DERIVED in the client from `dimensions[].status`.
 *
 * ## Why the client derives it, and what it derives it FROM
 *
 * One job can close with `ingest.status: "succeeded"` while the producer also reports one of its
 * outputs as `dimensions[].status: "failed"`. The badge above those two facts said `succeeded`, so
 * the same screen carried a green job verdict and a red `kg failed` card - a contradiction the
 * reader cannot resolve, on real jobs.
 *
 * THE SOURCE IS `dimensions[].status`, and nothing else. NOT `compile.*` (a compile can succeed at
 * producing a broken output, and its `status` answers a different question), and NOT a new wire
 * field: the state is derivable, so asking the producer for a field it does not publish would be a
 * contract change bought with a bug that has a local fix. The compiler's own compile-state rule
 * (`per-dimension-compile-lint`) is a DIFFERENT axis and stays frozen here - the per-dimension
 * cards keep rendering their own status, untouched.
 *
 * ## Why the badge says `failed` and not `partially_failed`
 *
 * Minting a status word would put a value on screen that no payload contains and no other reader
 * of this contract knows, and the wire's `failed` is already the word the failed card carries. So
 * the badge borrows it instead of translating it: one failure in the job is not a clean success,
 * and the vocabulary stays the producer's.
 *
 * ## What it refuses to derive
 *
 * An ABSENT `dimensions` array derives nothing: absence is a report nobody made, not a failure, so
 * the badge keeps reading the ingest's own status. A payload with no failed dimension is likewise
 * left exactly as it was, including the case where the ingest itself failed - that failure still
 * dominates, and `failedDimensions` stays empty because it describes dimensions only.
 *
 * ## Two surfaces, two claims: a terminal word may never describe a LIVE job
 *
 * The derivation used to fire on ANY failed dimension, which made a job with
 * `ingest.status: "running"` and one failed output read `failed` - a terminal word on a job that is
 * still moving, the same defect the stale-job banner was built to fix. So the two facts are split:
 *
 *   - the BADGE is the job's STATE. While the ingest has NOT settled (`isIngestSettled`, the same
 *     rule the lint already reads) it renders the LIVE status, no exception, whatever its
 *     dimensions report; once settled, one failed dimension derives it to the wire's `failed`;
 *   - the LINE is the dimension's FACT, and `failedDimensions` therefore names the failed
 *     dimensions in EVERY state - including during the run. The failure is never hidden; it only
 *     stops seizing the badge, which is not the surface that can report a dimension.
 *
 * No clock, no new field, no derived `settled` on the wire: the ingest's own status is the reading.
 */
export function jobBadgeVerdict(
  job: Pick<IngestJob, "ingest"> & { readonly dimensions?: unknown },
): JobBadgeVerdict {
  const failedDimensions = dimensionOutcomes(job)
    .filter((dimension) => dimension.status === "failed")
    .map((dimension) => dimension.name);

  // A LIVE job keeps its live badge, and it still reports which dimensions failed (the line).
  if (!isIngestSettled(job.ingest)) {
    return { status: job.ingest.status, failedDimensions };
  }

  if (failedDimensions.length === 0) {
    return { status: job.ingest.status, failedDimensions: [] };
  }

  return { status: "failed", failedDimensions };
}

/**
 * When the state machine closed, and only when the payload said so.
 *
 * No value, no line: a timestamp the page invented is worse than a missing one, because a
 * reader cannot tell the difference later. The raw value is rendered as it arrived rather
 * than reformatted, so the line cannot disagree with the payload or change with the
 * reader's timezone. The label is the texts module's; the value never is.
 */
function FinishedAt({ endedAt }: { endedAt: string | undefined }) {
  if (typeof endedAt !== "string" || endedAt === "") return null;
  return (
    <p className="dimension__hint" data-testid="finished-at">
      {ingestText("closedAtLabel")} <time dateTime={endedAt}>{endedAt}</time>
    </p>
  );
}

/**
 * One dimension the payload reported, as a card.
 *
 * Deliberately NOT the fixed column: no stage stepper, no progress bar, no attempt list,
 * because the producer publishes none of those per dimension. Deriving them from the
 * overall job would be the fabricated state the fixed columns already refuse to show.
 *
 * No `data-settled` either: that attribute says "this state machine is finished", and a
 * dimension's vocabulary is the producer's, not the `ingest`/`compile` pair this module
 * knows. A word this build does not recognise is shown as itself and claimed terminal by
 * nobody - the same rule as an unknown stage.
 *
 * NOTHING FROM THE LINT IS RENDERED HERE. A card is the producer's report about one output;
 * the job's lint is one aggregate verdict and it lives in its own strip, so mixing them would
 * make a per-dimension claim out of a job-wide one.
 */
function DimensionCard({ dimension }: { dimension: DimensionOutcomeRecord }) {
  return (
    <section
      className="dimension"
      aria-label={dimension.name}
      data-testid="dimension-card"
      data-dimension={dimension.name}
    >
      {/*
        The name, and this dimension's OWN status, never the job's overall one. The two are parts
        of one row, so they go through `SpacedParts`: the card reads `wiki succeeded` instead of
        `wikisucceeded`, without a box being added to the row.
      */}
      <SpacedParts as="h3" className="dimension__title">
        {dimension.name}
        <StatusBadge status={dimension.status} />
      </SpacedParts>
      {/*
        THREE VARIANTS, THREE TREATMENTS, and the payload's own field decides which one - not the
        `status` word, which a payload can contradict.

          - `reason`: it did not run, and the reason IS the content;
          - `error`: it failed, and that sentence is already a MESSAGE. It gets no label: putting a
            datum's label in front of "the provider refused the batch" would announce a summary
            that does not exist, and the error is prose the producer wrote about what went wrong;
          - `summary`: it ran, and the value is a FORMATTED DATUM (`<dimension>:<detail>`). This is
            the one that gets the label - see `DimensionSummary`.

        `error` keeps precedence over `summary`, as it always has: the two fields never arrive
        together on the wire, and an entry that carries both is still best read by what went wrong.
      */}
      {dimension.reason !== undefined ? (
        <p className="dimension__message" data-testid="dimension-skip-reason">
          {skipReasonText(dimension.reason)}
        </p>
      ) : dimension.error !== undefined ? (
        <p className="dimension__message" data-testid="dimension-outcome">
          {dimension.error}
        </p>
      ) : (
        dimension.summary !== undefined && <DimensionSummary summary={dimension.summary} />
      )}
    </section>
  );
}

/**
 * A dimension's `summary`, as a LABELLED DATUM rather than bare prose.
 *
 * ## Why a label, and why nothing here parses the value
 *
 * The compiler FORMATS `summary` as `<dimension>:<detail>` — the wiki's is
 * `` `wiki:${handle.writeStatus}` `` upstream and the KG's is `"kg:1 chunks, 1 entities"`. That
 * prefix is the producer's FORMAT and the upstream type forbids reading it, so this module must
 * not split on `:`, trim, replace or interpret any part of it: the string reaches the screen
 * byte-identical, and only what sits BESIDE it is this build's business.
 *
 * Rendered bare, `wiki:created` under a green badge reads like an error nobody explained. The same
 * bytes behind a label read like the measurement they are. So the change is presentation, and it is
 * exactly two things: a word from the texts module, and a space.
 *
 * ## The label cannot weld to the value
 *
 * The pair goes through `SpacedParts`, the project's one mechanism for "label and value on one
 * row", because a flex `gap` is layout and `textContent` is what a copy-paste and a screen reader
 * carry: adjacent siblings would read `Resumenwiki:created`. The value keeps its own
 * `data-testid="dimension-outcome"` and its own element, so its `textContent` is the raw string and
 * nothing else — which is what the exact-equality tests assert, and what makes a future `split(":")`
 * fail the build instead of reshaping a datum on someone's screen.
 *
 * The label reuses `dimension__stage-label`, the one existing "label inside a dimension" style:
 * this change adds no stylesheet rule, so the row borrows the vocabulary already on this card
 * instead of inventing class names nothing styles.
 */
function DimensionSummary({ summary }: { summary: string }) {
  return (
    <SpacedParts as="div" className="dimension__summary" data-testid="dimension-summary">
      <span className="dimension__stage-label" data-testid="dimension-outcome-label">
        {ingestText("dimensionSummaryLabel")}
      </span>
      <p className="dimension__message" data-testid="dimension-outcome">
        {summary}
      </p>
    </SpacedParts>
  );
}

/**
 * Why a dimension did not run, in the words that send an operator somewhere.
 *
 * Four different facts: `not-in-route` is a configuration answer, `disabled` is the service's,
 * `declined` is the caller's, and `not-attempted` is the pipeline admitting it never got there.
 * One shared "skipped" would erase the reason the operator needs in order to act, so the four
 * are never flattened into one sentence — and the four sentences live in the texts module, one
 * key each, so no two can be collapsed by an edit here.
 */
const SKIP_REASON_TEXT: Record<DimensionSkipReason, string> = {
  "not-in-route": ingestText("dimensionSkipNotInRoute"),
  disabled: ingestText("dimensionSkipDisabled"),
  declined: ingestText("dimensionSkipDeclined"),
  "not-attempted": ingestText("dimensionSkipNotAttempted"),
};

/** The sentence for a reason this build knows, and the raw reason for one it does not. */
function skipReasonText(reason: string): string {
  return SKIP_REASON_TEXT[reason as DimensionSkipReason] ?? reason;
}

function StatusBadge({
  status,
  settled,
  tone,
}: {
  status: string;
  /**
   * Whether the state machine this status belongs to is finished.
   *
   * Omitted for a dimension row: the vocabulary there is the producer's, and calling a
   * word terminal on a state machine this build does not know would be a guess wearing an
   * attribute that reads like a fact.
   */
  settled?: boolean;
  /** Overrides the tone derived from the status alone, when the status is ambiguous. */
  tone?: string | undefined;
}) {
  return (
    <span
      className={`badge badge--${tone ?? badgeTone(status)}`}
      data-status={status}
      {...(settled === undefined ? {} : { "data-settled": settled ? "true" : "false" })}
    >
      {status}
    </span>
  );
}

/**
 * Tone, not meaning: the word itself is always rendered, so colour is never the
 * only channel that carries the state.
 */
function badgeTone(status: string): string {
  if (status === "failed") return "bad";
  if (status === "busy") return "warn";
  if (status === "succeeded" || status === "unchanged" || status === "skipped") return "good";
  if (status === "running") return "active";
  return "idle";
}

/**
 * Where the work is, or where it stopped.
 *
 * `stage` records the last stage the run reached, and on a SETTLED job it is a
 * residue: `status: succeeded` with `stage: embeddings` does not mean "still
 * embedding", it means "finished, and embeddings was the last thing it touched".
 * Rendering it unqualified on a finished job reads as "it is in embeddings now" -
 * reported by the user as a UI bug on a compile that had already succeeded.
 *
 * The first treatment relabelled it `final`, and that word is in NEITHER wire vocabulary
 * (`IngestStage` nor `CompileStage`): on a settled job it read as one more pipeline stage,
 * the name of a step that does not exist. So a finished dimension claims NO stage at all -
 * the status badge beside it already says the run closed, and this row says only that no
 * stage is being claimed rather than inventing one to fill the space.
 *
 * The stage still matters while the run is live, and it still matters after a FAILURE -
 * knowing it died in embeddings rather than extraction is the useful part - so only
 * `succeeded` is treated this way. `unchanged` keeps its stage as it always has.
 */
function StageRow({
  stage,
  status,
}: {
  stage: string | undefined;
  status: string;
}) {
  const finished = status === "succeeded";
  return (
    <SpacedParts as="p" className="dimension__stage">
      <span className="dimension__stage-label">{ingestText("stageRowLabel")}</span>
      {/*
        Never blank: "waiting" is a statement, an empty row is a mystery. "no current
        stage" is the same kind of statement - the run is closed, so there is no stage it is
        in - and it is deliberately NOT a stage name.
      */}
      <span className="dimension__stage-value" data-testid="stage">
        {finished ? ingestText("noCurrentStage") : stageLabel(stage)}
      </span>
    </SpacedParts>
  );
}

/**
 * Indeterminate when the denominator is unknown.
 *
 * The contract is explicit that only `page_generation` and `finalize` carry a
 * real total, so `null` is the common case and must look deliberate rather than
 * broken.
 */
/**
 * Chunks and requests, when the producer published them.
 *
 * `undefined` and `0` are different facts and this renders the difference: a missing
 * count says nothing, a real zero is stated. The producer omits zeros for the same
 * reason, so a zero here is a genuine measurement rather than a default.
 */
function detailLine(detail: CompileDimensionState["detail"]): string | null {
  if (detail === undefined) return null;
  const parts: string[] = [];
  if (detail.chunks !== undefined) parts.push(ingestText("detailChunks")(detail.chunks));
  if (detail.requests !== undefined) parts.push(ingestText("detailRequests")(detail.requests));
  return parts.length > 0 ? ingestText("detailEmbedded")(parts) : null;
}

function ProgressIndicator({ compile }: { compile: CompileDimensionState }) {
  // A bar only means something while the work is MOVING. An animation on a settled
  // compile invents motion for a job that already ended, which is the one thing this
  // surface must not do — and it is not only the blocked case: `skipped` and `failed`
  // also arrive with `progress: null`, so a guard on `queued` alone was fixing one
  // instance of a rule violation instead of the rule. Settled states say what
  // happened in words; there is nothing left to measure.
  //
  // PROGRESS IS THE COMPILE'S ALONE. Nothing here is rendered for the ingest: the contract
  // carries a real `{completed, total}` on this half only, and putting a bar on the ingest
  // would be progress nobody measured.
  if (isCompileSettled(compile)) return null;

  if (compile.progress === null) {
    return (
      <div className="progress" data-testid="compile-progress">
        <div
          className="progress__bar progress__bar--indeterminate"
          data-testid="progress-indeterminate"
          aria-hidden="true"
        >
          <span className="progress__fill" />
        </div>
        <p className="progress__label">
          {ingestText("workingIndeterminate")}
        </p>
      </div>
    );
  }

  const { completed, total } = compile.progress;

  // A bar reaching 100% while the stage is still RUNNING says "finished" at the exact
  // moment the user is waiting - worse than no bar, because it is confidently wrong
  // rather than visibly stuck. Two ways to arrive there:
  //
  //   - a one-unit total (a single source compiles 0/1 -> 1/1), where a ratio of one
  //     has no width to communicate anything;
  //   - a single settled BATCH, which the producer documents: the provider answers a
  //     batch atomically, so with the default batch size a whole stage jumps straight
  //     to N/N while the stage is still closing. That is correct upstream and must not
  //     be read as a stall - but it must not be drawn as completion either.
  //
  // The numbers stay either way. This withholds only the bar; the pair is real and is
  // still shown, so it is not the fabricated null this surface refuses.
  //
  // The trailing marker is what stops "109 of 109" reading as a frozen "=". The
  // counters reach the total while the stage is still closing (a batch lands
  // atomically, and the tail work - flush, index write, settle - has no counter of
  // its own). Without a word saying it is still working, a complete-looking pair on a
  // RUNNING stage reads as stuck, and the user rightly asks why nothing is happening.
  if (total <= 1 || completed >= total) {
    return (
      <div className="progress" data-testid="compile-progress">
        <p className="progress__label" data-testid="progress-counted">
          {ingestText("progressCount")(completed, total)}
          <span className="progress__pending" aria-live="polite">
            {completed >= total ? ingestText("stillWorking") : ""}
          </span>
        </p>
      </div>
    );
  }

  // Guard against a nonsensical pair rather than rendering 250%: a total of 0
  // cannot produce a width, so the bar is left empty and the numbers speak.
  const percent = total > 0 ? Math.min(100, Math.max(0, Math.round((completed / total) * 100))) : 0;

  return (
    <div className="progress" data-testid="compile-progress">
      <div data-testid="progress-exact">
        <div
          className="progress__bar"
          role="progressbar"
          aria-valuemin={0}
          aria-valuemax={total}
          aria-valuenow={completed}
          aria-label={ingestText("compileProgressLabel")}
        >
          <span className="progress__fill" style={{ width: `${percent}%` }} />
        </div>
        <p className="progress__label">{ingestText("progressCount")(completed, total)}</p>
      </div>
    </div>
  );
}

/**
 * The pipeline's stage order, with ONE mark: where the work is now.
 *
 * There is no history to draw. The snapshot carries the CURRENT stage and nothing before it,
 * so no step may be painted as completed, done or passed, and no check mark may be planted: a
 * neutral step is a step this panel has no evidence about. `startedAt` is declared by the
 * contract and never written by anyone, so nothing here reads it and no duration is computed -
 * the same reason no percentage is invented anywhere else in this file.
 *
 * A settled state machine marks NOTHING. On `succeeded` the wire's `stage` is a residue of where
 * the run ended, so painting it "current" would say the work is still there - the exact bug the
 * stage row already had once.
 *
 * A stage the build does not recognise marks nothing either: the stepper lists the stages this
 * build knows, and guessing where an unknown word sits would invent an order.
 */
function StageStepper({
  label,
  stages,
  stage,
  settled,
}: {
  label: string;
  stages: readonly string[];
  stage: string | undefined;
  settled: boolean;
}) {
  const reported = typeof stage === "string" && stage !== "";
  const current =
    reported && !settled && stages.includes(stage as string) ? (stage as string) : undefined;

  return (
    <div className="stage-stepper" data-testid="stage-stepper" role="group" aria-label={label}>
      {/* Absent means absent: the surface says the stage is not reported instead of picking one. */}
      {!reported && (
        <p className="dimension__hint">{ingestText("stageNotReported")}</p>
      )}
      <div className="stage-stepper__steps">
        {/*
          THE SEPARATORS ARE TEXT, NOT SPACING. These spans used to be adjacent siblings with
          nothing between them: a real render read
          `detecting source typefetchingextracting contentpreparing…`. A stylesheet `gap` would
          have made that LOOK fixed while `textContent` - what a screen reader announces and what
          a copy-paste carries - stayed welded, so the separator is a rendered node with its own
          text. It is a punctuation mark between steps rather than a list marker: this is one
          ordered pipeline read as a sentence, and the separator is never aria-hidden, so the
          pause survives into assistive tech.
        */}
        {stages.map((name, index) => {
          const isCurrent = name === current;
          return (
            <Fragment key={name}>
              {index > 0 && (
                <span className="stage-stepper__separator" data-testid="stage-separator">
                  {ingestText("stageSeparator")}
                </span>
              )}
              <span
                className={`stage-stepper__step${isCurrent ? " stage-stepper__step--current" : ""}`}
                data-stage={name}
                data-current={isCurrent ? "true" : "false"}
                data-state={isCurrent ? "current" : "neutral"}
                {...(isCurrent ? { "aria-current": "step" as const } : {})}
              >
                {stageLabel(name)}
              </span>
            </Fragment>
          );
        })}
      </div>
    </div>
  );
}

/**
 * The job's lint, in one strip, AFTER the compile.
 *
 * ## Five states, and none of them may stand in for another
 *
 *   - `pending`: no lint yet while the ingest is still moving. Expected, not a defect.
 *   - `not-run`: the ingest settled and there is still no lint. A fact about the run.
 *   - `clean`: it ran and found nothing. An ANSWER, and it looks like one.
 *   - `reported`: it ran and found things, with the counts it published.
 *   - `unreadable`: the key held something this build cannot read. A warning, never a clean
 *     bill of health.
 *
 * ALL FIVE COME FROM ONE CALL. `jobLintPresence(job)` is the single entry point for "what does
 * this lint say": it runs the untyped guard itself, so `unreadable` is its own answer rather than
 * something this component has to notice separately. This used to be two calls - the guard first,
 * then the presence rule - which meant two places had to agree about garbage, and the second one
 * could not see it at all. One call, one answer, no second opinion to drift.
 *
 * `blocked` decides nothing about presence - a blocked lint with no findings stays `clean` - and
 * `findingCount` decides nothing about whether lint ran. Only the key's presence does, together
 * with the ingest status.
 *
 * The per-rule report is not in this strip: `job.lint` carries counts, and the findings themselves
 * arrive per dimension, in the boxes below (see `DimensionFindings`). The note under the tiers says
 * where they are, that the producer caps each list at 200 per dimension and declares what it
 * omitted, and that an entry locates itself with nothing more than `file` and `line`. The strip
 * links nowhere: `job.lint` is a single key, replaced when a run settles, so there is no history.
 */

/** The five states the strip can paint, all of them answered by `jobLintPresence`. */
type LintView = JobLintPresence;

/**
 * What the strip IS: the decision over this job's findings, and what that decision can do.
 *
 * TWO constants and not one, because the strip says two different things: the TITLE names the
 * concept (`Decisión de lint`) and is the section's accessible name, while the SCOPE LINE states
 * what the decision is over and which dimension is allowed to block. The words live under
 * `lintDecisionTitle` and `lintDecisionScope`, and this pair exists only so the accessible name and
 * the visible heading cannot read two different keys.
 *
 * IT IS NOT A GATE BESIDE THE LINT. The old label described the strip as a "lint gate - job-level
 * result", which read like a second system reporting on the first. The decision IS the lint's
 * output: it is taken over the findings this job reported, and the only dimension eligible to block
 * is the KG - the same declared coupling `wikiGateParticipation` states from the wiki's side.
 */
const LINT_DECISION_TITLE = ingestText("lintDecisionTitle");
const LINT_DECISION_SCOPE = ingestText("lintDecisionScope");

/** The badge word for each state, one key each: five states, five distinct words. */
const LINT_STRIP: Record<LintView, { label: string; testid: string; tone: string }> = {
  pending: { label: ingestText("lintBadgePending"), testid: "lint-state-pending", tone: "idle" },
  "not-run": { label: ingestText("lintBadgeNotRun"), testid: "lint-state-not-run", tone: "idle" },
  clean: { label: ingestText("lintBadgeClean"), testid: "lint-state-clean", tone: "good" },
  reported: {
    label: ingestText("lintBadgeReported"),
    testid: "lint-state-reported",
    tone: "warn",
  },
  unreadable: {
    label: ingestText("lintBadgeUnreadable"),
    testid: "lint-state-unreadable",
    tone: "bad",
  },
};

/** Three verdicts, three sentences: none may borrow another's words. One key each. */
const LINT_VERDICT_TEXT: Record<LintDecision, string> = {
  proceed: ingestText("lintVerdictProceed"),
  review: ingestText("lintVerdictReview"),
  dismiss: ingestText("lintVerdictDismiss"),
};

/**
 * The order the counts are listed in: the producer's threat order, not a ranking from here.
 *
 * DESCENDING SEVERITY, and it is the ORDER GUARANTEE of every tier row on this surface: the rows
 * are produced by filtering this list (`ThreatRows`), so they are emitted HIGH, MEDIUM, LOW no
 * matter how a payload orders its own object keys, and no layout rule can change it.
 *
 * DECLARED IN `ingest.ts`, beside the `Threat` type it orders, because the findings list under each
 * box walks the SAME order: two copies of an order are two orders the day one of them is edited.
 */

/** What the strip says about each state, in words that cannot be mistaken for another state. */
function lintStateBody(display: LintView, findingCount: number | undefined): string {
  switch (display) {
    case "pending":
      return ingestText("lintPending");
    case "not-run":
      return ingestText("lintNotRun");
    case "clean":
      return ingestText("lintClean");
    case "unreadable":
      return ingestText("lintUnreadable");
    case "reported":
      return ingestText("lintReported")(findingCount ?? 0);
  }
}

function LintStrip({ job }: { job: IngestJob }) {
  // ONE entry point for the lint state. `jobLintPresence` asks the untyped guard itself, so a
  // garbage payload answers `unreadable` here instead of being laundered into "pending" (on a
  // running job) or "did not run" (on a settled one), and this component has no second opinion
  // to keep in step with it.
  const display = jobLintPresence(job);
  /*
    THE COUNTS COME FROM THE GUARDED READING, NEVER OFF THE RAW KEY.

    `display` already came from a guard that RAN, but only its verdict was used here: the state was
    read off `job.lint` directly, so the type said `findingsByThreat` was an object and a payload
    that reported findings without publishing a breakdown met `undefined` at the tier rows below -
    `TypeError: Cannot read properties of undefined (reading 'HIGH')`, thrown inside render, which
    blanks this whole panel. The guard normalises an absent member to `{}` and keeps no zero for a
    bucket nobody measured, so reading IT is the fix: absent stays absent, and nothing throws.

    Only `clean` and `reported` mean the lint was READ, so only then is there a state at all - every
    other answer is the absence or the breakage it is, and nothing here invents either.
  */
  const aggregate = readJobLint(job.lint);
  const state =
    display === "clean" || display === "reported"
      ? aggregate.kind === "reported"
        ? aggregate.state
        : undefined
      : undefined;
  const shape = LINT_STRIP[display];

  return (
    <section
      className={`lint-strip lint-strip--${display}`}
      aria-label={LINT_DECISION_TITLE}
      data-testid="lint-strip"
      data-lint-state={display}
      style={{ gridColumn: "1 / -1" }}
    >
      <SpacedParts as="h3" className="dimension__title">
        {/*
          THE TITLE NAMES THE DECISION, and it is also the section's accessible name: one wording,
          two channels. A title that read "Lint" alone would leave the reader to decide what this
          is a verdict ABOUT.
        */}
        <span className="dimension__title-label" data-testid="lint-decision-title">
          {LINT_DECISION_TITLE}
        </span>
        <span className={`badge badge--${shape.tone}`} data-lint-badge={display}>
          {shape.label}
        </span>
      </SpacedParts>
      {/*
        THE SCOPE, IN ITS OWN SENTENCE, before the state it qualifies: the decision is over THIS
        job's findings, and only the KG is eligible to block. Stated once, above the verdict, so
        no reader has to infer either half from a box further down - and so this line and the
        wiki's own "a HIGH finding here cannot reject a job" cannot be read as disagreeing.
      */}
      <p className="dimension__hint" data-testid="lint-decision-scope">
        {LINT_DECISION_SCOPE}
      </p>
      <p
        className={display === "unreadable" ? "dimension__error" : "dimension__message"}
        data-testid={shape.testid}
        {...(display === "unreadable" ? { role: "alert" as const } : {})}
      >
        {lintStateBody(display, state?.findingCount)}
      </p>

      {/* The block is its own fact, beside the state rather than instead of it. */}
      {state?.blocked === true && (
        <p className="dimension__error" data-testid="lint-blocked">
          {ingestText("lintBlocked")}
        </p>
      )}

      {state !== undefined && (
        <p className="dimension__hint" data-testid="lint-verdict">
          {LINT_VERDICT_TEXT[state.verdict]}
        </p>
      )}

      {state !== undefined && state.findingCount > 0 && (
        <>
          {/* A bucket the payload did not report renders NOTHING: a zero nobody measured would
              be a count the producer never published. */}
          <SpacedParts as="p" className="dimension__hint">
            {THREAT_ORDER.filter((threat) => state.findingsByThreat[threat] !== undefined).map(
              (threat) => (
                <span
                  key={threat}
                  className="lint-strip__threat"
                  data-testid={`lint-threat-${threat}`}
                >
                  {ingestText("threatRow")(threat, state.findingsByThreat[threat] ?? 0)}
                </span>
              ),
            )}
          </SpacedParts>
          {/*
            THE NOTE THAT REPLACED THE OLD ONE. It used to say the per-rule detail was not exposed
            per job; the findings list under each box made that false, and its own key
            (`lintPerRuleDetail`) is what turned the correction into one edit here and none in the
            components. It states the producer's CAP, its omission declaration and the only location
            an entry carries - the three things a reader needs before trusting the list below.
          */}
          <p className="dimension__hint">{ingestText("lintPerRuleDetail")}</p>
        </>
      )}
    </section>
  );
}

/**
 * EACH DIMENSION'S CONTRIBUTION TO THE JOB'S LINT, in its own block.
 *
 * Five states, five sentences, and this block is the only place they are produced:
 *
 *   1. `byDimension` ABSENT - the build does not carry the field. Draw NOTHING. Not an error, and
 *      not an absence to report: a build whose producer sends no per-dimension lint has nothing to
 *      say here, and saying anything would be a claim about coverage;
 *   2. `byDimension: {}` - nothing was MEASURED (a file-authority ingest). One statement, no boxes.
 *      This is not "did not run": no dimension was skipped, none was asked;
 *   3. an entry WITH a `skippedReason` - DID NOT RUN, with the reason spelled out, because each
 *      reason sends an operator somewhere different;
 *   4. an entry with `findingCount: 0` and no reason - it RAN and found nothing;
 *   5. an entry with `findingCount > 0` - it ran and found that many, with the buckets it actually
 *      published and nothing for the ones it did not;
 *
 * plus the state nobody expects: an entry MISSING for a dimension while the payload reports others.
 * That one is declared, never painted as one of the five.
 *
 * `blocked` decides NONE of them - the same trap the job strip already had - and a box carries no
 * verdict, because the verdict is the job's.
 *
 * ## It refuses to draw when the numbers do not close
 *
 * The dimensions plus the unattributed findings have to add up to the job total, and every threat
 * bucket has to close too. That is `lintReconciliation`'s job, in the library, so this component
 * does NO arithmetic: a mismatch means no box is drawn at all and both numbers are named, because a
 * box drawn over counts that contradict the total is a contradiction presented as data.
 *
 * ## And it refuses to draw when the numbers could not be checked at all
 *
 * `lintReconciliation` answers THREE things, and the third one is the one this block used to
 * swallow: `incomplete` means a datum the sums need (`untieredCount`) is ABSENT, never zero, so the
 * arithmetic is not checkable anywhere the payload left it out. Silence there drew the tidy
 * per-dimension picture for a job nothing had measured, which is the same defect as drawing an
 * absent lint as clean — so the sentence REPLACES the picture: no box, no `encontró N`, and one
 * compact list naming the scopes `missing` names. `ok` means "no mismatch was found" and it is not a
 * statement that the numbers are right, so the two answers must not look alike on screen.
 *
 * A proven `mismatch` still wins over an unchecked sum, and that order is `lintReconciliation`'s
 * (it returns the mismatch before it ever returns `incomplete`), not a second opinion kept here.
 *
 * It reads the state itself rather than taking it as a prop, through the SAME `jobLintPresence` the
 * strip uses: one pure answer, no second opinion to keep in step.
 */
function LintDimensionBoxes({ job }: { job: IngestJob }) {
  // Only a lint this build could READ has per-dimension data to show. An unreadable lint is already
  // declared by the strip above, and repeating its warning here would be two voices for one fact.
  const presence = jobLintPresence(job);
  if (presence !== "clean" && presence !== "reported") return null;

  const reading = readDimensionLint(job.lint);
  // Absent: this build does not carry the field. No block, no statement, no warning.
  if (reading.kind === "absent") return null;

  // The job's own total, read through the SAME guard the presence rule uses rather than off the
  // wire type: it is the number the "nothing was measured" statement has to name once it is not
  // zero, and a number this block cannot read must never be invented here.
  const aggregate = readJobLint(job.lint);
  const jobTotal = aggregate.kind === "reported" ? aggregate.state.findingCount : 0;
  // `{}` beside a non-zero total is ONE fact, said ONCE: no dimension was measured, so the run's
  // findings have no attribution. It is not also a reconciliation failure to declare beside it -
  // two lines about the same numbers are one fact wearing two voices, which is what this fixes.
  const unattributed = reading.kind === "nothing-measured" && jobTotal > 0;

  const reconciliation = lintReconciliation(job);
  const unstamped = reading.kind === "unreadable" ? undefined : reading.unstampedCount;
  /*
    AN ABSENT ENTRY IS NOT A CONTRADICTION ABOUT THE NUMBERS, and the box that owns it has the
    sentence for it.

    A dimension with NO entry while the payload reports others is ARITHMETISED as a zero by
    `lintReconciliation` - the total leg adds up the entries it can see - so a job reporting 8
    findings beside a wiki that accounts for 3 came back as "las dimensiones suman 3, mientras que
    el trabajo informa 8": a claim about counts, when what the payload actually said was that one
    entry is missing. That sentence is not just wrong, it SUPPRESSED the honest one: the boxes are
    withheld on a mismatch, so `No hay entrada para esta dimensión` could never be read.

    So the total leg's mismatch is not declared when an entry is missing, and the picture is drawn -
    with the absent dimension's own `no-entry` box naming it. ONLY the total leg: a bucket that
    provably contradicts the job is evidence about published numbers and still wins.
  */
  const entryAbsent =
    reading.kind === "measured" &&
    reading.dimensions.some((entry) => entry.box.kind === "no-entry") &&
    reading.dimensions.some((entry) => entry.box.kind !== "no-entry");
  const failure =
    reconciliation.kind === "mismatch" &&
    !unattributed &&
    !(entryAbsent && reconciliation.component === "findings")
      ? reconciliation
      : undefined;
  /*
    THE THIRD ANSWER, and it withholds the picture instead of annotating it: a job whose tier
    arithmetic could not be checked may not be drawn as a measured one. The scopes come from
    `missing`, so this component never decides WHICH scope went unmeasured - it repeats what the
    payload left open, one row per scope, and a dimension the payload named keeps the wire's own
    name. `unattributed` stays its own branch, because `{}` with a non-zero total is a different
    fact already stated once above.
  */
  const incomplete = reconciliation.kind === "incomplete" ? reconciliation : undefined;

  /*
    EACH DIMENSION'S FINDINGS PAGE, when the payload ships one.

    Read off the lint key the guards above already accepted - this block only runs when the lint was
    readable - and NOT off the wire type's promise: `DimensionFindings` receives it as `unknown` and
    reads it through its own guards. `undefined` here is a fact of its own (this payload carries no
    list for that dimension), which is why it is passed through instead of defaulting to an empty
    page: an empty page is the shape of "it found nothing", and that is a different claim.
  */
  const findingsByDimension = job.lint?.findingsByDimension;

  /*
    THE RUN RECORDS ARE NOT READ HERE ANY MORE.

    They used to be read, filtered by dimension and mounted under each box, which made a run look
    like a property of the box it sat in - and left a payload carrying `lintRuns` but no `byDimension`
    with no box to draw them in, so its runs disappeared entirely. What ran is a fact about the JOB:
    the records are drawn ONCE by `LintRuns` above, with each record stating its own dimension.
  */

  /*
    THE DECISION'S SENTENCE BELONGS TO THE SECTION, NOT TO A BOX.

    It is a property of the DECISION — only the KG's findings can reject a run — and it used to be
    drawn inside the wiki's box, directly under "Se ejecutó y no encontró nada.", which made an
    empty box read as a broken one: a box whose only other sentence is an admonition about what
    its dimension does NOT do. So it is rendered ONCE, here, and the condition is the same one it
    had inline: the payload must carry a wiki entry and that entry must say `blocked: false`.
    `blocked: true` on the wiki is still the unexpected-payload declaration, and it is drawn in
    the box, because that one is about that payload's entry and not about the decision.

    `failure === undefined` for the same reason the boxes require it: with counts that do not
    close there is no breakdown to comment on, and a gate line beside a refusal to draw the
    breakdown would be a claim about a set this build just said it cannot read.
  */
  const wikiEntry =
    reading.kind === "measured"
      ? reading.dimensions.find((entry) => entry.name === "wiki")
      : undefined;
  const showWikiGate = failure === undefined && incomplete === undefined && wikiEntry?.blocked === false;

  return (
    <section
      className="lint-dimensions"
      aria-label={ingestText("lintPerDimension")}
      data-testid="lint-dimensions"
      /*
        THE `0`/ABSENT DISTINCTION, marked rather than drawn. `0` is a measurement - there are no
        findings without provenance - and an absent field is a different claim: this build does not
        report it. Neither renders a block, so the difference lives here instead of being blurred
        into one silence.
      */
      data-unstamped-count={unstamped === undefined ? "unreported" : String(unstamped)}
      style={{ gridColumn: "1 / -1" }}
    >
      <h3 className="dimension__title">{ingestText("lintPerDimension")}</h3>

      {/*
        THE DECISION LINE, ONCE, AT SECTION LEVEL. Same key, same condition, and never inside a
        box: the box states what its dimension measured, the section states what the decision does
        with it.
      */}
      {showWikiGate && (
        <p className="dimension__hint" data-testid="lint-dimension-gate-wiki">
          {ingestText("wikiGateParticipation")}
        </p>
      )}

      {reading.kind === "unreadable" && (
        <p className="dimension__error" role="alert" data-testid="lint-dimension-unreadable">
          {ingestText("lintDimensionUnreadable")}
        </p>
      )}

      {reading.kind === "nothing-measured" && (
        <p
          className={unattributed ? "dimension__error" : "dimension__message"}
          data-testid="lint-dimension-nothing-measured"
          {...(unattributed ? { role: "alert" as const } : {})}
        >
          {unattributed
            ? ingestText("lintDimensionUnattributed")(jobTotal)
            : ingestText("lintDimensionNothingMeasured")}
        </p>
      )}

      {/*
        The mismatch is stated INSTEAD of the boxes, never beside a partial set: half a breakdown
        is the shape of a claim this build cannot make.
      */}
      {failure !== undefined && (
        <p className="dimension__error" role="alert" data-testid="lint-dimension-mismatch">
          {mismatchSentence(failure)}
        </p>
      )}

      {/*
        THE UNCHECKED SUM, stated instead of the picture it replaces. One sentence, then at most one
        compact row per scope `missing` named: the job aggregate and any dimension whose own
        `untieredCount` is absent. No box, no `encontró N` - and the rows are a list rather than
        prose because a payload can name SEVERAL scopes, and a sentence that guessed one would be a
        claim the payload did not make.
      */}
      {incomplete !== undefined && (
        <>
          <p className="dimension__error" role="alert" data-testid="lint-dimension-incomplete">
            {ingestText("lintIncompleteTiers")}
          </p>
          {incomplete.missing.length > 0 && (
            <ul
              className="dimension__message lint-dimensions__incomplete"
              aria-label={ingestText("lintIncompleteScopesLabel")}
              data-testid="lint-dimension-incomplete-scopes"
            >
              {incomplete.missing.map((datum) => (
                <li key={`${datum.scope}:${datum.field}`} data-scope={datum.scope}>
                  {ingestText("lintIncompleteScopeRow")(datum.scope, datum.field)}
                </li>
              ))}
            </ul>
          )}
        </>
      )}

      {reading.kind === "measured" && failure === undefined && incomplete === undefined && (
        <div className="lint-dimensions__boxes">
          {reading.dimensions.map((entry) => (
            <DimensionLintCard
              key={entry.name}
              entry={entry}
              findingsPage={findingsByDimension?.[entry.name]}
            />
          ))}
        </div>
      )}

      {/*
        The findings with no provenance have their own block, and it appears ONLY when there are
        some: a permanent "0 findings without provenance" line is noise, and a claim about a field
        this build does not report is worse than silence.
      */}
      {unstamped !== undefined && unstamped > 0 && (
        <p className="dimension__hint" data-testid="lint-unstamped">
          {ingestText("lintDimensionUnstamped")(unstamped)}
        </p>
      )}
    </section>
  );
}

/** One dimension's box: the state in words, its buckets, its findings and what it contributed. */
function DimensionLintCard({
  entry,
  findingsPage,
}: {
  entry: DimensionLintEntry;
  /**
   * `lint.findingsByDimension[name]`, or `undefined` when the payload ships no page for it.
   *
   * `unknown`, not `DimensionFindingsPage`: what reaches this prop comes from a payload the compiler
   * has not checked, and the component that draws it is where it is read. Typing it here would put a
   * second, unenforced opinion about the page's shape at the call site.
   */
  findingsPage?: unknown;
}) {
  const { name, box } = entry;
  /*
    THE TITLE NAMES THE PRODUCER, NEVER THE DIMENSION.

    This box used to be titled `wiki`, and that title claimed the wiki LINTER: at ingest only ONE
    wiki rule runs (malformed citations), while the 26 wiki-linter rules run over the whole corpus
    and never during an ingest. A title that reads `wiki` therefore promises coverage this screen
    does not have, which is why the words come from `dimensionBoxTitle(name)` and why the wiki's
    own scope is stated in the box - a name this build cannot describe keeps its raw wire name
    instead of an invented label.
  */
  const boxTitle = ingestText("dimensionBoxTitle")(name);

  /*
    THE ZERO BOX GETS NUMBERS, NOT ONLY PROSE.

    "Se ejecutó y no encontró nada." with no numbers reads flat, and it leaves the reader unable
    to tell "there is nothing" from "nobody told me anything". So a box that RAN and found nothing
    draws the three tiers with explicit zeros, in the SAME format a box with findings uses — one
    row of `HIGH n` parts — and only the presence of the counts differs: findings draw the tiers
    the payload published, a zero draws all three because a zero IS the measurement.

    No colour is invented for the zero tiers. Severity colour is keyed on the `data-threat`
    attribute, and a measured zero is NOT given that attribute at all (see `ThreatRows`): it carries
    `data-threat-zero` and `data-threat-count="0"` instead. So a zero cannot wear HIGH's red, and a
    later rule cannot hand it one by accident, because there is nothing on the element to key on.
  */
  /*
    A BOX THAT PUBLISHED NO BREAKDOWN DRAWS NO TIER ROWS, and `{}` is how this component says
    "there are none to draw". The ABSENCE is not a measurement and it is not drawn as one: the
    reconciliation answers `incomplete` for a dimension that published a count and no buckets, so
    this branch is reached only for a box whose member is `{}` - a published, empty breakdown.
  */
  const tiers =
    box.kind === "found-findings"
      ? box.findingsByThreat ?? NO_PUBLISHED_BUCKETS
      : box.kind === "found-nothing"
        ? NOTHING_FOUND_BUCKETS
        : undefined;

  /*
    A FLOOR IS NOT A VALUE, and this is the state the whole measurement treatment hangs off: the
    producer's record either said the run was cut (`not-measured`, so every number below is a
    MINIMUM), said it measured (`complete`), said the measurement never ran (`not-run`), or was
    absent (`unknown`). Only the floor marks the tiers; each state states itself in a sentence; the
    measurement changes NO count, no state and no reconciliation.

    ONE derivation, in ONE expression: the attribute, the tier marks and the box's own total all
    read THIS value, so a second opinion about how the counts were measured cannot appear anywhere
    else in the box - not above it in the markup, and not below it in the wording.
  */
  const measurementState: MeasurementState = entry.measurement?.kind ?? "unknown";

  /*
    THE COUNT THE FINDINGS PAGE HAS TO ACCOUNT FOR, derived from the box and from nothing else.

    It is computed ONCE because three readers now share it - the index, the contradictions block and
    the page - and three copies of `box.kind === "found-findings" ? box.findingCount : 0` would be
    three chances for one of them to read a count the box never published. A box that did not run or
    was never measured publishes no reliable count, so it passes `0` and the page draws nothing.
  */
  const pageFindingCount = box.kind === "found-findings" ? box.findingCount : 0;
  const floor = measurementState === "not-measured";

  /*
    THE KG'S ROWS, READ ONCE HERE AND SPLIT BY THE SECTION THAT OWNS THEM.

    They used to be read inside the ONE index above both sections, which is exactly what the split
    removes: a row belongs to the block that expands it, so the population is read in one place and
    handed to the two sections. Reading it twice would be two opinions about one list.

    `contradictionRows` is every row a `questions` or `reported` member published; `pageIndexRows`
    is one per entry the findings page published. The collapse (by `findingId`, and by nothing else)
    can only ever fire inside the contradictions slice, because `reported[]` and the page publish no
    id yet, so the flag travels with the rows it describes.

    NOTHING ELSE CHANGES WITH THE MOVE: the order is still `THREAT_ORDER`'s, a `questions` row keeps
    its `findingId` as its identity and its anchor to its own detail, and a `findings` row keeps its
    ordinal as TEXT and no anchor at all (see `kgIndexRows`).
  */
  const kgRows =
    name === "kg"
      ? kgIndexRows({
          contradictions: entry.contradictions,
          pageRows: readKgPageRows(pageFindingCount, findingsPage),
          blockId: contradictionsBlockId(name),
        })
      : undefined;
  const contradictionRows = (kgRows?.rows ?? []).filter((row) => row.source !== "findings");
  const pageIndexRows = (kgRows?.rows ?? []).filter((row) => row.source === "findings");
  const collapsedRows = kgRows?.collapsed ?? false;

  /*
    THE IGNORANCE, MACHINE-READABLE, and it carries the RAW reason instead of a boolean.

    The prose already says "esta compilación no conoce", but words are a channel only a reader can
    use: the sentence and a known one share the same element, class and `data-lint-box`, so nothing
    in the markup distinguishes them and a test can only separate them by matching strings. A
    `data-lint-reason-unknown` flag could not tell a later reader WHICH reason was unrecognised, and
    it would be silently reused the day a fourth known reason joins the union - so the value is the
    reason itself, and its ABSENCE is what says the build knows the reason.
  */
  const unrecognisedReason = unrecognisedLintReason(box);

  return (
    <section
      className="dimension"
      aria-label={boxTitle}
      data-testid={`lint-dimension-box-${name}`}
      data-dimension={name}
      data-lint-box={box.kind}
      /*
        THE MEASUREMENT, AND ONLY WHEN THE BOX DRAWS ONE.

        Three states: `complete`, `not-measured` (a floor) and, when the field is absent, `unknown` -
        absence is NOT `complete`, because an old job says nothing, so the attribute states the
        absence instead of letting a default upgrade it.

        But an attribute may only state a measurement the box actually SHOWS, and only a box that
        states counts draws a measurement at all (see `MeasurementLine`): a `not-run` or `no-entry`
        box carries no measurement wording, so it carries no `data-lint-measurement` either. The
        payload can well have sent one - a `not-measured` reading beside a `skippedReason` is a
        shape the reader keeps - and marking a box with a measurement it never shows is a claim
        nothing on screen can contradict, which is exactly how it would come to be believed.

        Its value is `measurementState` and never a second reading of the wire: one owner of "how
        were these counts measured", so the attribute, the sentence and the tier marks cannot drift.
      */
      {...(tiers === undefined ? {} : { "data-lint-measurement": measurementState })}
      {...(unrecognisedReason === undefined
        ? {}
        : { "data-lint-reason-unknown": unrecognisedReason })}
    >
      {/*
        The name, and NO badge. A verdict badge here would be a per-dimension verdict, and there is
        no such thing on the wire: the verdict is the job's, and this box shows a contribution.
      */}
      <h3 className="dimension__title">{boxTitle}</h3>

      {/*
        THE WIKI'S SCOPE, INSIDE THE BOX AND IN ITS OWN LINE. The title says what runs; this
        sentence says what does NOT, and only the pair keeps the box from being read as the wiki
        linter's verdict. A tooltip would hide it and a footnote would detach it from the box it
        qualifies, so it is a rendered line here - and it is not the decision's sentence, which is
        drawn once at the level of the section (see `LintDimensionBoxes`).

        THE RUN RECORD IS NOT HERE ANY MORE: what ran is a job fact and it is drawn once, above,
        so a box shows its own measurement and its own findings and nothing about execution.
      */}
      {name === "wiki" && (
        <p className="dimension__hint">{ingestText("wikiIngestScope")}</p>
      )}

      {/*
        HOW THE COUNTS WERE MEASURED, drawn only when the box states counts at all: a box that did
        not run has nothing for a measurement to qualify. Three states, three different nodes.
      */}
      {tiers !== undefined && (
        <MeasurementLine dimension={name} measurement={entry.measurement} />
      )}

      <p className="dimension__message" data-testid={`lint-dimension-sentence-${name}`}>
        {dimensionLintSentence(box, measurementState)}
      </p>

      {tiers !== undefined && (
        <ThreatRows
          testidPrefix={`lint-dimension-threat-${name}`}
          counts={tiers}
          floor={floor}
        />
      )}

      {/*
        THE DIMENSION'S OWN `untieredCount`, DECLARED BESIDE THE ROWS AND NOT INSIDE THEM.

        The findings list below is a PAGE the producer caps at 200, so the rows for untiered
        findings may not be in the payload at all - and the number is still the dimension's own
        measurement. So it is drawn HERE, as a declared count: a `0` is a measurement somebody made
        and is drawn too, and an ABSENT field draws nothing, because unknown is not zero. It is
        separate from the rows on purpose: it counts findings, not rows.
      */}
      {box.kind === "found-findings" && box.untieredCount !== undefined && (
        <p
          className="dimension__hint dimension__untiered"
          data-testid={`lint-dimension-untiered-${name}`}
          data-untiered-count={String(box.untieredCount)}
        >
          {ingestText("lintDimensionUntieredDeclared")(box.untieredCount)}
        </p>
      )}

      {/*
        THE KG'S TWO SECTIONS, AND THE WIKI'S SINGLE LIST, FROM ONE COUNT.

        The count is the box's own `findingCount` and it is computed ONCE, so the page, the index and
        the section wrapper cannot read three different numbers for the same page. `not-run` and
        `no-entry` carry no reliable count, which is why the expression is `0` for them: a list under
        a box that says "did not run" would contradict it.

        FOR THE KG the split is WHERE A ROW LIVES: the contradictions block holds the `questions` and
        `reported` rows, and the findings page's own section holds the `findings` rows, with the
        producer's page behind that section's own control. Each section states its OWN count - the
        number of rows it holds, plus that population counted by surface - and no number here is the
        sum of the two sections'. A row says exactly what it said before: its surface, its identity
        (the ordinal as TEXT for a `findings` row, which has no node of its own to land on), its tier
        and its handle.

        FOR THE WIKI nothing changes: it carries no contradictions (the producer judges them in the
        KG), so there is no index to draw and the page keeps the one list it always had.
      */}
      {name === "kg" ? (
        <>
          {/*
            THE ROWS LIVE IN THE SECTION THAT OWNS THEM, and that is the whole split: a
            `questions` or `reported` row is drawn INSIDE the contradictions block, and a
            `findings` row INSIDE the findings page's own section. Each section keeps its own
            control, so the collapse behaviour below is untouched.
          */}
          <DimensionContradictions
            dimension={name}
            reading={entry.contradictions}
            rows={contradictionRows}
            repeated={collapsedRows || kgIndexRepeatsMessage(contradictionRows)}
          />
          {/*
            THE SECTION'S NODE, and it carries the detail key its index rows match. The wrapper is
            here whether or not the page inside it is open - which is exactly why the index states,
            once, that the section is collapsed: a real node is not a visible one.
          */}
          <div
            id={findingsPageSectionId(name)}
            className="dimension__page-findings"
            data-detail-key={FINDINGS_SECTION_DETAIL_KEY}
          >
            <KgIndexSection
              dimension={name}
              testidPrefix={`lint-kg-index-${name}-findings`}
              sectionId={findingsPageSectionId(name)}
              rows={pageIndexRows}
              repeated={kgIndexRepeatsMessage(pageIndexRows)}
            />
            <DimensionFindings
              dimension={name}
              findingCount={pageFindingCount}
              page={findingsPage}
            />
          </div>
        </>
      ) : (
        <DimensionFindings
          dimension={name}
          findingCount={pageFindingCount}
          page={findingsPage}
        />
      )}

      {entry.blocked === true && (
        // The block is its own fact, beside the state rather than instead of it: `blocked` decides
        // nothing about whether this dimension was measured.
        <p className="dimension__error" data-testid={`lint-dimension-blocked-${name}`}>
          {ingestText("lintDimensionBlocked")}
        </p>
      )}

      {/*
        THE WIKI GATE SENTENCE IS NOT HERE ANY MORE. It is a property of the GATE and it is drawn
        once, at the level of the per-dimension section (see `LintDimensionBoxes`): inside a box it
        turned an empty box into a broken one, with an admonition about what its dimension does not
        do as the only other thing it said. The CONDITION did not move: `blocked: false` on the
        wiki still decides it, and `blocked: true` below is still declared unexpected.
      */}
      {name === "wiki" && entry.blocked === true && (
        // A wiki that reports a block is a payload this contract does not describe. Declared, so
        // the reader learns the payload is unexpected - never drawn as the gate line it would
        // contradict, and never passed over in silence.
        <p
          className="dimension__error"
          role="alert"
          data-testid="lint-dimension-wiki-blocked-unexpected"
        >
          {ingestText("wikiBlockedUnexpected")}
        </p>
      )}
    </section>
  );
}

/**
 * ONE SECTION'S ROWS, AND THE SPLIT IS THE WHOLE POINT.
 *
 * ## What was wrong, measured
 *
 * The KG's findings were painted in five places and none of them was the index: three tier rows in
 * the box, the findings page in its own block behind its own door, `questions` and `reported` in a
 * contradictions block further down. So a HIGH that lived only in `contradictions.questions[]` DID
 * render - below the tiers, in a third shape - while the list an operator reads as the index sat
 * collapsed somewhere else. Nothing was missing; nothing was together.
 *
 * ## Each row lives in the section that expands it
 *
 * The rows were then collected into ONE list above both sections, and a row's own section sat
 * somewhere else on the screen: the list said "this is a question" while the question itself was
 * drawn in another block. So this list is drawn PER SECTION and rendered INSIDE it - the `questions`
 * and `reported` rows in the contradictions block, the `findings` rows in the findings page's own
 * section - and each row still names its source in the wire's own vocabulary (`questions`,
 * `reported`, `findings`) and carries the tier the wire gave it. The details each section draws are
 * those rows' EXPANSION and not a second rendering of them: a `questions` row is a CONTROL - an
 * anchor to the detail's id - and the detail carries what only the detail can carry, the message
 * that quotes both assertions verbatim, the tier's row hook and the token's own node.
 *
 * A LIST IS A SECTION'S OWN: `testidPrefix` names it, `rows` is exactly what that section holds, and
 * the count in the header counts THOSE rows - never the two sections added together, which no
 * surface publishes.
 *
 * ## The tier is a ROW fact, and the order is `THREAT_ORDER`'s
 *
 * `threat` belongs to the row, so the row draws it and the LIST is ordered by it - HIGH first, then
 * MEDIUM, then LOW, through `THREAT_ORDER`, which is already the one declaration of that order in
 * this build. There are no sections named HIGH and MEDIUM: a heading per tier would be a second
 * owner of a row-level fact, and two owners drift. The sort is STABLE inside a tier, so the
 * producer's arrival order survives exactly as it does in every other list here.
 *
 * ## A HIGH and a MEDIUM are not the same kind of thing
 *
 * A HIGH can block a run and travels with a `res_` handle; a MEDIUM is informational and carries
 * none. Drawn identically, a MEDIUM would read as a HIGH missing a field. So the row separates them
 * by SHAPE - a solid tier chip against a quiet one, a handle chip against a worded absence - and
 * says it once, above the rows, in `lintKgIndexLegend`. The handle is a mark and never a door: no
 * control here acts on a finding (see the negative pin in the suite).
 *
 * ## The repetition is explained, and identity decides what collapses
 *
 * Rows that share a `findingId` collapse into one, because that id IS identity. Rows that do not -
 * `reported[]` and the findings page publish no id yet - are all drawn, each with its surface, and
 * one line below them says a finding informed by two surfaces is ONE finding. NOTHING is ever
 * collapsed by its text: dropping a row because its message matches another would delete the fact
 * that a second surface informed it, which is the one thing these rows exist to show.
 *
 * ## A real node is not a VISIBLE node, and the `findings` rows are LABELS
 *
 * The `findings` rows named the findings page's wrapper, and that wrapper is in the DOM while the
 * page inside it is not: the page draws its rows behind its own control, which starts closed. So an
 * anchor to it jumped to a node with nothing in it, and - because ONE section accounts for ALL of
 * the page's rows - a real job drew 73 anchors to that same node. The section's own control
 * (`ver findings (73)`) is the door; a row that shares it is not one.
 *
 * SO the `findings` row carries its ordinal as TEXT (`#1` ... `#73`, in render order) and no anchor,
 * while a `questions` or `reported` row keeps its own per-row anchor, because those really do have a
 * node of their own to land on.
 *
 * THE MARKER STILL ANSWERS A DIFFERENT MOMENT: before anything is opened, the row SAYS its detail
 * lives in a section that is closed. This file owns no "is it open" boolean - the marker is read off
 * the control's own `aria-expanded` (see `useSectionOpen`), so it cannot disagree with the control,
 * and it disappears the moment the section opens instead of becoming a permanent label.
 *
 * ## Scannable, not truncated
 *
 * `questions[]` is uncapped ON PURPOSE: 250 HIGH rows is the honest picture of a job with 250
 * blocking questions, and hiding rows to look tidy would hide the one thing that must never be
 * hidden. So nothing here caps, slices or collapses a row - the answer to a long list is a STICKY
 * header and a STATED count at the top of it, on ONE list ordered by `THREAT_ORDER`, with the tier
 * on each row. There are no HIGH and MEDIUM sections (a second owner of a row-level fact) and no
 * truncation sentence, because nothing is truncated.
 */
function KgIndexSection({
  dimension,
  testidPrefix,
  sectionId,
  rows,
  repeated,
}: {
  dimension: DimensionName;
  /**
   * The test-id PREFIX of this list, and it is a prop because there are TWO lists now: the rows of
   * the contradictions section and the rows of the findings section. Each keeps its own ids, so a
   * query can never read one section's population as the other's.
   */
  testidPrefix: string;
  /** The id of the section these rows live IN: the one whose control owns "is it open". */
  sectionId: string;
  /** THIS section's rows, already ordered by `THREAT_ORDER` and numbered by `kgIndexRows`. */
  rows: readonly KgIndexRow[];
  /**
   * Whether the same finding, or the same producer sentence, reached THIS list twice. The notice
   * never merges anything itself: it says what the rows in front of it are, and nothing more.
   */
  repeated: boolean;
}) {
  // The section's own state, OBSERVED and never owned here (see `useSectionOpen`), and the per-source
  // breakdown of the count the header states. Both are read before the early return below, because a
  // hook may not be skipped by a branch.
  const sectionOpen = useSectionOpen(sectionId, dimension);
  const sourceCounts = kgIndexSourceCounts(rows);
  // Whether ANY row here points into a closed section. Read once, for the whole list: it is a fact
  // about the section, and a fact about a section stated once per row is stated once too many.
  const behindControl = rows.some((row) => row.behindControl);

  // Nothing to index: a section whose members published nothing draws no list, not an empty one.
  if (rows.length === 0) return null;

  return (
    <section
      className="kg-index"
      aria-label={ingestText("lintKgIndexTitle")}
      data-testid={testidPrefix}
    >
      {/*
        THE HEADER STICKS, AND THE COUNT IS IN IT - COUNTED BY SURFACE AND NEVER SUMMED.

        A job can publish 250 blocking questions and this list draws every one of them, so the answer
        to length is not a cap - it is a header that stays at the top of the list while the rows
        scroll under it, carrying the numbers the reader needs before scrolling at all.

        AND THE NUMBERS ARE PER SURFACE, one span each, because a section can hold rows from more
        than one surface and the same finding can be published by two of them. One total here would
        count that finding twice and report the sum as a measurement, which is the one number this
        surface may never draw - so `questions: 1` and `reported: 1` are stated, side by side, and no
        node states the `2` they add up to. The section's own population is therefore declared
        surface by surface, and the count of each surface is the number of THAT surface's rows in
        this list.

        STICKINESS IS INLINE, and deliberately: it is the one property of this block the suite pins,
        jsdom applies no external stylesheet, and a rule the tests cannot read is a rule whose removal
        nothing would catch. The paint - the opaque background, the gaps, the padding - stays in
        `styles.css` with the rest of this section.
      */}
      <div className="kg-index__header" style={{ position: "sticky", top: 0, zIndex: 1 }}>
        <h4 className="kg-index__title">{ingestText("lintKgIndexTitle")}</h4>
        <SpacedParts
          as="p"
          className="kg-index__count"
          data-testid={`${testidPrefix}-count`}
        >
          {sourceCounts.map((entry) => (
            <span
              key={entry.source}
              className="kg-index__count-source"
              data-source-count={entry.source}
            >
              {ingestText("lintKgIndexCountBySource")(entry.source, entry.count)}
            </span>
          ))}
        </SpacedParts>

        {/*
          THE MARKER, ONCE, AND NOT ON EVERY ROW. A row whose detail lives in a closed section looks
          identical to one whose detail is text right there, and the header says which it is while it
          is true - where the state belongs, since it is the SECTION's state and not a label on the
          row. Drawn per row it repeated one sentence 232 times for the same fact; drawn here it is
          one sentence for the one list it qualifies. It is GONE the moment the section is open, so
          it cannot become a permanent badge, and it reads the section's own control
          (`useSectionOpen`), so the two cannot disagree.

          OUTSIDE the count paragraph, because the count states a NUMBER and the marker is not one:
          kept inside it, the section's population would read as `findings: 232 detalle en una...`.
        */}
        {behindControl && !sectionOpen && (
          <span
            className="kg-index__collapsed"
            data-testid={`${testidPrefix}-collapsed`}
            data-collapsed-section="true"
          >
            {ingestText("lintKgIndexCollapsedMarker")}
          </span>
        )}
      </div>

      {/* The legend comes before the rows it qualifies, so the handle column is read as a rule. */}
      <p className="dimension__hint kg-index__legend" data-testid={`${testidPrefix}-legend`}>
        {ingestText("lintKgIndexLegend")}
      </p>

      <ul
        className="kg-index__rows"
        aria-label={ingestText("lintKgIndexLabel")}
        data-testid={`${testidPrefix}-rows`}
      >
        {rows.map((row) => (
          <li
            // The RENDER key, not `detailKey`: every `findings` row points at the same section node,
            // so the match half would collide as a key. See `KgIndexRow`.
            key={row.renderKey}
            className="kg-index__row"
            data-testid={`${testidPrefix}-row`}
            data-source={row.source}
            data-detail-key={row.detailKey}
            data-threat={row.threat}
            data-handle={row.token === undefined ? "absent" : "present"}
          >
            <SpacedParts className="kg-index__parts">
              {/*
                THE SOURCE, as a chip and never as a tier: `questions` is where the finding was
                published, `HIGH` is what it is. Two vocabularies, two shapes, so a row cannot be
                read as belonging to a "questions section".
              */}
              <span
                className="kg-index__source"
                data-testid={`${testidPrefix}-source`}
              >
                {ingestText("lintKgIndexSource")(row.source)}
              </span>

              {/*
                THE IDENTITY, AND WHICH KIND OF THING IT IS.

                A `questions` or `reported` row is an ANCHOR: its detail is a node of its own, its id
                written by the same helper the detail writes it with, so the link is navigation
                inside one document and never a request.

                A `findings` row is a LABEL, and it is NOT a door. The page publishes no per-row node
                and no `findingId`, so every such row used to point at the SAME section - a real job
                draws 73 of them, and 73 controls to one destination say nothing about the row they
                sit on. The section below keeps its own control (`ver findings (N)`) as the ONLY way
                in, and this row keeps its ordinal instead of pretending to be one.
              */}
              {row.detailId === undefined ? (
                <span
                  className="kg-index__ordinal"
                  data-testid={`${testidPrefix}-ordinal`}
                >
                  {row.identity}
                </span>
              ) : (
                <a
                  className="kg-index__link"
                  href={`#${row.detailId}`}
                  data-testid={`${testidPrefix}-link`}
                >
                  {row.identity}
                </a>
              )}

              {/* THE TIER, per row and in the union's own spelling: `HIGH` is the only name it has. */}
              {row.threat !== undefined && (
                <span
                  className="kg-index__tier"
                  data-testid={`${testidPrefix}-tier`}
                  data-threat={row.threat}
                >
                  {row.threat}
                </span>
              )}

              {/*
                THE HANDLE COLUMN, and the two kinds of row it separates. A HIGH either carries the
                `res_` handle or declares that it has none (a question keeps its entry after it was
                answered, and the token is gone). A tier that carries no handle BY DESIGN says so in
                words - `informativo, sin handle` - so the absence cannot be read as a field that
                failed to render.
              */}
              <span
                className={
                  row.threat === "HIGH"
                    ? "kg-index__handle"
                    : "kg-index__handle kg-index__handle--informational"
                }
                data-testid={`${testidPrefix}-handle`}
              >
                {row.threat === "HIGH"
                  ? row.token === undefined
                    ? ingestText("lintKgIndexHandleAbsent")
                    : ingestText("lintKgIndexHandle")(row.token)
                  : ingestText("lintKgIndexInformational")}
              </span>
            </SpacedParts>
          </li>
        ))}
      </ul>

      {repeated && (
        <p
          className="dimension__hint kg-index__duplicate"
          data-testid={`${testidPrefix}-duplicate`}
        >
          {ingestText("lintKgIndexDuplicate")}
        </p>
      )}
    </section>
  );
}

/**
 * THE DETAIL KEY OF THE FINDINGS PAGE'S SECTION, and the one node every `findings` row points at.
 *
 * It is a SECTION key and not a per-row one because the page publishes no `findingId` yet: the wrapper
 * is what a `findings` row can honestly claim to match, and giving each such row its own key would
 * name a node that does not exist - which is the defect the anchor half of this file exists to close.
 * The row keeps a separate RENDER key so that matching the same node twice cannot collide as a key.
 */
const FINDINGS_SECTION_DETAIL_KEY = "findings";

/**
 * The per-source breakdown of the index's count, in a FIXED order and with empty sources dropped.
 *
 * The order is the surfaces' own arrival order (`questions`, `reported`, `findings`), never a sort by
 * count: the breakdown is a way to find a row, and a list that reorders itself with the data would
 * make two jobs impossible to compare. A source that published nothing is NOT named with a zero - the
 * index draws no row for it, and a `findings: 0` beside no rows would read as a surface that had
 * something to say and lost it.
 */
function kgIndexSourceCounts(
  rows: readonly KgIndexRow[],
): readonly { readonly source: KgIndexSource; readonly count: number }[] {
  const sources: readonly KgIndexSource[] = ["questions", "reported", "findings"];
  return sources
    .map((source) => ({ source, count: rows.filter((row) => row.source === source).length }))
    .filter((entry) => entry.count > 0);
}

/**
 * WHETHER THE SECTION A ROW POINTS INTO IS OPEN - READ FROM THE CONTROL THAT OWNS THAT STATE.
 *
 * The state is `DimensionFindings`'s `useState`, and it says so to the outside world in exactly one
 * piece of the DOM: the `aria-expanded` on its toggle. So this hook observes THAT ATTRIBUTE and keeps
 * no opinion of its own: it holds a copy that is written by the observer every time the control
 * commits a new value, which is why the marker below cannot outlive the collapse it describes and why
 * opening the section by its own control is the same event as opening it from a row's anchor.
 *
 * AN OBSERVER AND NOT A CLICK LISTENER. A click on the control is only one of the ways the attribute
 * changes - a keyboard activation, a programmatic `.click()` from an anchor, and any future control
 * all reach the same commit - and listening for clicks would have covered exactly one of them.
 * The attribute is observed on the SECTION, but the control it is read FROM is resolved by identity
 * (`sectionControl`), so a second collapsible control inside the section can never be mistaken for
 * the owner of this state.
 * Not observing `childList` is deliberate: the rows appearing inside the section are not a change of
 * "is it open", and observing them would re-render this index on every unrelated commit below it.
 */
function useSectionOpen(sectionId: string, dimension: DimensionName): boolean {
  const [open, setOpen] = useState(false);

  useEffect(() => {
    const section = document.getElementById(sectionId);
    // No section means nothing to observe: a section that draws no control (a refusal is a sentence,
    // not a list) is not open, and no row can point into it either.
    if (section === null) return undefined;

    const read = (): void => {
      const control = sectionControl(section, dimension);
      setOpen(control?.getAttribute("aria-expanded") === "true");
    };

    read();
    const observer = new MutationObserver(read);
    observer.observe(section, {
      attributes: true,
      attributeFilter: ["aria-expanded"],
      subtree: true,
    });
    return () => observer.disconnect();
  }, [sectionId, dimension]);

  return open;
}

/**
 * THE SECTION'S OWN CONTROL, FOUND BY IDENTITY AND NEVER BY ITS ATTRIBUTE.
 *
 * The section owns exactly one thing this index cares about - whether it is open - and it says so
 * on ONE control whose test id is a shared contract (`dimensionFindingsToggleTestId`, imported from
 * the file that draws it). The attribute was the tempting selector and the wrong one: a loose
 * `[aria-expanded]` makes the anchor depend on DOM neighbours it does not own, so the first
 * collapsible control anyone renders inside the section would be the one activated, and the symptom
 * would be reported as "the anchor does nothing". A test id names the control itself, so a decoy
 * cannot capture either half of this pair.
 *
 * resolves the control itself and reads its state; a second selector somewhere else is how the two
 * would drift apart into two opinions about the same section.
 */
function sectionControl(section: HTMLElement, dimension: DimensionName): HTMLElement | null {
  return section.querySelector<HTMLElement>(
    `[data-testid="${dimensionFindingsToggleTestId(dimension)}"]`,
  );
}

/** Where one row of the KG's index came from, in the wire's own vocabulary. */
type KgIndexSource = "questions" | "reported" | "findings";

/**
 * ONE ROW OF THE KG'S INDEX: a POINTER, never a copy of the detail.
 *
 * `identity` is what the row is CALLED on screen; `detailKey` is how the row and its detail node are
 * matched; `detailId` is the id the anchor lands on. They are three things because they answer three
 * questions, and the ONE rule that keeps them in step is that `detailId` is computed by the same
 * helpers the detail's `id` is written with (`questionDetailId`, `reportedDetailId`).
 */
interface KgIndexRow {
  readonly source: KgIndexSource;
  /** The wire's `findingId`, or the INTERIM `<source> #<ordinal>` when the surface publishes none. */
  readonly identity: string;
  /**
   * `data-detail-key`: the row's half of the row-to-detail match, written on the detail's node too.
   *
   * For a `questions` or `reported` row that node is the row's own detail. For a `findings` row it is
   * the page's SECTION wrapper - every such row points into the same node - which is why the row also
   * carries a render key: a match half that repeats must not double as a React key.
   */
  readonly detailKey: string;
  /** A key unique to the ROW. Distinct from `detailKey` only where that half names a shared node. */
  readonly renderKey: string;
  /** The DOM id of the node this row links to, or absent when the row names a shared section. */
  readonly detailId?: string;
  /**
   * Whether that node's CONTENT is drawn behind a control that starts collapsed.
   *
   * A real node is not a visible one: the wrapper exists on mount, the page inside it does not. A
   * section holding any such row is MARKED once, in its header, while that section is closed (see
   * the marker); a row without it is not the reason for a marker, because its detail is text on the
   * page the moment the index is.
   */
  readonly behindControl: boolean;
  /** The tier the wire gave THIS row. Absent only for a page entry that published none. */
  readonly threat: string | undefined;
  /** The wire's handle, when the row is a question that still expects an answer. */
  readonly token: string | undefined;
  /** The producer's id, which is the ONLY identity this surface may collapse a row by. */
  readonly findingId: string | undefined;
  /** The producer's sentence: compared as opaque bytes, and only to NOTICE a repetition. */
  readonly message: string;
}

/**
 * Every row of the KG's index, ordered by `THREAT_ORDER`.
 *
 * THE ORDER IS THE ONE ALREADY DECLARED: `THREAT_ORDER` walks descending severity and this sort
 * reads it, so no second ordering is invented here and no heading partitions the list. A tier this
 * build cannot place sorts LAST and keeps its arrival order - the page section still keeps such a
 * row and names its token, so dropping it from the index would hide a finding it draws.
 *
 * THE COLLAPSE IS BY `findingId` AND NOTHING ELSE. Two questions carrying the same id are one
 * finding published twice; two rows carrying the same sentence are two findings that quote the same
 * assertions, and one of them is the only evidence a second surface reported it.
 */
function kgIndexRows({
  contradictions,
  pageRows,
  blockId,
}: {
  contradictions: DimensionContradictionsReading | undefined;
  pageRows: readonly { readonly message: string; readonly threat: string | undefined }[];
  blockId: string;
}): { readonly rows: readonly KgIndexRow[]; readonly collapsed: boolean } {
  const rows: KgIndexRow[] = [];
  const identified = new Set<string>();
  let collapsed = false;

  const push = (row: KgIndexRow): void => {
    if (row.findingId !== undefined) {
      if (identified.has(row.findingId)) {
        collapsed = true;
        return;
      }
      identified.add(row.findingId);
    }
    rows.push(row);
  };

  /*
    THE LISTS EXIST ONLY ON THE ARMS THAT CARRY THEM.

    `absent` says nothing and `unreadable` is this build failing to read an answer; neither has a
    list, and drawing one either way would answer a question the payload did not.
  */
  if (
    contradictions !== undefined &&
    (contradictions.kind === "evaluated" ||
      contradictions.kind === "unevaluated" ||
      contradictions.kind === "failed")
  ) {
    contradictions.questions.forEach((question, position) => {
      push({
        source: "questions",
        // The wire's own identity, prefix and all. It is REQUIRED on a question, so the row is
        // named by what an answer would be attributable to.
        identity: question.findingId,
        detailKey: `question:${question.findingId}`,
        renderKey: `question:${question.findingId}`,
        detailId: questionDetailId(blockId, position),
        behindControl: false,
        threat: question.threat,
        token: question.token,
        findingId: question.findingId,
        message: question.message,
      });
    });

    contradictions.reported.forEach((finding, position) => {
      push({
        source: "reported",
        // INTERIM. `reported[]` publishes no `findingId` yet, so this row is named by its ordinal -
        // which is not identity and will move when the producer reorders its page. The day the id
        // ships, this line becomes `identity: finding.findingId` and nothing else changes.
        identity: ingestText("lintKgIndexOrdinalIdentity")("reported", position + 1),
        detailKey: `reported:${position}`,
        renderKey: `reported:${position}`,
        detailId: reportedDetailId(blockId, position),
        behindControl: false,
        threat: finding.threat,
        token: undefined,
        findingId: undefined,
        message: finding.message,
      });
    });
  }

  pageRows.forEach((finding, position) => {
    push({
      source: "findings",
      // INTERIM for the same reason, and with one consequence the anchor half used to hide: the
      // page publishes no per-row node, so every one of these rows pointed at the SAME section - 73
      // controls to one destination. The row therefore carries its ordinal as TEXT and no anchor
      // (see `lintKgIndexOrdinal`); the section's own control is the only way in.
      identity: ingestText("lintKgIndexOrdinal")(position + 1),
      detailKey: FINDINGS_SECTION_DETAIL_KEY,
      renderKey: `findings:${position}`,
      // NO `detailId`: there is no node of this row's own to land on, and naming the shared section
      // here is exactly what turned every row into a door to it.
      behindControl: true,
      threat: finding.threat,
      token: undefined,
      findingId: undefined,
      message: finding.message,
    });
  });

  const ordered = rows
    .map((row, arrival) => ({ row, arrival }))
    // Stable BY CONSTRUCTION (`arrival` breaks every tie), so this does not depend on the engine's
    // sort being stable: the producer's order inside a tier is the list's order on screen.
    .sort(
      (a, b) =>
        kgIndexThreatRank(a.row.threat) - kgIndexThreatRank(b.row.threat) || a.arrival - b.arrival,
    )
    .map((entry) => entry.row);

  // THE PAGE'S ORDINALS ARE NUMBERED OVER THE RENDERED ORDER, not over the page's: the page's own
  // position is provisional (a tier split inside the page would print `#7` above `#2`), and this
  // number is what the reader counts on screen. Every other source keeps its own identity.
  let ordinal = 0;
  const numbered = ordered.map((row) =>
    row.source === "findings"
      ? { ...row, identity: ingestText("lintKgIndexOrdinal")(++ordinal) }
      : row,
  );

  return { rows: numbered, collapsed };
}

/**
 * Where one row's tier sits in `THREAT_ORDER`, with everything this build cannot place LAST.
 *
 * The rank is read OFF the declaration and never restated as a literal, so a fourth tier joins the
 * union and lands in its right place with no edit here. `THREAT_ORDER.length` is the "after every
 * known tier" slot, which is also where an absent tier goes: unknown is not LOW.
 */
function kgIndexThreatRank(threat: string | undefined): number {
  if (threat === undefined) return THREAT_ORDER.length;
  const rank = THREAT_ORDER.indexOf(threat as Threat);
  return rank === -1 ? THREAT_ORDER.length : rank;
}

/** Whether two rows carry the same producer sentence. NOTICED and explained, never merged. */
function kgIndexRepeatsMessage(rows: readonly KgIndexRow[]): boolean {
  const seen = new Set<string>();
  for (const row of rows) {
    if (seen.has(row.message)) return true;
    seen.add(row.message);
  }
  return false;
}

/**
 * The page's rows, enumerated for the index and drawn NOWHERE by it.
 *
 * THE PAGE KEEPS ITS OWN SECTION, its own door, its own rows, its own cap and its own refusals: the
 * index only needs to know WHICH findings the page published, so it can give each one a row and a
 * link back to that section. The page's rows are a different population and they are not joined to
 * the contradictions block.
 *
 * THE GUARD IS THE ONE `dimension-findings.tsx` ALREADY APPLIES, restated here and not re-invented.
 * That file is outside this commit's edit surface, so the same page is read twice - once to
 * enumerate these rows, once to draw the section - and two readings can only agree if they check
 * the same fields. So they do: an array of findings, a boolean `truncated`, a finite non-negative
 * `omittedCount`, the two completeness fields agreeing with each other, every entry readable, and
 * the client's invariant `findings.length + omittedCount === findingCount`. A page either reader
 * refuses contributes NO row here, and the section states the refusal in its own words - which is
 * why this function needs no sentence of its own.
 *
 * Only the message and the tier are kept: the row is a pointer, and the rule, the location and the
 * untiered bucket are the page section's business.
 */
function readKgPageRows(
  findingCount: number,
  raw: unknown,
): readonly { readonly message: string; readonly threat: string | undefined }[] {
  // `0` is a measurement and an absent page is not an empty one; neither publishes a row.
  if (findingCount === 0 || raw === undefined) return [];
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return [];

  const { findings: entries, truncated, omittedCount } = raw as Record<string, unknown>;
  if (!Array.isArray(entries)) return [];
  if (typeof truncated !== "boolean") return [];
  if (typeof omittedCount !== "number" || !Number.isFinite(omittedCount) || omittedCount < 0) {
    return [];
  }
  // ONE policy for both directions of the contradiction the producer defines away: declare, never draw.
  if (truncated !== omittedCount > 0) return [];
  if (entries.length + omittedCount !== findingCount) return [];

  const rows: { message: string; threat: string | undefined }[] = [];
  for (const entry of entries) {
    const row = readKgPageRow(entry);
    if (row === undefined) return [];
    rows.push(row);
  }
  return rows;
}

/**
 * One page entry, as far as the index needs it - or `undefined` for one the page section would
 * refuse, so the two readings cannot disagree about whether there is a list.
 *
 * A tier outside `HIGH|MEDIUM|LOW` is KEPT (the page section keeps it too: it draws the raw token in
 * its own bucket), so it is no reason to refuse the page; only a `threat` that is not a string at
 * all is. A blank tier is the wire saying nothing, which is a row without a tier.
 */
function readKgPageRow(
  entry: unknown,
): { readonly message: string; readonly threat: string | undefined } | undefined {
  if (typeof entry !== "object" || entry === null || Array.isArray(entry)) return undefined;
  const { rule, message, threat, file, line } = entry as Record<string, unknown>;

  if (typeof rule !== "string" || rule.trim() === "") return undefined;
  if (typeof message !== "string") return undefined;
  if (threat !== undefined && threat !== null && typeof threat !== "string") return undefined;
  if (file !== undefined && (typeof file !== "string" || file.trim() === "")) return undefined;
  if (line !== undefined && (typeof line !== "number" || !Number.isFinite(line))) return undefined;

  return {
    message,
    threat: typeof threat === "string" && threat.trim() !== "" ? threat : undefined,
  };
}

/** The contradictions block's id, computed in ONE place: two owners of an id are two ids. */
function contradictionsBlockId(dimension: DimensionName): string {
  return `lint-dimension-contradictions-${dimension}`;
}

/** The detail id of one question row, written by the row and read by the index's anchor. */
function questionDetailId(blockId: string, position: number): string {
  return `${blockId}-question-${position}`;
}

/**
 * The detail id of one `reported` row: INTERIM, like its identity. The ordinal is the only handle
 * this build has until `reported[]` publishes a `findingId`.
 */
function reportedDetailId(blockId: string, position: number): string {
  return `${blockId}-reported-${position}`;
}

/** The id of the findings page's own section: what every `findings` row points at. */
function findingsPageSectionId(dimension: DimensionName): string {
  return `lint-dimension-page-findings-${dimension}`;
}

/**
 * THE SEMANTIC CONTRADICTIONS, drawn BESIDE the counts and never inside them.
 *
 * ## Why this block exists at all, and why it is not a fourth tier
 *
 * A contradiction is a QUESTION about two assertions the producer read ("run `npm ci` contradicts
 * run `npm install`"), not a finding with a tier. So it enters `findingCount` in no direction, adds
 * no addend to any bucket, and is read by no reconciliation leg - the arithmetic above is exactly
 * what it was. Throwing the lists into the tier list would have made every one of those numbers a
 * lie, which is why they are here, after the groups, under their own label.
 *
 * ## FOUR STATES, and only `status` tells them apart
 *
 * `evaluated` and the durability arm carry BYTE-IDENTICAL empty lists and mean opposite things, so
 * emptiness decides nothing:
 *
 *   - ABSENT member - the payload says nothing: one sentence that says `desconocido` and draws no
 *     list, because an empty list would be a clearance nobody gave;
 *   - NO `status` - the durability arm: its published lists ARE drawn, under a `desconocido` strip.
 *     Degrade the assertion, never the data - `verificado` and `sin contradicciones` cannot appear
 *     on a record nobody judged;
 *   - `failed` - nothing was judged: the label plus the producer's reason VERBATIM;
 *   - `evaluated` - the answer was made, so empty lists here, and only here, are the verified clear
 *     sentence.
 *
 * ## Both lists are drawn whole, and BOTH caps are declared
 *
 * The client caps nothing: every entry the payload shipped is drawn, each question with its own
 * id and with its `token` WHEN PRESENT - once a human answered, the token is gone and the question
 * is still listed, so its absence is a state and never a deletion. The PRODUCER caps, and it says
 * so twice: `omittedCount` counts the `reported` page, and `omittedQuestions` counts how many
 * MEDIUM questions the questions cap withheld. They are two numbers about two lists, so each gets
 * its own sentence and its own node - one line counting both would report a total nobody measured.
 *
 * The `message` is the producer's own sentence and reaches the screen as bytes: it quotes both
 * assertions, and this build never parses it apart, because splitting prose would answer a claim
 * the producer did not make.
 */
function DimensionContradictions({
  dimension,
  reading,
  rows,
  repeated,
}: {
  dimension: DimensionName;
  /**
   * `entry.contradictions`, ALREADY read by `readDimensionContradictions`.
   *
   * `undefined` is the absent member - a state of its own, never an empty answer - and `unreadable`
   * cannot reach here today (the reader withholds the whole entry), but is drawn as unknown rather
   * than as silence, because silence is the one reading this block exists to refuse.
   */
  reading: DimensionContradictionsReading | undefined;
  /**
   * THIS SECTION'S ROWS: one per entry the `questions` and `reported` members published.
   *
   * They are drawn HERE - inside this block, above the details they point at - because a row belongs
   * to the section that expands it. The order is `THREAT_ORDER`'s and the identity is the wire's own;
   * this component adds no row and drops none.
   */
  rows: readonly KgIndexRow[];
  /** Whether the same finding, or the same sentence, reached this list twice. Explained, not merged. */
  repeated: boolean;
}) {
  const blockId = contradictionsBlockId(dimension);

  if (reading === undefined || reading.kind === "absent" || reading.kind === "unreadable") {
    /*
      ONE SENTENCE AND NO BLOCK: it already carries its own label, so a heading above it would
      repeat the words this sentence opens with. Nothing is listed, because there is nothing to
      list - not even an empty list, which would read as a judged run that found nothing.
    */
    return (
      <p
        className="dimension__hint dimension__contradictions-strip"
        data-testid={blockId}
        data-contradictions={reading === undefined || reading.kind === "absent" ? "absent" : "unreadable"}
      >
        {ingestText("lintContradictionsAbsent")}
      </p>
    );
  }

  /*
    THE ONE RECORD THAT CONTRADICTS ITSELF, and the conclusion it may not draw.

    `questions: []` beside `omittedQuestions > 0` says the list is empty AND that the cap withheld
    questions from it. A renderer must not draw a favourable conclusion from a record whose own
    fields disagree, so this state is NOT `verifiedClear`: the questions member is drawn as unknown,
    with the disagreement named, because an empty list the record itself calls incomplete is not
    evidence of nothing.

    IT IS A GUARD AND NOT A MIGRATION: while the producer's cap exceeds zero, an empty `questions`
    page cannot be produced - the page keeps its entries and declares the rest in
    `omittedQuestions` - so NO existing record renders differently. The shape is `A + U = T` with
    `A = 0` and `U > 0` forcing `T > 0`: the state is arithmetically reachable and not produced.

    EVERY OTHER CASE KEEPS ITS WORDS: `omittedQuestions: 0` is a measured nothing and an ABSENT one
    is its own line, so neither is touched here.
  */
  const questionsCapSelfContradiction =
    reading.kind === "evaluated" &&
    reading.questions.length === 0 &&
    reading.omittedQuestions !== undefined &&
    reading.omittedQuestions > 0;

  /*
    THE CLEAR SENTENCE IS THE ONLY PLACE EMPTINESS IS AN ANSWER, and it needs all three fields
    empty: a page that declared omissions is not a whole page, and saying `verificado` over a
    truncation line would clear findings the payload says it did not send. A record that withheld
    questions from an EMPTY list is exactly such a declaration, which is why it is excluded here
    rather than drawn beside the clear sentence.
  */
  const verifiedClear =
    reading.kind === "evaluated" &&
    reading.questions.length === 0 &&
    reading.reported.length === 0 &&
    reading.omittedCount === 0 &&
    !questionsCapSelfContradiction;

  return (
    <section
      className="dimension__contradictions"
      aria-label={ingestText("lintContradictionsTitle")}
      data-testid={blockId}
      data-contradictions={reading.kind}
    >
      <h4 className="dimension__contradictions-title">
        {ingestText("lintContradictionsTitle")}
      </h4>

      {/* A record with no `status`: the lists below are real, and this is the only verdict it gets. */}
      {reading.kind === "unevaluated" && (
        <p
          className="dimension__contradictions-strip"
          data-testid={`${blockId}-strip`}
          data-contradictions-strip="unknown"
        >
          {ingestText("lintContradictionsUnknown")}
        </p>
      )}

      {/*
        `failed`: the label, then the producer's reason VERBATIM. `SpacedParts` puts a real space
        between the parts, so `textContent` reads as one sentence instead of `No se pudo evaluarla
        credencial...`.
      */}
      {reading.kind === "failed" && (
        <SpacedParts
          as="p"
          className="dimension__contradictions-strip"
          data-testid={`${blockId}-strip`}
          data-contradictions-strip="failed"
        >
          <span>{ingestText("lintContradictionsFailed")}</span>
          <span className="dimension__contradictions-reason">{reading.reason}</span>
        </SpacedParts>
      )}

      {/*
        THE QUESTIONS MEMBER, DRAWN AS UNKNOWN WHEN THE RECORD CONTRADICTS ITSELF: the list is empty
        and the record's own `omittedQuestions` says it withheld some. Its own node and its own
        testid, so it can never be read as the `questions` group's truncation line (that one needs a
        page to truncate) nor as the `reported` cap's, and it replaces the clear sentence instead of
        sitting beside it - a disagreement drawn next to `verificado` is a clearance with a footnote.
      */}
      {questionsCapSelfContradiction && (
        <p
          className="dimension__hint dimension__contradictions-truncation"
          data-testid={`${blockId}-questions-self-contradiction`}
          data-contradictions-self-contradiction="questions"
        >
          {ingestText("lintContradictionsQuestionsSelfContradiction")}
        </p>
      )}

      {verifiedClear && (
        <p
          className="dimension__contradictions-strip"
          data-testid={`${blockId}-strip`}
          data-contradictions-strip="verified"
        >
          {ingestText("lintContradictionsClear")}
        </p>
      )}

      {/*
        THIS SECTION'S ROWS, INSIDE THIS SECTION.

        They used to be lifted into one list above both blocks, so a `questions` row sat above the
        block that expands it and named a section the reader had to scroll to find. The row now lives
        where its detail lives: source chip, identity (the wire's `findingId`, or `reported #N`), tier
        chip and handle, ordered by `THREAT_ORDER` and anchored to the detail below - and the count in
        its own header is the number of rows THIS block holds. `questions` and `reported` are still
        counted separately in that header: two surfaces, two numbers, never one total.
      */}
      <KgIndexSection
        dimension={dimension}
        testidPrefix={`lint-kg-index-${dimension}`}
        sectionId={blockId}
        rows={rows}
        repeated={repeated}
      />

      {/*
        QUESTIONS: THE WHOLE LIST THE PAYLOAD SHIPPED, under a cap that is DECLARED beside it. No
        collapse and no control - every question is drawn, because a client that capped it here
        would hide the one entry a human has to answer, and the producer's own cap is stated rather
        than imitated. The id is the producer's own (`kgf:` prefix included); the token is drawn
        only when the payload still carries it.

        THE TIER IS DRAWN, AND A MEDIUM LEGITIMATELY ARRIVES HERE. This list meant "one entry per
        HIGH" when it was written, so the row could have gone without a tier and nobody would have
        seen it: the producer widened the list to every adjudicable finding, and a MEDIUM travels in
        `questions` AND in `reported` by design. So the row wears the SAME `data-threat` hook and
        the same class the reported rows already wear - `threat` is the closed union this build
        already reads, `HIGH | MEDIUM | LOW`, and rendering a question with no tier at all would be
        a fact we hold and do not show. One palette, never a second one for this list.

        AND THERE IS NO CONTROL HERE BY DESIGN, NOT BY OMISSION. A HIGH is a refusal whose ruling
        does NOT resume the run: `token` is a handle on a run that is already over, and no control
        this block could draw would continue it. A button captioned "answer this and we continue"
        would invent a producer that resumes on an answer, which is a claim the wire never made.
        Inert-by-design and inert-by-accident look identical in a diff, which is why the reason is
        written here and a NEGATIVE PIN beside the token assertions refuses any element, or any
        acting role, that would ever make this block act.
      */}
      {reading.questions.length > 0 && (
        <div className="dimension__contradictions-group">
          <h5 className="dimension__contradictions-heading">
            {ingestText("lintContradictionsQuestionsHeading")(reading.questions.length)}
          </h5>
          {/*
            THE QUESTIONS CAP, DECLARED ON ITS OWN LINE - three states, three screens:

              - `omittedQuestions > 0`  -> a DECLARED truncation naming what is shown and what the
                producer withheld, with its own testid and its own sentence: two caps, two numbers,
                two sentences, and this one never borrows the `reported` line's copy or its slot;
              - `omittedQuestions === 0` -> nothing, because a measured nothing is not a
                truncation and `mostrando 3 de 3` teaches a reader to skip the line that matters;
              - ABSENT -> the not-reported line, in the shape `lintRuns` already uses. The payload
                does not say how many questions were withheld, and silence here would draw a
                capped list as a whole one - the exact defect this block refuses. It must never
                read as "nothing was withheld": that is the `=== 0` state, not this one.
          */}
          {reading.omittedQuestions !== undefined && reading.omittedQuestions > 0 && (
            <p
              className="dimension__hint dimension__contradictions-truncation"
              data-testid={`${blockId}-questions-truncation`}
            >
              {ingestText("lintContradictionsQuestionsTruncated")(
                reading.questions.length,
                reading.omittedQuestions,
              )}
            </p>
          )}
          {reading.omittedQuestions === undefined && (
            <p
              className="dimension__hint dimension__contradictions-truncation"
              data-testid={`${blockId}-questions-not-reported`}
            >
              {ingestText("lintContradictionsQuestionsNotReported")}
            </p>
          )}
          <ul className="dimension__contradictions-rows">
            {reading.questions.map((question, index) => {
              /*
                THE ROW'S OWN ACCESSIBLE NAME, AND WHY A SELF-REFERENCE IS THE HONEST WAY TO GET IT.

                A `listitem` is NOT a name-from-content role: its accessible name is computed from
                `aria-label`/`aria-labelledby` ONLY, and the words inside it - message, id, token -
                never reach the name. Without this reference the visible tier would be text only a
                sighted reader of the rendered DOM could see, which is the defect this row exists to
                close: a reader of the page by voice would still hear a question with no tier.

                Pointing `aria-labelledby` at the row ITSELF makes the row's own RENDERED text its
                name. That is the property worth pinning, and it is not decoration: the name is
                computed from what the row SHOWS, so an `aria-hidden` tier token drops out of it, and
                a tier carried by colour alone leaves nothing to compute from. An authored
                `aria-label="... HIGH"` would read the same today and keep the tier in the name after
                the token was hidden, which is exactly the failure mode being guarded against.

                The id is positional, not the producer's: `findingId` is the row's identity on the
                wire and this is a DOM addressing detail nobody should read as a claim about it.
              */
              const rowId = questionDetailId(blockId, index);
              /*
                THE `li` IS WRITTEN OUT, AND THAT IS THE POINT: ONLY A PLAIN ELEMENT CAN CARRY THE
                `id` + `aria-labelledby` PAIR ABOVE. `SpacedParts` forwards `data-*` and nothing
                else on purpose (it is a mechanism for label/value rows, not a general element), so
                the row builds its own `<li>` and the parts are still separated by `SpacedParts`,
                which is where the separator rule lives. Nothing about the row moved: same class,
                same attributes, same order - plus the two attributes that give it a name.
              */
              return (
                <li
                  // The producer's id is the question's IDENTITY, and the key is ADDRESSING: the id
                  // plus the position, because a payload that repeats an id would otherwise hand two
                  // siblings one key - and React answers that by warning, not by drawing less. The
                  // row still says which finding it is (see `data-question-id` and the index above).
                  key={`question:${index}:${question.findingId}`}
                  id={rowId}
                  aria-labelledby={rowId}
                  className="dimension__contradictions-row"
                  data-testid={`${blockId}-question`}
                  data-detail-key={`question:${question.findingId}`}
                  data-question-id={question.findingId}
                  data-rule={question.rule}
                  // The tier the payload gave THIS question, on the same hook as the reported rows:
                  // `HIGH` while every question was HIGH, `MEDIUM` the day one travels here.
                  data-threat={question.threat}
                >
                  <SpacedParts className="dimension__contradictions-parts">
                    {/*
                      THE TIER, SHOWN AS THE WIRE'S OWN TOKEN - and NOT translated, because `HIGH`
                      is only name that value has: the union, the payload and every other surface say
                      `HIGH`, so a Spanish word here would be an identifier lost. It is rendered
                      from `question.threat` DIRECTLY rather than through a table of labels: the
                      value and the words are then the same thing, so there is nothing to drift from
                      the union the reader types, and a fourth tier reaches this token with no edit.

                      NOT `aria-hidden`, and not a colour: the token IS the tier's visible channel,
                      and the row's accessible name is computed from this text (see above). `data-threat`
                      stays the STYLING hook - the palette below keys on it - so neither channel is
                      asked to carry the other's meaning.
                    */}
                    <span className="dimension__contradictions-tier">{question.threat}</span>
                    <span className="dimension__contradictions-message">{question.message}</span>
                    {/* Verbatim: the id the producer published, prefix and all, never recomposed. */}
                    <span className="dimension__contradictions-id">{question.findingId}</span>
                    {question.token !== undefined && (
                      <span className="dimension__contradictions-token">{question.token}</span>
                    )}
                  </SpacedParts>
                </li>
              );
            })}
          </ul>
        </div>
      )}

      {/*
        `reported`: the CAPPED page, with its cap DECLARED. The line is drawn only when the
        producer omitted something - `mostrando 3 de 3` would be a truncation notice about a list
        nobody truncated, which teaches a reader to skip the line that matters - and it counts
        `reported` only: the questions list declares its own cap in its own sentence above.
      */}
      {reading.reported.length > 0 && (
        <div className="dimension__contradictions-group">
          <h5 className="dimension__contradictions-heading">
            {ingestText("lintContradictionsReportedHeading")(reading.reported.length)}
          </h5>
          {reading.omittedCount > 0 && (
            <p
              className="dimension__hint dimension__contradictions-truncation"
              data-testid={`${blockId}-truncation`}
            >
              {ingestText("lintContradictionsReportedTruncated")(
                reading.reported.length,
                reading.omittedCount,
              )}
            </p>
          )}
          <ul className="dimension__contradictions-rows">
            {reading.reported.map((finding, index) => (
              /*
                THE `li` IS WRITTEN OUT HERE TOO, for one reason: an `id`. `SpacedParts` forwards
                `data-*` and nothing else on purpose, so the element that has to be LINKED TO - the
                detail the index row above points at - is a plain `<li>`, and the parts still go
                through `SpacedParts` inside it. Same class, same attributes, same parts, same
                reading: only the two attributes the link needs are new.

                THE ID IS INTERIM, like the row's identity: `reported[]` publishes no `findingId`, so
                this detail is addressed by the ordinal the payload gave it.
              */
              <li
                key={`reported:${index}:${finding.rule}`}
                id={reportedDetailId(blockId, index)}
                className="dimension__contradictions-row"
                data-testid={`${blockId}-reported`}
                data-detail-key={`reported:${index}`}
                data-rule={finding.rule}
                data-threat={finding.threat}
              >
                <SpacedParts className="dimension__contradictions-parts">
                  <span className="dimension__contradictions-message">{finding.message}</span>
                  <span className="dimension__contradictions-subject">{finding.subject}</span>
                </SpacedParts>
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}

/**
 * HOW A DIMENSION'S COUNTS WERE MEASURED: complete, a FLOOR, not run, or unknown.
 *
 * FOUR STATES, FOUR NODES, and none of them may render another's text:
 *
 *   - `undefined` - the payload does not say. An old job looks exactly like this, so it says it does
 *     NOT KNOW and makes no claim in either direction. It is NOT `complete`, and it gets no mark;
 *   - `complete` - it measured, and the counts are values;
 *   - `not-measured` - the run was cut, so the counts are a FLOOR, and the sentence says why in
 *     prose. The English enum token never reaches the screen: it is mapped to Spanish here;
 *   - `not-run` - the measurement never ran: neither a value nor a floor, so it gets a sentence of
 *     its own and no mark on the numbers. The producer's `detail`, when it sends one, is carried by
 *     the reader and never drawn here: it is free text with no reviewed wording of ours.
 *
 * The nodes carry distinct test ids AND the `data-lint-measurement` hook the box carries, so
 * "absent is not a floor" is measurable rather than a promise - the two states can never share a
 * node, and the box above them says which one it is drawing. Neither the node nor the box's own
 * attribute exists for a box that states no counts: this line is drawn only then, and so is the hook.
 */
function MeasurementLine({
  dimension,
  measurement,
}: {
  dimension: DimensionName;
  measurement: DimensionMeasurement | undefined;
}) {
  const prefix = "lint-dimension-measurement";

  if (measurement === undefined) {
    return (
      <p
        className="dimension__hint"
        data-testid={`${prefix}-unknown-${dimension}`}
        data-lint-measurement="unknown"
      >
        {ingestText("measurementUnknown")}
      </p>
    );
  }

  if (measurement.kind === "complete") {
    return (
      <p
        className="dimension__hint"
        data-testid={`${prefix}-complete-${dimension}`}
        data-lint-measurement="complete"
      >
        {ingestText("measurementComplete")}
      </p>
    );
  }

  if (measurement.kind === "not-run") {
    // The measurement itself never ran. Its own node, so no reader can mistake it for a floor - and
    // it carries no `≥` mark anywhere, because nothing was cut short (see the box above).
    return (
      <p
        className="dimension__hint"
        data-testid={`${prefix}-not-run-${dimension}`}
        data-lint-measurement="not-run"
      >
        {ingestText("measurementNotRun")}
      </p>
    );
  }

  return (
    <p
      className="dimension__message"
      data-testid={`${prefix}-floor-${dimension}`}
      data-lint-measurement="floor"
    >
      {floorSentence(measurement.reason)}
    </p>
  );
}

/**
 * The two reasons the wire publishes, each in the prose that explains WHY these numbers are a floor.
 *
 * A `Record` over the closed union, so a fourth reason is a compile error here rather than a box
 * that reads `undefined`; a reason this build does not know is spelled out raw, because deleting a
 * reported reason hides the one thing the payload was explaining - and translating an unknown token
 * by guessing would be worse than quoting it.
 */
const MEASUREMENT_REASON_PROSE: Record<DimensionMeasurementReason, string> = {
  "lint-failed": ingestText("measurementReasonLintFailed"),
  "lint-timeout": ingestText("measurementReasonLintTimeout"),
};

/** The floor's sentence, with its reason when the payload gave one. Never the enum token. */
function floorSentence(reason: string | undefined): string {
  if (reason === undefined) return ingestText("measurementFloorUnstated");
  const prose = MEASUREMENT_REASON_PROSE[reason as DimensionMeasurementReason];
  return ingestText("measurementFloor")(
    prose ?? ingestText("measurementUnknownReason")(reason),
  );
}

/**
 * The tier rows of one box, in the producer's threat order.
 *
 * ONE mechanism for both cases, so the two can never drift into two formats: a tier is drawn when
 * its count is present, and a box that ran and found nothing presents all three with an explicit
 * zero (see `NOTHING_FOUND_BUCKETS`). The `HIGH`/`MEDIUM`/`LOW` words are the payload's own
 * identifiers and reach the row quoted, never translated.
 *
 * ## `data-threat` is the severity channel, and a ZERO does not get one
 *
 * The stylesheet keys one colour per tier on that attribute (`.lint-tier[data-threat="HIGH"]`),
 * so the attribute IS the tone hook. A measured zero must not wear a severity colour: it carries
 * `data-threat-zero` and `data-threat-count="0"` instead and NO `data-threat`, which is why the
 * tones are chosen in the markup rather than overridden later by a rule - an override would leave
 * the hook in place for the next `<span>` a rule matches.
 *
 * A tier the payload did not publish is never drawn and never given a colour: absent is absent, and
 * a colour with no row under it would be a claim nobody made.
 */
function ThreatRows({
  testidPrefix,
  counts,
  floor,
}: {
  testidPrefix: string;
  counts: Readonly<Partial<Record<Threat, number>>>;
  /** Whether these counts are a MINIMUM because the run was cut. Adds a mark, changes no number. */
  floor?: boolean;
}) {
  return (
    <SpacedParts as="p" className="dimension__hint">
      {/*
        THE ORDER IS THE LIST'S, and it is enforced HERE - in code - rather than by any layout rule:
        `THREAT_ORDER` walks descending severity (HIGH, MEDIUM, LOW) and the filter only REMOVES the
        tiers the payload did not publish, so it can never reorder them. A stylesheet can hide a row
        but cannot move one: the DOM order, which is what a screen reader and a copy-paste carry, is
        fixed at this call site.
      */}
      {THREAT_ORDER.filter((threat) => counts[threat] !== undefined).map((threat) => {
        const count = counts[threat] ?? 0;
        const measuredZero = count === 0;
        return (
          <span
            key={threat}
            className="lint-strip__threat lint-tier"
            data-testid={`${testidPrefix}-${threat}`}
            data-threat-count={String(count)}
            {...(measuredZero
              ? { "data-threat-zero": "true" }
              : { "data-threat": threat })}
            {...(floor === true ? { "data-threat-floor": "true" } : {})}
          >
            {/*
              THE FLOOR'S MARK, on the number itself. `≥2` cannot be read as `2` even by a reader
              who skips the sentence, which is why the mark is here and not only below the row.
            */}
            {floor === true
              ? ingestText("threatRowFloor")(threat, count)
              : ingestText("threatRow")(threat, count)}
          </span>
        );
      })}
    </SpacedParts>
  );
}

/**
 * The three tiers, all measured at zero.
 *
 * `findingCount: 0` on a dimension is a MEASUREMENT, not a silence: the producer looked and found
 * nothing. That is why all three tiers are stated here instead of none, and why the object is
 * frozen and built once rather than at each render.
 */
const NOTHING_FOUND_BUCKETS: Readonly<Partial<Record<Threat, number>>> = Object.freeze({
  HIGH: 0,
  MEDIUM: 0,
  LOW: 0,
});

/**
 * The same shape for a box that published an EMPTY breakdown, and NOT the same fact.
 *
 * A `found-findings` box whose `findingsByThreat` is `{}` reported findings and no per-tier
 * distribution: zero rows to draw, and no tier claimed as zero. Frozen and built once for the same
 * reason as the measured zeros above - and it must never be confused with them, which is why the
 * measured zeros live in their own constant instead of being reused here.
 */
const NO_PUBLISHED_BUCKETS: Readonly<Partial<Record<Threat, number>>> = Object.freeze({});

/**
 * The four reasons a dimension's LINT did not run, each in the operator's own terms.
 *
 * A `Record` over the closed union, so a fifth reason on the wire is a compile error HERE rather than
 * a box that silently reads `undefined`. The words — and why each one sends an operator somewhere
 * different — live in the texts module, one key each.
 *
 * Compile-time completeness is NOT the compatibility property, though: it only says every DECLARED
 * reason has a sentence. What keeps a producer value outside the union from being dropped is the
 * untyped fallback in `dimensionLintSentence`, documented there.
 */
const DIMENSION_LINT_REASON: Record<DimensionLintSkipReason, string> = {
  "not-in-route": ingestText("lintReasonNotInRoute"),
  disabled: ingestText("lintReasonDisabled"),
  declined: ingestText("lintReasonDeclined"),
  "not-attempted": ingestText("lintReasonNotAttempted"),
};

/**
 * The reason spelled out by the producer when this build does NOT recognise it, else `undefined`.
 *
 * ONE predicate, and both the sentence and the attribute read it: a second opinion about whether a
 * reason is known could let the box say "esta compilación no conoce" while the marker claims it does.
 * `Object.hasOwn`, not a bare index or `in`: a producer value like `toString` is inherited junk from
 * the prototype, and treating it as a known reason would render a function into the sentence.
 */
function unrecognisedLintReason(box: DimensionLintBox): string | undefined {
  if (box.kind !== "not-run") return undefined;
  return Object.hasOwn(DIMENSION_LINT_REASON, box.reason) ? undefined : box.reason;
}

/**
 * HOW A DIMENSION'S COUNTS WERE MEASURED, INCLUDING the absence.
 *
 * `DimensionMeasurement["kind"]` is the reader's normalised union - `complete`, `not-measured` (a
 * floor) and `not-run` - so this type follows the ONE reader instead of re-spelling the wire; and
 * `unknown` is the ABSENT field, which is a state and not a missing value: an old job says nothing
 * about how its counts were taken. It is a member of this union rather than `undefined` so every
 * `switch` over it can be exhaustive, and a new status in the producer's record becomes a compile
 * error where the sentences are chosen instead of a silent fallback.
 */
type MeasurementState = DimensionMeasurement["kind"] | "unknown";

/**
 * The sentence for one box, and the ONLY place a state becomes words.
 *
 * A reason this build does not know is spelled out raw rather than dropped: deleting a reported
 * reason over its vocabulary would hide the one thing the payload was trying to explain. Every
 * sentence, including the "No se ejecutó:" prefix, is the texts module's, so no two states can be
 * collapsed by an edit in this file.
 *
 * ## A FLOOR REACHES THE TOTAL TOO, AND SO DOES AN UNKNOWN MEASUREMENT
 *
 * `Se ejecutó y encontró 42 findings.` under a cut run asserted a value, and `Se ejecutó y no encontró
 * nada.` asserted a measured ZERO right below a line that says the recount was cut - the worst of the
 * two, because the zero is the one number a floor cannot support at all. So both counting states have
 * a floored form, the count stays visible in the first, and the second names its zero as a minimum and
 * concludes nothing.
 *
 * AN ABSENT measurement is the same defect on the other absence: nothing says the counts are complete,
 * so stating what the lint FOUND is an exactness claim nobody measured. That is why it does not borrow
 * `complete`'s words either, and why its sentences say only what the job REPORTS - never a find, and
 * never a measured zero. `complete` keeps the exact forms unchanged.
 */
function dimensionLintSentence(box: DimensionLintBox, measurement: MeasurementState): string {
  switch (box.kind) {
    case "not-run": {
      /*
        THE FALLBACK IS THE COMPATIBILITY PROPERTY, not a courtesy for one unknown string.

        The reader stores any non-blank `reason` as a `string`, deliberately wider than the union; this
        dispatch is the ONLY place that wider set is made safe, by spelling an unrecognised value out
        raw instead of dropping it. So "every value the producer emits is handled" holds BY THIS UNTYPED
        BRANCH, NOT BY THE TYPE.

        Narrowing `reason` to the union would not create a bug in today's data - it would DELETE the
        property that makes today's data safe, and the deletion would look like a tidy-up. Anyone who
        narrows it must first PROVE every producer value is in the union; no such proof exists on either
        side today. The test that keeps this branch reachable is not a courtesy for a hypothetical fifth
        value: it is the guarantee for all of them.
      */
      const text = Object.hasOwn(DIMENSION_LINT_REASON, box.reason)
        ? DIMENSION_LINT_REASON[box.reason as DimensionLintSkipReason]
        : ingestText("lintDimensionUnknownReason")(box.reason);
      return ingestText("lintDimensionDidNotRun")(text);
    }
    case "found-nothing":
      return nothingFoundSentence(measurement);
    case "found-findings":
      return foundSentence(box.findingCount, measurement);
    case "no-entry":
      return ingestText("lintDimensionNoEntry");
  }
}

/**
 * The total for a box that RAN and reported NO findings, by how those counts were measured.
 *
 * FOUR forms, because the zero is the number the floor, the non-run and the unknown measurement can
 * support least: `complete` asserts the measured nothing, a floor names its zero as the minimum
 * counted and refuses to conclude, `not-run` refuses to conclude at all (nothing was counted), and
 * unknown reports the zero the payload carries without calling it a measurement.
 */
function nothingFoundSentence(measurement: MeasurementState): string {
  switch (measurement) {
    case "complete":
      return ingestText("lintDimensionFoundNothing");
    case "not-measured":
      return ingestText("lintDimensionFoundNothingFloor");
    case "not-run":
      return ingestText("lintDimensionReportsNothingNotRun");
    case "unknown":
      return ingestText("lintDimensionReportsNothing");
  }
}

/**
 * The total for a box with findings, by how those counts were measured.
 *
 * The COUNT is never dropped - the reader came for it - so each form qualifies the same number:
 * `complete` states it as found, a floor as `al menos`, unknown as reported by the job, and
 * `not-run` as reported by the job with the measurement's absence stated in the same sentence.
 */
function foundSentence(count: number, measurement: MeasurementState): string {
  switch (measurement) {
    case "complete":
      return ingestText("lintDimensionFound")(count);
    case "not-measured":
      return ingestText("lintDimensionFoundFloor")(count);
    case "not-run":
      return ingestText("lintDimensionReportsNotRun")(count);
    case "unknown":
      return ingestText("lintDimensionReports")(count);
  }
}

/**
 * The mismatch, with BOTH numbers, and with the body they belong to.
 *
 * "Inconsistent" alone tells a reader nothing they can act on: the two numbers are the evidence, so
 * `computed` (what the client added up) and `reported` (what the payload claims) are rendered as
 * they are, and the leg that failed is named - the total, or one of the three buckets.
 *
 * `scope` is the THIRD half of that evidence and it used to be dropped: `computed` and `reported`
 * can be a single dimension's own counts, and a sentence that says "el trabajo informa 5" beside a
 * dimension's 5 names the wrong body - the job's total may well be 8 and close. So a scoped failure
 * is stated ABOUT that dimension, and the job's wording is kept only for the job's own failure.
 */
function mismatchSentence(failure: Extract<LintReconciliation, { kind: "mismatch" }>): string {
  if (failure.component === "findings") {
    return ingestText("lintMismatchTotal")(failure.computed, failure.reported, failure.scope);
  }
  return ingestText("lintMismatchBucket")(
    failure.component,
    failure.computed,
    failure.reported,
    failure.scope,
  );
}

/**
 * Every transaction attempt, in order.
 *
 * The pipeline already retries inside the mutation lock; this makes that retry
 * loop visible instead of adding a policy of its own. An attempt with no
 * `endedAt` is in flight; one with `error` rolled back.
 */
function AttemptList({ attempts }: { attempts: IngestDimensionState["attempts"] }) {
  if (attempts.length === 0) {
    return <p className="attempts attempts--empty">{ingestText("noAttempts")}</p>;
  }

  return (
    <ol className="attempts" aria-label={ingestText("attemptsLabel")}>
      {attempts.map((attempt) => {
        const inFlight = attempt.endedAt === undefined;
        const rolledBack = attempt.error !== undefined;
        return (
          <SpacedParts
            as="li"
            key={attempt.attempt}
            className={`attempt${rolledBack ? " attempt--rolled-back" : ""}`}
            data-in-flight={inFlight ? "true" : "false"}
          >
            <span className="attempt__number">#{attempt.attempt}</span>
            {inFlight ? (
              <span className="attempt__state">
                <span className="spinner" aria-hidden="true" />
                {ingestText("attemptInFlight")}
              </span>
            ) : rolledBack ? (
              <span className="attempt__state">{ingestText("attemptRolledBack")}</span>
            ) : (
              <span className="attempt__state">{ingestText("attemptDone")}</span>
            )}
            {rolledBack && <span className="attempt__error">{attempt.error}</span>}
          </SpacedParts>
        );
      })}
    </ol>
  );
}
