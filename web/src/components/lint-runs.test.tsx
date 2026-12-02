import { describe, it, expect } from "vitest";
import { render, screen, within } from "@testing-library/react";
import { LINT_RUNS_TESTID, LintRuns } from "./lint-runs.tsx";
import { readLintRuns, type LintRun } from "../lib/ingest.ts";
import { ingestText } from "../lib/ingest-texts.ts";

/**
 * WHAT RAN IS A FACT ABOUT THE JOB, NOT ABOUT A BOX.
 *
 * A job carries 0 to 3 invocations of ONE lint - the threat classifier over a document, the KG
 * stack lint inside the transaction, the wiki corpus lint after the compile - and none of them is
 * "the wiki's run" or "the KG's run" in the sense of belonging to that box: they are what the JOB
 * did, and each one NAMES the dimension it covered. That is why this block is rendered once, at job
 * level, and why the dimension is a FIELD of each run rather than the thing it is filed under.
 *
 * Three properties decide whether that is honest:
 *
 *   1. WITHOUT a record - an EMPTY list - it draws NOTHING: not an empty container, not a
 *      placeholder, not a `data-testid` node. A seam that filled the gap with `corpus` or `0 ms`
 *      manufactures a run the producer never sent, and a reader cannot tell an invented run from a
 *      reported one;
 *   2. WITHOUT the member at all - `lintRuns` ABSENT - it draws ONE compact dim line saying the
 *      runs are NOT REPORTED, and never anything a reader could take as "there were none".
 *      OMISSION IS A CLAIM TOO: `[]` says "a ledger exists and it is empty", an omitted member says
 *      "this record does not say". Drawing both alike would discard a distinction the wire pays to
 *      carry, which is exactly what this file pins;
 *   3. WITH a record it draws the dimension, the scope, the window, the rule count, the findings
 *      that run reported and how it ended, so the seam works the day the payload arrives.
 *
 * The fixtures below are the record AS `readLintRuns` HANDS IT OVER - validated, normalised, and
 * with `scope` / `outcome` left as strings, because a token this build cannot translate is drawn as
 * itself rather than deleted.
 */

/** One run, exactly as the reader hands it to this block. */
function run(overrides: Partial<Omit<LintRun, "endedAt" | "durationMs" | "reason">> & {
  endedAt?: string | undefined;
  durationMs?: number | undefined;
  reason?: string | undefined;
} = {}): LintRun {
  const base: LintRun = {
    dimension: "kg",
    scope: "page-local",
    outcome: "completed",
    rulesRun: 7,
    startedAt: "2026-01-01T00:00:01.000Z",
    endedAt: "2026-01-01T00:00:02.500Z",
    durationMs: 1500,
    findings: 2,
  };
  return { ...base, ...overrides } as LintRun;
}

/**
 * A readable `lint` object, the shape the job publishes.
 *
 * `byDimension` is deliberately ABSENT from every fixture here: the record is a job fact, so the
 * block may not depend on the per-dimension breakdown existing. A payload that carries runs and no
 * breakdown is the combination this whole component exists for.
 */
function lint(runs: readonly LintRun[] | undefined, extra: Record<string, unknown> = {}): unknown {
  return {
    verdict: "proceed",
    findingsByThreat: {},
    findingCount: 0,
    blocked: false,
    ...(runs === undefined ? {} : { lintRuns: runs }),
    ...extra,
  };
}

/** Every declared run, in the payload's order. */
function records(): HTMLElement[] {
  return screen.queryAllByTestId(`${LINT_RUNS_TESTID}-record`);
}

function part(record: HTMLElement, name: string): HTMLElement {
  return within(record).getByTestId(`${LINT_RUNS_TESTID}-record-${name}`);
}

