/**
 * @file src/components/lint-runs.tsx
 * @description THE JOB'S DECLARED RUNS: what ran, over what scope, for how long, over how many
 * rules, what each run reported, and how it ended.
 *
 * ## What ran is information about the JOB, not about a box
 *
 * A job carries 0 to 3 invocations of ONE lint: the threat classifier over a document
 * (`page-local`), the KG stack lint inside the transaction, and the wiki corpus lint after the
 * compile (`corpus`). Three invocations of the same lint, which is why they share one record and
 * one renderer.
 *
 * It used to be rendered INSIDE each dimension's box, filtered by dimension. That was the wrong
 * home, and the reason is conceptual rather than cosmetic: a run covers a SCOPE, and one of those
 * scopes is the whole corpus - a run that belongs to no box at all. Filing runs under boxes meant a
 * payload carrying runs but no per-dimension breakdown had nowhere to draw them, so the runs simply
 * disappeared. So they live here: ONE block for the job, rendered once, and every record carries
 * the dimension it covered as a FIELD it states itself. No filtering, no cross-attribution, no
 * guess about which box a corpus run belongs to.
 *
 * ## THE RUN REPORTS, THE JOB DECIDES
 *
 * A run carries no verdict and no blocking flag, and nothing here derives one. `LintRun` says what
 * ran; whether it blocks the job is `lint.verdict` and `lint.blocked` - the job's decision,
 * published by the producer and drawn by the strip above. Computing "this run blocked" from a run
 * would be a second opinion nobody published.
 *
 * ## A run's findings are THAT RUN's, and the label says so
 *
 * `findings` on the record is what this invocation reported. `lint.byDimension[name].findingCount`
 * is what the dimension found over possibly SEVERAL runs. They answer different questions, so this
 * block does NOT reconcile them, does not warn when they differ and does not derive one from the
 * other: the label and the block's scope sentence state which number is which instead.
 *
 * ## What it draws, and the two things it must never draw
 *
 * Dimension, scope, start (and end or duration, whichever the payload published), rule count, the
 * run's own findings and one outcome sentence.
 *
 * And for an EMPTY list it draws NOTHING AT ALL - no wrapper, no placeholder, no `data-testid` node -
 * because a seam that filled the gap with `corpus` or `0 ms` would manufacture a run the producer
 * never sent, and nothing on screen would let a reader tell it from a reported one. `[]` IS a report:
 * a ledger that exists and is empty, and an empty ledger has nothing in it to draw.
 *
 * AN OMITTED `lintRuns` IS A DIFFERENT FACT, and it states itself in ONE compact dim line: the member
 * absent means this record does not say, not that there were none. Drawing the two alike - as this
 * block used to - discarded a distinction the wire pays to carry. OMISSION IS A CLAIM TOO.
 *
 * An UNREADABLE list is a third fact and is declared once, here, at job level: silence would read as
 * a job that ran no lint at all.
 *
 * A lint this build cannot read AT ALL draws nothing here: the strip already declares that, and a
 * second warning about a subset of an unreadable payload is one fact wearing two voices.
 *
 * ## A run that did not measure is never drawn as one that measured zero
 *
 * `skipped-budget` and `failed` are not a completed run with nothing found. Each has its OWN
 * sentence (`runOutcomeSkippedBudget`, `runOutcomeFailed`), a failure carries the payload's `reason`
 * verbatim, and an outcome this build cannot translate is declared as unknown rather than read as
 * `completed`. The `data-run-outcome` attribute carries the same fact in the markup, so the state
 * is never only in a sentence.
 *
 * ## THE CLASSIFIER'S PASS IS NOT LISTED HERE, and the count says so
 *
 * The threat classifier runs over a SINGLE DOCUMENT: one rule, no findings, a millisecond. The wiki
 * corpus lint runs over every page. Drawn in the same list at the same weight, the classifier's
 * record is noise that reads like a second lint of the corpus, so this block leaves it out - by
 * `scope` and by nothing else, the one field that states what a run covered. A dimension never
 * decides it, and neither does a rule count or a finding count.
 *
 * SILENCE IS THE OTHER FAILURE. A run that happened and is not drawn cannot be told from a run that
 * never happened, so how many were left out is stated once, at the foot, in ONE dim sentence - never
 * a card and never a row of the same weight as a record. None left out draws nothing at all.
 *
 * ## The tokens this file does not translate
 *
 * `scope` and `outcome` reach it as strings because `readLintRuns` keeps a token it does not know
 * as itself instead of deleting the run over vocabulary. Dispatch goes through the texts module
 * (`runScopeWord`), and an undescribed token renders exactly as the wire sent it - the same rule
 * `dimensionBoxTitle` applies to a dimension name. The DIMENSION itself is drawn as the wire names
 * it for the same reason: `dimensionBoxTitle` describes what a BOX measures, and a run over the
 * corpus is not the malformed-citation check that box is named after.
 */

