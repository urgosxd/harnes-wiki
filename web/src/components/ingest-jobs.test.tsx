import { describe, it, expect, vi } from "vitest";
import { act, render, screen, fireEvent, waitFor, within } from "@testing-library/react";
import { IngestJobView } from "./IngestJobView.tsx";
import { IngestJobsPanel } from "./IngestJobsPanel.tsx";
import { LINT_RUNS_TESTID } from "./lint-runs.tsx";
import { ApiClient, ApiError, type DocumentIngestState, type ListedDocument } from "../lib/api.ts";
import { INGEST_TEXTS, entityOverridesUpdateWikiStateMessage, ingestText } from "../lib/ingest-texts.ts";
import {
  noticeFor,
  noticeForOutcome,
  useIngest,
  type UseIngestResult,
} from "../lib/use-ingest.ts";
import type { IngestJob } from "../lib/ingest.ts";

/**
 * WHAT THESE TESTS ARE ALLOWED TO CATCH
 *
 * Each one fails if the UI starts being convenient instead of true:
 *
 *   - one status instead of two columns;
 *   - a percentage invented from a `null` progress;
 *   - `busy` rendered as a failure;
 *   - `unchanged` rendered as `succeeded`;
 *   - an in-flight attempt hidden, or a rolled-back one shown as done;
 *   - `503` displayed as `404` (or worse, as "job failed").
 */

function job(overrides: Partial<IngestJob> = {}): IngestJob {
  return {
    id: "ing_01J8Z4Q7X3",
    source: "https://example.com/article",
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:12.480Z",
    ingest: { status: "running", stage: "committing", attempts: [] },
    compile: { status: "queued", progress: null },
    ...overrides,
  };
}

describe("IngestJobView: two dimensions", () => {
  it("renders an ingest column and a compile column, not one status", () => {
    render(
      <IngestJobView
        job={job({
          ingest: { status: "succeeded", attempts: [] },
          compile: { status: "running", stage: "page_generation", progress: null },
        })}
      />,
    );

    const ingestColumn = screen.getByTestId("dimension-ingest");
    const compileColumn = screen.getByTestId("dimension-compile");

    // The whole point: one finished and one running, side by side, with the
    // finished one marked settled and the running one not.
    expect(ingestColumn.textContent).toContain("succeeded");
    expect(compileColumn.textContent).toContain("running");
    expect(document.querySelector('[data-status="succeeded"]')?.getAttribute("data-settled")).toBe(
      "true",
    );
    expect(document.querySelector('[data-status="running"]')?.getAttribute("data-settled")).toBe(
      "false",
    );
  });

  it("shows the real stage name of each dimension", () => {
    render(
      <IngestJobView
        job={job({
          ingest: { status: "running", stage: "committing", attempts: [] },
          compile: { status: "running", stage: "detect_changes", progress: null },
        })}
      />,
    );

    expect(screen.getByTestId("dimension-ingest").textContent).toContain(
      ingestText("stageCommitting"),
    );
    expect(screen.getByTestId("dimension-compile").textContent).toContain(
      ingestText("stageDetectChanges"),
    );
  });

  it("says 'waiting' instead of leaving an absent stage blank", () => {
    render(
      <IngestJobView
        job={job({
          ingest: { status: "queued", attempts: [] },
          compile: { status: "queued", progress: null },
        })}
      />,
    );
    expect(screen.getAllByTestId("stage").map((node) => node.textContent)).toEqual([
      ingestText("stageWaiting"),
      ingestText("stageWaiting"),
    ]);
  });
});

describe("IngestJobView: progress is never invented", () => {
  it("shows an indeterminate indicator when progress is null", () => {
    render(
      <IngestJobView
        job={job({
          ingest: { status: "succeeded", attempts: [] },
          compile: { status: "running", stage: "extraction", progress: null },
        })}
      />,
    );

    expect(screen.getByTestId("progress-indeterminate")).toBeDefined();
    // No progressbar role at all: there is no number to expose to assistive tech.
    expect(screen.queryByRole("progressbar")).toBeNull();
    // And no percentage anywhere in the compile column.
    expect(screen.getByTestId("dimension-compile").textContent).not.toMatch(/\d+\s*%/);
    expect(screen.getByTestId("dimension-compile").textContent).toContain(
      ingestText("workingIndeterminate"),
    );
  });

  it("shows NO indicator once the compile has settled, even with progress null", () => {
    // The root of a real defect: `skipped` and `failed` also carry `progress: null`,
    // so a bar keyed on null alone animated "Working" for a compile that had already
    // ended. Guarding the blocked case specifically fixed one instance of the rule
    // violation instead of the rule, and the next settled status would have reopened
    // it.
    render(
      <IngestJobView
        job={job({
          ingest: { status: "failed", attempts: [] },
          compile: { status: "skipped", progress: null },
        })}
      />,
    );

    expect(screen.queryByTestId("progress-indeterminate")).toBeNull();
    expect(screen.queryByTestId("progress-exact")).toBeNull();
    expect(screen.queryByRole("progressbar")).toBeNull();
  });

  it("says the compile never started, and what to do about it", () => {
    render(
      <IngestJobView
        job={job({
          ingest: { status: "failed", attempts: [] },
          compile: { status: "skipped", progress: null },
        })}
      />,
    );

    const hint = screen.getByTestId("compile-blocked");
    // Waiting is the wrong action here, so the copy must say what the right one is. Asserted
    // against the module's own sentence: a reworded hint keeps the assertion honest.
    expect(hint.textContent).toBe(ingestText("compileBlockedHint"));
  });

  it("shows NO indicator for a compile skipped on request", () => {
    // THIS is the test that actually pins the rule, and I only found that by mutation
    // checking: the blocked case above never reaches ProgressIndicator at all, because
    // the view renders its hint instead. So deleting the settled guard left that test
    // green — a vacuous fixture, exactly the vice this project already has a lesson
    // about. This case DOES reach the indicator, with `progress: null`, after a
    // successful ingest where the caller declined to compile.
    render(
      <IngestJobView
        job={job({
          ingest: { status: "succeeded", attempts: [] },
          compile: {
            status: "skipped",
            progress: null,
            message: "Compile skipped on request.",
          },
        })}
      />,
    );

    expect(screen.queryByTestId("progress-indeterminate")).toBeNull();
    expect(screen.queryByTestId("progress-exact")).toBeNull();
  });

  it("does not paint a never-started compile as success", () => {
    // `skipped` is green in the tone map, and usually it deserves to be. But a compile
    // that never ran because the ingest failed is not a success, and the status word
    // alone cannot tell the two apart — only the ingestion outcome can. A green badge
    // directly above "the compile never started" is the same defect as the spinner, in
    // the colour channel.
    const { container } = render(
      <IngestJobView
        job={job({
          ingest: { status: "failed", attempts: [] },
          compile: { status: "skipped", progress: null },
        })}
      />,
    );

    const compileBadge = container.querySelector(
      '[data-testid="dimension-compile"] .badge',
    ) as HTMLElement | null;
    expect(compileBadge).not.toBeNull();
    expect(compileBadge?.className).not.toMatch(/badge--good/);
  });

  it("still paints a skipped-on-request compile as success", () => {
    // The complement: declining to compile is a normal, complete outcome, so the tone
    // must stay green. Only the failed-ingest case is recoloured.
    const { container } = render(
      <IngestJobView
        job={job({
          ingest: { status: "succeeded", attempts: [] },
          compile: { status: "skipped", progress: null },
        })}
      />,
    );

    const compileBadge = container.querySelector(
      '[data-testid="dimension-compile"] .badge',
    ) as HTMLElement | null;
    expect(compileBadge?.className).toMatch(/badge--good/);
  });

  it("shows a single-source pair as a count, not a bar that reaches 100%", () => {
    // The producer reports a true 0/1 -> 1/1 for a one-document compile. Both numbers
    // are honest, so they stay. But a bar at 100% while the stage is STILL RUNNING
    // says "finished" at the moment the user is waiting - worse than no bar. So the
    // pair is rendered as words and the bar is withheld.
    render(
      <IngestJobView
        job={job({
          ingest: { status: "succeeded", attempts: [] },
          compile: { status: "running", stage: "extraction", progress: { completed: 1, total: 1 } },
        })}
      />,
    );

    expect(screen.queryByRole("progressbar")).toBeNull();
    const counted = screen.getByTestId("progress-counted");
    expect(counted.textContent).toContain(ingestText("progressCount")(1, 1));
  });

  it("does not claim a stage at all on a succeeded compile", () => {
    // Reported by the user with a real payload: status succeeded, stage embeddings.
    // `stage` is where the run ENDED, not where it is, so rendering it unqualified on
    // a finished job reads as "still embedding" and the user rightly called it a UI
    // bug. The first treatment relabelled it `final` - a word that is in NEITHER wire
    // vocabulary, so on a settled job it read as a pipeline stage that does not exist.
    // A finished dimension therefore claims no stage: the badge already states the
    // status. A failed one keeps its stage, because knowing it died in embeddings
    // rather than extraction is the useful part.
    render(
      <IngestJobView
        job={job({
          ingest: { status: "succeeded", attempts: [] },
          compile: {
            status: "succeeded",
            stage: "embeddings",
            progress: null,
            detail: { chunks: 2, requests: 2 },
          },
        })}
      />,
    );

    const compile = screen.getByTestId("dimension-compile");
    // The invented stage word is gone, from the whole block and not just the value. `final` and
    // `alcanzado` are the two words a treatment invents here, in either language.
    expect(compile.textContent ?? "").not.toMatch(/\bfinal\b/i);
    expect(compile.textContent ?? "").not.toMatch(/alcanzad/i);
    // Fase 3 puts a stage stepper beside the stage row, and that stepper lists every stage of
    // the pipeline in its canonical order - so the compile BLOCK necessarily carries the word
    // "embeddings". The rule is about where the run IS, so it is asserted on the stage row.
    const stageValue = compile.querySelector('[data-testid="stage"]');
    expect(stageValue?.textContent).toBe(ingestText("noCurrentStage"));
    expect(stageValue?.textContent).not.toMatch(/embeddings/i);
    // And the stepper marks no current stage on a settled compile: marking the residue as
    // current is the same "still embedding" claim under another name.
    expect(
      screen.getAllByTestId("stage-stepper")[1]?.querySelectorAll('[data-current="true"]'),
    ).toHaveLength(0);
  });

  it("keeps claiming no stage for a settled INGEST too, whose stage is a residue as well", () => {
    // Same rule, other half: `journaling` on a succeeded ingest is where the run ended, not
    // where it is. One treatment for both state machines, so neither can drift alone.
    render(
      <IngestJobView
        job={job({
          ingest: { status: "succeeded", stage: "journaling", attempts: [] },
          compile: { status: "queued", progress: null },
        })}
      />,
    );

    const ingest = screen.getByTestId("dimension-ingest");
    expect(ingest.querySelector('[data-testid="stage"]')?.textContent).toBe(
      ingestText("noCurrentStage"),
    );
    expect(ingest.textContent ?? "").not.toMatch(/\bfinal\b|alcanzad/i);
    // The compile is still queued, so ITS row keeps saying what it is waiting on.
    expect(
      screen.getByTestId("dimension-compile").querySelector('[data-testid="stage"]')?.textContent,
    ).toBe(ingestText("stageWaiting"));
  });

  it("keeps the stage on a failed compile, because where it died matters", () => {
    render(
      <IngestJobView
        job={job({
          ingest: { status: "succeeded", attempts: [] },
          compile: { status: "failed", stage: "embeddings", progress: null },
        })}
      />,
    );

    const compile = screen.getByTestId("dimension-compile");
    expect(compile.textContent).toMatch(/embeddings/i);
  });

  it("says a complete-looking count is still working, not frozen", () => {
    // Reported by the user against a live job: stage embeddings, running, 109 of 109,
    // and the panel showed nothing else - which reads as "=", a frozen job. The
    // counters reach the total while the stage is still closing, because a batch lands
    // atomically and the tail work has no counter. Without a word, a complete-looking
    // pair on a RUNNING stage is indistinguishable from a stuck one.
    render(
      <IngestJobView
        job={job({
          ingest: { status: "succeeded", attempts: [] },
          compile: { status: "running", stage: "embeddings", progress: { completed: 109, total: 109 } },
        })}
      />,
    );

    const counted = screen.getByTestId("progress-counted");
    expect(counted.textContent).toContain(ingestText("progressCount")(109, 109));
    expect(counted.textContent).toContain(ingestText("stillWorking"));
  });

  it("does not claim work continues once a partial count is below the total", () => {
    // The marker must be conditional: 3 of 4 is visibly mid-way, and adding "still
    // working" there would be noise attached to a bar that already shows motion.
    render(
      <IngestJobView
        job={job({
          ingest: { status: "succeeded", attempts: [] },
          compile: { status: "running", stage: "page_generation", progress: { completed: 3, total: 4 } },
        })}
      />,
    );

    expect(screen.getByRole("progressbar")).toBeDefined();
    expect(screen.getByTestId("dimension-compile").textContent).not.toContain(
      ingestText("stillWorking"),
    );
  });

  it("shows a single-batch stage as a count, not a bar at 100%", async () => {
    // The producer documents this: the provider answers a batch atomically, so with
    // the default batch size a whole stage jumps to N/N while still running. It is
    // correct upstream and must not be read as a stall - and equally must not be
    // drawn as completion while the user is still waiting.
    render(
      <IngestJobView
        job={job({
          ingest: { status: "succeeded", attempts: [] },
          compile: { status: "running", stage: "embeddings", progress: { completed: 2, total: 2 } },
        })}
      />,
    );

    expect(screen.queryByRole("progressbar")).toBeNull();
    expect(screen.getByTestId("progress-counted").textContent).toContain(
      ingestText("progressCount")(2, 2),
    );
  });

  it("shows chunk and request counts as text after the stage settles", () => {
    // The producer's own regression: the merge deleted `detail` whenever a patch did
    // not mention it, so the cardinality vanished on every status transition - the
    // exact moment an operator reads it. This renders the settled shape.
    render(
      <IngestJobView
        job={job({
          ingest: { status: "succeeded", attempts: [] },
          compile: {
            status: "succeeded",
            stage: "embeddings",
            progress: null,
            detail: { chunks: 14, requests: 6 },
          },
        })}
      />,
    );

    const line = screen.getByTestId("compile-detail");
    expect(line.textContent).toContain(ingestText("detailChunks")(14));
    expect(line.textContent).toContain(ingestText("detailRequests")(6));
  });

  it("says nothing when the producer published no detail", () => {
    // Absent means absent. A stage that never published chunks must not render an
    // empty or zeroed line - that is the same lie as a fabricated null.
    render(
      <IngestJobView
        job={job({
          ingest: { status: "succeeded", attempts: [] },
          compile: { status: "succeeded", stage: "page_generation", progress: { completed: 4, total: 5 } },
        })}
      />,
    );

    expect(screen.queryByTestId("compile-detail")).toBeNull();
  });

  it("states a real zero rather than hiding it", () => {
    // A genuine zero is a measurement. The producer omits zeros, so a zero arriving
    // here was actually counted, and suppressing it would discard a true fact.
    render(
      <IngestJobView
        job={job({
          ingest: { status: "succeeded", attempts: [] },
          compile: {
            status: "succeeded",
            stage: "embeddings",
            progress: null,
            detail: { chunks: 0, requests: 0 },
          },
        })}
      />,
    );

    const line = screen.getByTestId("compile-detail");
    expect(line.textContent).toContain(ingestText("detailChunks")(0));
  });

  it("still draws the bar once the total is worth drawing", () => {
    // The complement: two or more is a ratio a bar can actually communicate.
    render(
      <IngestJobView
        job={job({
          ingest: { status: "succeeded", attempts: [] },
          compile: { status: "running", stage: "extraction", progress: { completed: 7, total: 18 } },
        })}
      />,
    );

    const bar = screen.getByRole("progressbar");
    expect(bar.getAttribute("aria-valuenow")).toBe("7");
    expect(bar.getAttribute("aria-valuemax")).toBe("18");
  });

  it("shows the exact pair when the stage knows its total", () => {
    render(
      <IngestJobView
        job={job({
          ingest: { status: "succeeded", attempts: [] },
          compile: {
            status: "running",
            stage: "page_generation",
            progress: { completed: 3, total: 8 },
          },
        })}
      />,
    );

    expect(screen.getByText(ingestText("progressCount")(3, 8))).toBeDefined();
    const bar = screen.getByRole("progressbar");
    expect(bar.getAttribute("aria-valuenow")).toBe("3");
    expect(bar.getAttribute("aria-valuemax")).toBe("8");
  });

  it("does not render a bogus width for a zero total", () => {
    render(
      <IngestJobView
        job={job({
          ingest: { status: "succeeded", attempts: [] },
          compile: { status: "running", stage: "finalize", progress: { completed: 0, total: 0 } },
        })}
      />,
    );
    // The pair is shown as it is, and no bar is drawn: a total of 0 has no width to
    // communicate, and the previous behaviour - a 0%-wide bar - was a division guard
    // dressed up as progress. Same rule as total<=1, so both share one branch.
    expect(screen.getByText(ingestText("progressCount")(0, 0))).toBeDefined();
    expect(document.querySelector(".progress__fill")).toBeNull();
    expect(screen.queryByRole("progressbar")).toBeNull();
  });
});

describe("IngestJobView: attempts", () => {
  it("shows an in-flight attempt and a rolled-back one differently", () => {
    render(
      <IngestJobView
        job={job({
          ingest: {
            status: "running",
            stage: "committing",
            attempts: [
              { attempt: 1, startedAt: "a", endedAt: "b", error: "connection reset" },
              { attempt: 2, startedAt: "c" },
            ],
          },
        })}
      />,
    );

    const items = screen.getAllByRole("listitem");
    expect(items).toHaveLength(2);
    expect(items[0]?.textContent).toContain("#1");
    expect(items[0]?.textContent).toContain(ingestText("attemptRolledBack"));
    expect(items[0]?.textContent).toContain("connection reset");
    expect(items[1]?.textContent).toContain(ingestText("attemptInFlight"));
  });

  it("says so when no attempt has started yet", () => {
    render(<IngestJobView job={job()} />);
    expect(screen.getByText(ingestText("noAttempts"))).toBeDefined();
  });
});

/**
 * A JOB ON SCREEN THAT IS NOT THE JOB RUNNING is the one way this view can lie while every value
 * it draws is correct: the reader attributes a finished run's data - its lint above all - to the
 * ingest that is compiling right now. The fix is not a different render of that data, which stays
 * exactly where it is, but a banner stating the panel's own subject.
 *
 * The deciding fact (which job is still working) is the PANEL's: it owns the job list and the
 * followed job. This view receives it as `runningJob` and never derives it from two timestamps,
 * because naming a "previous" job is a comparison, not a parse.
 */
describe("IngestJobView: the panel may be showing a job that is not the one running", () => {
  const PREVIOUS_LINT = {
    verdict: "review",
    findingsByThreat: { HIGH: 2, LOW: 1 },
    findingCount: 3,
    blocked: false,
    lintRuns: [
      {
        dimension: "kg",
        scope: "page-local",
        outcome: "completed",
        rulesRun: 7,
        startedAt: "2026-01-01T00:00:01.000Z",
        endedAt: "2026-01-01T00:00:02.500Z",
        durationMs: 1500,
        findings: 2,
      },
    ],
  } satisfies NonNullable<IngestJob["lint"]>;

  const shown = job({
    id: "ing_previous",
    ingest: { status: "succeeded", attempts: [] },
    compile: { status: "succeeded", stage: "finalize", progress: null },
    lint: PREVIOUS_LINT,
  });

  const running = job({
    id: "ing_running",
    ingest: { status: "succeeded", attempts: [] },
    compile: { status: "running", stage: "page_generation", progress: null },
  });

  const banner = () => screen.queryByTestId("job-stale-banner");

  it("warns, quoting the running job's own status, when the data belongs to another job", () => {
    render(<IngestJobView job={shown} runningJob={running} />);

    const node = banner();
    expect(node).not.toBeNull();
    expect(node?.textContent).toBe(
      ingestText("staleJobBanner")("ing_running", "succeeded", "running"),
    );
    // The status words are the wire's, quoted verbatim, and the sentence says whose data this is.
    expect(node?.textContent).toContain("ingest: succeeded");
    expect(node?.textContent).toContain("compile: running");
    expect(node?.textContent).toContain("anterior");
  });

  it("says nothing when the displayed job IS the one running", () => {
    render(<IngestJobView job={running} runningJob={running} />);
    expect(banner()).toBeNull();
  });

  it("says nothing when the panel knows of no other running job, and null says that too", () => {
    // Only one job exists: the one on screen, and it is not running. Nothing to compare.
    render(<IngestJobView job={shown} runningJob={null} />);
    expect(banner()).toBeNull();
  });

  it("says nothing when no running job was handed over at all", () => {
    // Omitted means "the panel told me nothing", which is not "there is another one".
    render(<IngestJobView job={shown} />);
    expect(banner()).toBeNull();
  });

  it("leaves the previous job's lint runs exactly where they were", () => {
    const alone = render(<IngestJobView job={shown} />);
    const runsBefore = screen.getByTestId(LINT_RUNS_TESTID).innerHTML;
    alone.unmount();

    render(<IngestJobView job={shown} runningJob={running} />);
    expect(banner()).not.toBeNull();
    // Unchanged, not merely present: the same subtree the job renders with no banner at all.
    expect(screen.getByTestId(LINT_RUNS_TESTID).innerHTML).toBe(runsBefore);
    expect(screen.getAllByTestId(`${LINT_RUNS_TESTID}-record`)).toHaveLength(1);
    // And the banner hides nothing underneath it: the two fixed sections still render.
    expect(screen.getByTestId("dimension-ingest")).toBeDefined();
    expect(screen.getByTestId("dimension-compile")).toBeDefined();
  });

  /*
    IDENTITY DECIDES, NEVER CLOCKS.

    Three pins for one rule: whether the detail belongs to another job is answered by the id alone.
    A clock may be fresher, identical or four years stale and it may not move that answer - which is
    why the middle pin is a PAIR. `updatedAt` is written by whoever last touched the row, so it can
    be newer on the job the user is NOT looking at (a retry bumping an old row), and an earlier job
    can share the same second. Reading either direction as identity is the defect these pins hold
    shut: equality of clocks must not read as identity, and difference of clocks must not read as
    staleness.
  */
  it("warns when the job on screen carries the LATER clock and the ids differ", () => {
    // The displayed row was touched after the running one. That freshness is not identity: the two
    // ids still differ, so the reader is looking at another job and must be told.
    render(
      <IngestJobView
        job={job({
          id: "ing_previous",
          updatedAt: "2026-01-02T00:00:00.000Z",
          ingest: { status: "succeeded", attempts: [] },
          compile: { status: "succeeded", stage: "finalize", progress: null },
        })}
        runningJob={job({
          id: "ing_running",
          updatedAt: "2026-01-01T00:00:00.000Z",
          ingest: { status: "running", attempts: [] },
          compile: { status: "queued", progress: null },
        })}
      />,
    );

    expect(banner()).not.toBeNull();
  });

  it("warns on two identical clocks when the ids differ, because a clock is not an id", () => {
    render(
      <IngestJobView
        job={job({
          id: "ing_previous",
          updatedAt: "2026-01-01T00:00:12.480Z",
          ingest: { status: "succeeded", attempts: [] },
          compile: { status: "succeeded", stage: "finalize", progress: null },
        })}
        runningJob={job({
          id: "ing_running",
          updatedAt: "2026-01-01T00:00:12.480Z",
          ingest: { status: "running", attempts: [] },
          compile: { status: "queued", progress: null },
        })}
      />,
    );

    // Same instant, different job: the equality of the two clocks says nothing about identity.
    expect(banner()).not.toBeNull();
    expect(banner()?.textContent).toBe(
      ingestText("staleJobBanner")("ing_running", "running", "queued"),
    );
  });

  it("says nothing on the same id with clocks four years apart, because a clock is not an id", () => {
    // The mirror of the pin above, and the reason it exists as a pair: the ONLY difference here is
    // the clock, and a clock is not allowed to manufacture staleness. One job, viewed while the
    // list's copy of it was touched four years later, is still the same job.
    render(
      <IngestJobView
        job={job({
          id: "ing_running",
          updatedAt: "2026-01-01T00:00:12.480Z",
          ingest: { status: "running", attempts: [] },
          compile: { status: "queued", progress: null },
        })}
        runningJob={job({
          id: "ing_running",
          updatedAt: "2030-01-01T00:00:12.480Z",
          ingest: { status: "running", attempts: [] },
          compile: { status: "queued", progress: null },
        })}
      />,
    );

    expect(banner()).toBeNull();
  });

  it("quotes the RUNNING job's statuses and never borrows the displayed job's", () => {
    render(
      <IngestJobView
        job={job({
          id: "ing_previous",
          updatedAt: "2026-01-02T00:00:00.000Z",
          ingest: { status: "failed", attempts: [], error: "ingest failed after 2 attempts" },
          compile: { status: "skipped", progress: null },
        })}
        runningJob={job({
          id: "ing_running",
          updatedAt: "2026-01-01T00:00:00.000Z",
          ingest: { status: "succeeded", attempts: [] },
          compile: { status: "running", stage: "page_generation", progress: null },
        })}
      />,
    );

    const node = banner();
    expect(node).not.toBeNull();
    // The sentence describes the job that is working, through the texts module, so it cannot drift
    // from the wording the rest of the surface uses.
    expect(node?.textContent).toBe(
      ingestText("staleJobBanner")("ing_running", "succeeded", "running"),
    );
    // Not one word of the displayed job's own state leaks into the warning: a reader told that the
    // running job "failed" or was "skipped" would conclude the opposite of what is happening.
    expect(node?.textContent).not.toContain("failed");
    expect(node?.textContent).not.toContain("skipped");
    expect(node?.textContent).not.toContain("ing_previous");
  });
});