describe("LintRuns: an empty ledger draws nothing, an omitted one is NOT reported", () => {
  it("says the runs are NOT REPORTED when `lintRuns` is omitted, and never that there were none", () => {
    /*
      OMISSION IS A CLAIM TOO. The producer states deliberately that `lintRuns: []` asserts "a
      ledger exists and is empty", which is a DIFFERENT claim from an absent `lintRuns`, which
      means "this record does not say". So the omitted member is declared in one compact dim line,
      and the wording can never be read as "no runs".
    */
    render(<LintRuns lint={lint(undefined)} />);

    const said = screen.queryByTestId(`${LINT_RUNS_TESTID}-not-reported`);
    expect(said).not.toBeNull();
    const sentence = said?.textContent ?? "";
    // The texts module's words, character for character, so a paraphrase cannot pass for them.
    expect(sentence).toBe(ingestText("lintRunsNotReported"));
    // The wire vocabulary stays English and is NAMED: a reader can point at the field that is missing.
    expect(sentence).toContain("lintRuns");
    expect(sentence).toMatch(/corridas/i);
    expect(sentence).toMatch(/no se informa/i);
    // NOT a count of zero, and not "none": an omitted member says nothing about how many ran.
    expect(sentence).not.toMatch(/\b(?:0|cero|ninguna|sin)\s+corridas?\b/i);
    expect(sentence).not.toMatch(/no (?:hubo|hay|haya|corri(?:ó|eron)|se ejecut(?:ó|aron))/i);
    // ONE compact dim line: a paragraph of hint text, no record and no card of a run's weight.
    expect(said?.tagName).toBe("P");
    expect(said?.classList.contains("dimension__hint")).toBe(true);
    expect(records()).toHaveLength(0);
  });

  it("draws NOTHING for an EMPTY list, which is a ledger that exists and is empty", () => {
    // `innerHTML` and not `textContent`: an empty wrapper or a placeholder carrying a `data-testid`
    // would pass a text assertion while still putting a fabricated run on screen. Unchanged on
    // purpose - `[]` IS a report, and the report is that there is nothing to draw - which is what
    // makes it distinguishable from the omitted member above.
    const { container } = render(<LintRuns lint={lint([])} />);
    expect(container.innerHTML).toBe("");
    expect(screen.queryByTestId(`${LINT_RUNS_TESTID}-not-reported`)).toBeNull();
  });

  it("draws nothing when the job carries no lint at all", () => {
    const { container } = render(<LintRuns lint={undefined} />);
    expect(container.innerHTML).toBe("");
  });

  it("leaves no node behind: no dimension, no scope word, no duration, no rule count", () => {
    const { container } = render(<LintRuns lint={lint([])} />);
    const text = container.textContent ?? "";
    expect(text).not.toMatch(/\b(?:corpus|local|classifier)\b/i);
    expect(text).not.toMatch(/\d\s*(?:ms|s|min)\b/i);
    expect(text).not.toMatch(/reglas?/i);
    expect(container.querySelectorAll("time")).toHaveLength(0);
  });
});

describe("LintRuns: the block names itself and says what a run's findings count is", () => {
  it("titles the block `Corridas de lint`, in those exact words", () => {
    // The owner's title, character for character, and the section's accessible name too: one
    // wording, two channels, so no second name can drift beside the visible one.
    render(<LintRuns lint={lint([run()])} />);

    const block = screen.getByTestId(LINT_RUNS_TESTID);
    expect(ingestText("lintRunsTitle")).toBe("Corridas de lint");
    expect(block.textContent ?? "").toContain("Corridas de lint");
    expect(block.getAttribute("aria-label")).toBe("Corridas de lint");
  });

  it("says a run's findings are THAT RUN's, never the dimension's aggregate", () => {
    /*
      THE POLICY, IN THE PLACE A READER MEETS THE NUMBER. A run's `findings` answers "what did this
      invocation report"; `byDimension[d].findingCount` answers "what did the dimension find over
      possibly several runs". They are not reconciled here and no warning is printed when they
      differ, because both are true statements about different questions. The label carries the
      distinction so one is never read as the other.
    */
    render(<LintRuns lint={lint([run({ findings: 2 })])} />);

    const scope = screen.getByTestId(`${LINT_RUNS_TESTID}-scope`).textContent ?? "";
    expect(scope).toBe(ingestText("lintRunsScope"));
    // Named once, plainly: the count belongs to one invocation.
    expect(scope).toMatch(/esa corrida/i);
    expect(scope).toMatch(/no es el total de la dimensión/i);
    // And the row label repeats it where the number is, not only in a paragraph above.
    expect(part(records()[0] as HTMLElement, "findings-label").textContent).toBe(
      ingestText("runFindingsLabel"),
    );
  });
});

