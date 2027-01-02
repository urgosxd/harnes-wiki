/**
 * @file src/components/CompileJobView.tsx
 * @description THE COMPILE JOB'S OWN VIEW - a twin of `IngestJobView`, never a branch inside it.
 *
 * ## Why a twin and not a mode of `IngestJobView`
 *
 * A compile job is a DIFFERENT contract from an ingest job (`odd/tasks/compile-job-consumer.md`,
 * S6 / `## Pair`): its five steps are `wiki`, `kg`, `lintKg`, `lintCorpus`, `prose`; its statuses,
 * `statusReason` and `stalledSince` come from the compile-job route; and its `prose` step publishes
 * a skipped reason and counters of its own. Threading that into `IngestJobView` would have made one
 * component read two payload shapes and guess which one it held. So this file is its own renderer,
 * and `IngestJobView.tsx` is not touched at all.
 *
 * `StatusBadge`, `StageStepper` and the `Lint*` blocks live privately inside `IngestJobView.tsx`, and
 * this feature must not edit that file, so the small presentational pieces this view needs (the
 * status badge and the step row) are declared HERE, locally. The reusable blocks are imported, not
 * copied: `DimensionFindings` for one dimension's findings page, `LintRuns` for the job's declared
 * runs, and `SpacedParts` for every label/value row so nothing is welded.
 *
 * ## The five steps are ALWAYS visible, and absent is a state of its own
 *
 * The view walks `COMPILE_STEP_NAMES` - the contract's order - and never the payload's list, so the
 * five steps are on screen even for a payload that published none of them. A step the payload did
 * not carry, or whose status token the tolerant reader dropped, is drawn with an EXPLICIT absent
 * sentence and NO `data-compile-step-state` attribute: an absent state must never be readable as
 * `ok`, and a state attribute written from a default would be a status nobody published. When a
 * readable status exists, the step node carries `data-compile-step-state="<status>"` beside the
 * word itself, so colour is never the only channel.
 *
 * Each step node carries `data-compile-step="<name>"`. Duplicate entries for one step keep the
 * FIRST readable one: the payload's list is not a sequence of attempts, and picking the last would
 * hide an earlier reported state.
 *
 * ## The `prose` step: status, skipped reason, counters, and where its findings live
 *
 *  - STATUS, like every step (and the absent sentence when unreadable);
 *  - SKIP REASON, drawn only when the step is `skipped`, from the payload's exact string:
 *    `statusReason` first (BOTH wire forms: a plain string, or `{ reason, kind? }`), then
 *    `reasons[]`, then `summary`. The reason node's textContent is that string VERBATIM - never
 *    reworded, never composed, never the object's serialisation. A `skipped` step that published
 *    none of the three draws the "reason not reported" sentence rather than inventing one, and a
 *    step that was NOT skipped draws no skip-reason node at all (its `summary` and `reasons[]` go
 *    to their own nodes instead);
 *  - COUNTERS, every readable entry of the step's `counts` map as label + number, in the payload's
 *    own order and under the producer's own key names (`pagesEvaluated`, `claimsEvaluated`,
 *    `pairsDroppedByCap`, `findingsCreated`, `findingsUpdated`, `errors`, ...). The map arrives
 *    already guarded by
 *    the tolerant reader, which keeps only non-negative integers and drops the rest. A key the
 *    payload did not publish has NO ROW - `0` is a measurement and is only ever drawn when the
 *    payload measured one;
 *  - THE REMINDER: a visible line saying the prose findings stay in «Acciones sobre
 *    contradicciones». The section title is passed in from `lintContradictionsActionsTitle` so the
 *    literal lives in ONE key and this sentence can never drift from the section it names.
 *
 * ## Lint: reuse, and never fabricate a `findingCount`
 *
 * `DimensionFindings` requires the dimension's AUTHORITATIVE `findingCount`
 * (`lint.byDimension[name].findingCount`). A dimension whose count the payload did not publish is
 * SKIPPED, even when a page arrived: inventing the count (0, or the page's length) would state a
 * number nobody measured, and dropping the page silently would hide what the payload sent -
 * skipping the dimension is the one honest option, and the page then surfaces again the day the
 * count does.
 *
 * `LintRuns` is mounted only when the lint carries a READABLE, non-empty `lintRuns` list, read
 * through the same guard-first reader `LintRuns` itself uses (`readLintRuns`). Today the tolerant
 * compile-job reader keeps only `byDimension`/`findingsByDimension` on `lint`, so no job it reads
 * carries runs and `LintRuns` stays unmounted - the gate is here so the plumbing is already right
 * when the reader retains them.
 *
 * ## The job's own lines: id, status, statusReason, stalledSince
 *
 * The root is `data-testid="compile-job-view"`, carrying the job id in a `<code>`, the readable
 * JOB status (`queued|running|done|partial|failed|busy`, never a step-only token) or the explicit
 * absent sentence - never a fabricated token - with `data-terminal` on the job status token from
 * the shared terminal set (`done|partial|failed|busy`), `statusReason` in both wire
 * forms (the `reason` verbatim, the optional `kind` in its own node, never welded into the reason),
 * and `stalledSince` as a `<time>` stamp verbatim. The job's `summary`, `counts` and `reasons`
 * render only when published, with the same no-fabrication rule as the step counters.
 *
 * ## A withheld job points to the quarantine section
 *
 * A withheld compile job ends `failed` with a `statusReason` whose sentence starts with the host's
 * stable prefix `The compile was WRITTEN, not rolled back:` (the payload carries no structured
 * code). When that exact prefix opens the reason, the view draws a visible notice naming the
 * quarantine section through `lintContradictionsActionsQuarantineTitle` and linking to the DOM id
 * exported once by `contradiction-actions.tsx` (`CONTRADICTION_ACTIONS_QUARANTINE_ID`). The
 * `statusReason` itself stays verbatim and no served contract changes.
 *
 * `runningJob` (optional, asymmetric on purpose: the selected job is required) is a live job the
 * parent passes beside the selected one; it renders one row carrying its id and readable status,
 * and nothing at all when it is omitted.
 *
 * ## No literal user-facing strings live here
 *
 * Every sentence comes from `ingest-texts.ts` through `ingestText(...)`, which is a compile error
 * for a missing key. Wire vocabulary (`wiki`, `kg`, `corpus`, `lint`, the status tokens, the
 * counter keys, a job id) is data from the payload and is drawn verbatim, which is the glossary
 * rule the rest of this surface follows.
 */

