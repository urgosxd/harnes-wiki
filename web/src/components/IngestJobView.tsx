import {
  COMPILE_STAGES,
  INGEST_STAGES,
  compileBlockedByIngestFailure,
  compileRetryable,
  dimensionOutcomes,
  isCompileSettled,
  isIngestSettled,
  jobLintPresence,
  stageLabel,
  type CompileDimensionState,
  type DimensionOutcomeRecord,
  type DimensionSkipReason,
  type IngestDimensionState,
  type IngestJob,
  type JobLintPresence,
  type LintDecision,
  type Threat,
} from "../lib/ingest.ts";

export interface IngestJobViewProps {
  job: IngestJob;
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
 */
export function IngestJobView({ job }: IngestJobViewProps) {
  const blockedCompile = compileBlockedByIngestFailure(job);
  // The breakdown cards only: the reader has already dropped everything it could not read, and
  // `breakdownOutcomes` drops the names a fixed section owns.
  const breakdown = breakdownOutcomes(job);

  return (
    <section className="job" aria-label={`Ingest job ${job.id}`}>
      <header className="job__header">
        <code className="job__id">{job.id}</code>
        <span className="job__source" title={job.source}>
          {job.source}
        </span>
      </header>

      <div className="job__dimensions">
        {/*
          ORDER IS MEANING, NOT LAYOUT. Ingest, then Compile, then Lint - the pipeline's own
          order, and lint runs after the compile, so its strip renders after it. A later
          refactor that moves the strip above the compile, or floats it beside the phase
          blocks, changes what the surface claims about when a verdict arrived.
        */}
        <section
          className="dimension"
          aria-label="Ingest"
          data-testid="dimension-ingest"
        >
          <h3 className="dimension__title">
            Ingest
            <StatusBadge status={job.ingest.status} settled={isIngestSettled(job.ingest)} />
          </h3>
          <StageRow stage={job.ingest.stage} status={job.ingest.status} />
          <StageStepper
            label="Ingest stages"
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
          aria-label="Compile"
          data-testid="dimension-compile"
        >
          <h3 className="dimension__title">
            Compile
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
          </h3>
          <StageRow stage={job.compile.stage} status={job.compile.status} />
          <StageStepper
            label="Compile stages"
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
              The compile never started: the ingest it depends on failed. Saving the
              source again is what clears this, not waiting.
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
                ? "The source is saved. Only the compile needs a retry."
                : "The source is saved. Re-run the compile to finish the wiki."}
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
          (4) COMPILER DIMENSIONS - their own labelled block, after the three phases.
          Not phases and not lint: the producer's report about outputs. Absent before the run
          settles is legal, so an absent array renders NO block and no warning either - saying
          "no dimensions" would report an absence as a result.
        */}
        {breakdown.length > 0 && (
          <section
            className="compiler-dimensions"
            aria-label="Compiler dimensions"
            style={{ gridColumn: "1 / -1" }}
          >
            <h3 className="dimension__title">Compiler dimensions</h3>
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

/**
 * When the state machine closed, and only when the payload said so.
 *
 * No value, no line: a timestamp the page invented is worse than a missing one, because a
 * reader cannot tell the difference later. The raw value is rendered as it arrived rather
 * than reformatted, so the line cannot disagree with the payload or change with the
 * reader's timezone.
 */
function FinishedAt({ endedAt }: { endedAt: string | undefined }) {
  if (typeof endedAt !== "string" || endedAt === "") return null;
  return (
    <p className="dimension__hint" data-testid="finished-at">
      Closed <time dateTime={endedAt}>{endedAt}</time>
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
  // The per-variant payload, whichever one the entry carried. `status` says which one the wire
  // SENDS; an entry carrying another is still shown rather than deleted over its shape.
  const outcome = dimension.error ?? dimension.summary;

  return (
    <section
      className="dimension"
      aria-label={dimension.name}
      data-testid="dimension-card"
      data-dimension={dimension.name}
    >
      <h3 className="dimension__title">
        {dimension.name}
        {/* This dimension's OWN status, never the job's overall one. */}
        <StatusBadge status={dimension.status} />
      </h3>
      {dimension.reason !== undefined ? (
        <p className="dimension__message" data-testid="dimension-skip-reason">
          {skipReasonText(dimension.reason)}
        </p>
      ) : (
        outcome !== undefined && (
          <p className="dimension__message" data-testid="dimension-outcome">
            {outcome}
          </p>
        )
      )}
    </section>
  );
}

/**
 * Why a dimension did not run, in the words that send an operator somewhere.
 *
 * Four different facts: `not-in-route` is a configuration answer, `disabled` is the service's,
 * `declined` is the caller's, and `not-attempted` is the pipeline admitting it never got there.
 * One shared "skipped" would erase the reason the operator needs in order to act, so the four are
 * never flattened into one sentence.
 */
const SKIP_REASON_TEXT: Record<DimensionSkipReason, string> = {
  "not-in-route": "This dimension does not take part in this ingest's flow.",
  disabled: "The dimension is disabled in this deployment.",
  declined: "The service chose not to run it.",
  "not-attempted": "It was never reached.",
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
 * So a finished job says `final`, not a step name. The stage still matters while the
 * run is live, and it still matters after a FAILURE - knowing it died in embeddings
 * rather than extraction is the useful part - so only `succeeded` is relabelled.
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
    <p className="dimension__stage">
      <span className="dimension__stage-label">{finished ? "Reached" : "Stage"}</span>
      {/* Never blank: "waiting" is a statement, an empty row is a mystery. */}
      <span className="dimension__stage-value" data-testid="stage">
        {finished ? "final" : stageLabel(stage)}
      </span>
    </p>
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
  if (detail.chunks !== undefined) {
    parts.push(`${detail.chunks} ${detail.chunks === 1 ? "chunk" : "chunks"}`);
  }
  if (detail.requests !== undefined) {
    parts.push(`${detail.requests} ${detail.requests === 1 ? "request" : "requests"}`);
  }
  return parts.length > 0 ? `Embedded ${parts.join(" in ")}` : null;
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
          Working — this stage does not report a total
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
          {completed} of {total}
          <span className="progress__pending" aria-live="polite">
            {completed >= total ? " — still working" : ""}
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
          aria-label="Compile progress"
        >
          <span className="progress__fill" style={{ width: `${percent}%` }} />
        </div>
        <p className="progress__label">
          {completed} of {total}
        </p>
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
        <p className="dimension__hint">The stage is not reported for this job.</p>
      )}
      <div className="stage-stepper__steps">
        {stages.map((name) => {
          const isCurrent = name === current;
          return (
            <span
              key={name}
              className={`stage-stepper__step${isCurrent ? " stage-stepper__step--current" : ""}`}
              data-stage={name}
              data-current={isCurrent ? "true" : "false"}
              data-state={isCurrent ? "current" : "neutral"}
              {...(isCurrent ? { "aria-current": "step" as const } : {})}
            >
              {stageLabel(name)}
            </span>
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
 * The per-rule report is not exposed per job: the strip says so in words and links nowhere.
 * `job.lint` is a single key, replaced when a run settles, so there is no history to render.
 */

/** The five states the strip can paint, all of them answered by `jobLintPresence`. */
type LintView = JobLintPresence;

const LINT_STRIP: Record<LintView, { label: string; testid: string; tone: string }> = {
  pending: { label: "pending", testid: "lint-state-pending", tone: "idle" },
  "not-run": { label: "not run", testid: "lint-state-not-run", tone: "idle" },
  clean: { label: "clean", testid: "lint-state-clean", tone: "good" },
  reported: { label: "findings", testid: "lint-state-reported", tone: "warn" },
  unreadable: { label: "unreadable", testid: "lint-state-unreadable", tone: "bad" },
};

/** Three verdicts, three sentences: none may borrow another's words. */
const LINT_VERDICT_TEXT: Record<LintDecision, string> = {
  proceed: "The lint cleared this run to proceed.",
  review: "The lint asks for a human to review this run before it is trusted.",
  dismiss: "The lint dismissed this run, so its results should not be relied on.",
};

/** The order the counts are listed in: the producer's threat order, not a ranking from here. */
const THREAT_ORDER: readonly Threat[] = ["HIGH", "MEDIUM", "LOW"];

/** What the strip says about each state, in words that cannot be mistaken for another state. */
function lintStateBody(display: LintView, findingCount: number | undefined): string {
  switch (display) {
    case "pending":
      return "Lint has not run yet. It is a post-hoc verdict, so it arrives once the ingest closes.";
    case "not-run":
      return "Lint did not run for this job, so nothing here says whether the content would pass it.";
    case "clean":
      return "Lint ran and found nothing to report.";
    case "unreadable":
      return "The lint result for this job could not be read, so nothing here says whether the content would pass it.";
    case "reported": {
      const count = findingCount ?? 0;
      return `Lint ran and reported ${count} ${count === 1 ? "finding" : "findings"}.`;
    }
  }
}

function LintStrip({ job }: { job: IngestJob }) {
  // ONE entry point for the lint state. `jobLintPresence` asks the untyped guard itself, so a
  // garbage payload answers `unreadable` here instead of being laundered into "pending" (on a
  // running job) or "did not run" (on a settled one), and this component has no second opinion
  // to keep in step with it.
  const display = jobLintPresence(job);
  // Only `clean` and `reported` mean the lint was READ, so only then is `job.lint` the readable
  // payload - a verdict, a block and counts. Every other state is the absence or the breakage it
  // is, and nothing here invents either.
  const state = display === "clean" || display === "reported" ? job.lint : undefined;
  const shape = LINT_STRIP[display];

  return (
    <section
      className={`lint-strip lint-strip--${display}`}
      aria-label="Lint"
      data-testid="lint-strip"
      data-lint-state={display}
      style={{ gridColumn: "1 / -1" }}
    >
      <h3 className="dimension__title">
        Lint
        <span className={`badge badge--${shape.tone}`} data-lint-badge={display}>
          {shape.label}
        </span>
      </h3>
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
          Lint blocked this ingest: the run was stopped because of what it found.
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
          <p className="dimension__hint">
            {THREAT_ORDER.filter((threat) => state.findingsByThreat[threat] !== undefined).map(
              (threat) => (
                <span
                  key={threat}
                  className="lint-strip__threat"
                  data-testid={`lint-threat-${threat}`}
                >
                  {threat}: {state.findingsByThreat[threat]}
                </span>
              ),
            )}
          </p>
          <p className="dimension__hint">
            Per-rule detail is not exposed per job; only the totals above are reported here.
          </p>
        </>
      )}
    </section>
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
    return <p className="attempts attempts--empty">No attempts yet.</p>;
  }

  return (
    <ol className="attempts" aria-label="Attempts">
      {attempts.map((attempt) => {
        const inFlight = attempt.endedAt === undefined;
        const rolledBack = attempt.error !== undefined;
        return (
          <li
            key={attempt.attempt}
            className={`attempt${rolledBack ? " attempt--rolled-back" : ""}`}
            data-in-flight={inFlight ? "true" : "false"}
          >
            <span className="attempt__number">#{attempt.attempt}</span>
            {inFlight ? (
              <span className="attempt__state">
                <span className="spinner" aria-hidden="true" />
                in flight
              </span>
            ) : rolledBack ? (
              <span className="attempt__state">rolled back</span>
            ) : (
              <span className="attempt__state">done</span>
            )}
            {rolledBack && <span className="attempt__error">{attempt.error}</span>}
          </li>
        );
      })}
    </ol>
  );
}