describe("LintRuns: every run states its own dimension, scope, window and count", () => {
  it("draws the dimension, the scope, the start, the duration and the rule count of one run", () => {
    render(<LintRuns lint={lint([run()])} />);

    const record = records()[0] as HTMLElement;
    // The dimension is the wire's own name: this block describes what ran, and an invented label
    // for a dimension would claim a coverage the run's scope may not have.
    expect(part(record, "dimension").textContent).toBe("kg");
    expect(part(record, "scope").textContent).toBe(ingestText("runScopeWord")("page-local"));
    // The instant is the payload's, verbatim: reformatting it would let the line disagree with the
    // payload and with the reader's timezone.
    expect(part(record, "started").textContent).toBe("2026-01-01T00:00:01.000Z");
    expect(part(record, "ended").textContent).toBe("2026-01-01T00:00:02.500Z");
    expect(part(record, "duration").textContent).toBe(ingestText("runDurationMs")(1500));
    expect(part(record, "rules").textContent).toBe(ingestText("runRuleCount")(7));
    expect(part(record, "findings").textContent).toBe(ingestText("runFindingCount")(2));
    expect(part(record, "outcome").textContent).toBe(ingestText("runOutcomeCompleted"));
  });

  it("labels every row, so no value is drawn alone", () => {
    render(<LintRuns lint={lint([run()])} />);

    const block = screen.getByTestId(LINT_RUNS_TESTID).textContent ?? "";
    // The scope word is vocabulary and stays English; the LABEL around it is Spanish prose.
    expect(block).toContain(ingestText("runDimensionLabel"));
    expect(block).toContain(ingestText("runScopeLabel"));
    expect(block).toContain(ingestText("runStartedLabel"));
    expect(block).toContain(ingestText("runDurationLabel"));
    expect(block).toContain(ingestText("runRulesLabel"));
    expect(block).toContain(ingestText("runFindingsLabel"));
  });

  it("attributes each run to its OWN dimension and scope, with no cross-attribution", () => {
    /*
      THE REASON THIS MOVED OUT OF THE BOXES. Three runs of one lint over three scopes name three
      different dimensions, and a block that filed them under a dimension would have to guess which
      box each belongs to - while a run over the whole corpus belongs to no box at all. Here each
      record carries its own pair, so nothing is attributed by position.
    */
    render(
      <LintRuns
        lint={lint([
          run({ dimension: "kg", scope: "page-local", rulesRun: 118 }),
          run({ dimension: "wiki", scope: "corpus", rulesRun: 26 }),
        ])}
      />,
    );

    expect(records()).toHaveLength(2);
    expect(records().map((node) => node.getAttribute("data-run-dimension"))).toEqual([
      "kg",
      "wiki",
    ]);
    expect(records().map((node) => node.getAttribute("data-run-scope"))).toEqual([
      "page-local",
      "corpus",
    ]);

    // Each record states its own pair in text, and neither borrows the other's.
    const [kg, wikiCorpus] = records() as [HTMLElement, HTMLElement];
    expect(part(kg, "dimension").textContent).toBe("kg");
    expect(part(kg, "scope").textContent).toBe(ingestText("runScopeWord")("page-local"));
    expect(part(kg, "rules").textContent).toBe(ingestText("runRuleCount")(118));
    expect((kg.textContent ?? "").includes(ingestText("runScopeWord")("corpus"))).toBe(false);

    expect(part(wikiCorpus, "dimension").textContent).toBe("wiki");
    expect(part(wikiCorpus, "scope").textContent).toBe(ingestText("runScopeWord")("corpus"));
    expect(part(wikiCorpus, "rules").textContent).toBe(ingestText("runRuleCount")(26));
    expect((wikiCorpus.textContent ?? "").includes(ingestText("runRuleCount")(118))).toBe(false);
  });

  it("draws every run in the payload's order", () => {
    render(
      <LintRuns
        lint={lint([
          run({ scope: "page-local", rulesRun: 1 }),
          run({ scope: "corpus", rulesRun: 2 }),
        ])}
      />,
    );

    expect(records().map((node) => node.getAttribute("data-run-scope"))).toEqual([
      "page-local",
      "corpus",
    ]);
    expect(records().map((node) => part(node, "rules").textContent)).toEqual([
      ingestText("runRuleCount")(1),
      ingestText("runRuleCount")(2),
    ]);
  });

  it("does not invent an end stamp or a duration the payload did not publish", () => {
    render(<LintRuns lint={lint([run({ endedAt: undefined, durationMs: undefined })])} />);

    const record = records()[0] as HTMLElement;
    expect(within(record).queryByTestId(`${LINT_RUNS_TESTID}-record-ended`)).toBeNull();
    expect(within(record).queryByTestId(`${LINT_RUNS_TESTID}-record-duration`)).toBeNull();
    // And no `0 ms` sneaks in as the substitute.
    expect(record.textContent ?? "").not.toMatch(/\b0 ms\b/);
  });

  it("carries no verdict and no blocking flag, because the job decides and the run reports", () => {
    /*
      The payload can well publish `verdict: "dismiss"` and `blocked: true` beside the runs - it is
      the JOB's decision and it is drawn by the strip. A run that restated it, or derived its own,
      would be a second verdict on the same screen.
    */
    const { container } = render(
      <LintRuns
        lint={lint([run()], { verdict: "dismiss", blocked: true, findingCount: 9 })}
      />,
    );

    const text = container.textContent ?? "";
    for (const verdict of [
      ingestText("lintVerdictProceed"),
      ingestText("lintVerdictReview"),
      ingestText("lintVerdictDismiss"),
    ]) {
      expect(text).not.toContain(verdict);
    }
    expect(text).not.toContain(ingestText("lintBlocked"));
    // And no attribute on the record claims one either.
    for (const node of records()) {
      expect(node.getAttribute("data-verdict")).toBeNull();
      expect(node.getAttribute("data-blocked")).toBeNull();
    }
  });
});