import type { ReactElement } from "react";
import {
  COMPILE_JOB_TERMINAL_STATUSES,
  COMPILE_STEP_NAMES,
  type CompileCounts,
  type CompileJob,
  type CompileJobLint,
  type CompileJobStatus,
  type CompileStatusReason,
  type CompileStatusReasonKind,
  type CompileStep,
  type CompileStepName,
  type CompileStepStatus,
} from "../lib/compile-job.ts";
import { DIMENSIONS, readLintRuns } from "../lib/ingest.ts";
import { ingestText } from "../lib/ingest-texts.ts";
import { CONTRADICTION_ACTIONS_QUARANTINE_ID } from "./contradiction-actions.tsx";
import { DimensionFindings } from "./dimension-findings.tsx";
import { LintRuns } from "./lint-runs.tsx";
import { SpacedParts } from "./spaced-parts.tsx";

export interface CompileJobViewProps {
  /**
   * The compile job being shown, as the tolerant reader handed it over. Only `jobId` is required;
   * every other member is absent when the payload carried none we could read.
   */
  job: CompileJob;
  /** The job currently running, when the parent knows of one; rendered as one row and omitted otherwise. */
  runningJob?: CompileJob;
}

/** THE ROOT TEST ID of the view, written once so a test or a parent never spells it twice. */
export const COMPILE_JOB_VIEW_TESTID = "compile-job-view";

