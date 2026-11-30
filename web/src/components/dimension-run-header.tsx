/**
 * @file src/components/dimension-run-header.tsx
 * @description ONE dimension's DECLARED RUNS: what ran, over what scope, for how long, over how many
 * rules - and how it ended. One shape for the wiki and for the KG.
 *
 * ## Three invocations of ONE lint, not three systems
 *
 * A job carries 0 to 3 runs: the threat classifier over a document (`page-local`), the KG stack lint
 * inside the transaction, and the wiki corpus lint after the compile (`corpus`). They are the SAME
 * lint invoked over three scopes, which is why they share one record and one renderer: three
 * differently-shaped boxes would say three different things had run.
 *
 * ## THE RUN REPORTS, THE JOB DECIDES
 *
 * A run carries no verdict and no blocking flag, and nothing here derives one. `LintRun` says what
 * ran; whether it blocks the job is `lint.verdict` and `lint.blocked` - the job's decision, published
 * by the producer. Computing "this run blocked" from a run would be a second opinion nobody
 * published, and the surface already has exactly one verdict to keep in step.
 *
 * ## What it draws, and the two things it must never draw
 *
 * Scope, start (and end or duration, whichever the payload published), rule count, and one outcome
 * sentence. Nothing else: `findings` on the record is the run's own count and is deliberately NOT
 * drawn here, because the box above already publishes the dimension's counts and the findings list
 * below publishes the entries - a third number per run would ask a reader to reconcile three
 * measurements nobody reconciled.
 *
 * And it draws NOTHING AT ALL when there is no record: no wrapper, no placeholder, no `data-testid`
 * node. A seam that filled the gap with `corpus` or `0 ms` would manufacture a run the producer never
 * sent, and nothing on screen would let a reader tell it from a reported one.
 *
 * ## A run that did not measure is never drawn as one that measured zero
 *
 * `skipped-budget` and `failed` are not a completed run with nothing found. Each has its OWN sentence
 * (`runOutcomeSkippedBudget`, `runOutcomeFailed`), a failure carries the payload's `reason` verbatim,
 * and an outcome this build cannot translate is declared as unknown rather than read as `completed`.
 * The `data-run-outcome` attribute carries the same fact in the markup, so the state is never only in
 * a sentence.
 *
 * ## The tokens this file does not translate
 *
 * `scope` and `outcome` reach it as strings because `readLintRuns` keeps a token it does not know as
 * itself instead of deleting the run over vocabulary. Dispatch goes through the texts module
 * (`runScopeWord`), and an undescribed token renders exactly as the wire sent it - the same rule
 * `dimensionBoxTitle` applies to a dimension name.
 */

import type { ReactElement } from "react";
import type { DimensionName, LintRun } from "../lib/ingest.ts";
import { ingestText } from "../lib/ingest-texts.ts";
import { SpacedParts } from "./spaced-parts.tsx";

/**
 * The test id prefix of one dimension's run block: the block is
 * `lint-dimension-run-wiki`, and each declared run under it is `...-record`.
 *
 * A prefix and not a bare id, because there is one block per dimension and two blocks sharing an id
 * would make "the run" ambiguous to every query that looks for it.
 */
export const DIMENSION_RUN_TESTID = "lint-dimension-run";

export interface DimensionRunHeaderProps {
  /** The dimension whose box this header sits in. It only names the test ids. */
  readonly dimension: DimensionName;
  /**
   * That dimension's runs, already read by `readLintRuns` and filtered to this dimension.
   *
   * OPTIONAL, and every absence is a fact: `undefined` is a payload that reports no records at all,
   * and `[]` is a job that ran none for this dimension. Both draw nothing - and neither may be
   * drawn as "one run, unknown".
   */
  readonly runs?: readonly LintRun[] | undefined;
}

/**
 * One dimension's declared runs, or nothing at all.
 *
 * The component is a SEAM and it says so by drawing nothing when there is nothing to draw: the call
 * site already exists in the box, so the day the producer's records arrive there is no layout to
 * touch, and until then there is not one node on screen to mistake for a run.
 */