describe("LintRuns: a run that did not measure is never drawn as one that measured zero", () => {
  it("draws `skipped-budget` with its OWN outcome, not a completed run with nothing found", () => {
    const { unmount } = render(<LintRuns lint={lint([run({ findings: 0 })])} />);
    const completed = records()[0] as HTMLElement;
    const completedOutcome = part(completed, "outcome").textContent ?? "";
    unmount();

    render(<LintRuns lint={lint([run({ outcome: "skipped-budget", findings: 0 })])} />);
    const skipped = records()[0] as HTMLElement;
    const skippedOutcome = part(skipped, "outcome").textContent ?? "";

    // The comparison IS the test: a copy edit that collapsed the two would pass a `toContain`.
    expect(skippedOutcome).not.toBe(completedOutcome);
    expect(skippedOutcome).not.toBe("");
    expect(skippedOutcome).toBe(ingestText("runOutcomeSkippedBudget"));
    expect(skippedOutcome).toMatch(/presupuesto/i);
    // The zero it reported is still zero, and its outcome line says the run was cut - the pair is
    // what keeps "did not measure" apart from "measured nothing".
    expect(part(skipped, "findings").textContent).toBe(ingestText("runFindingCount")(0));
    // The mark rides the record too, so the state is not only in a sentence.
    expect(skipped.getAttribute("data-run-outcome")).toBe("skipped-budget");
  });

  it("surfaces a `failed` run's reason instead of a silent zero", () => {
    render(
      <LintRuns lint={lint([run({ outcome: "failed", reason: "provider refused the batch" })])} />,
    );

    const said = part(records()[0] as HTMLElement, "outcome").textContent ?? "";
    expect(said).toBe(ingestText("runOutcomeFailed")("provider refused the batch"));
    expect(said).toContain("provider refused the batch");
    expect(said).not.toBe(ingestText("runOutcomeCompleted"));
  });

  it("says a failure stated no reason, instead of drawing a clean run", () => {
    render(<LintRuns lint={lint([run({ outcome: "failed" })])} />);
    expect(part(records()[0] as HTMLElement, "outcome").textContent).toBe(
      ingestText("runOutcomeFailedNoReason"),
    );
  });

  it("declares an outcome this build cannot translate instead of reading it as completed", () => {
    render(<LintRuns lint={lint([run({ outcome: "aborted" })])} />);
    const said = part(records()[0] as HTMLElement, "outcome").textContent ?? "";
    expect(said).toBe(ingestText("runOutcomeUnknown")("aborted"));
    expect(said).not.toBe(ingestText("runOutcomeCompleted"));
  });

  it("draws a scope this build cannot translate as the wire sent it", () => {
    render(<LintRuns lint={lint([run({ scope: "stack-wide" })])} />);
    const record = records()[0] as HTMLElement;
    expect(part(record, "scope").textContent).toBe("stack-wide");
    expect(record.getAttribute("data-run-scope")).toBe("stack-wide");
  });
});