/**
 * THE STABLE PREFIX of the host's withheld statusReason. A withheld compile job ends `failed` with
 * a reason sentence opening with this exact prefix; the payload has no structured code, so the
 * prefix is the only signal. It is the host's wire sentence and stays untranslated.
 */
const WITHHELD_STATUS_REASON_PREFIX = "The compile was WRITTEN, not rolled back:";

/**
 * The compile job, rendered as its own view.
 *
 * The root is `compile-job-view`; every section below is scoped to it, so the live-job row and the
 * lint section are found inside one node and never by a loose document query.
 */
export function CompileJobView({ job, runningJob }: CompileJobViewProps): ReactElement {
  const reason =
    job.statusReason === undefined
      ? undefined
      : {
          text: statusReasonText(job.statusReason),
          kind: statusReasonKind(job.statusReason),
        };
  const withheld =
    reason !== undefined && reason.text.startsWith(WITHHELD_STATUS_REASON_PREFIX);
  const quarantineTitle = ingestText("lintContradictionsActionsQuarantineTitle");

  return (
    <div className="compile-job" data-testid={COMPILE_JOB_VIEW_TESTID}>
      <div className="compile-job__header">
        <h2 className="dimension__title">{ingestText("compileJobTitle")}</h2>

        <SpacedParts as="p" className="dimension__hint">
          <span className="dimension__stage-label">{ingestText("compileJobIdLabel")}</span>
          {/* The id is the payload's value verbatim; `<code>` marks it as an identifier. */}
          <code data-testid="compile-job-id">{job.jobId}</code>
        </SpacedParts>

        <SpacedParts as="p" className="dimension__hint">
          <span className="dimension__stage-label">{ingestText("compileJobStatusLabel")}</span>
          {/*
            A readable status is drawn as its own token beside its colour; an absent one states the
            absence and writes NO `data-status`, so nothing can read a missing token as a state.
          */}
          {job.status === undefined ? (
            <span className="dimension__stage-value" data-testid="compile-job-status">
              {ingestText("compileJobStatusNotReported")}
            </span>
          ) : (
            <StatusToken
              status={job.status}
              testId="compile-job-status"
              terminal={COMPILE_JOB_TERMINAL_STATUSES.has(job.status)}
            />
          )}
        </SpacedParts>

        {reason !== undefined && (
          <SpacedParts as="p" className="dimension__hint">
            <span className="dimension__stage-label">
              {ingestText("compileJobStatusReasonLabel")}
            </span>
            {/* The reason VERBATIM; the kind, when the wire named one, in its own node. */}
            <span data-testid="compile-job-status-reason">{reason.text}</span>
            {reason.kind !== undefined && (
              <span
                className="dimension__hint"
                data-status-reason-kind={reason.kind}
                data-testid="compile-job-status-reason-kind"
              >
                {reason.kind}
              </span>
            )}
          </SpacedParts>
        )}

        {withheld && (
          /*
            THE NOTICE BESIDE A WITHHELD STATUS REASON: visible, naming the quarantine section
            from its one key, and a native anchor to the section's exported DOM id. The status
            reason above stays verbatim; nothing here rewords it.
          */
          <p className="dimension__message" data-testid="compile-job-quarantine-notice">
            {ingestText("compileJobQuarantineNotice")(quarantineTitle)}{" "}
            <a href={`#${CONTRADICTION_ACTIONS_QUARANTINE_ID}`}>
              {ingestText("compileJobQuarantineLinkLabel")(quarantineTitle)}
            </a>
          </p>
        )}

        {job.stalledSince !== undefined && (
          <SpacedParts as="p" className="dimension__hint">
            <span className="dimension__stage-label">
              {ingestText("compileJobStalledSinceLabel")}
            </span>
            {/* The instant verbatim: never reformatted, so it cannot disagree with the payload. */}
            <time data-testid="compile-job-stalled-since" dateTime={job.stalledSince}>
              {job.stalledSince}
            </time>
          </SpacedParts>
        )}

        {job.summary !== undefined && (
          <p className="dimension__message" data-testid="compile-job-summary">
            {job.summary}
          </p>
        )}

        {job.counts !== undefined && (
          <CountList
            counts={job.counts}
            listTestId="compile-job-counts"
            rowTestId="compile-job-count"
          />
        )}

        {job.reasons !== undefined && job.reasons.length > 0 && (
          <ul className="compile-job__reasons" data-testid="compile-job-reasons">
            {job.reasons.map((entry, index) => (
              <li
                className="dimension__message"
                key={`${index}:${entry}`}
                data-testid="compile-job-reason"
              >
                {entry}
              </li>
            ))}
          </ul>
        )}
      </div>

      {runningJob !== undefined && (
        <SpacedParts as="p" className="dimension__hint" data-testid="compile-running-job">
          <span className="dimension__stage-label">{ingestText("compileJobRunningLabel")}</span>
          <code data-testid="compile-running-job-id">{runningJob.jobId}</code>
          {runningJob.status === undefined ? (
            <span data-testid="compile-running-job-status">
              {ingestText("compileJobStatusNotReported")}
            </span>
          ) : (
            <StatusToken
              status={runningJob.status}
              testId="compile-running-job-status"
              terminal={COMPILE_JOB_TERMINAL_STATUSES.has(runningJob.status)}
            />
          )}
        </SpacedParts>
      )}

      <section
        className="compile-job__steps"
        aria-label={ingestText("compileJobStepsHeading")}
        data-testid="compile-job-steps"
      >
        <h3 className="dimension__title">{ingestText("compileJobStepsHeading")}</h3>
        {/*
          THE CONTRACT'S ORDER, not the payload's: all five steps are always drawn, and a step the
          payload did not publish becomes an explicit absent state inside `StepNode`.
        */}
        {COMPILE_STEP_NAMES.map((name) => (
          <StepNode key={name} name={name} step={stepOf(job, name)} />
        ))}
      </section>

      <LintSection lint={job.lint} />
    </div>
  );
}