export function DimensionRunHeader({
  dimension,
  runs,
}: DimensionRunHeaderProps): ReactElement | null {
  // No records, or none for this dimension: no wrapper, no "0 runs", no placeholder.
  if (runs === undefined || runs.length === 0) return null;

  return (
    <div
      className="dimension__runs"
      data-testid={`${DIMENSION_RUN_TESTID}-${dimension}`}
      data-run-count={String(runs.length)}
    >
      {/*
        The payload's order is the order: a run's identity here is its position in the list, because
        two invocations of the same lint over the same scope are still two invocations.
      */}
      {runs.map((run, index) => (
        <DeclaredRun key={`${index}:${run.dimension}:${run.scope}`} dimension={dimension} run={run} />
      ))}
    </div>
  );
}

/** One run: the scope it covered, when it ran, how many rules it executed, and how it ended. */
function DeclaredRun({
  dimension,
  run,
}: {
  dimension: DimensionName;
  run: LintRun;
}) {
  const id = (part: string) => `${DIMENSION_RUN_TESTID}-${dimension}-${part}`;

  return (
    <div
      className="dimension__run"
      data-testid={id("record")}
      data-run-scope={run.scope}
      data-run-outcome={run.outcome}
    >
      <SpacedParts as="p" className="dimension__hint">
        <span className="dimension__stage-label">{ingestText("runScopeLabel")}</span>
        <span data-testid={id("scope")}>{ingestText("runScopeWord")(run.scope)}</span>
      </SpacedParts>

      <SpacedParts as="p" className="dimension__hint">
        <span className="dimension__stage-label">{ingestText("runStartedLabel")}</span>
        {/* The instant is the payload's, verbatim: never reformatted, so it cannot disagree. */}
        <time data-testid={id("started")} dateTime={run.startedAt}>
          {run.startedAt}
        </time>
      </SpacedParts>

      {/* An end stamp only when the run published one: absent draws no line, never a placeholder. */}
      {run.endedAt !== undefined && (
        <SpacedParts as="p" className="dimension__hint">
          <span className="dimension__stage-label">{ingestText("runEndedLabel")}</span>
          <time data-testid={id("ended")} dateTime={run.endedAt}>
            {run.endedAt}
          </time>
        </SpacedParts>
      )}

      {/* The producer's own measurement, in the unit it published. Never derived from two stamps. */}
      {run.durationMs !== undefined && (
        <SpacedParts as="p" className="dimension__hint">
          <span className="dimension__stage-label">{ingestText("runDurationLabel")}</span>
          <span data-testid={id("duration")}>{ingestText("runDurationMs")(run.durationMs)}</span>
        </SpacedParts>
      )}

      <SpacedParts as="p" className="dimension__hint">
        <span className="dimension__stage-label">{ingestText("runRulesLabel")}</span>
        <span data-testid={id("rules")}>{ingestText("runRuleCount")(run.rulesRun)}</span>
      </SpacedParts>

      {/*
        ONE SENTENCE PER OUTCOME, and never a shared one: a completed run MEASURED, a run skipped for
        budget was CUT, and a failed run did not finish. A failure is an alert, because it is the
        state a reader has to act on; the other two are statements.
      */}
      <p
        className={run.outcome === "failed" ? "dimension__error" : "dimension__message"}
        data-testid={id("outcome")}
        {...(run.outcome === "failed" ? { role: "alert" as const } : {})}
      >
        {outcomeSentence(run)}
      </p>
    </div>
  );
}

/**
 * How a run ended, in the words the outcome deserves.
 *
 * Three known outcomes, three different sentences, plus one for a word this build does not know -
 * declared rather than read as `completed`, because calling an unknown ending a finished measurement
 * is the silent-zero trap wearing a different word.
 */
function outcomeSentence(run: LintRun): string {
  switch (run.outcome) {
    case "completed":
      return ingestText("runOutcomeCompleted");
    case "skipped-budget":
      return ingestText("runOutcomeSkippedBudget");
    case "failed":
      // The payload's own reason, verbatim: a failure without its reason is a number nobody can act
      // on, and a failure whose reason was dropped is the silent zero this file refuses.
      return run.reason === undefined
        ? ingestText("runOutcomeFailedNoReason")
        : ingestText("runOutcomeFailed")(run.reason);
    default:
      return ingestText("runOutcomeUnknown")(run.outcome);
  }
}