describe("IngestJobView: the states that get mistaken for failure", () => {
  it("does not call a busy compile a failure, and explains the source is safe", () => {
    render(
      <IngestJobView
        job={job({
          ingest: { status: "succeeded", attempts: [] },
          compile: { status: "busy", progress: null },
        })}
      />,
    );

    const compile = screen.getByTestId("dimension-compile");
    // Both hints are compared THROUGH the module: `busy` must read as the retry signal and never
    // as the failure one, and the Spanish failure stem (`fall`) must not appear at all.
    expect(compile.textContent).not.toMatch(/fall/i);
    expect(compile.textContent).toContain(ingestText("compileRetryBusyHint"));
    expect(compile.textContent).not.toContain(ingestText("compileRetryFailedHint"));
    expect(document.querySelector('[data-status="busy"]')?.getAttribute("data-settled")).toBe("true");
  });

  it("marks unchanged as terminal without ever calling it succeeded", () => {
    render(
      <IngestJobView
        job={job({
          ingest: { status: "unchanged", attempts: [] },
          compile: { status: "skipped", progress: null },
        })}
      />,
    );

    const ingest = screen.getByTestId("dimension-ingest");
    expect(ingest.textContent).toContain("unchanged");
    expect(ingest.textContent).not.toContain("succeeded");
    expect(document.querySelector('[data-status="unchanged"]')?.getAttribute("data-settled")).toBe(
      "true",
    );
  });

  it("shows a real ingest error", () => {
    render(
      <IngestJobView
        job={job({
          ingest: { status: "failed", attempts: [], error: "ingest failed after 2 attempts" },
          compile: { status: "skipped", progress: null },
        })}
      />,
    );
    expect(screen.getByRole("alert").textContent).toContain("ingest failed after 2 attempts");
  });
});

/**
 * A PROPERTY, NOT SEVEN ASSERTIONS: NO LABEL AND VALUE ON THIS SCREEN MAY BE WELDED TOGETHER.
 *
 * Seven places rendered a label and a value as adjacent siblings separated only by a flex `gap`.
 * A `gap` is spacing and not text, so the row looked right and `textContent` read
 * `Ingestsucceeded`, `Stageno current stage`, `#1in flight`,
 * `ing_01J8Z4Q7X3https://example.com/article`, and the lint strip's title welded to its badge. The
 * fix is one shared component (`SpacedParts`) that puts a real space TEXT NODE between its parts,
 * used at every site. The example quotes the strip's title as it is TODAY: a literal in a comment
 * outlives a rename, and a stale one teaches a reader a wording the surface no longer uses.
 *
 * This walks the rendered DOM instead of asserting the seven strings: any two INLINE-level text
 * runs that meet with no character between them are a welded word, wherever they are and whoever
 * adds the next one. Two BLOCK-level boxes are excluded on purpose - a block starts its own line,
 * so a missing space between two of them welds nothing a reader sees, and the whole panel would
 * have to grow separators between its sections to satisfy a rule nobody broke.
 */
describe("IngestJobView: no label is welded to its value", () => {
  /** A job with every layer filled: both phases, attempts, dimension cards, and the lint strip. */
  function fullyPopulatedJob(): IngestJob {
    return job({
      ingest: {
        status: "running",
        stage: "committing",
        message: "44 pages projected",
        attempts: [
          { attempt: 1, startedAt: "a", endedAt: "b", error: "connection reset" },
          { attempt: 2, startedAt: "c" },
        ],
      },
      compile: {
        status: "succeeded",
        stage: "finalize",
        progress: null,
        detail: { chunks: 14, requests: 6 },
        message: "writing pages",
        endedAt: "2026-01-01T00:00:12.480Z",
      },
      dimensions: [
        { name: "wiki", status: "succeeded", summary: "44 pages written" },
        { name: "kg", status: "skipped", reason: "not-in-route" },
      ],
      lint: {
        verdict: "review",
        findingsByThreat: { HIGH: 2, LOW: 1 },
        findingCount: 3,
        blocked: false,
        unstampedCount: 0,
        byDimension: {
          wiki: { findingCount: 3, findingsByThreat: { HIGH: 2, LOW: 1 }, blocked: false },
          kg: { findingCount: 0, findingsByThreat: {}, blocked: false },
        },
        // The DECLARED RUN is part of the panel now, so the weld property has to walk it too: a
        // label and its value on a run row are exactly the pair this property exists to protect.
        lintRuns: [
          {
            dimension: "kg",
            scope: "page-local",
            outcome: "completed",
            rulesRun: 7,
            startedAt: "2026-01-01T00:00:01.000Z",
            endedAt: "2026-01-01T00:00:02.500Z",
            durationMs: 1500,
            findings: 0,
          },
        ],
      },
    });
  }

  /**
   * Elements that start their own line.
   *
   * A block-level box cannot share a line box with the next one, so nothing renders welded. Every
   * site this property is about is inline-level inside a flex row, which is why the rule holds
   * there and not between two sections.
   */
  const BLOCK_LEVEL = new Set([
    "ADDRESS",
    "ARTICLE",
    "ASIDE",
    "BLOCKQUOTE",
    "DD",
    "DIV",
    "DL",
    "DT",
    "FIELDSET",
    "FIGCAPTION",
    "FIGURE",
    "FOOTER",
    "FORM",
    "H1",
    "H2",
    "H3",
    "H4",
    "H5",
    "H6",
    "HEADER",
    "HR",
    "LI",
    "MAIN",
    "NAV",
    "OL",
    "P",
    "PRE",
    "SECTION",
    "TABLE",
    "UL",
  ]);

  const WORD_CHARACTER = /[A-Za-z0-9_]/;
  const TEXT_NODE = 3;
  const ELEMENT_NODE = 1;

  /**
   * Every boundary in `root` where two inline text runs meet with nothing between them.
   *
   * A whitespace-only text node IS a boundary character, so it clears the run: that is exactly
   * how a real space node fixes a weld, and it is why a stylesheet `gap` cannot.
   */
  function weldedBoundaries(root: Element): string[] {
    const welds: string[] = [];

    const check = (before: string, after: string): void => {
      if (WORD_CHARACTER.test(before.slice(-1)) && WORD_CHARACTER.test(after.slice(0, 1))) {
        welds.push(`${before.slice(-30)}␣${after.slice(0, 30)}`);
      }
    };

    const visit = (element: Element): void => {
      // The trailing text of the previous inline run, cleared whenever a character intervenes.
      let previous: string | undefined;

      for (const child of Array.from(element.childNodes)) {
        if (child.nodeType === TEXT_NODE) {
          const text = child.textContent ?? "";
          if (text.trim() === "") {
            // A separator text node: the fix itself, and it breaks the run.
            previous = undefined;
            continue;
          }
          if (previous !== undefined) check(previous, text);
          previous = text;
          continue;
        }
        if (child.nodeType !== ELEMENT_NODE) continue;

        const nested = child as Element;
        visit(nested);
        if (BLOCK_LEVEL.has(nested.tagName)) {
          previous = undefined;
          continue;
        }
        // An element with no text welds nothing: a spinner or a bar cannot be read as a word.
        const text = nested.textContent ?? "";
        if (text.trim() === "") continue;
        if (previous !== undefined) check(previous, text);
        previous = text;
      }
    };

    visit(root);
    return welds;
  }

  it("welds nothing on a fully populated job", () => {
    const { container } = render(<IngestJobView job={fullyPopulatedJob()} />);

    expect(weldedBoundaries(container)).toEqual([]);
  });

  it("reads each row as a sentence, which is the point of the text node", () => {
    // The property above says nothing is welded; these pin the seven readings that used to be
    // welded, so a fix that removed the labels instead of separating them is still a failure.
    render(<IngestJobView job={fullyPopulatedJob()} />);

    const text = (node: Element | null | undefined): string => node?.textContent ?? "";

    expect(text(container(".job__header"))).toBe(
      "ing_01J8Z4Q7X3 https://example.com/article",
    );
    expect(text(screen.getByTestId("dimension-ingest").querySelector(".dimension__title"))).toBe(
      `${ingestText("ingestTitle")} running`,
    );
    expect(text(screen.getByTestId("dimension-compile").querySelector(".dimension__title"))).toBe(
      `${ingestText("compileTitle")} succeeded`,
    );
    expect(text(screen.getByTestId("dimension-ingest").querySelector(".dimension__stage"))).toBe(
      `${ingestText("stageRowLabel")} ${ingestText("stageCommitting")}`,
    );
    expect(text(screen.getByTestId("dimension-compile").querySelector(".dimension__stage"))).toBe(
      `${ingestText("stageRowLabel")} ${ingestText("noCurrentStage")}`,
    );

    const attempts = screen.getAllByRole("listitem");
    expect(text(attempts[0])).toBe(`#1 ${ingestText("attemptRolledBack")} connection reset`);
    expect(text(attempts[1])).toBe(`#2 ${ingestText("attemptInFlight")}`);

    const cards = [...document.querySelectorAll('[data-testid="dimension-card"]')];
    expect(cards.map((card) => text(card.querySelector(".dimension__title")))).toEqual([
      "wiki succeeded",
      "kg skipped",
    ]);
    expect(text(screen.getByTestId("lint-strip").querySelector(".dimension__title"))).toBe(
      `${ingestText("lintDecisionTitle")} ${ingestText("lintBadgeReported")}`,
    );
  });

  it("keeps a dimension's name and its summary in separate blocks, which is why `wiki:created` is not a weld", () => {
    // THE REPORTED READING, DIAGNOSED. `wiki:created` is the WIRE'S OWN `summary` — the server
    // passes it through verbatim and the string literally carries `name + ":" + word` — not our
    // markup gluing two parts together. So nothing here strips it (it is compiler data) and
    // nothing here welds it: the name lives in the card's title and the summary in its own
    // block-level message.
    //
    // The property above does not fire for this pair because a block-level element starts its own
    // line, which is exactly the boundary this test pins. The mutation that DOES break it — the
    // summary moved inline into the title — makes `welds nothing on a fully populated job` fail
    // with `wiki␣44 pages written`, so the property is not blind to the defect being reported.
    render(
      <IngestJobView
        job={job({
          dimensions: [{ name: "wiki", status: "succeeded", summary: "wiki:created" }],
        })}
      />,
    );

    const card = screen.getByTestId("dimension-card");
    const title = card.querySelector(".dimension__title");
    const summary = card.querySelector('[data-testid="dimension-outcome"]');

    // The summary reaches the screen UNCHANGED: this is the producer's sentence, not ours.
    expect(summary?.textContent).toBe("wiki:created");
    // And it is its own block, never a run inside the title, so the two cannot be read as one
    // welded word even when the payload's string starts with the dimension's own name.
    expect(summary?.tagName).toBe("P");
    expect(title?.textContent).toBe("wiki succeeded");
    expect(title?.textContent ?? "").not.toContain("created");
  });

  function container(selector: string): Element | null {
    return document.querySelector(selector);
  }
});

describe("noticeFor: 503 and 404 are different facts", () => {
  it("turns a 503 into 'not tracked', never into 'expired'", () => {
    const notice = noticeForOutcome({
      reason: "unavailable",
      message: ingestText("pollUnavailable"),
    });
    expect(notice?.kind).toBe("unavailable");
    // The retention sentence belongs to the 404 fact and to nothing else, in either direction.
    expect(notice?.message).not.toContain(ingestText("noticeUnknown"));
  });

  it("turns a 404 into 'expired', naming the retention window", () => {
    const notice = noticeForOutcome({
      reason: "unknown",
      message: ingestText("pollUnknown"),
    });
    expect(notice?.kind).toBe("unknown");
  });

  it("has no notice for a settled or aborted job", () => {
    expect(noticeForOutcome({ reason: "settled" })).toBeNull();
    expect(noticeForOutcome({ reason: "aborted" })).toBeNull();
  });

  it("distinguishes an unconfigured deployment from an untracked host", () => {
    // Both arrive as 503, but one is "you never set LLMWIKI_BASE_URL".
    const notConfigured = noticeFor(new ApiError(503, "ingest_not_configured", "nope"));
    expect(notConfigured?.message).toBe(ingestText("noticeNotConfigured"));

    const untracked = noticeFor(new ApiError(503, "jobs_unavailable", "nope"));
    expect(untracked?.message).toBe(ingestText("noticeNotTracking"));
  });
});

describe("noticeFor: a 409 is two different facts", () => {
  it("shows the host's own code and words for the two job-control refusals", () => {
    // The delete/retry vocabulary. `job_still_working` means the job is alive and was
    // NOT interrupted; `job_changed` means it moved under us. Both are answers about a
    // specific job, and both keep the service's own words instead of a paraphrase.
    const stillWorking = noticeFor(
      new ApiError(409, "job_still_working", "job job_1 is still working; it was not deleted."),
    );
    expect(stillWorking).toEqual({
      kind: "error",
      message: "job_still_working: job job_1 is still working; it was not deleted.",
    });

    const changed = noticeFor(
      new ApiError(409, "job_changed", "job job_1 changed while you were acting on it."),
    );
    expect(changed).toEqual({
      kind: "error",
      message: "job_changed: job job_1 changed while you were acting on it.",
    });
  });

  it("keeps the retry-signal sentence for the lock, which is no job-control answer", () => {
    // The concurrency lock is the same status and a different fact. Its sentence predates
    // the operator controls and is read from the texts module, because it is what the user
    // reads: quoting it a second time here would let the module and the test drift apart.
    const sentence = ingestText("noticeAlreadyRunning");
    expect(noticeFor(new ApiError(409, "busy", "another mutation holds the lock"))).toEqual({
      kind: "error",
      message: sentence,
    });
    expect(noticeFor(new ApiError(409, undefined, "request failed with 409"))).toEqual({
      kind: "error",
      message: sentence,
    });
  });
});

/**
 * A THIRD FACT ON THE SAME STATUS CODE
 *
 * Since the delete guard landed, a `409` also answers "this document's content is still
 * compiled by the wiki". Mapping that one to the concurrency sentence would tell the
 * operator to retry something that will keep being refused, and would throw away the
 * only part of the answer that says what WOULD work: the retraction endpoint.
 */
describe("noticeFor: a 409 about a document is its own fact", () => {
  /** The exact body the delete guard answers, as the contract states it. */
  const SERVER_SAID =
    'Document "d1" is ingested; retract it with POST /documents/d1/retract before deleting it';

  it("shows the server's sentence verbatim, retraction and all", () => {
    const notice = noticeFor(new ApiError(409, "document_ingested", SERVER_SAID));

    expect(notice).toEqual({ kind: "error", message: SERVER_SAID });
    // Verbatim means verbatim: no code prefix invented here, and the endpoint that
    // would fix it survives to the screen.
    expect(notice?.message.startsWith("document_ingested")).toBe(false);
    expect(notice?.message).toContain("POST /documents/d1/retract");
  });

  it("never answers a document refusal with the concurrency sentence", () => {
    // A body naming the code and nothing usable must still not borrow the lock's
    // "retry signal": nothing about an ingested document is a retry.
    for (const said of ["request failed with 409", ""]) {
      const notice = noticeFor(new ApiError(409, "document_ingested", said));
      expect(notice?.message).not.toContain(ingestText("noticeAlreadyRunning"));
      // The body said nothing, so this code's OWN fallback is what the reader gets — and it
      // still names the retraction that would work, which is the only fix there is.
      expect(notice?.message).toBe(ingestText("documentRefusalIngested"));
    }
  });
});

/**
 * THE SAME STATUS CODE, THE OPPOSITE DOCUMENT FACT
 *
 * `409 document_not_ingested` is what `POST /documents/:id/retract` answers when there was
 * nothing to retract: no `document_ingests` row for that document in that Stack. S5 added
 * it to `DOCUMENT_REFUSAL_CODES`, and until this block existed the ONLY versioned evidence
 * of that string was the delete guard's neighbouring case — so a later edit could have
 * dropped it back into the concurrency sentence with every test still green.
 *
 * No client call produces the code yet (S7 wires the button), so these pin the MAPPING:
 * the notice is what every documents call would show for that answer, and it has to be the
 * service's own sentence. The first two cases are the pure mapping, in the same style as
 * the block above; the third drives it over the REAL hook and client, which is the only
 * place a request exists to inspect for a synthetic identity header.
 */
describe("noticeFor: 409 document_not_ingested is a document fact too", () => {
  /** The exact shape the retract endpoint answers with, quoted rather than summarised. */
  const RETRACT_SAID =
    'Document "d1" has no ingest in Stack "A"; there is nothing to retract.';

  it("shows the server's sentence verbatim and whole", () => {
    const notice = noticeFor(new ApiError(409, "document_not_ingested", RETRACT_SAID));

    // Literal equality on the WHOLE sentence: no prefix invented, nothing trimmed, and a
    // `toContain` would have passed on a message that had grown either.
    expect(notice).toEqual({ kind: "error", message: RETRACT_SAID });
    expect(notice?.message.startsWith("document_not_ingested")).toBe(false);
    // And the lock's retry signal is the wrong advice for "there was nothing to retract".
    expect(notice?.message).not.toContain(ingestText("noticeAlreadyRunning"));
  });

  it("falls back to our own sentence, pinned exactly, when the body names nothing", () => {
    // PINNED, not matched loosely. The fallback is THIS code's own fact: there is no
    // ingest in that Stack, so there is nothing to retract. It is deliberately not the
    // delete guard's sentence (`documentRefusalIngested`), which states the opposite, and
    // asserting the whole sentence is what keeps the two from being collapsed back into one
    // another. The sentence itself is READ from the texts module: this test pins the MAPPING,
    // and the module owns the words. Both shapes the mapper treats as "heard nothing" are
    // covered: an empty body, and the client's own `request failed with 409`.
    const FALLBACK = ingestText("documentRefusalNotIngested");
    expect(FALLBACK).not.toBe(ingestText("documentRefusalIngested"));
    expect(noticeFor(new ApiError(409, "document_not_ingested", ""))).toEqual({
      kind: "error",
      message: FALLBACK,
    });
    expect(
      noticeFor(new ApiError(409, "document_not_ingested", "request failed with 409")),
    ).toEqual({ kind: "error", message: FALLBACK });
    // Whatever the fallback becomes, it is never the concurrency lock.
    expect(FALLBACK).not.toContain(ingestText("noticeAlreadyRunning"));
  });
});

/**
 * The job controls' accessible names, built from the texts module.
 *
 * The names carry the job id, so they are templates and not sentences: these three helpers are the
 * only place this file spells "the delete control for X" out, and they read the module instead of
 * quoting its copy a second time.
 */
const deleteJobName = (id: string) => ingestText("deleteJobLabel")(id);
const retryJobName = (id: string) => ingestText("retryJobLabel")(id);
/** "Any job's delete control": the same template with an empty id, which matches every one. */
const anyDeleteJobName = () => new RegExp(ingestText("deleteJobLabel")(""));
const anyRetryJobName = () => new RegExp(ingestText("retryJobLabel")(""));

/**
 * The transport the fake surface carries.
 *
 * `useIngest` exposes the client it was built with (`UseIngestResult.client`), because a surface
 * mounted beside it — the corpus lint panel — must sign a dead session out the same way the rest of
 * the app does. So the fake has to carry one, and it is one that REFUSES to be used: a test here
 * that accidentally reaches the network fails with this sentence instead of a silent 404.
 */
function inertClient(): ApiClient {
  return new ApiClient({
    baseUrl: "/api",
    headers: () => ({}),
    fetchImpl: (async () => {
      throw new Error("this fake ingest client must not be used: pass one to the test");
    }) as unknown as typeof fetch,
  });
}

/** A hand-built result object, so the panel is testable without a live client. */
function fakeIngest(overrides: Partial<UseIngestResult> = {}): UseIngestResult {
  return {
    stackId: "0f8b1e42-1111-2222-3333-444455556666",
    resolvedStackId: "0f8b1e42-1111-2222-3333-444455556666",
    stackIds: ["0f8b1e42-1111-2222-3333-444455556666"],
    chooseStackId: vi.fn(),
    blockedProblem: null,
    client: inertClient(),
    documents: [],
    uploading: false,
    listDocuments: vi.fn(async () => {}),
    upload: vi.fn(async () => null),
    removeDocument: vi.fn(async () => {}),
    retractDocument: vi.fn(async () => {}),
    ingestDocument: vi.fn(async () => {}),
    recompileDocument: vi.fn(async () => {}),
    recompilingIds: new Set<string>(),
    recompileOutcomes: {},
    recompileSettled: 0,
    documentsNotice: null,
    jobs: [],
    activeJob: null,
    activeId: null,
    loadingList: false,
    listNotice: null,
    pollNotice: null,
    starting: false,
    following: false,
    setListLive: vi.fn(),
    start: vi.fn(async () => {}),
    follow: vi.fn(),
    stopFollowing: vi.fn(),
    refreshList: vi.fn(async () => {}),
    deleteJob: vi.fn(async () => {}),
    retryJob: vi.fn(async () => {}),
    deletingIds: new Set<string>(),
    retryingIds: new Set<string>(),
    retractingIds: new Set<string>(),
    clearPollNotice: vi.fn(),
    ...overrides,
  };
}

/**
 * THE PANEL'S OWN SUBJECT IS WHICH JOB IT IS SHOWING.
 *
 * The list owns "what is still working"; the detail pane owns "what you are looking at". These
 * three tests fix the only decision the banner is allowed to make - the two identities differ -
 * and the one it must NOT make: an empty or settled list is not evidence of a previous job.
 */
describe("IngestJobsPanel: the detail may be a job that is not the one running", () => {
  const previous = job({
    id: "ing_previous",
    ingest: { status: "succeeded", attempts: [] },
    compile: { status: "succeeded", stage: "finalize", progress: null },
  });
  const running = job({
    id: "ing_running",
    updatedAt: "2026-01-02T00:00:00.000Z",
    ingest: { status: "running", stage: "committing", attempts: [] },
    compile: { status: "queued", progress: null },
  });

  const banner = () => screen.queryByTestId("job-stale-banner");
  const panel = (jobs: IngestJob[], active: IngestJob) =>
    render(
      <IngestJobsPanel
        ingest={fakeIngest({ jobs, activeJob: active, activeId: active.id })}
        onClose={() => {}}
      />,
    );

  it("warns above the detail when the list knows of a job that is still working", () => {
    const { container } = panel([running, previous], previous);

    const node = banner();
    expect(node?.textContent).toBe(
      ingestText("staleJobBanner")("ing_running", "running", "queued"),
    );
    // It qualifies what follows it, so it is read BEFORE the first status, and it hides nothing.
    expect(container.querySelector(".job")?.firstElementChild).toBe(node);
    expect(container.querySelector(".job")?.textContent).toContain("ing_previous");
    expect(screen.getByTestId("dimension-compile").textContent).toContain("succeeded");
  });

  it("says nothing when the detail IS the job that is working", () => {
    panel([running, previous], running);
    expect(banner()).toBeNull();
  });

  it("says nothing when no job is working, because then nothing was compared", () => {
    // An empty or fully settled list answers "no job is running" and this panel may not turn
    // that absence into a claim that the job on screen came first.
    panel([previous], previous);
    expect(banner()).toBeNull();
  });
});