/**
 * ONE STEP OF THE JOB: its name, its readable state (or the absent sentence), its skipped reason
 * when it was skipped, its summary and reasons when it was not, its counters, and - for `prose` -
 * the reminder about where the prose findings stay.
 *
 * The node carries `data-compile-step="<name>"`, and `data-compile-step-state="<status>"` ONLY
 * when a readable status exists: an attribute written from a default would be a state nobody
 * published, and an absent one must never be readable as `ok`.
 */
function StepNode({ name, step }: { name: CompileStepName; step: CompileStep | undefined }) {
  const status = step?.status;
  const skipped = status === "skipped";
  // Only a skipped step gets the skip-reason block; a non-skipped step's own `summary`/`reasons`
  // go to their own nodes below instead of being mislabelled as a skip reason.
  const skipReasons = skipped && step !== undefined ? skipReasonsOf(step) : [];
  const summary = skipped ? undefined : step?.summary;
  const reasons = !skipped && step?.reasons !== undefined && step.reasons.length > 0
    ? step.reasons
    : undefined;
  const id = (part: string) => `compile-step-${name}-${part}`;

  return (
    <div
      className="compile-step"
      data-compile-step={name}
      data-testid={`compile-step-${name}`}
      {...(status === undefined ? {} : { "data-compile-step-state": status })}
    >
      <SpacedParts as="p" className="dimension__hint">
        <span className="dimension__stage-label">{ingestText("compileJobStepLabel")}</span>
        <span className="compile-step__name" data-testid={id("name")}>
          {name}
        </span>
        <span className="dimension__stage-label">{ingestText("compileJobStepStateLabel")}</span>
        {status === undefined ? (
          <span className="compile-step__absent" data-testid={id("state")}>
            {ingestText("compileJobStepStateNotReported")}
          </span>
        ) : (
          <StatusToken status={status} testId={id("state")} />
        )}
      </SpacedParts>

      {skipped && (
        <div className="compile-step__skip-reason" data-testid={id("skip-reason-block")}>
          <p className="dimension__stage-label">
            {ingestText("compileJobStepSkipReasonLabel")}
          </p>
          {skipReasons.length > 0 ? (
            skipReasons.map((reason, index) => (
              /* The reason string alone in its own node, verbatim: never composed, never trimmed. */
              <p
                className="dimension__message"
                key={`${index}:${reason}`}
                data-testid={id("skip-reason")}
              >
                {reason}
              </p>
            ))
          ) : (
            /* Skipped and nothing published: the absence is stated, never filled with a guess. */
            <p className="dimension__hint" data-testid={id("skip-reason-absent")}>
              {ingestText("compileJobStepSkipReasonNotReported")}
            </p>
          )}
        </div>
      )}

      {summary !== undefined && (
        <p className="dimension__message" data-testid={id("summary")}>
          {summary}
        </p>
      )}

      {reasons !== undefined && (
        <ul className="compile-step__reasons" data-testid={id("reasons")}>
          {reasons.map((reason, index) => (
            <li
              className="dimension__message"
              key={`${index}:${reason}`}
              data-testid={id("reason")}
            >
              {reason}
            </li>
          ))}
        </ul>
      )}

      {step?.counts !== undefined && (
        <CountList counts={step.counts} listTestId={id("counts")} rowTestId={id("count")} />
      )}

      {name === "prose" && (
        /*
          THE REMINDER, ALWAYS VISIBLE on the prose step - even when the payload published no prose
          step at all. The section title is passed in from its one key, so the sentence and the
          section it names cannot drift apart.
        */
        <p className="dimension__hint" data-testid="compile-step-prose-notice">
          {ingestText("compileJobProseFindingsNotice")(
            ingestText("lintContradictionsActionsTitle"),
          )}
        </p>
      )}
    </div>
  );
}