describe("LintRuns: an unreadable record list is declared ONCE, at job level", () => {
  it("declares the list instead of drawing a job that ran nothing", () => {
    // A payload whose records cannot be read is NOT a job with no runs: silence would be a claim.
    render(<LintRuns lint={lint([{ dimension: "kg", rulesRun: "seven" } as unknown as LintRun])} />);

    const alerts = screen.getAllByTestId(`${LINT_RUNS_TESTID}-unreadable`);
    expect(alerts).toHaveLength(1);
    expect(alerts[0]?.textContent).toBe(ingestText("runUnreadable"));
    expect(alerts[0]?.getAttribute("role")).toBe("alert");
    // Nothing is drawn as a run beside it.
    expect(records()).toHaveLength(0);
  });

  it("stays silent when the lint itself is unreadable, because the strip already says it", () => {
    /*
      ONE FACT, ONE VOICE. A lint this build cannot read at all is declared by the strip; a run
      block that also declared "the records could not be read" would describe a subset of a payload
      nobody could read, and would teach a reader that the two warnings are different problems.
    */
    const { container } = render(<LintRuns lint={"yes" as unknown} />);
    expect(container.innerHTML).toBe("");
  });
});

/**
 * THE TOKENS ARRIVE THROUGH THE READER, WHICH IS THE SEAM THAT CAN EAT THEM.
 *
 * The cases above hand this block a `LintRun` that was already built, so they prove the RENDER
 * keeps an untranslatable token - not that the token survives `readLintRuns`, which validates every
 * field and could drop the run over vocabulary. These start from a RAW payload and walk it the way
 * a job does, because "the unknown token is drawn raw" is only true if the reader passed it on.
 */