import type { ReactElement } from "react";
import { readJobLint, readLintRuns, type LintRun } from "../lib/ingest.ts";
import { ingestText } from "../lib/ingest-texts.ts";
import { SpacedParts } from "./spaced-parts.tsx";

/**
 * The test id prefix of the job's run block: the block is `lint-runs`, each declared run under it
 * is `lint-runs-record`, and each row inside a run is `lint-runs-<row>`.
 *
 * A prefix and not a per-dimension id, because there is exactly ONE block for the whole job: the
 * runs name their own dimension, and an id that named one would imply the block belongs to it.
 */
export const LINT_RUNS_TESTID = "lint-runs";

/**
 * The scope of the run this list leaves out: the classifier's pass over one document.
 *
 * A named constant because it is a RULE, not a spelling: one place says which run is not drawn, and
 * the comparison is an equality on the wire's own token.
 */
const CLASSIFIER_SCOPE = "threat-classifier";

export interface LintRunsProps {
  /**
   * `job.lint`, exactly as the payload sent it.
   *
   * `unknown` on purpose: both readings below are guards, and typing it here would put a second,
   * unenforced opinion about the payload's shape at the call site.
   */
  readonly lint: unknown;
}

/**
 * The job's declared runs, or nothing at all.
 *
 * It reads the state itself through the SAME guard-first readers the strip and the boxes use, so
 * there is one interpretation of the lint key on this screen and not a second one here.
 */