/**
 * THE LINT HALF OF A COMPILE JOB: one `DimensionFindings` per dimension with a READABLE
 * `findingCount`, and `LintRuns` when the lint carries readable runs.
 *
 * No count, no section: a dimension whose `byDimension[name].findingCount` the payload did not
 * publish is SKIPPED rather than given an invented count, even when a page arrived for it. The
 * page is not dropped from the payload - it simply stays unrendered until its count does, which is
 * the one honest reading of a page with no total to reconcile against.
 *
 * `LintRuns` reads its own preconditions (through the same guard-first reader), and this gate
 * mounts it only when a READABLE, non-empty `lintRuns` list exists; today the tolerant compile-job
 * reader keeps no `lintRuns` on `lint`, so a read job mounts no runs and none are fabricated.
 */
function LintSection({ lint }: { lint: CompileJobLint | undefined }) {
  if (lint === undefined) return null;

  const dimensions = DIMENSIONS.flatMap((dimension) => {
    const count = lint.byDimension?.[dimension]?.findingCount;
    if (typeof count !== "number") return [];
    return [{ dimension, count, page: lint.findingsByDimension?.[dimension] }];
  });

  const runs = readLintRuns(lint);
  const hasRuns = runs.kind === "runs" && runs.runs.length > 0;
  if (dimensions.length === 0 && !hasRuns) return null;

  return (
    <section
      className="compile-job__lint"
      aria-label={ingestText("compileJobLintHeading")}
      data-testid="compile-job-lint"
    >
      <h3 className="dimension__title">{ingestText("compileJobLintHeading")}</h3>
      {dimensions.map(({ dimension, count, page }) => (
        <DimensionFindings
          key={dimension}
          dimension={dimension}
          findingCount={count}
          {...(page === undefined ? {} : { page })}
        />
      ))}
      {hasRuns && <LintRuns lint={lint} />}
    </section>
  );
}