describe("LintRuns: an untranslatable token survives the reader and renders raw", () => {
  /** A `lint` payload exactly as it arrives: untyped, unvalidated, with two vocabulary misses. */
  const RAW_LINT = {
    verdict: "proceed",
    findingsByThreat: {},
    findingCount: 0,
    blocked: false,
    lintRuns: [
      {
        dimension: "kg",
        scope: "stack-wide",
        outcome: "aborted",
        rulesRun: 7,
        startedAt: "2026-01-01T00:00:01.000Z",
        findings: 0,
      },
    ],
  };

  /** The run list as the reader hands it over - the failure mode is a list nobody can draw. */
  function readRuns(): readonly LintRun[] {
    const reading = readLintRuns(RAW_LINT);
    if (reading.kind !== "runs") {
      throw new Error(`expected a readable run list, got \`${reading.kind}\``);
    }
    return reading.runs;
  }

  it("renders an unknown OUTCOME token raw, and never as a completed run", () => {
    // Through the reader first: these two assertions are about a token that came off the wire.
    expect(readRuns()[0]?.outcome).toBe("aborted");
    render(<LintRuns lint={RAW_LINT} />);

    const record = records()[0] as HTMLElement;
    const said = part(record, "outcome").textContent ?? "";
    expect(said).toBe(ingestText("runOutcomeUnknown")("aborted"));
    expect(said).not.toBe(ingestText("runOutcomeCompleted"));
    // Raw, so the reader sees the producer's own word and not a guess at one of the three.
    expect(said).toContain("aborted");
    // The mark says the same thing, so the state is never only in a sentence.
    expect(record.getAttribute("data-run-outcome")).toBe("aborted");
  });

  it("renders an unknown SCOPE token raw, and never as one of the three known scopes", () => {
    expect(readRuns()[0]?.scope).toBe("stack-wide");
    render(<LintRuns lint={RAW_LINT} />);

    const record = records()[0] as HTMLElement;
    const said = part(record, "scope").textContent ?? "";
    expect(said).toBe("stack-wide");
    for (const known of ["page-local", "corpus", "threat-classifier"] as const) {
      expect(said).not.toBe(ingestText("runScopeWord")(known));
    }
    expect(record.getAttribute("data-run-scope")).toBe("stack-wide");
    // And the unknown outcome in the same record is still not read as a finished measurement.
    expect(part(record, "outcome").textContent).not.toBe(ingestText("runOutcomeCompleted"));
  });
});

/**
 * THE CLASSIFIER'S OWN PASS IS NOT A LINT OF THE CORPUS.
 *
 * A one-rule, zero-finding, one-millisecond classifier run beside the corpus lint is noise: it
 * measures a document, not the corpus, and it draws attention of the same weight while saying
 * almost nothing. So the job's list leaves it out - by SCOPE and nothing else, because the scope is
 * the fact that says what the run covered.
 *
 * Leaving it out silently is the other failure: a reader who cannot see it cannot tell a job that
 * ran it from a job that did not. So the count of what was left out is stated ONCE, at the foot, in
 * one dim sentence - no card and no row of the same weight as a record.
 */