describe("IngestJobsPanel", () => {
  it("says where a path is resolved, and that an extension decides parsing", () => {
    render(<IngestJobsPanel ingest={fakeIngest()} onClose={() => {}} />);
    // A typed path never means "here": the service resolves it on its own machine.
    expect(screen.getByText(ingestText("referenceHint"))).toBeDefined();
    // And an upload's name is load-bearing, not cosmetic.
    expect(screen.getByText(ingestText("uploadHint"))).toBeDefined();
  });

  it("uploads a chosen file and does NOT start an ingest by itself", async () => {
    const upload = vi.fn(async () => null);
    const ingestDocument = vi.fn(async () => {});
    render(<IngestJobsPanel ingest={fakeIngest({ upload, ingestDocument })} onClose={() => {}} />);

    const input = screen.getByLabelText(ingestText("chooseDocument")) as HTMLInputElement;
    const file = new File(["%PDF-1.4"], "contrato.pdf", { type: "application/pdf" });
    fireEvent.change(input, { target: { files: [file] } });

    expect(upload).toHaveBeenCalledWith(file);
    // Upload is storage; ingest is a separate, deliberate action.
    expect(ingestDocument).not.toHaveBeenCalled();
  });

  it("lists uploaded documents and ingests one by reference", () => {
    const ingestDocument = vi.fn(async () => {});
    render(
      <IngestJobsPanel
        ingest={fakeIngest({
          documents: [
            {
              id: "d1",
              filename: "contrato.pdf",
              bytes: 2048,
              contentType: "application/pdf",
              createdAt: "",
              contentHash: null,
              ingest: null,
            },
          ],
          ingestDocument,
        })}
        onClose={() => {}}
      />,
    );

    expect(screen.getByText("contrato.pdf")).toBeDefined();
    expect(screen.getByText("2 KB")).toBeDefined();
    fireEvent.click(screen.getByText(ingestText("ingestDocument")));
    // Document ingestion has its own entry point here, so it uses the same chosen
    // Stack as the source form instead of falling back to a second rule.
    expect(ingestDocument).toHaveBeenCalledWith("d1", {
      compile: true,
      stackId: "0f8b1e42-1111-2222-3333-444455556666",
    });
  });

  it("keeps the read surface off, and offers the Stack choice, when the link names no stack", () => {
    // The link is the source of the tenant's READS, so a link without one has nothing
    // to list: no upload box, no document list, no job list. What stays is the choice
    // S3 asks for (a Stack picked here scopes the ingest started here) and a way back.
    const onClose = vi.fn();
    render(
      <IngestJobsPanel
        ingest={fakeIngest({
          stackId: null,
          resolvedStackId: null,
          stackIds: [],
          blockedProblem: ingestText("missingStackIdProblem"),
        })}
        onClose={onClose}
      />,
    );

    // The read block names the parameter AND the shape the link must have: a user can
    // only fix what is named. It is the one ANNOUNCED notice; the write block is the
    // exact S4 copy, stated as the state of the control rather than announced twice.
    const alerts = screen.getAllByRole("alert").map((node) => node.textContent);
    expect(alerts).toHaveLength(1);
    expect(alerts[0]).toContain("?stackId=<stack-id>");
    // And it no longer sends anyone to a link that names a user (S3).
    expect(alerts[0]).not.toContain("?user=");
    expect(screen.getByText(ingestText("unresolvedStackIdNotice"))).toBeDefined();

    // No Stack resolved means no form: there is nothing to submit into, so the panel
    // offers nothing that would send a request nobody named.
    expect(screen.getByLabelText(ingestText("stackControl"))).toBeDefined();
    expect(screen.queryByLabelText(ingestText("chooseDocument"))).toBeNull();
    expect(screen.queryByLabelText(ingestText("sourceLabel"))).toBeNull();
    expect(screen.queryByText(ingestText("startIngest"))).toBeNull();
    expect(screen.queryByText(ingestText("noDocuments"))).toBeNull();
    expect(screen.queryByText(ingestText("recentHeading"))).toBeNull();

    // Blocked is not a dead end: the chat still works without a tenant.
    fireEvent.click(screen.getByText(ingestText("backToChat")));
    expect(onClose).toHaveBeenCalled();
  });

  it("shows the whole panel, with the link's Stack preselected", () => {
    render(<IngestJobsPanel ingest={fakeIngest()} onClose={() => {}} />);

    expect(screen.queryByRole("alert")).toBeNull();
    const select = screen.getByLabelText(ingestText("stackControl")) as HTMLSelectElement;
    expect(select.value).toBe("0f8b1e42-1111-2222-3333-444455556666");
    expect(screen.getByLabelText(ingestText("sourceLabel"))).toBeDefined();
    expect(screen.getByText(ingestText("startIngest"))).toBeDefined();
    expect(screen.getByText(ingestText("noDocuments"))).toBeDefined();
  });

  it("says so when nothing has been uploaded", () => {
    render(<IngestJobsPanel ingest={fakeIngest()} onClose={() => {}} />);
    expect(screen.getByText(ingestText("noDocuments"))).toBeDefined();
  });

  it("starts a job with the compile choice it was given", () => {
    const start = vi.fn(async () => {});
    render(<IngestJobsPanel ingest={fakeIngest({ start })} onClose={() => {}} />);

    fireEvent.change(screen.getByLabelText(ingestText("sourceLabel")), {
      target: { value: "https://example.com/x" },
    });
    fireEvent.click(
      screen.getByLabelText(new RegExp(ingestText("compileAfterIngesting"))),
    ); // turn it off
    fireEvent.click(screen.getByText(ingestText("startIngest")));

    expect(start).toHaveBeenCalledWith("https://example.com/x", {
      compile: false,
      stackId: "0f8b1e42-1111-2222-3333-444455556666",
    });
  });

  it("will not start a blank source", () => {
    const start = vi.fn(async () => {});
    render(<IngestJobsPanel ingest={fakeIngest({ start })} onClose={() => {}} />);
    const button = screen.getByText(ingestText("startIngest")) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
  });

  it("lists jobs with a summary that names which half is moving", () => {
    render(
      <IngestJobsPanel
        ingest={fakeIngest({
          jobs: [
            job({
              ingest: { status: "succeeded", attempts: [] },
              compile: { status: "running", stage: "finalize", progress: null },
            }),
          ],
        })}
        onClose={() => {}}
      />,
    );
    expect(
      screen.getByText(
        ingestText("describeCompiling")(
          ingestText("describeSourceSaved"),
          ingestText("stageFinalize"),
        ),
      ),
    ).toBeDefined();
  });

  it("marks a job that is still moving as live, and a settled one as not", () => {
    render(
      <IngestJobsPanel
        ingest={fakeIngest({
          jobs: [
            job({ id: "ing_live" }),
            job({
              id: "ing_done",
              ingest: { status: "succeeded", attempts: [] },
              compile: { status: "succeeded", progress: null },
            }),
          ],
        })}
        onClose={() => {}}
      />,
    );
    expect(screen.getAllByText(ingestText("live"))).toHaveLength(1);
  });

  it("follows a job when its row is clicked", () => {
    const follow = vi.fn();
    render(
      <IngestJobsPanel ingest={fakeIngest({ jobs: [job()], follow })} onClose={() => {}} />,
    );
    fireEvent.click(
      screen.getByText(ingestText("describeIngesting")(ingestText("stageCommitting"))),
    );
    expect(follow).toHaveBeenCalledWith("ing_01J8Z4Q7X3");
  });

  it("shows the poll notice verbatim and lets it be dismissed", () => {
    const clearPollNotice = vi.fn();
    render(
      <IngestJobsPanel
        ingest={fakeIngest({
          pollNotice: { kind: "unavailable", message: ingestText("noticeNotTracking") },
          clearPollNotice,
        })}
        onClose={() => {}}
      />,
    );
    expect(screen.getByRole("alert").textContent).toContain(ingestText("noticeNotTracking"));
    fireEvent.click(screen.getByText(ingestText("dismiss")));
    expect(clearPollNotice).toHaveBeenCalled();
  });
});

/**
 * The hook, driven through the real ApiClient with a stubbed fetch.
 *
 * This is the integration the component tests cannot see: a 503 from the server
 * must arrive as an `unavailable` notice and NOT as a job that vanished.
 */
describe("useIngest wiring", () => {
  function Probe({
    client,
    stackId,
    onRender,
  }: {
    client: ApiClient;
    stackId: string | null;
    onRender: (r: UseIngestResult) => void;
  }) {
    const result = useIngest({ client, stackId });
    onRender(result);
    return (
      <div>
        <span data-testid="notice">{result.pollNotice?.kind ?? "none"}</span>
        <span data-testid="following">{String(result.following)}</span>
      </div>
    );
  }

  it("reports a 503 as unavailable rather than unknown", async () => {
    const client = new ApiClient({
      baseUrl: "/api",
      headers: () => ({ "x-dev-token": "t" }),
      fetchImpl: (async (url: string) => {
        if (String(url).endsWith("/ingest/jobs")) {
          return new Response(JSON.stringify({ jobs: [] }), { status: 200 });
        }
        return new Response(JSON.stringify({ error: { code: "jobs_unavailable" } }), { status: 503 });
      }) as unknown as typeof fetch,
    });

    let latest: UseIngestResult | undefined;
    render(<Probe client={client} stackId="0f8b1e42" onRender={(r) => (latest = r)} />);

    await waitFor(() => expect(latest?.loadingList).toBe(false));
    latest!.follow("ing_1");

    await waitFor(() => expect(screen.getByTestId("notice").textContent).toBe("unavailable"));
    expect(screen.getByTestId("following").textContent).toBe("false");
  });

  it("issues no request at all when the link names no stack", async () => {
    // This is the whole reason the block exists. A list read with no Stack is not an
    // empty list: it is somebody else's data or an error the user cannot read, so
    // the correct number of requests here is zero.
    const seen: string[] = [];
    const client = new ApiClient({
      baseUrl: "/api",
      headers: () => ({ "x-user-id": "alice" }),
      fetchImpl: (async (url: string) => {
        seen.push(String(url));
        return new Response(JSON.stringify({ jobs: [], documents: [] }), { status: 200 });
      }) as unknown as typeof fetch,
    });

    let latest: UseIngestResult | undefined;
    render(<Probe client={client} stackId={null} onRender={(r) => (latest = r)} />);

    await waitFor(() => expect(latest).toBeDefined());
    // The ONE request this state may make is `GET /stacks`, and it is not a read of a
    // tenant: it is the list of choices the S4 copy tells the user to pick from, so it
    // cannot itself require already knowing a Stack. Everything tenant-scoped stays at
    // zero — a jobs or documents read with no Stack is somebody else's data.
    const tenantRequests = () => seen.filter((url) => !url.endsWith("/stacks"));
    expect(tenantRequests()).toEqual([]);
    expect(latest!.loadingList).toBe(false);
    expect(latest!.stackId).toBeNull();
    expect(latest!.blockedProblem).toContain("stackId");

    // Every action the panel could still reach, including the ones it no longer
    // renders, stops at the hook instead of reaching the client.
    latest!.follow("ing_1");
    latest!.stopFollowing();
    await latest!.start("https://example.com/a");
    await latest!.ingestDocument("d1");
    await latest!.refreshList();
    await latest!.listDocuments();
    expect(tenantRequests()).toEqual([]);
  });

  it("reports a 404 as unknown", async () => {
    const client = new ApiClient({
      baseUrl: "/api",
      headers: () => ({ "x-dev-token": "t" }),
      fetchImpl: (async (url: string) => {
        if (String(url).endsWith("/ingest/jobs")) {
          return new Response(JSON.stringify({ jobs: [] }), { status: 200 });
        }
        return new Response(JSON.stringify({ error: { code: "job_not_found" } }), { status: 404 });
      }) as unknown as typeof fetch,
    });

    let latest: UseIngestResult | undefined;
    render(<Probe client={client} stackId="0f8b1e42" onRender={(r) => (latest = r)} />);

    await waitFor(() => expect(latest?.loadingList).toBe(false));
    latest!.follow("ing_1");

    // A single 404 is TOLERATED now: a foreign Stack's durable mirror can lag by a
    // tick, and reporting the first one as expired would call a running job gone.
    // The notice only appears once the 404 persists, so this asserts the eventual
    // outcome rather than the first read.
    await waitFor(
      () => expect(screen.getByTestId("notice").textContent).toBe("unknown"),
      { timeout: 5_000 },
    );
  });
});

/**
 * The Stack the ingest uses, driven end to end: the panel over the REAL hook and the
 * REAL client, with only the transport stubbed.
 *
 * Nothing here asserts hook or component internals, because the two facts S3/S4 are
 * about are both public: which Stack the control shows as selected (the rendered
 * select) and which Stack the request carries (what the client serialized). A mocked
 * `start()` would prove neither, and it is exactly the seam where the old bug — the
 * link's value overwriting the choice — used to be invisible.
 */

const SETTLED_JOB: IngestJob = {
  id: "job_1",
  source: "https://example.com/a",
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
  ingest: { status: "succeeded", stage: "committing", attempts: [] },
  compile: { status: "succeeded", stage: "finalize", progress: null },
};