/**
 * ONE COUNTS MAP, one row per published entry, in the payload's own order and under the producer's
 * own key names.
 *
 * A map with no entries draws nothing at all - no wrapper, no placeholder - and a key the payload
 * did not publish has no row: `0` is a measurement, so it is only ever drawn when the payload
 * measured one. The row carries the key and the number as data attributes too, so the number is
 * never only inside a sentence.
 */
function CountList({
  counts,
  listTestId,
  rowTestId,
}: {
  counts: CompileCounts;
  listTestId: string;
  rowTestId: string;
}) {
  const entries = Object.entries(counts);
  if (entries.length === 0) return null;

  return (
    <ul className="compile-job__counts" data-testid={listTestId}>
      {entries.map(([key, value]) => (
        <li
          className="dimension__hint"
          key={key}
          data-testid={rowTestId}
          data-count-key={key}
          data-count-value={String(value)}
        >
          {ingestText("compileJobCountRow")(key, value)}
        </li>
      ))}
    </ul>
  );
}

/**
 * A READABLE STATUS TOKEN as a badge.
 *
 * The word itself is the only carrier of meaning; colour is a tone and never the only channel.
 * `data-status` carries the token beside the visible word. This is the local duplication the
 * twin's lead accepted, rather than importing `StatusBadge` out of `IngestJobView.tsx` (which this
 * feature must not edit).
 */
function StatusToken({
  status,
  testId,
  terminal,
}: {
  status: CompileJobStatus | CompileStepStatus;
  testId: string;
  /** Present on the job's own status token: whether the job-status vocabulary calls it terminal. */
  terminal?: boolean;
}) {
  return (
    <span
      className={`badge badge--${statusTone(status)}`}
      data-status={status}
      {...(terminal === undefined ? {} : { "data-terminal": String(terminal) })}
      data-testid={testId}
    >
      {status}
    </span>
  );
}

/**
 * Tone, not meaning - one arm per job AND step status token with NO `default`, so a status added to
 * either vocabulary without a tone is a compile error rather than a silently idle badge.
 */
function statusTone(status: CompileJobStatus | CompileStepStatus): string {
  switch (status) {
    case "ok":
    case "done":
    case "skipped":
      return "good";
    case "warning":
    case "partial":
    case "busy":
      return "warn";
    case "failed":
      return "bad";
    case "running":
      return "active";
    case "queued":
      return "idle";
  }
}

/**
 * THE SKIPPED REASON OF ONE STEP, from whichever carrier the payload published: `statusReason`
 * (BOTH wire forms - a plain string, or `{ reason, kind? }`), then `reasons[]`, then `summary`.
 *
 * ONE carrier is read, the FIRST the payload carries: the three are alternative spellings of one
 * statement, not three statements, and merging them would print the same reason twice in different
 * wording. The empty list means the payload published none of them, which the caller draws as the
 * "not reported" sentence instead of inventing a reason.
 */
function skipReasonsOf(step: CompileStep): readonly string[] {
  if (step.statusReason !== undefined) return [statusReasonText(step.statusReason)];
  if (step.reasons !== undefined && step.reasons.length > 0) return step.reasons;
  if (step.summary !== undefined) return [step.summary];
  return [];
}

/** The reason string of a `statusReason` in EITHER wire form; never its serialisation. */
function statusReasonText(reason: CompileStatusReason): string {
  return typeof reason === "string" ? reason : reason.reason;
}

/** The optional `kind` of an object-shaped `statusReason`, or `undefined` for the string form. */
function statusReasonKind(reason: CompileStatusReason): CompileStatusReasonKind | undefined {
  return typeof reason === "string" ? undefined : reason.kind;
}

/**
 * The step a payload published under `name`, or `undefined` when it published none.
 *
 * The FIRST readable entry wins: duplicates are not attempts, and reading the last would hide an
 * earlier reported state behind a later one.
 */
function stepOf(job: CompileJob, name: CompileStepName): CompileStep | undefined {
  return job.steps?.find((step) => step.name === name);
}