export function LintRuns({ lint }: LintRunsProps): ReactElement | null {
  /*
    FIRST THE LINT, THEN THE RUNS. A lint this build cannot read (or does not carry at all) is the
    strip's fact, not this block's: `reported` is the only answer that can have records worth
    drawing, and saying anything else here would speak a second time about one payload.
  */
  const readable = readJobLint(lint);
  if (readable.kind !== "reported") return null;

  const reading = readLintRuns(lint);
  /*
    AN OMITTED MEMBER IS A CLAIM TOO, and it is a DIFFERENT claim from an empty one. `lintRuns: []`
    says "a ledger exists and it is empty"; the member ABSENT says "this record does not say". So the
    omission is declared - one compact dim line at job level - and it never reads as "no runs", while
    the empty list below still draws nothing at all. That asymmetry is the distinction, and drawing
    both as nothing is what hid it.

    A paragraph and not the block: there are no records to put under a title, and a wrapper holding
    a heading with nothing in it would promise rows that this payload cannot give. The inline
    `gridColumn` is the span the block itself uses, because the parent lays these out in two columns.
  */
  if (reading.kind === "absent") {
    return (
      <p
        className="dimension__hint"
        data-testid={`${LINT_RUNS_TESTID}-not-reported`}
        style={{ gridColumn: "1 / -1" }}
      >
        {ingestText("lintRunsNotReported")}
      </p>
    );
  }

  const unreadable = reading.kind === "unreadable";
  // `runs: []` is a job that ran no lint: no wrapper, no "0 corridas", no placeholder.
  if (!unreadable && reading.runs.length === 0) return null;

  const runs: readonly LintRun[] = unreadable
    ? []
    : (reading as { runs: readonly LintRun[] }).runs;
  /*
    THE FILTER IS THE SCOPE AND ONLY THE SCOPE. `scope` is the field that says what a run covered, so
    it is the field that decides membership: an equality on the wire's token, never a prefix match
    and never a reading of the dimension, the rule count or the findings. A scope this build does not
    know stays listed as itself rather than being swept in by a guess.
  */
  const listed = runs.filter((run) => run.scope !== CLASSIFIER_SCOPE);
  const omitted = runs.length - listed.length;

  return (
    <section
      className="lint-runs"
      aria-label={ingestText("lintRunsTitle")}
      data-testid={LINT_RUNS_TESTID}
      /*
        The counts are declared in the markup beside the records themselves: what is LISTED, and -
        only when there is any - what was left out, so the sentence is never the only place the
        omission lives.
      */
      {...(unreadable
        ? {}
        : {
            "data-run-count": String(listed.length),
            ...(omitted > 0 ? { "data-run-omitted-count": String(omitted) } : {}),
          })}
      style={{ gridColumn: "1 / -1" }}
    >
      <h3 className="dimension__title">{ingestText("lintRunsTitle")}</h3>

      {unreadable ? (
        /*
          ONE DECLARATION FOR THE WHOLE JOB. A record this build cannot read makes the LIST
          unreadable rather than being dropped - a dropped run is an invocation that happened and
          is not on screen - and the row is here once instead of once per dimension.
        */
        <p className="dimension__error" role="alert" data-testid={`${LINT_RUNS_TESTID}-unreadable`}>
          {ingestText("runUnreadable")}
        </p>
      ) : (
        <>
          {/*
            WHAT A RUN'S FINDINGS COUNT IS, said once above the records: that run's own report, not
            the dimension's aggregate. No warning is printed when the two differ, because they are
            not the same measurement and nothing here reconciles them. Only stated when a record is
            actually drawn: it is a sentence about the rows below it.
          */}
          {listed.length > 0 && (
            <p className="dimension__hint" data-testid={`${LINT_RUNS_TESTID}-scope`}>
              {ingestText("lintRunsScope")}
            </p>
          )}
          {/*
            The payload's order is the order: a run's identity here is its position in the list,
            because two invocations of the same lint over the same scope are still two invocations.
          */}
          {listed.map((run, index) => (
            <RunRecord key={`${index}:${run.dimension}:${run.scope}`} run={run} />
          ))}
          {/*
            ONE COMPACT LINE AT THE FOOT, and only when there is something to declare: how many runs
            this list left out. A card or a row of a record's weight would give the classifier the
            presence the filter removed; silence would hide a run that happened. So it is a single
            dim sentence, drawn once for the list.
          */}
          {omitted > 0 && (
            <p className="dimension__hint" data-testid={`${LINT_RUNS_TESTID}-omitted`}>
              {ingestText("runClassifierOmitted")(omitted)}
            </p>
          )}
        </>
      )}
    </section>
  );
}

/** One run: the dimension it covered, its scope, when it ran, how much, what it found, how it ended. */
function RunRecord({ run }: { run: LintRun }) {
  // Every row is namespaced under the record, so a row id can never collide with the block's own
  // `-scope` sentence - the two are different statements about different things.
  const id = (part: string) => `${LINT_RUNS_TESTID}-record-${part}`;

  return (
    <div
      className="lint-runs__run"
      data-testid={`${LINT_RUNS_TESTID}-record`}
      data-run-dimension={run.dimension}
      data-run-scope={run.scope}
      data-run-outcome={run.outcome}
    >
      {/*
        THE DIMENSION, AS THE WIRE NAMES IT. Not `dimensionBoxTitle`: that title describes what a
        BOX measures ("Comprobación de citas malformadas (wiki)"), and this run may cover the whole
        corpus - naming it after the ingest-time check would claim a coverage the run does not have.
      */}
      <SpacedParts as="p" className="dimension__hint">
        <span className="dimension__stage-label">{ingestText("runDimensionLabel")}</span>
        <span data-testid={id("dimension")}>{run.dimension}</span>
      </SpacedParts>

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
        THE RUN'S OWN REPORT. Its label is `Findings de esta corrida` and not `Findings`, because
        the dimension's aggregate is published by the boxes and the two numbers must not be read as
        the same one. A run that reported zero says zero HERE and its outcome sentence says whether
        it measured - which is how "did not measure" stays apart from "measured nothing".
      */}
      <SpacedParts as="p" className="dimension__hint">
        <span className="dimension__stage-label" data-testid={id("findings-label")}>
          {ingestText("runFindingsLabel")}
        </span>
        <span data-testid={id("findings")} data-run-findings={String(run.findings)}>
          {ingestText("runFindingCount")(run.findings)}
        </span>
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