interface Wire {
  method: string;
  url: string;
  body: Record<string, unknown> | undefined;
  /** The headers the client actually sent, so a legacy identity header can be refused. */
  headers: Record<string, string>;
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

/**
 * One row of `GET /documents` as the server now answers it.
 *
 * `current` is deliberately built by the CALLER: when the wiki cannot be read the
 * server omits the key entirely, and a helper that defaulted it would make that third
 * state unrepresentable in a test.
 */
function ingestState(overrides: Partial<DocumentIngestState> = {}): DocumentIngestState {
  return {
    jobId: "job_1",
    requestedAt: "2026-01-01T00:00:00.000Z",
    ingestedAt: "2026-01-01T00:00:10.000Z",
    known: true,
    ...overrides,
  };
}

/** A stored document plus the ingest state the listing carries for it. */
function listedDocument(overrides: Partial<ListedDocument> = {}): ListedDocument {
  return {
    id: "d1",
    filename: "contrato.pdf",
    bytes: 2048,
    contentType: "application/pdf",
    createdAt: "2026-01-01T00:00:00.000Z",
    contentHash: "a3".repeat(32),
    ingest: ingestState({ current: true }),
    ...overrides,
  };
}

/**
 * A real client over a recording transport. `answer` gets first refusal on each
 * request, which is how one test makes `GET /stacks` list two Stacks and another
 * makes it fail; everything else answers the settled-job shape so the poll loop
 * ends on its first read instead of scheduling timers.
 */
function stackingClient(
  answer: (wire: Wire) => Response | undefined,
  /**
   * The headers the client sends. The default is the legacy shape a few older cases
   * still build; `{}` is what the app itself sends (cookie only), which is what the
   * document cases use so they can prove no identity header goes out.
   */
  identityHeaders: Record<string, string> = { "x-user-id": "alice" },
) {
  const seen: Wire[] = [];
  const fetchImpl = (async (url: string, init?: RequestInit) => {
    const href = String(url);
    const method = init?.method ?? "GET";
    const wire: Wire = {
      method,
      url: href,
      body:
        typeof init?.body === "string"
          ? (JSON.parse(init.body) as Record<string, unknown>)
          : undefined,
      headers: { ...((init?.headers as Record<string, string> | undefined) ?? {}) },
    };
    seen.push(wire);

    const custom = answer(wire);
    if (custom) return custom;

    if (method === "POST" && href.endsWith("/ingest/jobs")) {
      return jsonResponse(
        {
          jobId: SETTLED_JOB.id,
          status: "queued",
          stage: "queued",
          ingest: { status: "queued", attempts: [] },
          compile: { status: "queued", progress: null },
        },
        202,
      );
    }
    if (href.includes("/ingest/jobs/")) return jsonResponse(SETTLED_JOB);
    if (href.endsWith("/documents")) return jsonResponse({ documents: [] });
    return jsonResponse({ jobs: [] });
  }) as unknown as typeof fetch;

  const client = new ApiClient({
    baseUrl: "/api",
    headers: () => identityHeaders,
    fetchImpl,
  });

  return {
    client,
    seen,
    posts: () => seen.filter((wire) => wire.method === "POST"),
    polls: () => seen.filter((wire) => wire.method === "GET" && wire.url.includes("/ingest/jobs/")),
  };
}

function StackPanel({ client, stackId }: { client: ApiClient; stackId: string | null }) {
  const ingest = useIngest({ client, stackId });
  return <IngestJobsPanel ingest={ingest} onClose={() => {}} />;
}

describe("IngestJobsPanel: the Stack the ingest uses", () => {
  it("offers the known Stacks, preselects the link's, and submits the chosen one (S3)", async () => {
    const { client, posts } = stackingClient(({ method, url }) =>
      method === "GET" && url.endsWith("/stacks")
        ? jsonResponse({ stackIds: ["A", "C"] })
        : undefined,
    );

    render(<StackPanel client={client} stackId="A" />);

    // Preselected from the link, before the list even answers: the panel is usable
    // with what the link already says.
    const select = screen.getByLabelText(ingestText("stackControl")) as HTMLSelectElement;
    expect(select.value).toBe("A");

    await waitFor(() => expect(screen.getByRole("option", { name: "C" })).toBeDefined());

    fireEvent.change(select, { target: { value: "C" } });
    expect(select.value).toBe("C");

    fireEvent.change(screen.getByLabelText(ingestText("sourceLabel")), {
      target: { value: "https://example.com/a" },
    });
    fireEvent.click(screen.getByText(ingestText("startIngest")));

    await waitFor(() => expect(posts()).toHaveLength(1));
    expect(posts()[0]!.body).toEqual({
      source: "https://example.com/a",
      compile: true,
      stackId: "C",
    });
  });

  it("watches the job it started in the chosen Stack when the link names none (S3)", async () => {
    // The known gap this pins: with no Stack in the link, the POST went out but the
    // poll was still gated on the link, so the job never showed progress. A POST
    // alone is not the behavior; the follow has to read the same tenant.
    const { client, posts, polls } = stackingClient(({ method, url }) =>
      method === "GET" && url.endsWith("/stacks")
        ? jsonResponse({ stackIds: ["C"] })
        : undefined,
    );

    render(<StackPanel client={client} stackId={null} />);

    const select = screen.getByLabelText(ingestText("stackControl")) as HTMLSelectElement;
    expect(select.value).toBe("");
    await waitFor(() => expect(screen.getByRole("option", { name: "C" })).toBeDefined());
    fireEvent.change(select, { target: { value: "C" } });

    // Choosing a Stack is what makes the write surface available: the panel stays
    // visible and explains itself, it does not stay inert.
    fireEvent.change(screen.getByLabelText(ingestText("sourceLabel")), {
      target: { value: "https://example.com/a" },
    });
    fireEvent.click(screen.getByText(ingestText("startIngest")));

    await waitFor(() => expect(posts()).toHaveLength(1));
    expect(posts()[0]!.body).toEqual({
      source: "https://example.com/a",
      compile: true,
      stackId: "C",
    });

    await waitFor(() => expect(polls().length).toBeGreaterThan(0));
    expect(polls()[0]!.url).toContain("stackId=C");
  });

  it("still submits the link's Stack when the control is never touched (S2)", async () => {
    const { client, posts } = stackingClient(({ method, url }) =>
      method === "GET" && url.endsWith("/stacks")
        ? jsonResponse({ stackIds: ["A", "C"] })
        : undefined,
    );

    render(<StackPanel client={client} stackId="A" />);
    await waitFor(() => expect(screen.getByRole("option", { name: "C" })).toBeDefined());

    fireEvent.change(screen.getByLabelText(ingestText("sourceLabel")), {
      target: { value: "https://example.com/a" },
    });
    fireEvent.click(screen.getByText(ingestText("startIngest")));

    await waitFor(() => expect(posts()).toHaveLength(1));
    expect(posts()[0]!.body).toEqual({
      source: "https://example.com/a",
      compile: true,
      stackId: "A",
    });
  });

  it("states that no Stack is named, and starts nothing, when no Stack can be resolved (S4)", async () => {
    const { client, posts } = stackingClient(({ method, url }) =>
      method === "GET" && url.endsWith("/stacks")
        ? jsonResponse({ stackIds: [] })
        : undefined,
    );

    render(<StackPanel client={client} stackId={null} />);

    await waitFor(() =>
      expect(screen.getByLabelText(ingestText("stackControl"))).toBeDefined(),
    );

    // The exact copy, not a second sentence invented here: no Stack chosen and none
    // in the link is the S4 case, and the panel says it rather than pretending.
    expect(screen.getByText(ingestText("unresolvedStackIdNotice"))).toBeDefined();

    // Nothing to submit into, so nothing was submitted: the surface is not a dead
    // end, it is honest about the missing tenant.
    expect(screen.queryByText(ingestText("startIngest"))).toBeNull();
    expect(posts()).toEqual([]);
  });

  it("keeps the panel usable, with the link's Stack selectable, when GET /stacks fails (S3)", async () => {
    const { client } = stackingClient(({ method, url }) =>
      method === "GET" && url.endsWith("/stacks")
        ? jsonResponse({ error: { code: "internal_error" } }, 500)
        : undefined,
    );

    render(<StackPanel client={client} stackId="A" />);

    // A list of choices that could not be read is not an ingest that cannot run: the
    // link's Stack still names the right tenant, so it must remain the selected and
    // available value instead of the control going blank.
    const select = screen.getByLabelText(ingestText("stackControl")) as HTMLSelectElement;
    expect(select.value).toBe("A");
    expect(screen.getByRole("option", { name: "A" })).toBeDefined();
    expect(screen.getByLabelText(ingestText("sourceLabel"))).toBeDefined();
    expect(screen.queryByRole("alert")).toBeNull();
  });
});

/**
 * WHY THESE ASSERTIONS
 *
 * The operator controls are the surface's most dangerous buttons, and the rules they
 * must not break are all invisible from a screenshot:
 *
 *   - they belong to the job the user is LOOKING AT, and act on that id;
 *   - they are disabled while THAT id's request is out, so a double click cannot mean
 *     two deletes;
 *   - they are not pre-judged: a running job still offers Delete, because the `409` is
 *     the authority on whether it may be deleted, not our reading of its status;
 *   - a refusal is rendered in the host's own words (`job_still_working`), because a
 *     working job is REFUSED, not stopped — there is no cancel anywhere in this product;
 *   - deleting the job being watched leaves no spinner and no stale detail behind.
 */
describe("IngestJobsPanel: delete and retry", () => {
  it("offers Delete and Retry for the job on screen, and acts on its id", () => {
    const deleteJob = vi.fn(async () => {});
    const retryJob = vi.fn(async () => {});
    const active = job();
    render(
      <IngestJobsPanel
        ingest={fakeIngest({ activeJob: active, activeId: active.id, deleteJob, retryJob })}
        onClose={() => {}}
      />,
    );

    const del = screen.getByRole("button", { name: deleteJobName(active.id) });
    const retry = screen.getByRole("button", { name: retryJobName(active.id) });

    fireEvent.click(del);
    fireEvent.click(retry);
    expect(deleteJob).toHaveBeenCalledWith(active.id);
    expect(retryJob).toHaveBeenCalledWith(active.id);
  });

  it("does not pre-judge deletability from the job's status", () => {
    // The row is still moving, which is exactly the case the host answers with
    // `409 job_still_working`. Disabling the button here would be our guess winning over
    // the service's answer — and it would hide the refusal the user needs to read.
    const active = job({ ingest: { status: "running", stage: "committing", attempts: [] } });
    render(
      <IngestJobsPanel
        ingest={fakeIngest({ activeJob: active, activeId: active.id })}
        onClose={() => {}}
      />,
    );

    const del = screen.getByRole("button", { name: deleteJobName(active.id) }) as HTMLButtonElement;
    const retry = screen.getByRole("button", { name: retryJobName(active.id) }) as HTMLButtonElement;
    expect(del.disabled).toBe(false);
    expect(retry.disabled).toBe(false);
  });

  it("disables them while that job's own request is in flight", () => {
    const active = job();
    const { rerender } = render(
      <IngestJobsPanel
        ingest={fakeIngest({ activeJob: active, activeId: active.id, deletingIds: new Set([active.id]) })}
        onClose={() => {}}
      />,
    );

    // While the delete is out, one click cannot become two, and the label says which
    // request is running rather than leaving a dead-looking button.
    const deleting = screen.getByRole("button", { name: deleteJobName(active.id) }) as HTMLButtonElement;
    const retryWhileDeleting = screen.getByRole("button", { name: retryJobName(active.id) }) as HTMLButtonElement;
    expect(deleting.disabled).toBe(true);
    expect(deleting.textContent).toBe(ingestText("deleting"));
    expect(retryWhileDeleting.disabled).toBe(true);

    rerender(
      <IngestJobsPanel
        ingest={fakeIngest({ activeJob: active, activeId: active.id, retryingIds: new Set([active.id]) })}
        onClose={() => {}}
      />,
    );
    const retrying = screen.getByRole("button", { name: retryJobName(active.id) }) as HTMLButtonElement;
    const delWhileRetrying = screen.getByRole("button", { name: deleteJobName(active.id) }) as HTMLButtonElement;
    expect(retrying.disabled).toBe(true);
    expect(retrying.textContent).toBe(ingestText("retrying"));
    expect(delWhileRetrying.disabled).toBe(true);
  });

  it("renders no controls at all when the surface is blocked for lack of a Stack", () => {
    // The jobs are supplied on purpose: the controls must be absent because the surface
    // has no tenant, not because the fixture happened to be empty.
    render(
      <IngestJobsPanel
        ingest={fakeIngest({
          stackId: null,
          resolvedStackId: null,
          stackIds: [],
          blockedProblem: ingestText("missingStackIdProblem"),
          jobs: [job()],
          activeJob: job(),
          activeId: job().id,
        })}
        onClose={() => {}}
      />,
    );

    expect(screen.queryByRole("button", { name: anyDeleteJobName() })).toBeNull();
    expect(screen.queryByRole("button", { name: anyRetryJobName() })).toBeNull();
  });

  it("never offers a cancel, because the upstream service has none", () => {
    const active = job();
    render(
      <IngestJobsPanel
        ingest={fakeIngest({ activeJob: active, activeId: active.id, following: true })}
        onClose={() => {}}
      />,
    );

    // A working job is REFUSED, not stopped. Any control or copy promising interruption
    // would be a promise this product cannot keep.
    for (const name of [/cancel/i, /stop/i, /abort/i, /interrupt/i]) {
      expect(screen.queryByRole("button", { name })).toBeNull();
    }
  });
});

/**
 * THE MARK HAS THREE STATES, AND "UNKNOWN" IS NOT "NO"
 *
 * `GET /documents` says three different things about a document and the panel must not
 * collapse them:
 *
 *   - `current: true`  — the content the wiki holds in this Stack is these bytes;
 *   - `current: false` — it is not, and that is a verified answer, so the row is bare;
 *   - `known: false`   — the wiki could not be read, and the `current` KEY IS ABSENT.
 *     Rendering that as "not ingested" would be a claim about the user's data that
 *     nothing verified, so it says "no data" and says why.
 *
 * The last case here is the cross-cutting one: the mark is derived from the listing the
 * panel already reads, so it costs no request, and no request carries a legacy identity
 * header (`x-user-id` / `x-dev-token` are dead; the tenant travels as `x-stack-id`).
 */
describe("IngestJobsPanel: the ingested mark and the two states that are not it", () => {
  it("marks a document whose content is still the one the wiki holds (S4)", () => {
    const { container } = render(
      <IngestJobsPanel ingest={fakeIngest({ documents: [listedDocument()] })} onClose={() => {}} />,
    );

    const mark = container.querySelector('[data-ingest-state="current"]');
    expect(mark).not.toBeNull();
    expect(mark?.textContent).toBe(ingestText("documentIngestedMark"));
    // The tooltip says WHAT was verified, because "current" alone is a claim the user
    // cannot check from here.
    expect(mark?.getAttribute("title")).toBe(ingestText("documentIngestedTitle"));
    // And the row's removal control is the retraction-backed one, named for what it does:
    // the "cannot ask for a retraction yet" hint is gone because it is no longer true.
    const row = mark?.closest("li");
    expect(row?.textContent).toContain(ingestText("removeFromWiki"));
    expect(row?.textContent).not.toMatch(/cannot ask for yet/i);
  });

  it("renders NO mark for a document the wiki does not hold", () => {
    const { container } = render(
      <IngestJobsPanel
        ingest={fakeIngest({
          documents: [listedDocument({ ingest: ingestState({ current: false, ingestedAt: null }) })],
        })}
        onClose={() => {}}
      />,
    );

    // A verified "no" is not a marker: the row simply carries nothing.
    expect(container.querySelector("[data-ingest-state]")).toBeNull();
    expect(screen.queryByText(ingestText("documentIngestedMark"))).toBeNull();
    // And it is not the unknown state either — those two are different answers.
    expect(container.querySelector('[data-ingest-state="unknown"]')).toBeNull();
    expect(screen.queryByText(ingestText("documentNoDataMark"))).toBeNull();
  });

  it("says 'no data' when the wiki could not be read, never 'not ingested'", () => {
    // `known: false` arrives with NO `current` key on the wire: the absence of the key
    // IS the third state, and the type keeps it expressible instead of coercing it to
    // `false`.
    const { container } = render(
      <IngestJobsPanel
        ingest={fakeIngest({
          documents: [listedDocument({ ingest: ingestState({ known: false, ingestedAt: null }) })],
        })}
        onClose={() => {}}
      />,
    );

    const mark = container.querySelector('[data-ingest-state="unknown"]');
    expect(mark).not.toBeNull();
    expect(mark?.textContent).toBe(ingestText("documentNoDataMark"));
    // Visually distinct AND explained: the tooltip names the cause, the wiki read.
    expect(mark?.getAttribute("title")).toBe(ingestText("documentNoDataTitle"));
    // Not a check, and distinguishable from the bare "not ingested" row asserted above:
    // one states missing data, the other states nothing at all.
    expect(screen.queryByText(ingestText("documentIngestedMark"))).toBeNull();
    expect(screen.queryByText("not ingested")).toBeNull();
  });

  it("renders no mark and no error for a legacy row with no content hash", () => {
    // A row stored before the hash existed has no content identity, so nothing can be
    // said about it: no check, no "no data", and no error box invented from a null.
    const { container } = render(
      <IngestJobsPanel
        ingest={fakeIngest({
          documents: [
            listedDocument({ contentHash: null, ingest: ingestState({ current: false, ingestedAt: null }) }),
            listedDocument({
              id: "d2",
              filename: "sin-hash-y-sin-wiki.pdf",
              contentHash: null,
              ingest: ingestState({ known: false, ingestedAt: null }),
            }),
          ],
        })}
        onClose={() => {}}
      />,
    );

    expect(container.querySelector("[data-ingest-state]")).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
    // Both rows are on screen: this is an absence of a claim, not an absence of data.
    expect(screen.getByText("contrato.pdf")).toBeDefined();
    expect(screen.getByText("sin-hash-y-sin-wiki.pdf")).toBeDefined();
  });

  it("renders all three states from ONE listing and adds no request of its own", async () => {
    const { client, seen } = stackingClient(
      ({ method, url }) =>
        method === "GET" && url.endsWith("/documents")
          ? jsonResponse({
              documents: [
                listedDocument({ id: "d1", filename: "vigente.pdf" }),
                listedDocument({
                  id: "d2",
                  filename: "no-ingestado.pdf",
                  ingest: ingestState({ current: false, ingestedAt: null }),
                }),
                listedDocument({
                  id: "d3",
                  filename: "sin-datos.pdf",
                  ingest: ingestState({ known: false, ingestedAt: null }),
                }),
              ],
            })
          : undefined,
      // The app's own headers: cookie only, no synthetic identity.
      {},
    );

    const { container } = render(<StackPanel client={client} stackId="A" />);
    await screen.findByText("sin-datos.pdf");

    const rowOf = (filename: string) =>
      Array.from(container.querySelectorAll("li")).find((li) => li.textContent?.includes(filename));

    const current = rowOf("vigente.pdf")?.querySelector('[data-ingest-state="current"]');
    expect(current?.textContent).toBe(ingestText("documentIngestedMark"));
    const unknown = rowOf("sin-datos.pdf")?.querySelector('[data-ingest-state="unknown"]');
    expect(unknown?.textContent).toBe(ingestText("documentNoDataMark"));
    expect(rowOf("no-ingestado.pdf")?.querySelector("[data-ingest-state]")).toBeNull();

    // The mark costs no request: the panel still reads the listing ONCE.
    expect(seen.filter((wire) => wire.method === "GET" && wire.url === "/api/documents")).toHaveLength(1);
    // And nothing on the wire carries a legacy identity header.
    for (const wire of seen) {
      expect(wire.headers["x-user-id"]).toBeUndefined();
      expect(wire.headers["x-dev-token"]).toBeUndefined();
    }
  });
});

/**
 * REMOVE IS A RETRACTION (S7)
 *
 * `Remove` used to call `DELETE /documents/:id`, which is local cleanup, so an ingested
 * document was refused there and the row said removal was not available yet. The human
 * overrode that gate: removal must consume the retraction endpoint NOW, not after the
 * upstream deletion ships. So the control says what it does, and the wire shows ONE
 * request to the endpoint that does it.
 *
 * What is pinned here, and why each half matters:
 *
 *  - the REQUEST: exactly one `POST /documents/<id>/retract`, carrying the Stack the way
 *    every other document call carries it, and ZERO deletes — a delete riding along is the
 *    regression this step exists to prevent;
 *  - the ANSWER: the `202`'s job id is FOLLOWED (the wiki deletes and recompiles in one
 *    job upstream) and the list is re-read;
 *  - the REFUSALS: the service's own sentence reaches the screen whole, the row stays
 *    listed because nothing was removed, and nothing is retried;
 *  - the CONTROL: disabled while ITS request is out, visible words naming the action, and
 *    the historical accessible name kept byte for byte.
 */
describe("IngestJobsPanel: Remove from wiki consumes the retraction endpoint (S7)", () => {
  const RETRACT_PATH = "/api/documents/d1/retract";

  /** A transport holding one ingested document, answering the retraction as told. */
  function removalClient(answer: (wire: Wire) => Response | undefined) {
    return stackingClient(
      (wire) => {
        if (wire.method === "GET" && wire.url.endsWith("/documents")) {
          return jsonResponse({ documents: [listedDocument()] });
        }
        return answer(wire);
      },
      // The app's own headers: cookie only, no synthetic identity.
      {},
    );
  }

  /**
   * The same transport, with the retraction POST held open.
   *
   * `stackingClient` answers synchronously, and "still in flight" is exactly the state a
   * second click must be refused in — so this one case builds its own transport around a
   * promise the test releases.
   */
  function gatedRemovalClient() {
    const seen: Wire[] = [];
    let open: (response: Response) => void = () => {};
    const gate = new Promise<Response>((resolve) => {
      open = resolve;
    });
    const fetchImpl = (async (url: string, init?: RequestInit) => {
      const href = String(url);
      const method = init?.method ?? "GET";
      seen.push({
        method,
        url: href,
        body:
          typeof init?.body === "string"
            ? (JSON.parse(init.body) as Record<string, unknown>)
            : undefined,
        headers: { ...((init?.headers as Record<string, string> | undefined) ?? {}) },
      });
      if (method === "POST" && href === RETRACT_PATH) return gate;
      if (method === "GET" && href.endsWith("/documents")) {
        return jsonResponse({ documents: [listedDocument()] });
      }
      if (href.includes("/ingest/jobs/")) return jsonResponse(SETTLED_JOB);
      return jsonResponse({ jobs: [] });
    }) as unknown as typeof fetch;
    const client = new ApiClient({ baseUrl: "/api", headers: () => ({}), fetchImpl });
    return { client, seen, release: (response: Response) => open(response) };
  }

  /** The one control this block is about, addressed the way assistive tech names it. */
  const removeButton = () =>
    screen.findByRole("button", { name: ingestText("deleteDocumentLabel")("contrato.pdf") });

  const retractions = (seen: Wire[]) =>
    seen.filter((wire) => wire.method === "POST" && wire.url === RETRACT_PATH);

  it("issues ONE retraction POST and no DELETE at all", async () => {
    const { client, seen } = removalClient((wire) =>
      wire.method === "POST" && wire.url === RETRACT_PATH
        ? jsonResponse({ jobId: "job_retract_1" }, 202)
        : undefined,
    );

    render(<StackPanel client={client} stackId="A" />);
    fireEvent.click(await removeButton());

    await waitFor(() => expect(retractions(seen)).toHaveLength(1));
    // The Stack travels the way every other document call carries it (a header), not as a
    // second spelling in the query.
    expect(retractions(seen)[0]!.headers["x-stack-id"]).toBe("A");
    expect(retractions(seen)[0]!.url).not.toContain("?");
    // One click, one request — and NOT the delete, which is a different operation.
    expect(seen.some((wire) => wire.method === "DELETE")).toBe(false);
    expect(seen.some((wire) => wire.url.includes("/documents/d1") && wire.method !== "POST")).toBe(
      false,
    );
  });

  it("follows the job id the acceptance carries, and re-reads the list", async () => {
    const { client, seen } = removalClient((wire) =>
      wire.method === "POST" && wire.url === RETRACT_PATH
        ? jsonResponse({ jobId: "job_retract_7" }, 202)
        : undefined,
    );

    render(<StackPanel client={client} stackId="A" />);
    fireEvent.click(await removeButton());

    // The deletion and the recompile that follows it are ONE job upstream, and this panel
    // is the only surface that can watch it.
    await waitFor(() =>
      expect(
        seen.some((wire) => wire.method === "GET" && wire.url.includes("/ingest/jobs/job_retract_7")),
      ).toBe(true),
    );
    // Accepted means the row's state just changed: one read on mount, one after the accept.
    await waitFor(() =>
      expect(seen.filter((wire) => wire.method === "GET" && wire.url === "/api/documents")).toHaveLength(2),
    );
  });

  it("shows the delete guard's 409 verbatim, keeps the row and does not retry", async () => {
    const SAID =
      'Document "d1" is ingested; retract it with POST /documents/d1/retract before deleting it';
    const { client, seen } = removalClient((wire) =>
      wire.method === "POST" && wire.url === RETRACT_PATH
        ? jsonResponse({ error: "document_ingested", message: SAID }, 409)
        : undefined,
    );

    render(<StackPanel client={client} stackId="A" />);
    fireEvent.click(await removeButton());

    await waitFor(() => expect(screen.getByRole("alert").textContent).toBe(SAID));
    // The document fact, never the concurrency lock's sentence.
    expect(screen.getByRole("alert").textContent).not.toContain(ingestText("noticeAlreadyRunning"));

    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(retractions(seen)).toHaveLength(1);
    // A refusal removed nothing: the row is still listed.
    expect(screen.getByText("contrato.pdf")).toBeDefined();
    expect(screen.queryByText(ingestText("noDocuments"))).toBeNull();
  });

  it("shows 'there is nothing to retract' verbatim, keeps the row and does not retry", async () => {
    // The refusal the endpoint really answers when this Stack has no ingest of these
    // bytes. Its sentence is the answer — a paraphrase would drop the fact — and it must
    // not arrive as the concurrency lock's retry advice.
    const SAID = 'Document "d1" has no ingest recorded in Stack "A"; there is nothing to retract';
    const { client, seen } = removalClient((wire) =>
      wire.method === "POST" && wire.url === RETRACT_PATH
        ? jsonResponse({ error: "document_not_ingested", message: SAID }, 409)
        : undefined,
    );

    render(<StackPanel client={client} stackId="A" />);
    fireEvent.click(await removeButton());

    await waitFor(() => expect(screen.getByRole("alert").textContent).toBe(SAID));
    expect(screen.getByRole("alert").textContent).not.toContain(ingestText("noticeAlreadyRunning"));

    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(retractions(seen)).toHaveLength(1);
    expect(screen.getByText("contrato.pdf")).toBeDefined();
  });

  it("shows an unavailable deployment's 503 verbatim, keeps the row and does not retry", async () => {
    // The LIVE behaviour of a deployment with SOURCE_RETRACTION_ENABLED off. What the
    // operator reads must be the server's sentence, which names the variable — not this
    // client's "the ingest service does not track jobs", which reports a different gap and
    // offers no way forward.
    const SAID =
      "source retraction is not enabled in this deployment: set SOURCE_RETRACTION_ENABLED=true " +
      "to let the wiki delete a compiled source and recompile without it";
    const { client, seen } = removalClient((wire) =>
      wire.method === "POST" && wire.url === RETRACT_PATH
        ? jsonResponse({ error: "retraction_disabled", message: SAID }, 503)
        : undefined,
    );

    render(<StackPanel client={client} stackId="A" />);
    fireEvent.click(await removeButton());

    await waitFor(() => expect(screen.getByRole("alert").textContent).toBe(SAID));
    expect(screen.getByRole("alert").textContent).toContain("SOURCE_RETRACTION_ENABLED");
    expect(screen.getByRole("alert").textContent).not.toContain(ingestText("noticeNotTracking"));

    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(retractions(seen)).toHaveLength(1);
    expect(screen.getByText("contrato.pdf")).toBeDefined();
  });

  it("disables the control while its request is in flight, so a second click is not a request", async () => {
    const { client, seen, release } = gatedRemovalClient();

    render(<StackPanel client={client} stackId="A" />);
    fireEvent.click(await removeButton());

    await waitFor(() =>
      expect(
      (screen.getByRole("button", { name: ingestText("deleteDocumentLabel")("contrato.pdf") }) as HTMLButtonElement).disabled,
    ).toBe(
        true,
      ),
    );
    // The visible words name the request that is out, like the job controls' do.
    expect(
      screen.getByRole("button", { name: ingestText("deleteDocumentLabel")("contrato.pdf") }).textContent,
    ).toBe(ingestText("removing"));
    fireEvent.click(
      screen.getByRole("button", { name: ingestText("deleteDocumentLabel")("contrato.pdf") }),
    );

    release(jsonResponse({ jobId: "job_retract_9" }, 202));
    await waitFor(() =>
      expect(
      (screen.getByRole("button", { name: ingestText("deleteDocumentLabel")("contrato.pdf") }) as HTMLButtonElement).disabled,
    ).toBe(
        false,
      ),
    );

    expect(retractions(seen)).toHaveLength(1);
  });

  it("says WHAT HAPPENED after an accepted retraction: retirada, not borrada", async () => {
    // The success channel, which this panel had none of: the acceptance used to be silent
    // apart from the job that appeared. The sentence is the retraction's own and names the
    // one thing that separates it from a file deletion — re-ingesting the same file clears it.
    const { client } = removalClient((wire) =>
      wire.method === "POST" && wire.url === RETRACT_PATH
        ? jsonResponse({ jobId: "job_retract_7" }, 202)
        : undefined,
    );

    render(<StackPanel client={client} stackId="A" />);
    fireEvent.click(await removeButton());

    const outcome = await waitFor(() => {
      const node = document.querySelector('[data-removal-outcome="retracted"]');
      expect(node).not.toBeNull();
      return node as HTMLElement;
    });
    expect(outcome.textContent).toBe(ingestText("documentRetracted")("contrato.pdf"));
    expect(outcome.textContent).toContain("contrato.pdf");
    expect(outcome.textContent).toMatch(/Volver a ingerir el mismo archivo la deshace/);
    // NOT the deletion's sentence: this row was tombstoned, not deleted.
    expect(outcome.textContent).not.toBe(ingestText("documentDeleted")("contrato.pdf"));
    // And not the failure channel: an accepted retraction is not a notice.
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("cannot draw a file deletion as a retraction: the kind selects the sentence", async () => {
    // The second verb is HELD by the owner, so no control produces this outcome — the panel is
    // mounted with the hook's result as it would be the day one does. What it must not do is
    // reuse the retraction's words: a deleted file is gone from this service, was never removed
    // from the wiki, and re-ingesting does not bring it back.
    render(
      <IngestJobsPanel
        ingest={fakeIngest({
          documents: [listedDocument()],
          documentsOutcome: { kind: "deleted", documentId: "d1", filename: "contrato.pdf" },
        })}
        onClose={() => {}}
      />,
    );

    const outcome = document.querySelector('[data-removal-outcome="deleted"]') as HTMLElement | null;
    expect(outcome).not.toBeNull();
    expect(outcome!.textContent).toBe(ingestText("documentDeleted")("contrato.pdf"));
    expect(outcome!.textContent).toMatch(/No se tocó el wiki/);
    expect(outcome!.textContent).not.toBe(ingestText("documentRetracted")("contrato.pdf"));
    expect(outcome!.textContent).not.toMatch(/Volver a ingerir el mismo archivo la deshace/);
    // One outcome on screen at a time, and it is this one.
    expect(document.querySelectorAll("[data-removal-outcome]")).toHaveLength(1);
  });

  it("keeps the accessible name stable while the visible words say what it does", async () => {
    // Two literals on purpose: the owner approved the visible change AND asked for the key
    // to stay, so `Delete <filename>` is the accessible name every other case addresses
    // this control by, and `Remove from wiki` is what a person reads. Pinned together so
    // they cannot drift apart silently.
    const { client } = removalClient((wire) =>
      wire.method === "POST" && wire.url === RETRACT_PATH
        ? jsonResponse({ jobId: "job_retract_1" }, 202)
        : undefined,
    );

    render(<StackPanel client={client} stackId="A" />);
    const button = await removeButton();

    expect(button.getAttribute("aria-label")).toBe(
      ingestText("deleteDocumentLabel")("contrato.pdf"),
    );
    expect(button.textContent).toBe(ingestText("removeFromWiki"));
  });

  it("carries no legacy identity header on the retraction or on the reads beside it", async () => {
    const { client, seen } = removalClient((wire) =>
      wire.method === "POST" && wire.url === RETRACT_PATH
        ? jsonResponse({ jobId: "job_retract_1" }, 202)
        : undefined,
    );

    render(<StackPanel client={client} stackId="A" />);
    fireEvent.click(await removeButton());
    await waitFor(() => expect(retractions(seen)).toHaveLength(1));

    expect(seen.length).toBeGreaterThan(0);
    for (const wire of seen) {
      expect(wire.headers["x-user-id"]).toBeUndefined();
      expect(wire.headers["x-dev-token"]).toBeUndefined();
    }
  });
});

/**
 * The controls over the REAL hook and the REAL client, with only the transport stubbed.
 *
 * A mocked `deleteJob` proves the button is wired; it cannot prove that a `409` reaches
 * the screen in the host's words, nor that deleting the followed job leaves the detail
 * pane empty. Those are the two facts an operator depends on, so they are driven end to
 * end here.
 */
describe("IngestJobsPanel: operator controls end to end", () => {
  const LISTED = SETTLED_JOB;

  /** A transport whose list holds one job, whose poll keeps it running, and whose DELETE answers as told. */
  function operatorClient(del: Response) {
    return stackingClient(({ method, url }) => {
      if (method === "DELETE") return del;
      if (method === "GET" && /\/ingest\/jobs\/[^?]+/.test(url)) {
        return jsonResponse({ ...LISTED, ingest: { status: "running", stage: "committing", attempts: [] } });
      }
      if (method === "GET" && /\/ingest\/jobs(\?|$)/.test(url)) {
        return jsonResponse({ jobs: [LISTED] });
      }
      return undefined;
    });
  }

  async function openTheJob() {
    fireEvent.click(await screen.findByText(new RegExp(ingestText("describeSourceSaved"))));
    return screen.findByRole("button", { name: anyDeleteJobName() });
  }

  it("renders the host's own 409 refusal verbatim, and sends the delete once", async () => {
    const { client, seen } = operatorClient(
      jsonResponse(
        {
          error: {
            code: "job_still_working",
            message: "job job_1 is still working; it was not deleted.",
          },
        },
        409,
      ),
    );

    render(<StackPanel client={client} stackId="A" />);
    const del = await openTheJob();
    fireEvent.click(del);

    await waitFor(() =>
      expect(screen.getByRole("alert").textContent).toContain("job_still_working"),
    );
    // The service's sentence too, not just its code: "it was not deleted" is the answer.
    expect(screen.getByRole("alert").textContent).toContain("it was not deleted");

    // One click, one request. A refusal is not something to hammer.
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(seen.filter((wire) => wire.method === "DELETE")).toHaveLength(1);
    // And the job is still on screen: a refused delete changed nothing.
    expect(screen.getByRole("button", { name: deleteJobName("job_1") })).toBeDefined();
  });

  it("deleting the followed job leaves no spinner and no stale detail", async () => {
    const { client, seen } = operatorClient(new Response(null, { status: 204 }));

    render(<StackPanel client={client} stackId="A" />);
    const del = await openTheJob();

    // A live job paints the following spinner; the delete has to take it away with it.
    await waitFor(() =>
      expect(screen.getByText(ingestText("updatingAutomatically"))).toBeDefined(),
    );

    fireEvent.click(del);

    await waitFor(() =>
      expect(screen.getByText(ingestText("emptyDetail"))).toBeDefined(),
    );
    expect(screen.queryByText(ingestText("updatingAutomatically"))).toBeNull();
    expect(screen.queryByRole("button", { name: anyDeleteJobName() })).toBeNull();
    expect(
      screen.queryByRole("region", { name: ingestText("jobSectionLabel")("job_1") }),
    ).toBeNull();

    // The request carried the link's Stack in the query, like every other ingest call.
    const deletes = seen.filter((wire) => wire.method === "DELETE");
    expect(deletes).toHaveLength(1);
    expect(deletes[0]!.url).toBe("/api/ingest/jobs/job_1?stackId=A");
  });

  it("retries the job on screen and follows the job the answer names", async () => {
    const { client, seen } = stackingClient(({ method, url }) => {
      if (method === "POST" && url.includes("/retry")) return jsonResponse({ jobId: "job_2" }, 202);
      if (method === "GET" && /\/ingest\/jobs\/[^?]+/.test(url)) return jsonResponse(SETTLED_JOB);
      if (method === "GET" && /\/ingest\/jobs(\?|$)/.test(url)) return jsonResponse({ jobs: [LISTED] });
      return undefined;
    });

    render(<StackPanel client={client} stackId="A" />);
    await openTheJob();
    const retry = screen.getByRole("button", { name: anyRetryJobName() });
    fireEvent.click(retry);

    // The NEW job is the one watched: it is the one that will make progress.
    await waitFor(() =>
      expect(seen.some((wire) => wire.url === "/api/ingest/jobs/job_2?stackId=A")).toBe(true),
    );
    const retries = seen.filter((wire) => wire.method === "POST" && wire.url.includes("/retry"));
    expect(retries).toHaveLength(1);
    expect(retries[0]!.url).toBe("/api/ingest/jobs/job_1/retry?stackId=A");
  });
});

/**
 * THE PANEL TELLS THE HOOK IT IS ON SCREEN
 *
 * The hook lives above the view switch, on purpose: a follow must survive a trip to the
 * chat tab. That is exactly why the interval refresh cannot live on the hook's own mount —
 * it would keep reading a list nobody is looking at. The panel is the thing that knows when
 * the surface is open, so it says so, and says so again on the way out (S5 of
 * `odd/tasks/ingest-follow-resilience.md`).
 *
 * Asserted on the wiring rather than on a timer: the interval itself is proven in
 * `web/src/lib/use-ingest.test.tsx` with an injected length, and re-proving it here would
 * mean waiting five real seconds for the same statement.
 */
describe("IngestJobsPanel: it announces itself as live while it is open", () => {
  it("sets the list live on mount and off on unmount", () => {
    const setListLive = vi.fn();
    const { unmount } = render(
      <IngestJobsPanel ingest={fakeIngest({ setListLive })} onClose={() => {}} />,
    );

    expect(setListLive).toHaveBeenCalledWith(true);

    unmount();
    expect(setListLive).toHaveBeenLastCalledWith(false);
  });

  it("still announces itself on the blocked surface, so the choice can be acted on", () => {
    // The blocked panel renders a different tree, but it is the same open surface: one
    // wiring at the top of the component, not one per branch.
    const setListLive = vi.fn();
    render(
      <IngestJobsPanel
        ingest={fakeIngest({ setListLive, blockedProblem: "This page needs a stackId in the link." })}
        onClose={() => {}}
      />,
    );

    expect(setListLive).toHaveBeenCalledWith(true);
  });
});

/**
 * «RECOMPILAR TODO» FROM A DOCUMENT ROW (recompile-todo S6/S7/S8), driven through the REAL hook
 * and the REAL client over a recording transport.
 *
 * ONE click runs FOUR body-less requests IN SEQUENCE, each with its own visible state and result
 * on the row:
 *
 *   1. `POST /stacks/:stackId/compile`      (wiki, the stack compile)
 *   2. `POST /stacks/:stackId/compile-kg`   (stack-wide KG compile)
 *   3. `POST /stacks/:stackId/lint-kg`      (KG lint)
 *   4. `POST /lint/corpus`                  (the corpus lint, scoped by `x-stack-id`)
 *
 * A failing step does NOT abort the ones after it — the reader sees the partial result — EXCEPT a
 * `409 busy`, which stops the sequence there and keeps the host's own sentence verbatim. When the
 * sequence ends, the contradictions panel re-lists its findings.
 *
 * The control is addressed by the accessible name the panel gives it (`recompileDocumentLabel`),
 * never by re-typed Spanish, and each step's state is read from the row's `data-recompile-step`
 * family instead of from prose.
 */
describe("IngestJobsPanel: «Recompilar todo» runs the four steps in sequence", () => {
  const STACK = "A";
  const STEP_ORDER = [
    `POST /api/stacks/${STACK}/compile`,
    `POST /api/stacks/${STACK}/compile-kg`,
    `POST /api/stacks/${STACK}/lint-kg`,
    "POST /api/lint/corpus",
  ];
  const CONTRADICTIONS_PATH = `/api/stacks/${STACK}/contradictions`;

  /** The row's own re-compile control, named the way assistive tech names it. */
  const recompileButton = () =>
    screen.findByRole("button", {
      name: ingestText("recompileDocumentLabel")("contrato.pdf"),
    }) as Promise<HTMLButtonElement>;

  /** Every settled step the DOCUMENT ROW draws, in the order it draws them. */
  function stepNodes(container: HTMLElement): HTMLElement[] {
    // Scoped to the document row: since local-recompile-entry S1/S3 the panel draws the same
    // `data-recompile-*` family on the local entry in the jobs list as well.
    return [
      ...container.querySelectorAll('[data-testid="document-list-row"] [data-recompile-step]'),
    ] as HTMLElement[];
  }

  /** `[step, state]` per drawn step, so a missing or reordered step is visible at a glance. */
  function stepOutcomes(container: HTMLElement): Array<[string | null, string | null]> {
    return stepNodes(container).map((node) => [
      node.getAttribute("data-recompile-step"),
      node.getAttribute("data-recompile-step-state"),
    ]);
  }

  /** The per-document state element the row renders, by the state it declares. */
  function rowState(container: HTMLElement, state: string): HTMLElement | null {
    return container.querySelector(
      `[data-testid="document-list-row"] [data-recompile-state="${state}"]`,
    );
  }

  /**
   * A transport that records every request and answers the four steps with their own 200.
   *
   * `answer` gets first refusal on each request, which is how a case makes ONE step refuse while
   * the rest keep answering 200; everything else answers what the real routes answer.
   */
  function sequenceClient(answer?: (wire: Wire) => Response | undefined) {
    const seen: Wire[] = [];
    const fetchImpl = (async (url: string, init?: RequestInit) => {
      const href = String(url);
      const method = init?.method ?? "GET";
      const wire: Wire = {
        method,
        url: href,
        body:
          typeof init?.body === "string"
            ? (JSON.parse(init.body) as Record<string, unknown>)
            : undefined,
        headers: { ...((init?.headers as Record<string, string> | undefined) ?? {}) },
      };
      seen.push(wire);

      const custom = answer?.(wire);
      if (custom) return custom;

      if (method === "GET" && href.endsWith("/documents")) {
        return jsonResponse({ documents: [listedDocument()] });
      }
      if (method === "GET" && href.endsWith("/stacks")) {
        return jsonResponse({ stackIds: [STACK] });
      }
      if (method === "GET" && href === CONTRADICTIONS_PATH) return jsonResponse([]);
      if (method === "GET" && href.includes("/relationships")) {
        return jsonResponse({ relationships: [] });
      }
      if (method === "POST" && href === `/api/stacks/${STACK}/compile`) {
        return jsonResponse({
          compiled: true,
          status: "done",
          dimensions: { source: { status: "done", chunks: 7 } },
        });
      }
      if (method === "POST" && href === `/api/stacks/${STACK}/compile-kg`) {
        return jsonResponse({
          stackId: STACK,
          documents: [],
          totals: {
            documents: 0,
            compiled: 0,
            skipped: 0,
            failed: 0,
            findingsCreated: 0,
            durationMs: 3,
          },
        });
      }
      if (method === "POST" && href === `/api/stacks/${STACK}/lint-kg`) {
        return jsonResponse({ stackId: STACK });
      }
      if (method === "POST" && href === "/api/lint/corpus") {
        return jsonResponse({ ranAt: "2026-01-01T00:00:00.000Z" });
      }
      return jsonResponse({ jobs: [] });
    }) as unknown as typeof fetch;

    const client = new ApiClient({ baseUrl: "/api", headers: () => ({}), fetchImpl });
    return {
      client,
      seen,
      // compile-job-consumer S4/sync-fallback: the create attempt is not a sync-flow step; the sync pins see only the four POSTs.
      writes: () => seen.filter((wire) => wire.method !== "GET" && !wire.url.includes("/compile-jobs")),
      contradictionReads: () =>
        seen.filter((wire) => wire.method === "GET" && wire.url === CONTRADICTIONS_PATH),
    };
  }

  it("happy path: the four steps run in that order, each body-less, and every step's result is visible", async () => {
    const { client, seen, writes } = sequenceClient();
    const { container } = render(<StackPanel client={client} stackId={STACK} />);
    const button = await recompileButton();
    expect(ingestText("recompileDocument")).toBe("Recompilar todo");
    expect(button.textContent).toBe(ingestText("recompileDocument"));
    const before = seen.length;

    fireEvent.click(button);

    const steps = await waitFor(() => {
      const nodes = stepNodes(container);
      expect(nodes).toHaveLength(4);
      return nodes;
    });

    // The four requests, in that order, and NOTHING ELSE written after the click.
    const afterClick = writes().filter((wire) => !seen.slice(0, before).includes(wire));
    expect(afterClick.map((wire) => `${wire.method} ${wire.url}`)).toEqual(STEP_ORDER);
    // Every one of them is body-less with no content-type; the `/stacks/*` family carries no
    // `x-stack-id`, and the corpus lint keeps its own header.
    for (const wire of afterClick) {
      expect(wire.body).toBeUndefined();
      expect(wire.headers["content-type"]).toBeUndefined();
    }
    expect(afterClick.slice(0, 3).every((wire) => wire.headers["x-stack-id"] === undefined)).toBe(
      true,
    );
    expect(afterClick[3]!.headers["x-stack-id"]).toBe(STACK);
    // Nothing re-ingested and no job was created or followed.
    expect(seen.slice(before).some((wire) => wire.url.includes("/ingest/jobs"))).toBe(false);

    // ONE LINE PER STEP, each naming its own step and its own state.
    expect(stepOutcomes(container)).toEqual([
      ["wiki", "ok"],
      ["kg", "ok"],
      ["lintKg", "ok"],
      ["lintCorpus", "ok"],
    ]);
    expect(steps.every((node) => node.getAttribute("role") === "status")).toBe(true);
    // The wiki step keeps publishing the dimensions the compile reported.
    expect(steps[0]!.textContent).toContain(ingestText("recompileStepWiki"));
    expect(steps[0]!.textContent).toContain("source done");
    expect(steps[0]!.textContent).toContain(ingestText("chunkCountWord")(7));
    expect(steps[1]!.textContent).toContain(ingestText("recompileStepKg"));
    expect(steps[2]!.textContent).toContain(ingestText("recompileStepLintKg"));
    expect(steps[3]!.textContent).toContain(ingestText("recompileStepLintCorpus"));
    expect(rowState(container, "done")).not.toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(button.disabled).toBe(false);
  });

  it("partial failure: a 500 on compile-kg leaves the rest running and shows wiki ok / kg failed / lints ok", async () => {
    const SAID = "kg compile blew up";
    const { client, writes } = sequenceClient((wire) =>
      wire.method === "POST" && wire.url === `/api/stacks/${STACK}/compile-kg`
        ? jsonResponse({ error: { code: "internal_error", message: SAID } }, 500)
        : undefined,
    );
    const { container } = render(<StackPanel client={client} stackId={STACK} />);

    fireEvent.click(await recompileButton());

    await waitFor(() => expect(stepNodes(container)).toHaveLength(4));
    // The failing step aborted nothing: the three other steps still ran, in order.
    expect(writes().map((wire) => `${wire.method} ${wire.url}`)).toEqual(STEP_ORDER);
    expect(stepOutcomes(container)).toEqual([
      ["wiki", "ok"],
      ["kg", "failed"],
      ["lintKg", "ok"],
      ["lintCorpus", "ok"],
    ]);
    const [wiki, kg, lintKg, lintCorpus] = stepNodes(container);
    expect(wiki!.getAttribute("role")).toBe("status");
    expect(kg!.getAttribute("role")).toBe("alert");
    expect(kg!.textContent).toContain(SAID);
    expect(lintKg!.getAttribute("role")).toBe("status");
    expect(lintCorpus!.getAttribute("role")).toBe("status");
    expect(rowState(container, "failed")).not.toBeNull();
    expect(rowState(container, "done")).toBeNull();
  });

  it("409 busy: the refused step is marked busy, the remaining steps do not run, and the host's sentence stays verbatim", async () => {
    const BUSY = "another compile is in progress";
    const cases = [
      { step: "wiki", url: `/api/stacks/${STACK}/compile`, ran: STEP_ORDER.slice(0, 1) },
      { step: "kg", url: `/api/stacks/${STACK}/compile-kg`, ran: STEP_ORDER.slice(0, 2) },
    ] as const;

    for (const entry of cases) {
      const { client, writes } = sequenceClient((wire) =>
        wire.method === "POST" && wire.url === entry.url
          ? jsonResponse({ error: { code: "busy", message: BUSY } }, 409)
          : undefined,
      );
      const { container, unmount } = render(<StackPanel client={client} stackId={STACK} />);

      fireEvent.click(await recompileButton());

      await waitFor(() => {
        expect(rowState(container, "busy")).not.toBeNull();
      });
      // Only the steps up to and including the busy one ran; the rest never left the browser.
      expect(writes().map((wire) => `${wire.method} ${wire.url}`)).toEqual([...entry.ran]);
      const steps = stepNodes(container);
      expect(steps).toHaveLength(entry.ran.length);
      const last = steps[steps.length - 1]!;
      expect(last.getAttribute("data-recompile-step")).toBe(entry.step);
      expect(last.getAttribute("data-recompile-step-state")).toBe("busy");
      expect(last.getAttribute("role")).toBe("alert");
      expect(last.textContent).toContain(BUSY);
      expect(stepNodes(container).slice(0, -1).every((node) => node.getAttribute("data-recompile-step-state") === "ok")).toBe(true);
      unmount();
    }
  });

  it("re-lists the contradictions findings when the sequence ends", async () => {
    const { client, contradictionReads } = sequenceClient();
    const { container } = render(<StackPanel client={client} stackId={STACK} />);
    const button = await recompileButton();
    // The panel's own mount read, exactly one: the refresh must add a read, not replace this one.
    await waitFor(() => expect(contradictionReads()).toHaveLength(1));

    fireEvent.click(button);

    await waitFor(() => expect(stepNodes(container)).toHaveLength(4));
    await waitFor(() => expect(contradictionReads()).toHaveLength(2));
  });
});

/**
 * THE ONTOLOGY CONTRACT CHOICE (S7).
 *
 * ONE panel-level control decides the contract for the ingest form and the document-ingest
 * action; the default (absent) sends NOTHING at all, and the screen shows the EFFECTIVE
 * contract the payload reported, never the one requested. «Recompilar» is the sync stack
 * compile now and takes NO body, so it carries no contract (update-source-in-doc-row S14
 * supersedes the Recompilar half of ontology-contract-strict-r2 S7).
 */
describe("IngestJobsPanel: the ontology contract option", () => {
  const contractSelect = () =>
    screen.getByLabelText(ingestText("ontologyContractControl")) as HTMLSelectElement;

  const submitSource = (value: string) => {
    fireEvent.change(screen.getByLabelText(ingestText("sourceLabel")), {
      target: { value },
    });
    fireEvent.click(screen.getByText(ingestText("startIngest")));
  };

  it("offers absent (default), strict and open — no explicit persist", () => {
    const { client } = stackingClient(() => undefined);
    render(<StackPanel client={client} stackId="A" />);

    const select = contractSelect();
    expect(select.value).toBe("");
    expect(Array.from(select.options).map((option) => option.value)).toEqual([
      "",
      "strict",
      "open",
    ]);
  });

  it("sends ontologyContract: strict in the ingest form body when strict is chosen", async () => {
    const { client, posts } = stackingClient(() => undefined);
    render(<StackPanel client={client} stackId="A" />);

    fireEvent.change(contractSelect(), { target: { value: "strict" } });
    submitSource("https://example.com/a");

    await waitFor(() => expect(posts()).toHaveLength(1));
    expect(posts()[0]!.body).toEqual({
      source: "https://example.com/a",
      compile: true,
      stackId: "A",
      ontologyContract: "strict",
    });
  });

  it("keeps the chosen contract on the row's Ingestar POST while the same row's Recompilar stays body-less (S13/S14)", async () => {
    const { client, seen, posts } = stackingClient(({ method, url }) => {
      if (method === "GET" && url.endsWith("/documents")) {
        return jsonResponse({ documents: [listedDocument()] });
      }
      if (method === "POST" && url === "/api/stacks/A/compile") {
        return jsonResponse({
          compiled: true,
          status: "done",
          dimensions: { source: { status: "done", chunks: 7 } },
        });
      }
      return undefined;
    });
    const { container } = render(<StackPanel client={client} stackId="A" />);

    fireEvent.change(contractSelect(), { target: { value: "strict" } });
    const ingestButton = await screen.findByRole("button", {
      name: ingestText("ingestDocument"),
    });
    fireEvent.click(ingestButton);

    await waitFor(() =>
      expect(posts().some((wire) => wire.url.endsWith("/ingest/jobs"))).toBe(true),
    );
    const jobPost = posts().find((wire) => wire.url.endsWith("/ingest/jobs"))!;
    expect(jobPost.body).toEqual({
      documentId: "d1",
      compile: true,
      stackId: "A",
      ontologyContract: "strict",
    });

    // Let the accepted job's follow settle, then observe only the Recompilar click.
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
    const before = seen.length;
    fireEvent.click(
      await screen.findByRole("button", {
        name: ingestText("recompileDocumentLabel")("contrato.pdf"),
      }),
    );

    const done = await waitFor(() => {
      const node = container.querySelector('[data-recompile-state="done"]');
      expect(node).not.toBeNull();
      return node as HTMLElement;
    });
    const afterClick = seen.slice(before);
    const compilePosts = afterClick.filter(
      (wire) => wire.method === "POST" && wire.url === "/api/stacks/A/compile",
    );
    expect(compilePosts).toHaveLength(1);
    expect(compilePosts[0]!.body).toBeUndefined();
    expect(compilePosts[0]!.headers["content-type"]).toBeUndefined();
    expect(compilePosts[0]!.headers["x-stack-id"]).toBeUndefined();
    expect(
      afterClick.some(
        (wire) => wire.method === "POST" && wire.url.includes("/ingest/jobs"),
      ),
    ).toBe(false);
    expect(afterClick.some((wire) => wire.url.includes("/documents/"))).toBe(false);
    const wikiStep = done.querySelector('[data-recompile-step="wiki"]') as HTMLElement;
    expect(wikiStep.textContent).toContain("source done");
    expect(wikiStep.textContent).toContain(ingestText("chunkCountWord")(7));
  });

  it("with the default selection the form body carries no ontologyContract key at all", async () => {
    const { client, posts } = stackingClient(() => undefined);
    render(<StackPanel client={client} stackId="A" />);

    submitSource("https://example.com/a");

    await waitFor(() => expect(posts()).toHaveLength(1));
    expect(posts()[0]!.body).not.toHaveProperty("ontologyContract");
  });

  it("shows the EFFECTIVE contract the 202/snapshot reports, never the requested one", async () => {
    const effectiveJob: IngestJob = { ...SETTLED_JOB, ontologyContract: "open" };
    const { client, posts } = stackingClient(({ method, url }) => {
      if (method === "POST" && url.endsWith("/ingest/jobs")) {
        return jsonResponse(
          {
            jobId: SETTLED_JOB.id,
            status: "queued",
            stage: "queued",
            ingest: { status: "queued", attempts: [] },
            compile: { status: "queued", progress: null },
            ontologyContract: "open",
          },
          202,
        );
      }
      if (method === "GET" && url.includes("/ingest/jobs/")) return jsonResponse(effectiveJob);
      return undefined;
    });
    render(<StackPanel client={client} stackId="A" />);

    fireEvent.change(contractSelect(), { target: { value: "strict" } });
    submitSource("https://example.com/a");

    await waitFor(() => expect(posts()).toHaveLength(1));
    const shown = await screen.findByTestId("job-ontology-contract");
    expect(shown.textContent).toBe(ingestText("jobOntologyContract")("open"));
    expect(shown.textContent).not.toContain("strict");
  });

  it("a legacy row whose payload omits ontologyContract states the absence and invents no value", () => {
    const legacy = job({
      ingest: { status: "succeeded", attempts: [] },
      compile: { status: "succeeded", stage: "finalize", progress: null },
    });
    render(
      <IngestJobsPanel
        ingest={fakeIngest({ activeJob: legacy, activeId: legacy.id, jobs: [legacy] })}
        onClose={() => {}}
      />,
    );

    const shown = screen.getByTestId("job-ontology-contract");
    expect(shown.textContent).toBe(ingestText("jobOntologyContractAbsent"));
    expect(shown.textContent).not.toContain("persist");
    expect(shown.textContent).not.toContain("open");
    expect(shown.textContent).not.toContain("strict");
  });

});

// ---------------------------------------------------------------------------
// «Actualizar fuente» lives on the DOCUMENT ROW (update-source-in-doc-row S1-S8)
// ---------------------------------------------------------------------------

/**
 * WHAT THESE TESTS PIN
 *
 * «Actualizar fuente» moved out of the S6 panel and into each document row of this surface. What
 * has to stay true is the CONTRACT the act always had, now that it is drawn inside the row:
 *
 *  - the action is PRESENT in the row and ABSENT from the S6 panel;
 *  - one form at a time, drawn INSIDE that document's own `<li>`;
 *  - the wire is the same act: one multipart PUT to the document's own path carrying `file` and
 *    nothing else, and nothing leaves the browser without the confirmation step;
 *  - a missing file refuses LOCALLY with zero requests;
 *  - a refusal is drawn in the sentence of its own code, and a 200 in the shape it published;
 *  - the per-state copy and the retired-edges notice survive the move.
 */

const UPDATE_STACK_ID = "0f8b1e42-1111-2222-3333-444455556666";
const UPDATE_DOC_ID = "d1";
const OTHER_UPDATE_DOC_ID = "d2";

interface RowSeen {
  method: string;
  url: string;
  body: string | undefined;
  /** The multipart body a source-update PUT sends; absent for every JSON or GET request. */
  form?: FormData;
  contentType: string | undefined;
}

/** A real `ApiClient` over a recording transport: the row's own call is what is under test. */
function rowTransport(answer: (request: RowSeen) => Response | Promise<Response>) {
  const seen: RowSeen[] = [];
  const fetchImpl = vi.fn(async (url: string, init?: RequestInit) => {
    const headers = (init?.headers ?? {}) as Record<string, string>;
    const form = init?.body instanceof FormData ? init.body : undefined;
    const request: RowSeen = {
      method: init?.method ?? "GET",
      url,
      body: typeof init?.body === "string" ? init.body : undefined,
      ...(form === undefined ? {} : { form }),
      contentType: headers["content-type"],
    };
    seen.push(request);
    return answer(request);
  });
  const client = new ApiClient({
    baseUrl: "/api",
    headers: () => ({}),
    fetchImpl: fetchImpl as unknown as typeof fetch,
  });
  return { client, seen };
}

/**
 * The ingest panel with the documents the hook already listed, over the recording transport.
 *
 * The panel's incidental reads (the sibling contradiction and relationship panels) answer empty;
 * every write goes to `onWrite`, so a stray write shows up in `seen` instead of slipping by.
 */
function renderRowPanel(options: {
  documents?: readonly ListedDocument[];
  onWrite?: (request: RowSeen) => Response | Promise<Response>;
}) {
  const surface = rowTransport((request) => {
    if (request.method === "PUT") {
      return options.onWrite
        ? options.onWrite(request)
        : jsonResponse({ detail: `unexpected ${request.method} ${request.url}` }, 500);
    }
    if (request.url.includes("/relationships")) return jsonResponse({ relationships: [] });
    if (request.url.includes("/contradictions")) return jsonResponse([]);
    return jsonResponse({});
  });
  render(
    <IngestJobsPanel
      ingest={fakeIngest({
        stackId: UPDATE_STACK_ID,
        resolvedStackId: UPDATE_STACK_ID,
        stackIds: [UPDATE_STACK_ID],
        client: surface.client,
        documents: [...(options.documents ?? [listedDocument()])],
      })}
      onClose={() => {}}
    />,
  );
  return surface;
}

/** The row of the document with this filename: the row is the unit the action moved into. */
function rowOf(filename: string): HTMLElement {
  const rows = screen.getAllByTestId("document-list-row");
  const found = rows.find((row) => (row.textContent ?? "").includes(filename));
  expect(found).toBeDefined();
  return found as HTMLElement;
}

/** Opens the update form from that row's «Actualizar fuente» button and returns the form. */
function openUpdateFormOn(row: HTMLElement): HTMLElement {
  fireEvent.click(within(row).getByTestId("entity-overrides-update-source-open"));
  return within(row).getByTestId("entity-overrides-document-shared-form");
}

/**
 * A `File` living in `FormData`'s own realm, exactly like the browser gives us natively.
 *
 * Under this vitest/jsdom setup the global `FormData` is Node's while `new File(...)` is jsdom's,
 * and `form.append("file", file)` would coerce a jsdom File to the string `"[object File]"`.
 * Round-tripping one part through a scratch `FormData` reproduces the browser's single-realm
 * relation, so the transport can be asserted for the file's name, type and bytes.
 */
async function shapeUpdateFile(
  content = "# informe\n\ncontenido v2",
  name = "informe-v2.md",
  type = "text/markdown",
): Promise<File> {
  const seed = new FormData();
  const blank = await new Response(content, { headers: { "content-type": type } }).blob();
  seed.append("file", blank, name);
  return seed.get("file") as unknown as File;
}

/** Hands the input the chosen file the way a reader's file picker does, then fires `change`. */
function chooseUpdateFile(fileInput: HTMLInputElement, file: File): void {
  Object.defineProperty(fileInput, "files", { configurable: true, value: [file] });
  fireEvent.change(fileInput);
}

function updateInput(container: HTMLElement, testId: string): HTMLInputElement {
  return within(container).getByTestId(testId) as HTMLInputElement;
}

function updateResultFields(container: HTMLElement): Array<[string | null, string | null]> {
  return [...container.querySelectorAll('[data-testid="entity-overrides-update-result-field"]')].map(
    (node) => [node.getAttribute("data-field"), node.textContent],
  );
}

function retiredEdgeEntries(container: HTMLElement): Array<Array<[string | null, string | null]>> {
  return [...container.querySelectorAll('[data-testid="entity-overrides-update-retired-edge"]')].map(
    (edge) =>
      [...edge.querySelectorAll('[data-testid="entity-overrides-update-retired-edge-field"]')].map(
        (node) => [node.getAttribute("data-field"), node.textContent],
      ),
  );
}

/**
 * The S7 literal AS IT STOOD before S12-S14 superseded it, copied from the spec and not the key.
 *
 * It is pinned here only to prove it is GONE: the per-state copy replaced the single sentence, and
 * its surviving clause (`la arista retirada deja de servirse en el grafo`) is now the always-visible
 * retired-edges notice.
 */
const SUPERSEDED_HONEST_LITERAL =
  "la arista retirada deja de servirse en el grafo; la prosa de la pagina se corrige por la via wiki";

/** The surviving clause the notice keeps, verbatim from the spec. */
const RETIRED_EDGES_NOTICE_LITERAL = "la arista retirada deja de servirse en el grafo";

/** The four sentences the result's per-state copy fixes, copied from the spec and NOT the key. */
const WIKI_UPDATED_LITERAL =
  "actualizado; recompilá la página para regenerar la prosa con el botón «Recompilar todo»";
const WIKI_NOT_LINKED_LITERAL =
  "este documento no alimenta una página wiki; la prosa no se regenera desde acá";
const WIKI_UNCHANGED_LITERAL = "sin cambios: el contenido es idéntico al actual";
const WIKI_UNKNOWN_LITERAL =
  "sin estado informado: la respuesta no dice si el documento alimenta una página wiki";

/** The one write the source update is allowed to leave: one PUT to this document's own path. */
const ONE_PUT = [
  `PUT /api/stacks/${UPDATE_STACK_ID}/documents/${encodeURIComponent(UPDATE_DOC_ID)}`,
];

/** Every recorded call that is not a read, as `METHOD url`, so the count is visible. */
function writeCalls(seen: readonly RowSeen[]): string[] {
  return seen
    .filter((entry) => entry.method !== "GET")
    .map((entry) => `${entry.method} ${entry.url}`);
}

/** Any compile or ingest request at all: the surface must not trigger one from this act. */
function compileCalls(seen: readonly RowSeen[]): RowSeen[] {
  return seen.filter(
    (entry) =>
      entry.method === "POST" ||
      entry.url.includes("/ingest/jobs") ||
      entry.url.toLowerCase().includes("compile"),
  );
}

/** Drives the confirmed source update from the row over a recording transport. */
async function runConfirmedUpdate(
  body: unknown,
): Promise<{ form: HTMLElement; seen: RowSeen[] }> {
  const { seen } = renderRowPanel({ onWrite: () => jsonResponse(body) });
  const row = await screen.findByTestId("document-list-row");
  expect(writeCalls(seen)).toEqual([]);
  expect(compileCalls(seen)).toEqual([]);
  const form = openUpdateFormOn(row);
  expect(writeCalls(seen)).toEqual([]);

  chooseUpdateFile(updateInput(form, "entity-overrides-update-file"), await shapeUpdateFile());
  fireEvent.click(within(form).getByTestId("entity-overrides-update-submit"));
  fireEvent.click(await within(form).findByTestId("entity-overrides-update-confirm-button"));
  return { form, seen };
}

describe("IngestJobsPanel: «Actualizar fuente» on the document row (S1/S2/S5/S6/S7/S8)", () => {
  it("shows «Actualizar fuente» on the document row and NOT inside the S6 panel", async () => {
    const { seen } = renderRowPanel({ documents: [listedDocument()] });

    const row = await screen.findByTestId("document-list-row");
    expect(row.className).toContain("document-list__row");
    const button = within(row).getByTestId("entity-overrides-update-source-open");
    expect(button.tagName).toBe("BUTTON");
    expect(button.className).toContain("button--small");
    // The literal the action has always carried, on screen as it is.
    expect(button.textContent).toBe("Actualizar fuente");
    expect(button.textContent).toBe(ingestText("entityOverridesUpdateSource"));
    // The accessible name carries the file, exactly like the sibling row actions.
    expect(button.getAttribute("aria-label")).toBe(
      ingestText("entityOverridesUpdateSourceLabel")("contrato.pdf"),
    );
    expect(button.getAttribute("aria-expanded")).toBe("false");

    // ABSENT from the S6 panel: no button, no form, and no document listing left there.
    const s6 = screen.getByTestId("entity-overrides");
    expect(within(s6).queryByTestId("entity-overrides-update-source-open")).toBeNull();
    expect(within(s6).queryByTestId("entity-overrides-update-form")).toBeNull();
    expect(within(s6).queryByTestId("entity-overrides-document-shared-form")).toBeNull();
    expect(within(s6).queryByTestId("entity-overrides-documents")).toBeNull();
    expect(within(s6).queryByTestId("entity-overrides-document-row")).toBeNull();
    expect(s6.textContent).not.toContain("Actualizar fuente");

    // The micro-explanation still rides on screen, once, beside the documents it explains.
    const hint = screen.getByTestId("entity-overrides-update-source-hint");
    expect(hint.textContent).toBe(
      "reemplaza el contenido de este documento y retira las relaciones que ya no se sostienen",
    );
    expect(hint.textContent).toBe(ingestText("entityOverridesUpdateSourceHint"));
    expect(screen.getAllByTestId("entity-overrides-update-source-hint")).toHaveLength(1);

    // Nothing was clicked and nothing was opened: no write of any kind has left.
    expect(writeCalls(seen)).toEqual([]);
    expect(screen.queryByTestId("entity-overrides-update-form")).toBeNull();
  });

  it("opens ONE form INSIDE the clicked row, prefilled with that document, and only one at a time (S7)", async () => {
    const other = listedDocument({ id: OTHER_UPDATE_DOC_ID, filename: "otro.md" });
    const { seen } = renderRowPanel({
      documents: [listedDocument(), other],
      onWrite: () =>
        jsonResponse({
          documentId: OTHER_UPDATE_DOC_ID,
          sourceHash: "e".repeat(64),
          chunks: 2,
          retiredEdges: [],
          wikiSourceUpdated: true,
          wikiSource: "updated",
        }),
    });

    await waitFor(() => expect(screen.getAllByTestId("document-list-row")).toHaveLength(2));
    const firstRow = rowOf("contrato.pdf");
    const secondRow = rowOf("otro.md");

    // «Actualizar fuente» is present in EVERY row with nothing opened or clicked.
    expect(within(firstRow).getByTestId("entity-overrides-update-source-open").textContent).toBe(
      "Actualizar fuente",
    );
    expect(within(secondRow).getByTestId("entity-overrides-update-source-open").textContent).toBe(
      "Actualizar fuente",
    );
    // No form exists before a row opens it.
    expect(screen.queryByTestId("entity-overrides-update-form")).toBeNull();

    const before = seen.length;
    const form = openUpdateFormOn(secondRow);

    // Drawn INSIDE that document's own <li>, and nowhere else.
    expect(secondRow.contains(form)).toBe(true);
    expect(firstRow.contains(form)).toBe(false);
    expect(screen.getAllByTestId("entity-overrides-document-shared-form")).toHaveLength(1);
    expect(screen.getAllByTestId("entity-overrides-update-form")).toHaveLength(1);
    expect(
      within(secondRow).getByTestId("entity-overrides-update-source-open").getAttribute(
        "aria-expanded",
      ),
    ).toBe("true");

    // Prefilled with the CHOSEN document: filename · id.
    expect(within(form).getByTestId("entity-overrides-shared-form-target").textContent).toBe(
      `otro.md · ${OTHER_UPDATE_DOC_ID}`,
    );

    // ONE form at a time: opening the other row's form takes this one out of the DOM.
    const otherForm = openUpdateFormOn(firstRow);
    expect(secondRow.contains(otherForm)).toBe(false);
    expect(firstRow.contains(otherForm)).toBe(true);
    expect(screen.getAllByTestId("entity-overrides-update-form")).toHaveLength(1);
    expect(within(otherForm).getByTestId("entity-overrides-shared-form-target").textContent).toBe(
      `contrato.pdf · ${UPDATE_DOC_ID}`,
    );
    // Opening a form sent nothing.
    expect(seen).toHaveLength(before);
    expect(writeCalls(seen)).toEqual([]);
  });

  it("runs the full flow from the row: file -> confirm -> ONE multipart PUT -> outcome", async () => {
    const sourceHash = "a".repeat(64);
    const { client, seen } = rowTransport((request) => {
      if (request.method === "PUT") {
        return jsonResponse({
          documentId: UPDATE_DOC_ID,
          sourceHash,
          chunks: 7,
          retiredEdges: [
            {
              from: "ent-1",
              to: "ent-2",
              type: "depends_on",
              polarity: "positive",
              modality: "asserted",
            },
            { from: "ent-2", to: "ent-3", type: "mentions", polarity: null, modality: null },
          ],
          wikiSourceUpdated: true,
          wikiSource: "updated",
        });
      }
      if (request.url.includes("/relationships")) return jsonResponse({ relationships: [] });
      if (request.url.includes("/contradictions")) return jsonResponse([]);
      return jsonResponse({});
    });
    render(
      <IngestJobsPanel
        ingest={fakeIngest({
          stackId: UPDATE_STACK_ID,
          resolvedStackId: UPDATE_STACK_ID,
          stackIds: [UPDATE_STACK_ID],
          client,
          documents: [listedDocument()],
        })}
        onClose={() => {}}
      />,
    );

    const row = await screen.findByTestId("document-list-row");
    const form = openUpdateFormOn(row);

    const file = await shapeUpdateFile();
    chooseUpdateFile(updateInput(form, "entity-overrides-update-file"), file);
    fireEvent.click(within(form).getByTestId("entity-overrides-update-submit"));

    // The first submit only asks: nothing has left the browser yet.
    const prompt = await within(form).findByTestId("entity-overrides-update-confirm-prompt");
    expect(prompt.textContent).toBe(ingestText("entityOverridesUpdateConfirmPrompt"));
    expect(prompt.textContent).toContain("REEMPLAZA");
    expect(prompt.textContent).toContain("mismo id");
    expect(prompt.textContent).toContain("RETIRA");
    expect(prompt.textContent).toContain("irreversible");
    expect(prompt.textContent).toContain("graph_events");
    expect(writeCalls(seen)).toEqual([]);

    fireEvent.click(within(form).getByTestId("entity-overrides-update-confirm-button"));

    await waitFor(() => expect(seen.filter((entry) => entry.method === "PUT")).toHaveLength(1));
    const put = seen.find((entry) => entry.method === "PUT")!;
    // The exact wire: the document's own path under the Stack this row writes into.
    expect(put.url).toBe(`/api/stacks/${UPDATE_STACK_ID}/documents/${encodeURIComponent(UPDATE_DOC_ID)}`);
    expect(put.body).toBeUndefined();
    expect(put.contentType).toBeUndefined();
    // Exactly ONE multipart field, named `file`: no `reason`, no `actor`.
    expect([...put.form!.keys()]).toEqual(["file"]);
    const sent = put.form!.get("file") as File;
    expect(sent).toBe(file);
    expect(sent.name).toBe("informe-v2.md");
    expect(sent.type).toBe("text/markdown");
    expect(await sent.text()).toBe("# informe\n\ncontenido v2");
    expect(writeCalls(seen)).toEqual(ONE_PUT);

    // THE OUTCOME, inside the same row: hash, chunks, every retired edge, the per-state line.
    await within(form).findByTestId("entity-overrides-update-outcome");
    expect(updateResultFields(form)).toEqual([
      ["sourceHash", `sourceHash: ${sourceHash}`],
      ["chunks", "chunks: 7"],
    ]);
    expect(retiredEdgeEntries(form)).toEqual([
      [
        ["from", "from: ent-1"],
        ["to", "to: ent-2"],
        ["type", "type: depends_on"],
        ["polarity", "polarity: positive"],
        ["modality", "modality: asserted"],
      ],
      [
        ["from", "from: ent-2"],
        ["to", "to: ent-3"],
        ["type", "type: mentions"],
        ["polarity", "polarity: sin valor"],
        ["modality", "modality: sin valor"],
      ],
    ]);
    const outcome = within(form).getByTestId("entity-overrides-update-outcome");
    expect(outcome.textContent).not.toContain("null");
    expect(within(form).getByTestId("entity-overrides-update-wiki-state").textContent).toBe(
      WIKI_UPDATED_LITERAL,
    );
    // The row still holds the form and the result: both live inside the <li>.
    expect(row.contains(outcome)).toBe(true);
    // No compile request of any shape travelled with this act.
    expect(compileCalls(seen)).toEqual([]);
  });

  it("refuses a submit with no file locally and sends ZERO requests", async () => {
    const { seen } = renderRowPanel({
      documents: [listedDocument()],
      onWrite: () => jsonResponse({ detail: "no debería llegar" }, 500),
    });
    const row = await screen.findByTestId("document-list-row");
    const before = seen.length;
    const form = openUpdateFormOn(row);

    fireEvent.click(within(form).getByTestId("entity-overrides-update-submit"));

    await waitFor(() =>
      expect(within(form).getByTestId("entity-overrides-update-validation").textContent).toBe(
        ingestText("entityOverridesUpdateFileRequired"),
      ),
    );
    expect(seen).toHaveLength(before);
    expect(writeCalls(seen)).toEqual([]);
    expect(within(form).queryByTestId("entity-overrides-update-confirm")).toBeNull();
    expect(within(form).queryByTestId("entity-overrides-update-pending")).toBeNull();
  });

  it("renders the retired-edges notice as a visible paragraph, and the superseded literal is gone", async () => {
    renderRowPanel({ documents: [listedDocument()] });
    const row = await screen.findByTestId("document-list-row");
    const form = openUpdateFormOn(row);

    const notice = within(form).getByTestId("entity-overrides-update-retired-edges-notice");
    expect(notice.tagName).toBe("P");
    expect(notice.textContent).toBe(RETIRED_EDGES_NOTICE_LITERAL);
    expect(notice.textContent).toBe(ingestText("entityOverridesUpdateRetiredEdgesNotice"));
    // A visible paragraph, not a tooltip: no `title` carries the sentence instead.
    expect(notice.getAttribute("title")).toBeNull();
    // The old full S7 literal is gone from the form, and so are its element and its copy key.
    expect(form.textContent).not.toContain(SUPERSEDED_HONEST_LITERAL);
    expect(screen.queryByTestId("entity-overrides-update-honest-notice")).toBeNull();
    expect("entityOverridesUpdateHonestNotice" in INGEST_TEXTS.es).toBe(false);
    expect(SUPERSEDED_HONEST_LITERAL).toContain(RETIRED_EDGES_NOTICE_LITERAL);
  });

  it("cancels the confirmation without sending anything", async () => {
    const { seen } = renderRowPanel({ documents: [listedDocument()] });
    const row = await screen.findByTestId("document-list-row");
    const before = seen.length;
    const form = openUpdateFormOn(row);

    chooseUpdateFile(updateInput(form, "entity-overrides-update-file"), await shapeUpdateFile());
    fireEvent.click(within(form).getByTestId("entity-overrides-update-submit"));
    await within(form).findByTestId("entity-overrides-update-confirm");
    fireEvent.click(within(form).getByTestId("entity-overrides-update-cancel"));

    await waitFor(() =>
      expect(within(form).queryByTestId("entity-overrides-update-confirm")).toBeNull(),
    );
    expect(seen).toHaveLength(before);
    expect(seen.filter((entry) => entry.method === "PUT")).toHaveLength(0);
  });

  it("closes the form with its own Cancelar control and sends nothing", async () => {
    const { seen } = renderRowPanel({ documents: [listedDocument()] });
    const row = await screen.findByTestId("document-list-row");
    const before = seen.length;
    const form = openUpdateFormOn(row);

    fireEvent.click(within(form).getByTestId("entity-overrides-update-form-close"));

    await waitFor(() => expect(screen.queryByTestId("entity-overrides-update-form")).toBeNull());
    expect(seen).toHaveLength(before);
  });

  it("shows the pending state while the PUT is in flight and the outcome once it answers", async () => {
    let release: (response: Response) => void = () => {};
    const deferred = new Promise<Response>((resolve) => {
      release = resolve;
    });
    renderRowPanel({ documents: [listedDocument()], onWrite: () => deferred });
    const row = await screen.findByTestId("document-list-row");
    const form = openUpdateFormOn(row);

    chooseUpdateFile(updateInput(form, "entity-overrides-update-file"), await shapeUpdateFile());
    fireEvent.click(within(form).getByTestId("entity-overrides-update-submit"));
    fireEvent.click(await within(form).findByTestId("entity-overrides-update-confirm-button"));

    const pending = await within(form).findByTestId("entity-overrides-update-pending");
    expect(pending.textContent).toBe(ingestText("entityOverridesUpdating"));
    expect(
      (within(form).getByTestId("entity-overrides-update-submit") as HTMLButtonElement).disabled,
    ).toBe(true);
    expect(within(form).queryByTestId("entity-overrides-update-outcome")).toBeNull();

    release(
      jsonResponse({
        documentId: UPDATE_DOC_ID,
        sourceHash: "c".repeat(64),
        chunks: 2,
        retiredEdges: [],
      }),
    );

    await within(form).findByTestId("entity-overrides-update-outcome");
    expect(within(form).queryByTestId("entity-overrides-update-pending")).toBeNull();
    expect(
      (within(form).getByTestId("entity-overrides-update-submit") as HTMLButtonElement).disabled,
    ).toBe(false);
  });

  it("renders a no-op idempotent 200 as a normal result: hash, chunks and 'sin aristas retiradas'", async () => {
    const sourceHash = "d".repeat(64);
    const { form } = await runConfirmedUpdate({
      documentId: UPDATE_DOC_ID,
      sourceHash,
      chunks: 5,
      retiredEdges: [],
    });

    await within(form).findByTestId("entity-overrides-update-outcome");
    expect(updateResultFields(form)).toEqual([
      ["sourceHash", `sourceHash: ${sourceHash}`],
      ["chunks", "chunks: 5"],
    ]);
    expect(retiredEdgeEntries(form)).toEqual([]);
    const none = within(form).getByTestId("entity-overrides-update-no-retired-edges");
    expect(none.textContent).toBe("sin aristas retiradas");
    expect(within(form).queryByTestId("entity-overrides-update-error")).toBeNull();
  });

  interface ErrorCase {
    readonly name: string;
    readonly status: number;
    readonly body: unknown;
    readonly expected: string;
    readonly mustContain?: readonly string[];
  }

  const errorCases: readonly ErrorCase[] = [
    {
      name: "409 extension_mismatch",
      status: 409,
      body: { detail: "file extension does not match", code: "extension_mismatch" },
      expected: ingestText("entityOverridesUpdateErrorExtensionMismatch"),
      mustContain: ["MISMA"],
    },
    {
      name: "409 hash_conflict showing existingDocumentId",
      status: 409,
      body: {
        detail: "content already exists",
        code: "hash_conflict",
        existingDocumentId: "doc-existing-7",
      },
      expected: ingestText("entityOverridesUpdateErrorHashConflict")("doc-existing-7"),
      mustContain: ["doc-existing-7"],
    },
    {
      name: "413 payload_too_large",
      status: 413,
      body: { detail: "payload too large", code: "payload_too_large" },
      expected: ingestText("entityOverridesUpdateErrorPayloadTooLarge"),
      mustContain: ["tamaño"],
    },
    {
      name: "404 document_not_found",
      status: 404,
      body: { detail: "document not found", code: "document_not_found" },
      expected: ingestText("entityOverridesUpdateErrorDocumentNotFound"),
      mustContain: ["document_not_found"],
    },
    {
      name: "404 stack_not_found",
      status: 404,
      body: { detail: "stack not found", code: "stack_not_found" },
      expected: ingestText("entityOverridesUpdateErrorStackNotFound"),
      mustContain: ["stack_not_found"],
    },
    {
      name: "409 already_superseded",
      status: 409,
      body: { detail: "document already superseded", code: "already_superseded" },
      expected: ingestText("entityOverridesUpdateErrorAlreadySuperseded"),
      mustContain: ["already_superseded"],
    },
    {
      name: "400 invalid_file",
      status: 400,
      body: { detail: "malformed form", code: "invalid_file" },
      expected: ingestText("entityOverridesUpdateErrorInvalidFile"),
    },
    {
      name: "422 invalid_file",
      status: 422,
      body: { detail: "missing file", code: "invalid_file" },
      expected: ingestText("entityOverridesUpdateErrorInvalidFile"),
    },
    {
      name: "422 pydantic array",
      status: 422,
      body: {
        detail: [
          {
            type: "uuid_parsing",
            loc: ["path", "documentId"],
            msg: "Input should be a valid UUID",
            input: "not-a-uuid",
          },
        ],
      },
      expected: ingestText("entityOverridesUpdateErrorValidation")(
        "Input should be a valid UUID",
      ),
    },
    {
      name: "502 ingest_service_error",
      status: 502,
      body: { error: "ingest_service_error", message: "upstream unavailable" },
      expected: ingestText("entityOverridesUpdateErrorIngestService"),
      mustContain: ["ingest_service_error"],
    },
    {
      name: "401 auth",
      status: 401,
      body: { detail: "not authenticated" },
      expected: ingestText("entityOverridesUpdateErrorUnauthorized"),
    },
    {
      name: "an unknown code falls back to the server's own message",
      status: 500,
      body: { detail: "boom inesperado" },
      expected: ingestText("entityOverridesUpdateErrorUnknown")("boom inesperado"),
      mustContain: ["boom inesperado"],
    },
  ];

  for (const errorCase of errorCases) {
    it(`renders a clear Spanish message for ${errorCase.name}`, async () => {
      const { seen } = renderRowPanel({
        documents: [listedDocument()],
        onWrite: () => jsonResponse(errorCase.body, errorCase.status),
      });
      const row = await screen.findByTestId("document-list-row");
      const form = openUpdateFormOn(row);

      chooseUpdateFile(updateInput(form, "entity-overrides-update-file"), await shapeUpdateFile());
      fireEvent.click(within(form).getByTestId("entity-overrides-update-submit"));
      fireEvent.click(await within(form).findByTestId("entity-overrides-update-confirm-button"));

      const error = await within(form).findByTestId("entity-overrides-update-error");
      expect(error.textContent).toBe(errorCase.expected);
      for (const fragment of errorCase.mustContain ?? []) {
        expect(error.textContent).toContain(fragment);
      }
      expect(within(form).queryByTestId("entity-overrides-update-outcome")).toBeNull();
      // A refusal changed nothing, so nothing is re-read and no second write leaves.
      expect(writeCalls(seen)).toEqual(ONE_PUT);
    });
  }

  interface StateCase {
    readonly name: string;
    readonly body: unknown;
    readonly literal: string;
    readonly key:
      | "entityOverridesUpdateWikiStateUpdated"
      | "entityOverridesUpdateWikiStateNotLinked"
      | "entityOverridesUpdateWikiStateUnchanged";
  }

  const stateCases: readonly StateCase[] = [
    {
      name: 'the wire token "updated"',
      body: {
        documentId: UPDATE_DOC_ID,
        sourceHash: "1".repeat(64),
        chunks: 3,
        retiredEdges: [],
        wikiSourceUpdated: true,
        wikiSource: "updated",
      },
      literal: WIKI_UPDATED_LITERAL,
      key: "entityOverridesUpdateWikiStateUpdated",
    },
    {
      name: 'the wire token "not_linked"',
      body: {
        documentId: UPDATE_DOC_ID,
        sourceHash: "2".repeat(64),
        chunks: 2,
        retiredEdges: [],
        wikiSourceUpdated: false,
        wikiSource: "not_linked",
      },
      literal: WIKI_NOT_LINKED_LITERAL,
      key: "entityOverridesUpdateWikiStateNotLinked",
    },
    {
      name: 'the wire token "unchanged"',
      body: {
        documentId: UPDATE_DOC_ID,
        sourceHash: "3".repeat(64),
        chunks: 5,
        retiredEdges: [],
        wikiSourceUpdated: false,
        wikiSource: "unchanged",
      },
      literal: WIKI_UNCHANGED_LITERAL,
      key: "entityOverridesUpdateWikiStateUnchanged",
    },
  ];

  for (const stateCase of stateCases) {
    it(`renders the ${stateCase.name} sentence after the result and sends no compile request`, async () => {
      const { form, seen } = await runConfirmedUpdate(stateCase.body);

      const line = await within(form).findByTestId("entity-overrides-update-wiki-state");
      expect(line.textContent).toBe(stateCase.literal);
      expect(ingestText(stateCase.key)).toBe(stateCase.literal);

      // AFTER the 200: exactly ONE PUT, and no compile request of any shape.
      expect(writeCalls(seen)).toEqual(ONE_PUT);
      expect(compileCalls(seen)).toEqual([]);
      expect(seen.filter((entry) => entry.method === "PUT")).toHaveLength(1);
    });
  }

  interface FallbackCase {
    readonly name: string;
    readonly body: unknown;
    readonly literal: string;
  }

  const fallbackCases: readonly FallbackCase[] = [
    {
      name: "the boolean fallback true (wikiSource absent)",
      body: {
        documentId: UPDATE_DOC_ID,
        sourceHash: "4".repeat(64),
        chunks: 3,
        retiredEdges: [],
        wikiSourceUpdated: true,
      },
      literal: WIKI_UPDATED_LITERAL,
    },
    {
      name: "the boolean fallback false (wikiSource absent)",
      body: {
        documentId: UPDATE_DOC_ID,
        sourceHash: "5".repeat(64),
        chunks: 1,
        retiredEdges: [],
        wikiSourceUpdated: false,
      },
      literal: WIKI_NOT_LINKED_LITERAL,
    },
  ];

  for (const fallbackCase of fallbackCases) {
    it(`renders ${fallbackCase.name} and sends no compile request`, async () => {
      const { form, seen } = await runConfirmedUpdate(fallbackCase.body);

      const line = await within(form).findByTestId("entity-overrides-update-wiki-state");
      expect(line.textContent).toBe(fallbackCase.literal);
      expect(writeCalls(seen)).toEqual(ONE_PUT);
      expect(compileCalls(seen)).toEqual([]);
    });
  }

  it("shows the neutral unknown sentence when neither appended field is readable", async () => {
    const { form, seen } = await runConfirmedUpdate({
      documentId: UPDATE_DOC_ID,
      sourceHash: "6".repeat(64),
      chunks: 4,
      retiredEdges: [],
    });

    const line = await within(form).findByTestId("entity-overrides-update-wiki-state");
    expect(line.textContent).toBe(WIKI_UNKNOWN_LITERAL);
    expect(ingestText("entityOverridesUpdateWikiStateUnknown")).toBe(WIKI_UNKNOWN_LITERAL);
    expect(writeCalls(seen)).toEqual(ONE_PUT);
    expect(compileCalls(seen)).toEqual([]);
  });

  it("never says «no alimenta una página» for unchanged, and never tells the reader to recompile", async () => {
    const { form } = await runConfirmedUpdate({
      documentId: UPDATE_DOC_ID,
      sourceHash: "7".repeat(64),
      chunks: 5,
      retiredEdges: [],
      wikiSourceUpdated: false,
      wikiSource: "unchanged",
    });

    const line = await within(form).findByTestId("entity-overrides-update-wiki-state");
    expect(line.textContent).toBe(WIKI_UNCHANGED_LITERAL);
    expect(line.textContent).not.toContain("no alimenta una página");
    expect(line.textContent).not.toContain("Recompilar");
    expect(ingestText("entityOverridesUpdateWikiStateNotLinked")).not.toBe(
      ingestText("entityOverridesUpdateWikiStateUnchanged"),
    );
  });

  it("keeps the retired-edges notice visible before and after the result", async () => {
    const { seen } = renderRowPanel({
      documents: [listedDocument()],
      onWrite: () =>
        jsonResponse({
          documentId: UPDATE_DOC_ID,
          sourceHash: "8".repeat(64),
          chunks: 1,
          retiredEdges: [],
          wikiSourceUpdated: true,
          wikiSource: "updated",
        }),
    });
    const row = await screen.findByTestId("document-list-row");
    const form = openUpdateFormOn(row);

    const noticeBefore = within(form).getByTestId("entity-overrides-update-retired-edges-notice");
    expect(noticeBefore.textContent).toBe(RETIRED_EDGES_NOTICE_LITERAL);

    chooseUpdateFile(updateInput(form, "entity-overrides-update-file"), await shapeUpdateFile());
    fireEvent.click(within(form).getByTestId("entity-overrides-update-submit"));
    fireEvent.click(await within(form).findByTestId("entity-overrides-update-confirm-button"));

    await within(form).findByTestId("entity-overrides-update-outcome");
    const noticeAfter = within(form).getByTestId("entity-overrides-update-retired-edges-notice");
    expect(noticeAfter.textContent).toBe(RETIRED_EDGES_NOTICE_LITERAL);
    // The per-state line sits AFTER the result, not in place of the retired-edges notice.
    expect(await within(form).findByTestId("entity-overrides-update-wiki-state")).toBeDefined();
    expect(writeCalls(seen)).toEqual(ONE_PUT);
    expect(compileCalls(seen)).toEqual([]);
  });

  it("names the real per-document Recompilar todo control in the updated copy", () => {
    expect(ingestText("recompileDocument")).toBe("Recompilar todo");
    expect(WIKI_UPDATED_LITERAL).toContain(`«${ingestText("recompileDocument")}»`);
  });

  it("dispatches each wikiSource state through the texts module, never through the row", () => {
    expect(entityOverridesUpdateWikiStateMessage("updated")).toBe(WIKI_UPDATED_LITERAL);
    expect(entityOverridesUpdateWikiStateMessage("not_linked")).toBe(WIKI_NOT_LINKED_LITERAL);
    expect(entityOverridesUpdateWikiStateMessage("unchanged")).toBe(WIKI_UNCHANGED_LITERAL);
    expect(entityOverridesUpdateWikiStateMessage(undefined)).toBe(WIKI_UNKNOWN_LITERAL);
  });

  it("uses the row's resolved Stack (choice-first) for the update PUT (S6)", async () => {
    const seen: Array<{ method: string; url: string; form?: FormData }> = [];
    const fetchImpl = vi.fn(async (url: string, init?: RequestInit) => {
      const form = init?.body instanceof FormData ? init.body : undefined;
      seen.push({ method: init?.method ?? "GET", url, ...(form ? { form } : {}) });
      if (url.includes("/relationships")) return jsonResponse({ relationships: [] });
      if (url.includes("/contradictions")) return jsonResponse([]);
      if (init?.method === "PUT")
        return jsonResponse({
          documentId: "d1",
          sourceHash: "a".repeat(64),
          chunks: 1,
          retiredEdges: [],
          wikiSource: "updated",
        });
      return jsonResponse({});
    });
    const client = new ApiClient({
      baseUrl: "/api",
      headers: () => ({}),
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    render(
      <IngestJobsPanel
        ingest={fakeIngest({
          stackId: "stack-link",
          resolvedStackId: "stack-chosen",
          stackIds: ["stack-link", "stack-chosen"],
          client,
          documents: [listedDocument()],
        })}
        onClose={() => {}}
      />,
    );
    const row = await screen.findByTestId("document-list-row");
    fireEvent.click(within(row).getByTestId("entity-overrides-update-source-open"));
    const form = within(row).getByTestId("entity-overrides-update-form");
    chooseUpdateFile(updateInput(form, "entity-overrides-update-file"), await shapeUpdateFile());
    fireEvent.click(within(form).getByTestId("entity-overrides-update-submit"));
    fireEvent.click(await within(form).findByTestId("entity-overrides-update-confirm-button"));
    await waitFor(() => expect(seen.filter((e) => e.method === "PUT")).toHaveLength(1));
    const put = seen.find((e) => e.method === "PUT")!;
    expect(put.url).toBe("/api/stacks/stack-chosen/documents/d1");
    expect([...(put.form?.keys() ?? [])]).toEqual(["file"]);
    expect(seen.filter((e) => e.method !== "GET")).toHaveLength(1);
  });
});

/**
 * THE ADDITIVE `assessment` FIELD OF THE SOURCE UPDATE'S 200 (recompile-todo S1/S7).
 *
 * The class-II PUT keeps answering 200 when the assessment after it fails, so the failure is a
 * NOTICE on the form (the update landed; what failed is the assessment), never an error for the
 * act. What the field decides is the findings panel: `succeeded` re-lists the findings, and
 * `failed` does not — a response with no `assessment` key at all is the pre-existing shape and
 * changes nothing at all.
 */
describe("IngestJobsPanel: the source update's assessment field (S7)", () => {
  const assessmentBody = (assessment: unknown) => ({
    documentId: UPDATE_DOC_ID,
    sourceHash: "b".repeat(64),
    chunks: 2,
    retiredEdges: [],
    wikiSourceUpdated: true,
    wikiSource: "updated",
    assessment,
  });

  const contradictionReads = (seen: readonly RowSeen[]) =>
    seen.filter((entry) => entry.method === "GET" && entry.url.endsWith("/contradictions"));

  it("shows the failure notice when assessment.status is failed and re-lists nothing", async () => {
    const SAID = "the KG assessor could not be reached";
    const { form, seen } = await runConfirmedUpdate(
      assessmentBody({ status: "failed", error: SAID }),
    );

    const notice = await within(form).findByTestId("entity-overrides-update-assessment");
    expect(notice.getAttribute("role")).toBe("status");
    expect(notice.textContent).toBe(ingestText("entityOverridesAssessmentFailed")(SAID));
    expect(notice.textContent).toContain(SAID);
    // The update itself still landed: the 200's outcome is drawn and ONE PUT left.
    expect(within(form).getByTestId("entity-overrides-update-outcome")).toBeDefined();
    expect(writeCalls(seen)).toEqual(ONE_PUT);
    // Nothing to re-list: the findings were not touched.
    expect(contradictionReads(seen)).toHaveLength(1);
  });

  it("re-lists the findings when assessment.status succeeded, with no failure notice", async () => {
    const { form, seen } = await runConfirmedUpdate(
      assessmentBody({ status: "succeeded", findingsCreated: 2 }),
    );

    await within(form).findByTestId("entity-overrides-update-outcome");
    await waitFor(() => expect(contradictionReads(seen)).toHaveLength(2));
    expect(within(form).queryByTestId("entity-overrides-update-assessment")).toBeNull();
    expect(writeCalls(seen)).toEqual(ONE_PUT);
  });

  /** A body whose `assessment` is absent or unreadable: every one must be treated as "none". */
  const unreadableAssessments: ReadonlyArray<{ readonly name: string; readonly body: unknown }> = [
    {
      name: "the key absent altogether",
      body: (() => {
        const { documentId, sourceHash, chunks, retiredEdges, wikiSourceUpdated, wikiSource } =
          assessmentBody(undefined);
        return { documentId, sourceHash, chunks, retiredEdges, wikiSourceUpdated, wikiSource };
      })(),
    },
    { name: "an unknown status token", body: assessmentBody({ status: "pending" }) },
    { name: "a wrong-typed status", body: assessmentBody({ status: 42 }) },
    { name: "an assessment that is not an object", body: assessmentBody("failed") },
  ];

  for (const entry of unreadableAssessments) {
    it(`no assessment to read (${entry.name}): no notice and no extra findings read`, async () => {
      const { form, seen } = await runConfirmedUpdate(entry.body);

      await within(form).findByTestId("entity-overrides-update-outcome");
      expect(within(form).queryByTestId("entity-overrides-update-assessment")).toBeNull();
      expect(contradictionReads(seen)).toHaveLength(1);
      expect(writeCalls(seen)).toEqual(ONE_PUT);
    });
  }
});

/**
 * «RECOMPILAR TODO» MUST NOT PAINT A SKIPPED-ALL KG COMPILE AS GREEN (recompile-todo-honest-status
 * S1/S2/S3/S4/S6).
 *
 * Every case renders the REAL panel over the REAL hook and the REAL client on a recording
 * transport — no mocked client method — and reads the row the way a person does: the per-step
 * state (`data-recompile-step-state`), the sentence the texts module picks, the ARIA role (only a
 * clean `ok` announces as `status`; warning, skipped, unknown, failed and busy announce as
 * `alert`), and the settled summary in the row's state container
 * (`data-recompile-summary`).
 *
 * The stubs publish the REAL 200 shapes: `compile-kg` answers `{stackId, documents[], totals}`
 * (with `documents[].reason` on a skipped document) and the wiki compile answers the real
 * `CompileResult` counts and `errors[]`.
 */
describe("IngestJobsPanel: honest per-step state for «Recompilar todo» (S1/S2/S3/S4)", () => {
  const STACK = "A";
  const CONTRADICTIONS_PATH = `/api/stacks/${STACK}/contradictions`;

  const recompileButton = () =>
    screen.findByRole("button", {
      name: ingestText("recompileDocumentLabel")("contrato.pdf"),
    }) as Promise<HTMLButtonElement>;

  function stepNodes(container: HTMLElement): HTMLElement[] {
    // Scoped to the document row: the local entry in the jobs list (local-recompile-entry S1/S3)
    // draws the same `data-recompile-*` family.
    return [
      ...container.querySelectorAll('[data-testid="document-list-row"] [data-recompile-step]'),
    ] as HTMLElement[];
  }

  function stepNode(container: HTMLElement, step: string): HTMLElement {
    return container.querySelector(
      `[data-testid="document-list-row"] [data-recompile-step="${step}"]`,
    ) as HTMLElement;
  }

  function stepOutcomes(container: HTMLElement): Array<[string | null, string | null]> {
    return stepNodes(container).map((node) => [
      node.getAttribute("data-recompile-step"),
      node.getAttribute("data-recompile-step-state"),
    ]);
  }

  function rowState(container: HTMLElement, state: string): HTMLElement | null {
    return container.querySelector(
      `[data-testid="document-list-row"] [data-recompile-state="${state}"]`,
    );
  }

  function summaryNode(container: HTMLElement): HTMLElement {
    return container.querySelector(
      '[data-testid="document-list-row"] [data-recompile-summary]',
    ) as HTMLElement;
  }

  /**
   * A transport answering the four steps with the real shapes; `answer` gets first refusal so one
   * case can publish the exact body it is about.
   */
  function honestSequenceClient(answer?: (wire: Wire) => Response | undefined) {
    const seen: Wire[] = [];
    const fetchImpl = (async (url: string, init?: RequestInit) => {
      const href = String(url);
      const method = init?.method ?? "GET";
      const wire: Wire = {
        method,
        url: href,
        body:
          typeof init?.body === "string"
            ? (JSON.parse(init.body) as Record<string, unknown>)
            : undefined,
        headers: { ...((init?.headers as Record<string, string> | undefined) ?? {}) },
      };
      seen.push(wire);

      const custom = answer?.(wire);
      if (custom) return custom;

      if (method === "GET" && href.endsWith("/documents")) {
        return jsonResponse({ documents: [listedDocument()] });
      }
      if (method === "GET" && href.endsWith("/stacks")) {
        return jsonResponse({ stackIds: [STACK] });
      }
      if (method === "GET" && href === CONTRADICTIONS_PATH) return jsonResponse([]);
      if (method === "GET" && href.includes("/relationships")) {
        return jsonResponse({ relationships: [] });
      }
      if (method === "POST" && href === `/api/stacks/${STACK}/compile`) {
        return jsonResponse({
          compiled: 1,
          skipped: 0,
          deleted: 0,
          concepts: 1,
          pages: 1,
          errors: [],
          dimensions: [{ wiki: { status: "done" }, kg: { status: "done" } }],
        });
      }
      if (method === "POST" && href === `/api/stacks/${STACK}/compile-kg`) {
        return jsonResponse({
          stackId: STACK,
          documents: [{ documentId: "d1", filename: "contrato.pdf", status: "compiled" }],
          totals: {
            documents: 1,
            compiled: 1,
            skipped: 0,
            failed: 0,
            findingsCreated: 1,
            durationMs: 3,
          },
        });
      }
      if (method === "POST" && href === `/api/stacks/${STACK}/lint-kg`) {
        return jsonResponse({ stackId: STACK });
      }
      if (method === "POST" && href === "/api/lint/corpus") {
        return jsonResponse({ ranAt: "2026-01-01T00:00:00.000Z" });
      }
      return jsonResponse({ jobs: [] });
    }) as unknown as typeof fetch;

    const client = new ApiClient({ baseUrl: "/api", headers: () => ({}), fetchImpl });
    // compile-job-consumer S4/sync-fallback: the create attempt is not a sync-flow step; the sync pins see only the four POSTs.
    return { client, seen, writes: () => seen.filter((wire) => wire.method !== "GET" && !wire.url.includes("/compile-jobs")) };
  }

  const answerStep =
    (url: string, body: () => Response) =>
    (wire: Wire): Response | undefined =>
      wire.method === "POST" && wire.url === url ? body() : undefined;

  /** What the row draws once all four steps settled. */
  async function runRemix(answer: (wire: Wire) => Response | undefined, client?: ApiClient) {
    const transport = client ? { client } : honestSequenceClient(answer);
    const rendered = render(<StackPanel client={transport.client} stackId={STACK} />);
    fireEvent.click(await recompileButton());
    await waitFor(() => expect(stepNodes(rendered.container)).toHaveLength(4));
    return rendered;
  }

  it("KG skips every document: the step is skipped (alert, never ok) and the summary is not green", async () => {
    const { client } = honestSequenceClient(
      answerStep(`/api/stacks/${STACK}/compile-kg`, () =>
        jsonResponse({
          stackId: STACK,
          documents: [
            { documentId: "d1", filename: "contrato.pdf", status: "skipped", reason: "no_chunks" },
            { documentId: "d2", filename: "anexo.pdf", status: "skipped", reason: "no_chunks" },
          ],
          totals: {
            documents: 2,
            compiled: 0,
            skipped: 2,
            failed: 0,
            findingsCreated: 0,
            durationMs: 4,
          },
        }),
      ),
    );
    const { container } = await runRemix(() => undefined, client);

    expect(stepOutcomes(container)).toEqual([
      ["wiki", "ok"],
      ["kg", "skipped"],
      ["lintKg", "ok"],
      ["lintCorpus", "ok"],
    ]);
    const kg = stepNode(container, "kg");
    expect(kg.getAttribute("role")).toBe("alert");
    expect(kg.textContent).toContain("2 documentos skipped (no_chunks)");
    // The skipped-all step is NOT a green sequence: the summary says it in words, and the exact
    // literal is the one the Spec quotes.
    expect(summaryNode(container).textContent).toBe(
      "wiki ok · kg sin compilar (2 skipped) · lints ok",
    );
    expect(rowState(container, "done")).not.toBeNull();
    expect(rowState(container, "failed")).toBeNull();
  });

  it("KG compiles 1 and skips 1: the step is ok and still names the skipped document and its reason", async () => {
    const { client } = honestSequenceClient(
      answerStep(`/api/stacks/${STACK}/compile-kg`, () =>
        jsonResponse({
          stackId: STACK,
          documents: [
            { documentId: "d1", filename: "contrato.pdf", status: "compiled" },
            { documentId: "d2", filename: "anexo.pdf", status: "skipped", reason: "no_chunks" },
          ],
          totals: { documents: 2, compiled: 1, skipped: 1, failed: 0, findingsCreated: 2, durationMs: 7 },
        }),
      ),
    );
    const { container } = await runRemix(() => undefined, client);

    const kg = stepNode(container, "kg");
    expect(kg.getAttribute("data-recompile-step-state")).toBe("ok");
    expect(kg.getAttribute("role")).toBe("status");
    expect(kg.textContent).toContain("compiled 1");
    expect(kg.textContent).toContain("1 documento skipped (no_chunks)");
    expect(summaryNode(container).textContent).toBe("wiki ok · kg ok · lints ok");
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("wiki compiled 0 / skipped 1: ok, and the real counts are on screen", async () => {
    const { client } = honestSequenceClient(
      answerStep(`/api/stacks/${STACK}/compile`, () =>
        jsonResponse({ compiled: 0, skipped: 1, deleted: 0, concepts: 0, pages: 0, errors: [] }),
      ),
    );
    const { container } = await runRemix(() => undefined, client);

    const wiki = stepNode(container, "wiki");
    expect(wiki.getAttribute("data-recompile-step-state")).toBe("ok");
    expect(wiki.getAttribute("role")).toBe("status");
    expect(wiki.textContent).toContain("compiled 0");
    expect(wiki.textContent).toContain("skipped 1");
    // A skipped-by-unchanged compile is expected: it stays ok and the summary stays green.
    expect(summaryNode(container).textContent).toBe("wiki ok · kg ok · lints ok");
  });

  it("wiki with errors[]: warning «con errores (1)», announced as alert, and the summary says so", async () => {
    const { client } = honestSequenceClient(
      answerStep(`/api/stacks/${STACK}/compile`, () =>
        jsonResponse({ compiled: 0, skipped: 1, deleted: 0, errors: ["page boom"] }),
      ),
    );
    const { container } = await runRemix(() => undefined, client);

    const wiki = stepNode(container, "wiki");
    expect(wiki.getAttribute("data-recompile-step-state")).toBe("warning");
    expect(wiki.getAttribute("role")).toBe("alert");
    expect(wiki.textContent).toContain("con errores (1)");
    expect(wiki.textContent).toContain("compiled 0");
    expect(summaryNode(container).textContent).toBe("wiki con errores (1) · kg ok · lints ok");
    // A warning is not the lock and not a refusal: the sequence ran to the end.
    expect(stepNodes(container)).toHaveLength(4);
  });

  it("KG answers 200 with failed > 0: failure with detail, the later steps still run and the summary reflects it", async () => {
    const { client, writes } = honestSequenceClient(
      answerStep(`/api/stacks/${STACK}/compile-kg`, () =>
        jsonResponse({
          stackId: STACK,
          documents: [
            {
              documentId: "d1",
              filename: "contrato.pdf",
              status: "failed",
              error: "provider exploded",
            },
          ],
          totals: { documents: 1, compiled: 0, skipped: 0, failed: 1, findingsCreated: 0, durationMs: 6 },
        }),
      ),
    );
    const { container } = await runRemix(() => undefined, client);

    expect(stepOutcomes(container)).toEqual([
      ["wiki", "ok"],
      ["kg", "failed"],
      ["lintKg", "ok"],
      ["lintCorpus", "ok"],
    ]);
    const kg = stepNode(container, "kg");
    expect(kg.getAttribute("role")).toBe("alert");
    expect(kg.textContent).toContain("failed 1");
    expect(kg.textContent).toContain("contrato.pdf: provider exploded");
    expect(writes().map((wire) => `${wire.method} ${wire.url}`)).toEqual([
      `POST /api/stacks/${STACK}/compile`,
      `POST /api/stacks/${STACK}/compile-kg`,
      `POST /api/stacks/${STACK}/lint-kg`,
      "POST /api/lint/corpus",
    ]);
    expect(rowState(container, "failed")).not.toBeNull();
    expect(rowState(container, "done")).toBeNull();
    expect(summaryNode(container).textContent).toBe("wiki ok · kg falló · lints ok");
  });

  it("KG 200 with an absent body, and with a non-JSON body: unknown, never ok, and never a fabricated zero", async () => {
    const bodies: Array<[string, () => Response]> = [
      ["absent", () => new Response("", { status: 200 })],
      [
        "non-JSON",
        () =>
          new Response("<html>gateway</html>", {
            status: 200,
            headers: { "content-type": "text/html" },
          }),
      ],
    ];
    for (const [name, body] of bodies) {
      const rendered = await runRemix(answerStep(`/api/stacks/${STACK}/compile-kg`, body));
      const { container } = rendered;

      const kg = stepNode(container, `kg`);
      expect(kg.getAttribute("data-recompile-step-state"), name).toBe("unknown");
      expect(kg.getAttribute("role"), name).toBe("alert");
      expect(kg.textContent, name).toBe(
        ingestText("recompileStepUnknown")(ingestText("recompileStepKg")),
      );
      expect(summaryNode(container).textContent, name).toBe(
        "wiki ok · kg estado desconocido · lints ok",
      );
      rendered.unmount();
    }
  });

  it("KG skipped-all without a reason reads alert, «2 documentos skipped» and a non-green summary", async () => {
    const { client } = honestSequenceClient(
      answerStep(`/api/stacks/${STACK}/compile-kg`, () =>
        jsonResponse({
          stackId: STACK,
          documents: [
            { documentId: "d1", filename: "contrato.pdf", status: "skipped" },
            { documentId: "d2", filename: "anexo.pdf", status: "skipped" },
          ],
          totals: {
            documents: 2,
            compiled: 0,
            skipped: 2,
            failed: 0,
            findingsCreated: 0,
            durationMs: 3,
          },
        }),
      ),
    );
    const { container } = await runRemix(() => undefined, client);

    const kg = stepNode(container, "kg");
    expect(kg.getAttribute("data-recompile-step-state")).toBe("skipped");
    expect(kg.getAttribute("role")).toBe("alert");
    expect(kg.textContent).toContain("2 documentos skipped");
    // No reason was published, so none is rendered beside the count.
    expect(kg.textContent).not.toContain("skipped (");
    expect(summaryNode(container).textContent).toBe(
      "wiki ok · kg sin compilar (2 skipped) · lints ok",
    );
  });
});

/**
 * THE LOCAL, EPHEMERAL «Recompilar todo» ENTRY IN THE SAME LIST (local-recompile-entry S1-S4, S8).
 *
 * «Recompilar todo» runs four synchronous POSTs and creates no job, so the recent list — whatever
 * the server answers to `GET /ingest/jobs?stackId=` — never carried it. The panel now draws ONE
 * local row beside the server's jobs, derived outside that list's state under the exact key
 * `local:recompile:<stackId>`, marked visibly local: there while the steps run, still there after a
 * list refresh that does not return it, settled with the honest outcome already implemented, gone
 * with the component, and never a job (no server id, no `follow()`).
 *
 * Every case renders the REAL panel over the REAL hook and the REAL client on a recording
 * transport — no mocked client method — and reads the local row from the DOM
 * (`data-local-recompile`, `data-recompile-state`, `data-recompile-step*`, `data-recompile-summary`).
 */
describe("IngestJobsPanel: the local «Recompilar todo» entry in the jobs list (S1-S4, S8)", () => {
  const STACK = "A";
  const LOCAL_KEY = `local:recompile:${STACK}`;
  const STEP_ORDER = [
    `POST /api/stacks/${STACK}/compile`,
    `POST /api/stacks/${STACK}/compile-kg`,
    `POST /api/stacks/${STACK}/lint-kg`,
    "POST /api/lint/corpus",
  ];
  const BUSY = "another compile is in progress";

  const recompileButton = () =>
    screen.findByRole("button", {
      name: ingestText("recompileDocumentLabel")("contrato.pdf"),
    }) as Promise<HTMLButtonElement>;

  /** Every local row in the DOM. There is one per Stack, and never two for the same click. */
  function localEntries(container: HTMLElement): HTMLElement[] {
    return [...container.querySelectorAll("[data-local-recompile]")] as HTMLElement[];
  }

  function localEntry(container: HTMLElement): HTMLElement {
    return container.querySelector("[data-local-recompile]") as HTMLElement;
  }

  /** The rows of the ONE job list, server jobs and the local entry together. */
  function jobListRows(container: HTMLElement): HTMLElement[] {
    return [...container.querySelectorAll(".job-list > li")] as HTMLElement[];
  }

  /** The local row's own state element, by the state it declares (`running` or a verdict). */
  function entryState(entry: HTMLElement): HTMLElement | null {
    return entry.querySelector("[data-recompile-state]");
  }

  function entrySteps(entry: HTMLElement): HTMLElement[] {
    return [...entry.querySelectorAll("[data-recompile-step]")] as HTMLElement[];
  }

  function entrySummary(entry: HTMLElement): HTMLElement | null {
    return entry.querySelector("[data-recompile-summary]");
  }

  /**
   * A real client over a recording transport that also owns the server's job list.
   *
   * `serverJobs` is what `GET /ingest/jobs?stackId=` answers, and the test mutates it to move the
   * list; `gateCompile` holds the wiki compile open until `releaseCompile()` so the running entry
   * is observable deterministically, with no timers.
   */
  function localEntryClient(
    options: {
      answer?: (wire: Wire) => Response | undefined;
      gateCompile?: boolean;
    } = {},
  ) {
    const seen: Wire[] = [];
    const serverJobs: unknown[] = [];
    let releaseCompile: (response: Response) => void = () => {};
    const pendingCompile = new Promise<Response>((resolve) => {
      releaseCompile = resolve;
    });
    const compileOk = () =>
      jsonResponse({
        compiled: 1,
        skipped: 0,
        deleted: 0,
        concepts: 1,
        pages: 1,
        errors: [],
        dimensions: { source: { status: "done", chunks: 7 } },
      });
    const fetchImpl = (async (url: string, init?: RequestInit) => {
      const href = String(url);
      const method = init?.method ?? "GET";
      const wire: Wire = {
        method,
        url: href,
        body:
          typeof init?.body === "string"
            ? (JSON.parse(init.body) as Record<string, unknown>)
            : undefined,
        headers: { ...((init?.headers as Record<string, string> | undefined) ?? {}) },
      };
      seen.push(wire);

      const custom = options.answer?.(wire);
      if (custom) return custom;

      if (method === "GET" && href.endsWith("/documents")) {
        return jsonResponse({ documents: [listedDocument()] });
      }
      if (method === "GET" && href.endsWith("/stacks")) {
        return jsonResponse({ stackIds: [STACK] });
      }
      if (method === "GET" && href === `/api/stacks/${STACK}/contradictions`) {
        return jsonResponse([]);
      }
      if (method === "GET" && href.includes("/relationships")) {
        return jsonResponse({ relationships: [] });
      }
      // The server's own list: it answers with the jobs it has, never with the local entry.
      if (method === "GET" && href.startsWith("/api/ingest/jobs?")) {
        return jsonResponse({ jobs: serverJobs });
      }
      if (method === "GET" && /\/ingest\/jobs\/[^?]+/.test(href)) {
        return jsonResponse(SETTLED_JOB);
      }
      if (method === "POST" && href === `/api/stacks/${STACK}/compile`) {
        if (options.gateCompile) return pendingCompile;
        return compileOk();
      }
      if (method === "POST" && href === `/api/stacks/${STACK}/compile-kg`) {
        return jsonResponse({
          stackId: STACK,
          documents: [{ documentId: "d1", filename: "contrato.pdf", status: "compiled" }],
          totals: {
            documents: 1,
            compiled: 1,
            skipped: 0,
            failed: 0,
            findingsCreated: 1,
            durationMs: 3,
          },
        });
      }
      if (method === "POST" && href === `/api/stacks/${STACK}/lint-kg`) {
        return jsonResponse({ stackId: STACK });
      }
      if (method === "POST" && href === "/api/lint/corpus") {
        return jsonResponse({ ranAt: "2026-01-01T00:00:00.000Z" });
      }
      return jsonResponse({ jobs: [] });
    }) as unknown as typeof fetch;

    const client = new ApiClient({ baseUrl: "/api", headers: () => ({}), fetchImpl });
    return {
      client,
      seen,
      serverJobs,
      releaseCompile: () => releaseCompile(compileOk()),
      posts: () =>
        seen
          // compile-job-consumer S4/sync-fallback: the create attempt is not a sync-flow step; the sync pins see only the four POSTs.
          .filter((wire) => wire.method === "POST" && !wire.url.includes("/compile-jobs"))
          .map((wire) => `${wire.method} ${wire.url}`),
      listReads: () =>
        seen.filter((wire) => wire.method === "GET" && wire.url.startsWith("/api/ingest/jobs?")),
      localRequests: () => seen.filter((wire) => wire.url.includes("local:recompile")),
    };
  }

  it("appears in the jobs list the moment the run starts, visibly local, with the running state and each step as it settles", async () => {
    const h = localEntryClient({ gateCompile: true });
    const { container } = render(<StackPanel client={h.client} stackId={STACK} />);
    const before = h.listReads().length;

    fireEvent.click(await recompileButton());

    // ONE row in the SAME list the server's jobs render in, under the exact stable key.
    const running = await waitFor(() => {
      const node = localEntry(container);
      expect(node).not.toBeNull();
      return node;
    });
    expect(jobListRows(container)).toEqual([running]);
    expect(running.getAttribute("data-local-recompile")).toBe(LOCAL_KEY);
    // «Recompilar todo» plus the discrete local mark, and NO job id of any kind.
    expect(running.textContent).toContain(ingestText("recompileDocument"));
    expect(running.textContent).toContain(ingestText("localRecompileMark"));
    expect(running.querySelector("code")).toBeNull();
    // Running, with no step settled yet, and the row is NOT a follow control.
    expect(entryState(running)?.getAttribute("data-recompile-state")).toBe("running");
    expect(entryState(running)?.getAttribute("role")).toBe("status");
    expect(running.querySelector("button")).toBeNull();
    expect(entrySteps(running)).toHaveLength(0);

    // Release the wiki compile: each step lands as it settles, then the verdict does.
    await act(async () => {
      h.releaseCompile();
    });
    const settled = await waitFor(() => {
      const node = localEntry(container);
      expect(entryState(node)?.getAttribute("data-recompile-state")).toBe("done");
      return node;
    });
    expect(entrySteps(settled).map((node) => [
      node.getAttribute("data-recompile-step"),
      node.getAttribute("data-recompile-step-state"),
    ])).toEqual([
      ["wiki", "ok"],
      ["kg", "ok"],
      ["lintKg", "ok"],
      ["lintCorpus", "ok"],
    ]);
    expect(entrySteps(settled).every((node) => node.getAttribute("role") === "status")).toBe(true);
    // The summary is the EXISTING one (`recompileSummaryText`), the same sentence the document row shows.
    expect(entrySummary(settled)?.textContent).toBe("wiki ok · kg ok · lints ok");
    const documentSummary = container.querySelector(
      '[data-testid="document-list-row"] [data-recompile-summary]',
    ) as HTMLElement;
    expect(entrySummary(settled)?.textContent).toBe(documentSummary.textContent);
    // ONE sequence left the browser, in the four-step order; no extra or invented request.
    expect(h.posts()).toEqual(STEP_ORDER);
    expect(h.listReads()).toHaveLength(before);
    expect(h.localRequests()).toEqual([]);
  });

  it("survives a server list refresh that returns only the server's jobs, beside the server's row", async () => {
    const h = localEntryClient();
    const { container } = render(<StackPanel client={h.client} stackId={STACK} />);
    fireEvent.click(await recompileButton());
    await waitFor(() =>
      expect(entryState(localEntry(container))?.getAttribute("data-recompile-state")).toBe("done"),
    );

    // The server now reports a job of its own, and its list never carries the local entry.
    h.serverJobs.push(SETTLED_JOB);
    const before = h.listReads().length;
    fireEvent.click(screen.getByRole("button", { name: ingestText("refresh") }));
    await waitFor(() => expect(h.listReads().length).toBe(before + 1));

    // Both rows in the ONE list: the server's job and still exactly ONE local entry, same key.
    await waitFor(() => expect(jobListRows(container)).toHaveLength(2));
    expect(localEntries(container)).toHaveLength(1);
    expect(localEntry(container).getAttribute("data-local-recompile")).toBe(LOCAL_KEY);
    // The server row keeps its own id and its follow control; the local row keeps none.
    const serverRow = jobListRows(container).find(
      (row) => row.getAttribute("data-local-recompile") === null,
    ) as HTMLElement;
    expect(serverRow.textContent).toContain(SETTLED_JOB.id);
    expect(serverRow.querySelector("button")).not.toBeNull();
    expect(localEntry(container).textContent).not.toContain(SETTLED_JOB.id);
    expect(entrySummary(localEntry(container))?.textContent).toBe("wiki ok · kg ok · lints ok");
    expect(h.localRequests()).toEqual([]);
  });

  it("settles to skipped (KG skipped every document): the step is an alert and the summary is not green", async () => {
    const h = localEntryClient({
      answer: (wire) =>
        wire.method === "POST" && wire.url === `/api/stacks/${STACK}/compile-kg`
          ? jsonResponse({
              stackId: STACK,
              documents: [
                {
                  documentId: "d1",
                  filename: "contrato.pdf",
                  status: "skipped",
                  reason: "no_chunks",
                },
                {
                  documentId: "d2",
                  filename: "anexo.pdf",
                  status: "skipped",
                  reason: "no_chunks",
                },
              ],
              totals: {
                documents: 2,
                compiled: 0,
                skipped: 2,
                failed: 0,
                findingsCreated: 0,
                durationMs: 4,
              },
            })
          : undefined,
    });
    const { container } = render(<StackPanel client={h.client} stackId={STACK} />);
    fireEvent.click(await recompileButton());

    await waitFor(() => expect(entrySteps(localEntry(container))).toHaveLength(4));
    const entry = localEntry(container);
    expect(entryState(entry)?.getAttribute("data-recompile-state")).toBe("done");
    const kg = entry.querySelector('[data-recompile-step="kg"]') as HTMLElement;
    expect(kg.getAttribute("data-recompile-step-state")).toBe("skipped");
    expect(kg.getAttribute("role")).toBe("alert");
    expect(kg.textContent).toContain("2 documentos skipped (no_chunks)");
    expect(entrySummary(entry)?.textContent).toBe(
      "wiki ok · kg sin compilar (2 skipped) · lints ok",
    );
    // The document row shows the SAME sentence: the summary is reused, never recomposed.
    expect(
      (container.querySelector('[data-testid="document-list-row"] [data-recompile-summary]') as HTMLElement)
        .textContent,
    ).toBe(entrySummary(entry)?.textContent);
  });

  it("settles to failed when a step fails, with the backend's own sentence and an alert", async () => {
    const SAID = "kg compile blew up";
    const h = localEntryClient({
      answer: (wire) =>
        wire.method === "POST" && wire.url === `/api/stacks/${STACK}/compile-kg`
          ? jsonResponse({ error: { code: "internal_error", message: SAID } }, 500)
          : undefined,
    });
    const { container } = render(<StackPanel client={h.client} stackId={STACK} />);
    fireEvent.click(await recompileButton());

    await waitFor(() => expect(entrySteps(localEntry(container))).toHaveLength(4));
    const entry = localEntry(container);
    expect(entryState(entry)?.getAttribute("data-recompile-state")).toBe("failed");
    const kg = entry.querySelector('[data-recompile-step="kg"]') as HTMLElement;
    expect(kg.getAttribute("data-recompile-step-state")).toBe("failed");
    expect(kg.getAttribute("role")).toBe("alert");
    expect(kg.textContent).toContain(SAID);
    expect(entrySummary(entry)?.textContent).toBe("wiki ok · kg falló · lints ok");
    // The failure aborted nothing: the four steps still ran, in order.
    expect(h.posts()).toEqual(STEP_ORDER);
  });

  it("reflects a 409 busy outcome with the host's own sentence, and stops the sequence there", async () => {
    const h = localEntryClient({
      answer: (wire) =>
        wire.method === "POST" && wire.url === `/api/stacks/${STACK}/compile`
          ? jsonResponse({ error: { code: "busy", message: BUSY } }, 409)
          : undefined,
    });
    const { container } = render(<StackPanel client={h.client} stackId={STACK} />);
    fireEvent.click(await recompileButton());

    await waitFor(() =>
      expect(entryState(localEntry(container))?.getAttribute("data-recompile-state")).toBe("busy"),
    );
    const entry = localEntry(container);
    const steps = entrySteps(entry);
    expect(steps).toHaveLength(1);
    expect(steps[0]!.getAttribute("data-recompile-step")).toBe("wiki");
    expect(steps[0]!.getAttribute("data-recompile-step-state")).toBe("busy");
    expect(steps[0]!.getAttribute("role")).toBe("alert");
    expect(steps[0]!.textContent).toContain(BUSY);
    expect(entrySummary(entry)?.textContent).toBe("wiki busy");
    expect(h.posts()).toEqual([`POST /api/stacks/${STACK}/compile`]);
  });

  it("a second click updates the same entry and never duplicates it", async () => {
    const h = localEntryClient();
    const { container } = render(<StackPanel client={h.client} stackId={STACK} />);
    const button = await recompileButton();

    fireEvent.click(button);
    fireEvent.click(button);

    await waitFor(() => expect(entrySteps(localEntry(container))).toHaveLength(4));
    // Still ONE local row, under the same stable key.
    expect(localEntries(container)).toHaveLength(1);
    expect(localEntries(container).map((node) => node.getAttribute("data-local-recompile"))).toEqual([
      LOCAL_KEY,
    ]);
    // And ONE sequence left the browser: the second click was dropped, not queued.
    expect(h.posts()).toEqual(STEP_ORDER);
    expect(h.localRequests()).toEqual([]);
  });

  it("is ephemeral: unmount and a fresh render lose it, and nothing is stored", async () => {
    const h = localEntryClient();
    const first = render(<StackPanel client={h.client} stackId={STACK} />);
    fireEvent.click(await recompileButton());
    await waitFor(() => expect(entrySteps(localEntry(first.container))).toHaveLength(4));
    expect(localEntries(first.container)).toHaveLength(1);
    first.unmount();

    // Nothing persisted anywhere.
    expect(window.localStorage.length).toBe(0);
    expect(window.sessionStorage.length).toBe(0);

    // A fresh mount is a natural reload: the server's list is the only source, and it never
    // carried the local entry.
    const second = render(<StackPanel client={h.client} stackId={STACK} />);
    await waitFor(() => expect(screen.getByText(ingestText("noJobs"))).toBeDefined());
    expect(localEntries(second.container)).toHaveLength(0);
    expect(h.localRequests()).toEqual([]);
  });

  it("keeps the server's job rows followable in the same list, and the local entry is not a job", async () => {
    const h = localEntryClient();
    h.serverJobs.push(SETTLED_JOB);
    const { container } = render(<StackPanel client={h.client} stackId={STACK} />);

    // The server's row is there before any recompile click, with its own id and follow control.
    const serverRow = await waitFor(() => {
      const button = container.querySelector(".job-list button") as HTMLButtonElement | null;
      expect(button).not.toBeNull();
      return button as HTMLButtonElement;
    });
    expect(serverRow.textContent).toContain(SETTLED_JOB.id);

    fireEvent.click(await recompileButton());
    await waitFor(() => expect(entrySteps(localEntry(container))).toHaveLength(4));

    // Two rows in the ONE list: the server's job and the local entry.
    expect(jobListRows(container)).toHaveLength(2);
    const local = localEntry(container);
    expect(local.querySelector("button")).toBeNull();
    expect(local.querySelector("code")).toBeNull();
    expect(local.textContent).not.toContain(SETTLED_JOB.id);

    // The server row still follows what it always followed.
    fireEvent.click(serverRow);
    await waitFor(() =>
      expect(h.seen.some((wire) => wire.method === "GET" && wire.url.includes(`/ingest/jobs/${SETTLED_JOB.id}`))).toBe(true),
    );
    expect(h.localRequests()).toEqual([]);
  });

  it("with no recompile and no server jobs, the empty state is still the list's own", async () => {
    const h = localEntryClient();
    const { container } = render(<StackPanel client={h.client} stackId={STACK} />);

    await waitFor(() => expect(screen.getByText(ingestText("noJobs"))).toBeDefined());
    expect(localEntries(container)).toHaveLength(0);
    expect(jobListRows(container)).toHaveLength(0);
  });
});

/**
 * THE FORCE-FULL TOGGLE AND ITS `mode` PASSTHROUGH (recompile-mode S1/S5; Manager decision B).
 *
 * The panel's checkbox defaults OFF and sends NO `mode` query anywhere; ON sends `mode=all` to
 * the compile-job create AND, on the exact sync fallback, to the wiki compile and the KG
 * compile, while the two lint steps keep their bare URLs. Every case drives the REAL panel over
 * the REAL hook and the REAL client on a recording transport — no mocked client method and no
 * timers: the compile-job path answers a terminal snapshot on the first poll read, so the follow
 * ends on its own.
 */
describe("IngestJobsPanel: force-full recompile toggle and mode passthrough (recompile-mode S1/S5)", () => {
  const STACK = "A";
  const CREATE_URL = `/api/stacks/${STACK}/compile-jobs`;
  const JOB_ID = "cmp_recompile_mode";
  const DETAIL_URL = `${CREATE_URL}/${JOB_ID}`;
  const SYNC_STEPS = [
    `POST /api/stacks/${STACK}/compile`,
    `POST /api/stacks/${STACK}/compile-kg`,
    `POST /api/stacks/${STACK}/lint-kg`,
    "POST /api/lint/corpus",
  ];
  const SYNC_PATHS = [
    `/api/stacks/${STACK}/compile`,
    `/api/stacks/${STACK}/compile-kg`,
    `/api/stacks/${STACK}/lint-kg`,
    "/api/lint/corpus",
  ];
  const pathOf = (url: string): string => url.split("?")[0]!;

  const recompileButton = () =>
    screen.findByRole("button", {
      name: ingestText("recompileDocumentLabel")("contrato.pdf"),
    }) as Promise<HTMLButtonElement>;

  const forceFullToggle = async () =>
    (await screen.findByLabelText(ingestText("forceFullRecompile"))) as HTMLInputElement;

  function stepNodes(container: HTMLElement): HTMLElement[] {
    return [
      ...container.querySelectorAll('[data-testid="document-list-row"] [data-recompile-step]'),
    ] as HTMLElement[];
  }

  function modeClient(script: { create?: () => Response } = {}) {
    const seen: Wire[] = [];
    const fetchImpl = (async (url: string, init?: RequestInit) => {
      const href = String(url);
      const method = init?.method ?? "GET";
      const path = pathOf(href);
      seen.push({
        method,
        url: href,
        body:
          typeof init?.body === "string"
            ? (JSON.parse(init.body) as Record<string, unknown>)
            : undefined,
        headers: { ...((init?.headers as Record<string, string> | undefined) ?? {}) },
      });

      if (method === "POST" && path === CREATE_URL) {
        return script.create
          ? script.create()
          : jsonResponse(
              {
                jobId: JOB_ID,
                kind: "compile",
                stackId: STACK,
                status: "queued",
                createdAt: "2026-01-01T00:00:00.000Z",
              },
              202,
            );
      }
      if (method === "GET" && path === DETAIL_URL) {
        return jsonResponse({ id: JOB_ID, status: "done" });
      }
      if (method === "GET" && href.endsWith("/documents")) {
        return jsonResponse({ documents: [listedDocument()] });
      }
      if (method === "GET" && path.endsWith("/stacks")) {
        return jsonResponse({ stackIds: [STACK] });
      }
      if (method === "GET" && path === `/api/stacks/${STACK}/contradictions`) {
        return jsonResponse([]);
      }
      if (method === "GET" && path.includes("/relationships")) {
        return jsonResponse({ relationships: [] });
      }
      if (method === "POST" && path === `/api/stacks/${STACK}/compile`) {
        return jsonResponse({
          compiled: 1,
          skipped: 0,
          deleted: 0,
          concepts: 1,
          pages: 1,
          errors: [],
          dimensions: [{ wiki: { status: "done" }, kg: { status: "done" } }],
        });
      }
      if (method === "POST" && path === `/api/stacks/${STACK}/compile-kg`) {
        return jsonResponse({
          stackId: STACK,
          documents: [{ documentId: "d1", filename: "contrato.pdf", status: "compiled" }],
          totals: {
            documents: 1,
            compiled: 1,
            skipped: 0,
            failed: 0,
            findingsCreated: 1,
            durationMs: 3,
          },
        });
      }
      if (method === "POST" && path === `/api/stacks/${STACK}/lint-kg`) {
        return jsonResponse({ stackId: STACK });
      }
      if (method === "POST" && path === "/api/lint/corpus") {
        return jsonResponse({ ranAt: "2026-01-01T00:00:00.000Z" });
      }
      return jsonResponse({ jobs: [] });
    }) as unknown as typeof fetch;

    const client = new ApiClient({ baseUrl: "/api", headers: () => ({}), fetchImpl });
    return {
      client,
      seen,
      after: (index: number) => seen.slice(index),
      postsAfter: (index: number) =>
        seen
          .slice(index)
          .filter((wire) => wire.method === "POST")
          .map((wire) => `${wire.method} ${wire.url}`),
      syncPostsAfter: (index: number) =>
        seen
          .slice(index)
          .filter((wire) => wire.method === "POST" && SYNC_PATHS.includes(pathOf(wire.url))),
    };
  }

  it("defaults OFF: the control is unchecked and the compile job is created with no mode query", async () => {
    const h = modeClient();
    render(<StackPanel client={h.client} stackId={STACK} />);
    const toggle = await forceFullToggle();
    expect(toggle.checked).toBe(false);
    const before = h.seen.length;

    fireEvent.click(await recompileButton());

    await waitFor(() =>
      expect(h.seen.some((wire) => wire.method === "GET" && wire.url === DETAIL_URL)).toBe(true),
    );
    expect(h.postsAfter(before)).toEqual([`POST ${CREATE_URL}`]);
    expect(h.after(before).some((wire) => wire.url.includes("mode="))).toBe(false);
    // The job path was taken: none of the four sync routes ran beside the accepted job.
    expect(h.syncPostsAfter(before)).toEqual([]);
  });

  it("turned ON: creates the compile job with mode=all and follows with no mode", async () => {
    const h = modeClient();
    render(<StackPanel client={h.client} stackId={STACK} />);
    const toggle = await forceFullToggle();
    fireEvent.click(toggle);
    expect(toggle.checked).toBe(true);
    const before = h.seen.length;

    fireEvent.click(await recompileButton());

    await waitFor(() =>
      expect(h.seen.some((wire) => wire.method === "GET" && wire.url === DETAIL_URL)).toBe(true),
    );
    expect(h.postsAfter(before)).toEqual([`POST ${CREATE_URL}?mode=all`]);
    // The poll read is a GET: no compile mode rides on it.
    expect(
      h.after(before).find((wire) => wire.method === "GET" && pathOf(wire.url) === DETAIL_URL)
        ?.url,
    ).toBe(DETAIL_URL);
    expect(h.syncPostsAfter(before)).toEqual([]);
  });

  it("turned ON on the sync fallback: compile and compile-kg carry mode=all and the lints do not", async () => {
    const h = modeClient({ create: () => jsonResponse({ detail: "Not Found" }, 404) });
    const { container } = render(<StackPanel client={h.client} stackId={STACK} />);
    const toggle = await forceFullToggle();
    fireEvent.click(toggle);
    const before = h.seen.length;

    fireEvent.click(await recompileButton());
    await waitFor(() => expect(stepNodes(container)).toHaveLength(4));

    expect(h.postsAfter(before)).toEqual([
      `POST ${CREATE_URL}?mode=all`,
      `POST /api/stacks/${STACK}/compile?mode=all`,
      `POST /api/stacks/${STACK}/compile-kg?mode=all`,
      `POST /api/stacks/${STACK}/lint-kg`,
      "POST /api/lint/corpus",
    ]);
    // The absent create route is a refusal, not a job: nothing was followed.
    expect(
      h
        .after(before)
        .some((wire) => wire.method === "GET" && pathOf(wire.url).startsWith(`${CREATE_URL}/`)),
    ).toBe(false);
  });

  it("left OFF on the sync fallback: no request carries a mode query", async () => {
    const h = modeClient({ create: () => jsonResponse({ detail: "Not Found" }, 404) });
    const { container } = render(<StackPanel client={h.client} stackId={STACK} />);
    const toggle = await forceFullToggle();
    expect(toggle.checked).toBe(false);
    const before = h.seen.length;

    fireEvent.click(await recompileButton());
    await waitFor(() => expect(stepNodes(container)).toHaveLength(4));

    expect(h.postsAfter(before)).toEqual([`POST ${CREATE_URL}`, ...SYNC_STEPS]);
    expect(h.after(before).some((wire) => wire.url.includes("mode="))).toBe(false);
  });
});