describe("LintRuns: the threat classifier is left out, and the count says so", () => {
  /** The foot line: the one node that says how many runs this list left out. */
  const omitted = () => screen.queryByTestId(`${LINT_RUNS_TESTID}-omitted`);

  it("leaves a `threat-classifier` run out of the records", () => {
    render(
      <LintRuns
        lint={lint([
          run({ dimension: "kg", scope: "page-local", rulesRun: 118 }),
          run({ dimension: "wiki", scope: "threat-classifier", rulesRun: 1, findings: 0, durationMs: 1 }),
          run({ dimension: "wiki", scope: "corpus", rulesRun: 26 }),
        ])}
      />,
    );

    // Two of the three runs are drawn, in the payload's order, and the classifier is not one.
    expect(records().map((node) => node.getAttribute("data-run-scope"))).toEqual([
      "page-local",
      "corpus",
    ]);
    for (const node of records()) {
      expect(node.getAttribute("data-run-scope")).not.toBe("threat-classifier");
      // Its one rule is not on screen either: no row of it survives under another record.
      expect((node.textContent ?? "").includes(ingestText("runScopeWord")("threat-classifier"))).toBe(
        false,
      );
    }
  });

  it("states the count left out once, at the foot, in one dim sentence", () => {
    render(
      <LintRuns
        lint={lint([
          run({ dimension: "wiki", scope: "threat-classifier", rulesRun: 1, durationMs: 1 }),
          run({ dimension: "kg", scope: "page-local" }),
        ])}
      />,
    );

    const foot = omitted() as HTMLElement;
    expect(foot).not.toBeNull();
    const sentence = ingestText("runClassifierOmitted")(1);
    // The wording is the texts module's, character for character, and it says what and why.
    expect(foot.textContent).toBe(sentence);
    expect(sentence).toMatch(/clasificador de amenazas/i);
    expect(sentence).toMatch(/quedó fuera/i);

    // Said ONCE for the list, not once per record.
    const block = screen.getByTestId(LINT_RUNS_TESTID);
    expect((block.textContent ?? "").split(sentence)).toHaveLength(2);
    // And it is AT THE FOOT: the last thing the block draws.
    expect(block.lastElementChild).toBe(foot);

    // ONE compact line, not a card and not a row of the same weight as a run: a paragraph of dim
    // hint text, never a `.lint-runs__run`.
    expect(foot.tagName).toBe("P");
    expect(foot.classList.contains("dimension__hint")).toBe(true);
    expect(foot.classList.contains("lint-runs__run")).toBe(false);
    expect(foot.querySelectorAll("*")).toHaveLength(0);
  });

  it("sums every classifier run into that one number", () => {
    render(
      <LintRuns
        lint={lint([
          run({ dimension: "kg", scope: "threat-classifier", rulesRun: 1 }),
          run({ dimension: "wiki", scope: "threat-classifier", rulesRun: 1 }),
          run({ dimension: "wiki", scope: "corpus", rulesRun: 26 }),
        ])}
      />,
    );

    expect(records()).toHaveLength(1);
    expect((omitted() as HTMLElement).textContent).toBe(ingestText("runClassifierOmitted")(2));
  });

  it("draws no foot line at all when nothing was left out", () => {
    render(
      <LintRuns
        lint={lint([
          run({ dimension: "kg", scope: "page-local" }),
          run({ dimension: "wiki", scope: "corpus", rulesRun: 26 }),
        ])}
      />,
    );

    // Nothing to declare, so nothing is drawn - not "0 corridas fuera".
    expect(omitted()).toBeNull();
    expect(screen.getByTestId(LINT_RUNS_TESTID).textContent ?? "").not.toMatch(/qued(?:ó|aron) fuera/i);
  });

  it("filters by SCOPE only, so the dimension a run names never decides it", () => {
    render(
      <LintRuns
        lint={lint([
          // The classifier's scope under another dimension is still the classifier's pass.
          run({ dimension: "kg", scope: "threat-classifier", rulesRun: 1 }),
          // A wiki-scoped run is listed whatever it found.
          run({ dimension: "wiki", scope: "corpus", rulesRun: 26 }),
        ])}
      />,
    );

    expect(records().map((node) => node.getAttribute("data-run-dimension"))).toEqual(["wiki"]);
    expect((omitted() as HTMLElement).textContent).toBe(ingestText("runClassifierOmitted")(1));
  });

  it("matches the scope TOKEN, so a scope this build does not know is still listed", () => {
    // Filtering by scope is an equality on the wire's token, never a prefix match: `stack-wide` is
    // not the classifier's scope, and dropping it would hide a run over vocabulary.
    render(<LintRuns lint={lint([run({ scope: "threat-classifier-wide" })])} />);

    expect(records()).toHaveLength(1);
    expect(part(records()[0] as HTMLElement, "scope").textContent).toBe("threat-classifier-wide");
    expect(omitted()).toBeNull();
  });

  it("still declares a job whose ONLY run was the classifier, instead of hiding it", () => {
    render(<LintRuns lint={lint([run({ dimension: "wiki", scope: "threat-classifier" })])} />);

    // No record is drawn - the classifier is left out - but the block is not silent about it.
    expect(records()).toHaveLength(0);
    expect(omitted()).not.toBeNull();
    expect((omitted() as HTMLElement).textContent).toBe(ingestText("runClassifierOmitted")(1));
    // And it is the only thing drawn: no placeholder record stands in for the run.
    expect(screen.getByTestId(LINT_RUNS_TESTID).querySelectorAll(".lint-runs__run")).toHaveLength(0);
  });

  it("says nothing about the classifier when the record list itself is unreadable", () => {
    // An unreadable list is declared once, whole. A count of what was left out inside a list nobody
    // could read would be a number about records this build never parsed.
    render(<LintRuns lint={lint([{ dimension: "kg", rulesRun: "seven" } as unknown as LintRun])} />);

    expect(screen.getAllByTestId(`${LINT_RUNS_TESTID}-unreadable`)).toHaveLength(1);
    expect(omitted()).toBeNull();
  });
});
