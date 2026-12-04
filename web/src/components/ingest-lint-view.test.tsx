import { describe, it, expect, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { IngestJobView } from "./IngestJobView.tsx";
import { DIMENSION_FINDINGS_TESTID } from "./dimension-findings.tsx";
import {
  COMPILE_STAGES,
  INGEST_STAGES,
  lintReconciliation,
  stageLabel,
  type DimensionLintState,
  type DimensionLintSkipReason,
  type DimensionOutcome,
  type IngestJob,
  type JobLintState,
  type LintRun,
} from "../lib/ingest.ts";
import { ingestText } from "../lib/ingest-texts.ts";

/**
 * WHAT THESE TESTS ARE ALLOWED TO CATCH
 *
 * Fase 3 puts three axes on one screen and they are never allowed to merge:
 *
 *   - the JOB PHASES (`ingest`, `compile`) — the two state machines that always render;
 *   - the COMPILER DIMENSIONS (`dimensions[]`) — a report about outputs, in its own layer;
 *   - the JOB LINT (`lint`) — ONE aggregate strip per job, post-hoc, after the compile.
 *
 * The defects pinned here are the ones this phase exists to prevent:
 *
 *   - an absent lint drawn as "clean" (a claim about work that never happened);
 *   - `blocked` used as evidence that lint ran;
 *   - four different skip reasons flattened into one word;
 *   - a stepper that invents history, durations or completed stages;
 *   - progress shown for anything but the compile;
 *   - garbage in the lint key coerced into a clean bill of health;
 *   - the lint strip painted before the compile it comments on.
 */

function job(overrides: Partial<IngestJob> = {}): IngestJob {
  return {
    id: "ing_01J8Z4Q7X3",
    source: "https://example.com/article",
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:12.480Z",
    ingest: { status: "succeeded", stage: "journaling", attempts: [] },
    compile: { status: "succeeded", stage: "finalize", progress: null },
    ...overrides,
  };
}

/** A lint the producer would actually publish. */
function lint(overrides: Partial<JobLintState> = {}): JobLintState {
  return {
    verdict: "proceed",
    findingsByThreat: {},
    findingCount: 0,
    /*
      THE PRODUCER'S OWN FIELD, DECLARED AT ZERO, and not a decorative default: `untieredCount` absent
      is UNKNOWN (never `0`), which answers `incomplete` and withholds the whole per-dimension picture.
      Every case below that is about BOXES, buckets, measurements or the gate line therefore states the
      datum the arithmetic needs, so it tests what it claims to test; the cases about the unknown
      state omit it on purpose, and that is the whole point of them.
    */
    untieredCount: 0,
    /*
      THE OTHER DECLARED DATUM, for the same reason as `untieredCount` above: absent is UNKNOWN, so
      an absent `unstampedCount` answers `incomplete` even when the dimensions add up to the total.
      Where a fixture below models the arithmetic, the zero is TRUE of the construction rather than a
      value chosen to make an assertion pass: that fixture attributes ALL of the job's findings to a
      dimension (`sum(byDimension[*].findingCount) === findingCount`), so there are no unattributed
      findings for it to publish. This zero is not a claim about every fixture below: the ones that
      set `findingCount` without any `byDimension` build no per-dimension half at all, and
      `lintReconciliation` answers `ok` before the total leg ever runs, so this inherited value is
      never read - INERT there rather than justified, and never the reason a fixture was red. The
      cases about the unknown state build their payload as a literal and omit the field on purpose -
      that absence is their subject.
    */
    unstampedCount: 0,
    blocked: false,
    ...overrides,
  };
}

/**
 * A lint the wire type forbids, handed to the panel anyway.
 *
 * `IngestJob.lint` is typed, so a `{verdict: "nope"}` or a `"yes"` can only reach the
 * component through a cast at the fixture's own edge — exactly where the untyped payload
 * arrives in reality. The cast lives here, so the wire type every real reader depends on
 * stays exact.
 */
function rawLint(value: unknown): JobLintState {
  return value as JobLintState;
}

/** The wire's `dimensions` array, widened for the same reason as `rawLint`. */
function rawDimensions(value: unknown): readonly DimensionOutcome[] {
  return value as readonly DimensionOutcome[];
}

/**
 * A dimension that PUBLISHES its own `untieredCount`, and the ONE place that field is spelled.
 *
 * The producer ships it per dimension and `readDimensionLint` reads it, but `DimensionLintState` does
 * not DECLARE it yet: that line belongs to the `web/src/lib/ingest.ts` unit running beside this one,
 * and that file is not this unit's edit surface. So the assertion lives here, once - like `rawLint`,
 * which exists for the same reason at the payload's edge. It is load-bearing, not cosmetic: absent is
 * UNKNOWN (never `0`), so a fixture that omitted it answers `incomplete` and withholds every box the
 * cases in this file are about.
 */
function dimTiers(state: DimensionLintState, untieredCount: number): DimensionLintState {
  return { ...state, untieredCount } as DimensionLintState;
}

function strip(): HTMLElement {
  return screen.getByTestId("lint-strip");
}

// ---------------------------------------------------------------------------
// The aggregate lint strip: four states, four meanings
// ---------------------------------------------------------------------------

describe("IngestJobView: a lint that has not run is not a lint that found nothing", () => {
  it("says lint did not run for a settled job that carries no lint, and never says clean", () => {
    render(<IngestJobView job={job({ ingest: { status: "succeeded", attempts: [] } })} />);

    expect(screen.getByTestId("lint-state-not-run")).toBeDefined();
    // The absence is stated as an absence. The clean sentence and the "found nothing" one both
    // describe a run that happened; neither may stand in for one that did not. Both are read
    // from the module, so a reworded sentence keeps this assertion honest.
    expect(strip().textContent ?? "").not.toContain(ingestText("lintClean"));
    expect(strip().textContent ?? "").not.toContain(ingestText("lintDimensionFoundNothing"));
  });

  it("reads a present lint with no findings as an ANSWER, distinct from not running", () => {
    render(<IngestJobView job={job({ lint: lint({ findingCount: 0 }) })} />);

    expect(screen.getByTestId("lint-state-clean")).toBeDefined();
    // Different testids, different states: one is a measurement, the other is silence.
    expect(screen.queryByTestId("lint-state-not-run")).toBeNull();
  });

  it("keeps a blocked lint with no findings CLEAN, because `blocked` is not `it ran`", () => {
    // The trap: `blocked: true` is the loudest evidence that lint ran, and a reader that
    // leans on it here would report findings this job does not have.
    render(<IngestJobView job={job({ lint: lint({ findingCount: 0, blocked: true }) })} />);

    expect(screen.getByTestId("lint-state-clean")).toBeDefined();
    expect(screen.queryByTestId("lint-state-reported")).toBeNull();
    // The block is reported as its own fact, beside the state rather than instead of it.
    expect(screen.getByTestId("lint-blocked")).toBeDefined();
  });

  for (const status of ["queued", "running"] as const) {
    it(`reads an absent lint as PENDING while the ingest is still ${status}`, () => {
      // Lint is post-hoc: an ingest that has not settled cannot have one yet, so the same
      // absent key means the opposite thing here than it does on a settled job.
      render(<IngestJobView job={job({ ingest: { status, attempts: [] } })} />);

      expect(screen.getByTestId("lint-state-pending")).toBeDefined();
      expect(screen.queryByTestId("lint-state-not-run")).toBeNull();
    });
  }

  for (const status of ["succeeded", "unchanged", "failed"] as const) {
    it(`reads an absent lint on a settled ingest (${status}) as DID NOT RUN`, () => {
      render(
        <IngestJobView
          job={job({ ingest: { status, attempts: [] }, compile: { status: "queued", progress: null } })}
        />,
      );

      expect(screen.getByTestId("lint-state-not-run")).toBeDefined();
      expect(screen.queryByTestId("lint-state-pending")).toBeNull();
    });
  }
});

describe("IngestJobView: the lint strip reports what the wire carries and nothing more", () => {
  it("reports the total and the threats that are actually present", () => {
    render(
      <IngestJobView
        job={job({
          lint: lint({ findingCount: 3, findingsByThreat: { HIGH: 2, LOW: 1 }, verdict: "review" }),
        })}
      />,
    );

    expect(screen.getByTestId("lint-state-reported")).toBeDefined();
    expect(screen.getByTestId("lint-threat-HIGH").textContent).toContain("2");
    expect(screen.getByTestId("lint-threat-LOW").textContent).toContain("1");
    // A bucket the payload did not report is not a zero anyone measured.
    expect(screen.queryByTestId("lint-threat-MEDIUM")).toBeNull();
  });

  it("renders three DIFFERENT sentences for the three verdicts", () => {
    const sentences = (["proceed", "review", "dismiss"] as const).map((verdict) => {
      const { unmount } = render(<IngestJobView job={job({ lint: lint({ verdict }) })} />);
      const text = screen.getByTestId("lint-verdict").textContent ?? "";
      unmount();
      return text;
    });

    expect(sentences.every((text) => text.trim() !== "")).toBe(true);
    expect(new Set(sentences).size).toBe(3);
    // And each one IS its own key, in the producer's order: a collapse in the module would fail
    // here as well as at the set above.
    expect(sentences).toEqual([
      ingestText("lintVerdictProceed"),
      ingestText("lintVerdictReview"),
      ingestText("lintVerdictDismiss"),
    ]);
  });

  it("says the ingest was blocked when the lint blocked it", () => {
    render(
      <IngestJobView
        job={job({ lint: lint({ findingCount: 1, findingsByThreat: { HIGH: 1 }, blocked: true }) })}
      />,
    );

    expect(screen.getByTestId("lint-blocked").textContent).toBe(ingestText("lintBlocked"));
  });

  it("says where the per-rule detail IS, without linking anywhere", () => {
    // The note used to say the detail was not exposed per job. The findings list under each box
    // made that false, so the note names where the list is, the producer's cap of 200 per
    // dimension with its omission declaration, and the only location an entry carries.
    render(
      <IngestJobView
        job={job({ lint: lint({ findingCount: 1, findingsByThreat: { HIGH: 1 } }) })}
      />,
    );

    expect(strip().textContent ?? "").toContain(ingestText("lintPerRuleDetail"));
    expect(strip().querySelector("a")).toBeNull();
  });

  it("shows no detail note when there is nothing to detail", () => {
    render(<IngestJobView job={job({ lint: lint({ findingCount: 0 }) })} />);

    expect(strip().textContent ?? "").not.toContain(ingestText("lintPerRuleDetail"));
  });
});

describe("IngestJobView: the lint strip names the DECISION and what it is over", () => {
  /**
   * The exact title and scope line the owner decided on, read from the module.
   *
   * Pinned through `ingestText`, so both are asserted character for character WITHOUT a second
   * copy of them here: a reworded module moves the expectations with it.
   */
  const DECISION_TITLE = ingestText("lintDecisionTitle");
  const DECISION_SCOPE = ingestText("lintDecisionScope");

  it("titles the strip `Decisión de lint`, in those exact words", () => {
    // The strip is NOT a second system: it is the decision the lint reaches over this job's
    // findings. The old title described a "gate" beside the lint, so the title is what is pinned -
    // both on screen and as the section's accessible name.
    render(
      <IngestJobView
        job={job({
          lint: lint({ findingCount: 77, findingsByThreat: { HIGH: 2 }, verdict: "review" }),
          dimensions: [
            { name: "wiki", status: "succeeded", summary: "wiki:created" },
            { name: "kg", status: "succeeded", summary: "kg:12 chunks, 3 entities" },
          ],
        })}
      />,
    );

    expect(DECISION_TITLE).toBe("Decisión de lint");
    expect(screen.getByTestId("lint-decision-title").textContent).toBe(DECISION_TITLE);
    // The heading's accessible name is the visible heading, so no second wording can drift.
    expect(strip().getAttribute("aria-label")).toBe(DECISION_TITLE);
  });

  it("says the decision is over THIS job's findings, and that only the KG can block", () => {
    // The 77-findings case is the one where the scope can be misread: without this line the
    // sentence below it reads as the lint of ONE dimension.
    render(
      <IngestJobView
        job={job({ lint: lint({ findingCount: 77, findingsByThreat: { HIGH: 2 } }) })}
      />,
    );

    const scope = screen.getByTestId("lint-decision-scope");
    expect(scope.textContent).toBe(DECISION_SCOPE);
    // Both halves, plainly: what it is over, and that the KG alone may block.
    expect(DECISION_SCOPE).toContain("este trabajo");
    expect(DECISION_SCOPE).toMatch(/solo el KG/i);
    /*
      AND IT AGREES WITH THE WIKI'S OWN LINE, which is the contradiction the owner asked to be
      able to check: if only the KG is eligible to block, then a HIGH finding in the wiki cannot
      reject a job. Both sentences come from this module, so a reword that made them disagree is
      visible in the two strings this test reads.
    */
    expect(
      DECISION_SCOPE.includes("cualquier otra dimensión no puede rechazar el trabajo"),
    ).toBe(true);
    expect(ingestText("wikiGateParticipation")).toContain(
      "un finding HIGH aquí no puede rechazar un trabajo",
    );
  });

  it("speaks of ONE concept - `la decisión de lint` - in the strip AND in the wiki's line", () => {
    /*
      ONE CONCEPT, ONE WORD. The strip's title says `Decisión de lint` while the wiki's sentence used
      to say `compuerta`, and two words for one concept on one screen ask a reader to decide whether
      they are two things. Both sentences are READ FROM THE DOM here, not from the module only: the
      test fails if either rendered sentence starts naming a different concept, and it fails if the
      wiki line loses its actual claim - a wiki HIGH cannot reject a job - which is the half that has
      to stay true while the word changes.
    */
    const dim = (overrides: Partial<DimensionLintState> = {}): DimensionLintState => ({
      findingCount: 0,
      findingsByThreat: {},
      blocked: false,
      ...overrides,
    });

    render(
      <IngestJobView
        job={job({ lint: lint({ findingCount: 0, byDimension: { wiki: dim(), kg: dim() } }) })}
      />,
    );

    const scopeSentence = screen.getByTestId("lint-decision-scope").textContent ?? "";
    const wikiSentence = screen.getByTestId("lint-dimension-gate-wiki").textContent ?? "";

    for (const sentence of [scopeSentence, wikiSentence]) {
      expect(sentence).toMatch(/decisión/i);
      // Neither word of the retired concept survives in either sentence.
      expect(sentence).not.toMatch(/compuerta/i);
      expect(sentence).not.toMatch(/\bgate\b/i);
    }
    // The wiki's line names the concept by its full name, the same one the strip's title uses.
    expect(ingestText("lintDecisionTitle")).toBe("Decisión de lint");
    expect(wikiSentence).toContain("decisión de lint");

    // The claim, intact on both sides: only the KG is eligible to block, so the wiki cannot reject.
    expect(wikiSentence).toContain("un finding HIGH aquí no puede rechazar un trabajo");
    expect(scopeSentence).toMatch(/solo el KG/i);
  });

  it("names no dimension and claims no per-dimension coverage, in any of the five states", () => {
    const states: Array<Partial<IngestJob>> = [
      { ingest: { status: "running", attempts: [] } },
      { ingest: { status: "succeeded", attempts: [] } },
      { lint: lint({ findingCount: 0 }) },
      { lint: lint({ findingCount: 5, findingsByThreat: { HIGH: 1, LOW: 4 } }) },
      { ingest: { status: "succeeded", attempts: [] }, lint: rawLint({ verdict: "nope" }) },
    ];

    for (const overrides of states) {
      const { unmount } = render(<IngestJobView job={job(overrides)} />);
      const stripNode = strip();
      const text = stripNode.textContent ?? "";
      /*
        THE SCOPE LINE NAMES THE KG, and that is the ONE legitimate mention: it says which
        dimension is eligible to block, which is the declared coupling this strip exists to state.
        Everything else the strip says - title, badge, state sentence, tiers, verdict, the note
        about the findings list - names no dimension and claims no per-dimension coverage.
      */
      const scope = screen.getByTestId("lint-decision-scope").textContent ?? "";
      expect(text.includes(scope)).toBe(true);
      expect(text.split(scope).join("")).not.toMatch(/\bwiki\b|\bkg\b/i);
      expect(text).toContain(DECISION_TITLE);
      unmount();
    }
  });

  it("leaves no trace of the retired wording anywhere in `web/src`", () => {
    /*
      THE RENAME IS ONLY REAL IF THE OLD WORDS ARE GONE. A retired title that survives in a comment
      or in an orphaned key teaches the next reader a wording this surface no longer uses, and the
      old key would still be readable by a component that missed the migration.

      The strings are ASSEMBLED from pieces on purpose: a test that spelled them out would find
      itself in the scan and could never pass. Everything else under `web/src` is read - every
      `.ts`, `.tsx` and `.css` file, comments included.
    */
    const retired = [
      ["Lint", "gate", "—", "job-level", "result"].join(" "),
      ["lint", "ScopeLabel"].join(""),
      ["Compuerta", "de", "lint"].join(" "),
    ];

    // A ROOT-ABSOLUTE pattern, so every key is `/src/...` however this file is invoked: a pattern
    // relative to this directory names the files beside it `./x` and the rest `../y`, which is
    // exactly the inconsistency a guard about "did we reach this file" cannot afford. The bundler
    // reads the files, so there is no filesystem access and no path from a working directory.
    const sources = import.meta.glob("/src/**/*.{ts,tsx,css}", {
      query: "?raw",
      import: "default",
      eager: true,
    }) as Record<string, string>;

    const offenders: string[] = [];
    for (const [file, text] of Object.entries(sources)) {
      for (const phrase of retired) {
        if (text.includes(phrase)) offenders.push(`${file} still says \`${phrase}\``);
      }
    }

    /*
      Guard the guard - with a PROPERTY, not a count.

      A sweep that matched nothing would pass this test forever. The earlier version of this guard
      demanded "more than 20 files", which is a threshold with an expiry date: the day the tree
      grows past it - or the day a rename or a split drops it below - the test goes red over the
      GUARD instead of over a real change, and the reader learns to edit the number rather than to
      read the failure.

      So the guard asserts what the sweep actually needs: that it REACHED the files this rename must
      cover. A sweep that failed to reach `spaced-parts.tsx` fails here, and so does one that
      reached an empty set - neither of those is a statement about the repository's size.
    */
    const scanned = Object.keys(sources).map((file) => file.replace(/^\/src\//, ""));
    const required = [
      "components/spaced-parts.tsx",
      "components/IngestJobView.tsx",
      "components/lint-runs.tsx",
      "lib/ingest-texts.ts",
      "styles.css",
    ];
    for (const path of required) {
      expect(scanned).toContain(path);
    }
    expect(offenders).toEqual([]);
  });

  it("is still exactly ONE strip for the whole job, never one per dimension", () => {
    render(
      <IngestJobView
        job={job({
          lint: lint({ findingCount: 2, findingsByThreat: { HIGH: 2 } }),
          dimensions: [
            { name: "wiki", status: "succeeded", summary: "wiki:created" },
            { name: "kg", status: "failed", error: "kg: provider refused the batch" },
          ],
        })}
      />,
    );

    // One box per job, and the per-output cards say nothing about lint at all: the wire carries
    // no per-dimension lint, so a second box would be the lie this project keeps removing.
    expect(screen.getAllByTestId("lint-strip")).toHaveLength(1);
    expect(screen.getAllByTestId("dimension-card")).toHaveLength(2);
    for (const card of screen.getAllByTestId("dimension-card")) {
      expect(card.textContent ?? "").not.toMatch(/lint/i);
    }
  });
});

describe("IngestJobView: garbage in the lint key is never a clean bill of health", () => {
  const GARBAGE: Array<[string, unknown]> = [
    ["an unknown verdict", { verdict: "nope" }],
    ["a count that is not a number", { findingCount: "3" }],
    ["a bare string", "yes"],
    ["an array", []],
    ["null", null],
    [
      "a blocked that is not a boolean",
      { verdict: "proceed", findingCount: 0, blocked: "yes", findingsByThreat: {} },
    ],
  ];

  for (const [label, value] of GARBAGE) {
    it(`renders an unreadable warning for ${label}, and not a clean state`, () => {
      // A SETTLED job on purpose: the tempting fallback for garbage on a settled job is
      // "did not run", and for garbage on a running one it is "pending". Neither is this fact.
      render(
        <IngestJobView
          job={job({ ingest: { status: "succeeded", attempts: [] }, lint: rawLint(value) })}
        />,
      );

      expect(screen.getByTestId("lint-state-unreadable")).toBeDefined();
      expect(strip().getAttribute("data-lint-state")).toBe("unreadable");
      // The whole point: a payload this build cannot read must never look like a job
      // lint checked and cleared.
      expect(screen.queryByTestId("lint-state-clean")).toBeNull();
      expect(screen.queryByTestId("lint-state-not-run")).toBeNull();
      expect(screen.queryByTestId("lint-state-pending")).toBeNull();
      expect(strip().textContent ?? "").toContain(ingestText("lintUnreadable"));
    });
  }

  it("says something DIFFERENT for pending and for not-run, and neither claims a lint ran", () => {
    // The two absences complete the same empty panel and mean opposite things, so the strip
    // needs two sentences - and neither may borrow the vocabulary of a lint that ran.
    const { unmount } = render(
      <IngestJobView job={job({ ingest: { status: "running", attempts: [] } })} />,
    );
    const pending = strip().textContent ?? "";
    unmount();

    const settled = render(
      <IngestJobView job={job({ ingest: { status: "succeeded", attempts: [] } })} />,
    );
    const notRun = strip().textContent ?? "";
    settled.unmount();

    expect(pending.trim()).not.toBe("");
    expect(notRun.trim()).not.toBe("");
    expect(pending).not.toBe(notRun);
    for (const text of [pending, notRun]) {
      expect(text).not.toContain(ingestText("lintClean"));
      expect(text).not.toContain(ingestText("lintDimensionFoundNothing"));
    }
  });
});

// ---------------------------------------------------------------------------
// The compiler dimensions keep their own layer
// ---------------------------------------------------------------------------

describe("IngestJobView: compiler dimensions are a report, not a phase", () => {
  it("renders one card per dimension with that outcome's own text", () => {
    render(
      <IngestJobView
        job={job({
          dimensions: [
            { name: "wiki", status: "succeeded", summary: "wiki:created" },
            { name: "kg", status: "failed", error: "kg: provider refused the batch" },
            { name: "wiki", status: "skipped", reason: "disabled" },
          ],
        })}
      />,
    );

    const cards = screen.getAllByTestId("dimension-card");
    expect(cards).toHaveLength(3);
    expect(cards[0]?.textContent).toContain("wiki");
    expect(cards[0]?.querySelector('[data-testid="dimension-outcome"]')?.textContent).toBe(
      "wiki:created",
    );
    expect(cards[1]?.querySelector('[data-testid="dimension-outcome"]')?.textContent).toBe(
      "kg: provider refused the batch",
    );
    expect(cards[2]?.querySelector('[data-testid="dimension-skip-reason"]')?.textContent).toBe(
      ingestText("dimensionSkipDisabled"),
    );

    // Their own section, under a name that cannot be mistaken for a phase.
    expect(screen.getByText(ingestText("compilerDimensions"))).toBeDefined();
  });

  /**
   * THE SUMMARY IS A DATUM, SO IT GETS A LABEL - AND THE VALUE STAYS BYTE-IDENTICAL.
   *
   * The compiler FORMATS `summary` as `<dimension>:<detail>` (`wiki:created`, `kg:1 chunks, 1
   * entities`). Rendered bare and inline, `wiki:created` reads like an error message; with a label
   * in front of it, the same string reads like a measurement. What changes is presentation ONLY:
   * the prefix is the producer's format and nothing here splits, strips or normalises it.
   */
  it("labels the summary as a datum, and keeps the value exactly as the producer sent it", () => {
    render(
      <IngestJobView
        job={job({
          dimensions: [{ name: "wiki", status: "succeeded", summary: "wiki:created" }],
        })}
      />,
    );

    const card = screen.getByTestId("dimension-card");
    const label = card.querySelector<HTMLElement>('[data-testid="dimension-outcome-label"]');
    const value = card.querySelector<HTMLElement>('[data-testid="dimension-outcome"]');
    const row = card.querySelector<HTMLElement>('[data-testid="dimension-summary"]');
    // The label and the value are two elements, and the row that holds them is a third: absent
    // hooks fail here instead of comparing `undefined` to `undefined`.
    expect(label).not.toBeNull();
    expect(value).not.toBeNull();
    expect(row).not.toBeNull();
    // The label is the texts module's own key, in its own element.
    expect(label?.textContent).toBe(ingestText("dimensionSummaryLabel"));
    // EXACT equality, not `toContain`: a future `split(":")`, `replace(...)` or trim on the
    // producer's format fails HERE, in the build, instead of silently reshaping a value on a
    // user's screen. The element holding the value carries nothing but the value.
    expect(value?.textContent).toBe("wiki:created");
    // One row, read as a sentence: the label and the value are separate parts joined by a real
    // space text node, never welded into `Resumenwiki:created`.
    expect(row?.textContent).toBe(`${ingestText("dimensionSummaryLabel")} wiki:created`);
  });

  it("keeps a value with a comma in it verbatim, which is the shape a naive parse mangles", () => {
    // `kg` emits `"kg:1 chunks, 1 entities"`: a colon AND a comma inside the detail. A parser that
    // split on the colon, or re-joined the parts, would lose one of the two - so the assertion is
    // equality against the whole string.
    render(
      <IngestJobView
        job={job({
          dimensions: [
            { name: "kg", status: "succeeded", summary: "kg:1 chunks, 1 entities" },
          ],
        })}
      />,
    );

    expect(
      screen.getByTestId("dimension-card").querySelector('[data-testid="dimension-outcome"]')
        ?.textContent,
    ).toBe("kg:1 chunks, 1 entities");
  });

  it("does not label a failed outcome's error, which is already a message and not a datum", () => {
    // The `Resumen` label belongs to the SUMMARY variant alone. A failure's `error` is prose the
    // producer wrote about what went wrong; putting a datum's label in front of it would read as
    // "the summary is that the provider refused the batch".
    render(
      <IngestJobView
        job={job({
          dimensions: [
            { name: "kg", status: "failed", error: "kg: provider refused the batch" },
          ],
        })}
      />,
    );

    const card = screen.getByTestId("dimension-card");
    expect(card.querySelector('[data-testid="dimension-outcome-label"]')).toBeNull();
    expect(card.querySelector('[data-testid="dimension-outcome"]')?.textContent).toBe(
      "kg: provider refused the batch",
    );
  });

  it("gives the four skip reasons four different sentences", () => {
    // Four different facts that send an operator four different places. One shared word
    // would erase the reason the operator needs in order to act.
    const reasons = ["not-in-route", "disabled", "declined", "not-attempted"] as const;
    const sentences = reasons.map((reason) => {
      const { unmount } = render(
        <IngestJobView
          job={job({ dimensions: [{ name: "kg", status: "skipped", reason }] })}
        />,
      );
      const text = screen.getByTestId("dimension-skip-reason").textContent ?? "";
      unmount();
      return text;
    });

    expect(sentences.every((text) => text.trim() !== "")).toBe(true);
    expect(new Set(sentences).size).toBe(4);
    // Each reason is its own key, in the order the wire names them: four facts, four sentences.
    expect(sentences).toEqual([
      ingestText("dimensionSkipNotInRoute"),
      ingestText("dimensionSkipDisabled"),
      ingestText("dimensionSkipDeclined"),
      ingestText("dimensionSkipNotAttempted"),
    ]);
  });

  it("keeps the lint out of the cards entirely", () => {
    render(
      <IngestJobView
        job={job({
          lint: lint({ findingCount: 2, findingsByThreat: { HIGH: 2 }, verdict: "dismiss" }),
          dimensions: [{ name: "wiki", status: "succeeded", summary: "wiki:created" }],
        })}
      />,
    );

    for (const card of screen.getAllByTestId("dimension-card")) {
      expect(card.textContent ?? "").not.toMatch(/lint/i);
    }
  });

  it("renders no section and no warning when the payload carries no dimensions", () => {
    // Absence before settling is legal: nothing may be drawn, and nothing may be said
    // about it either.
    const { container } = render(<IngestJobView job={job()} />);

    expect(screen.queryAllByTestId("dimension-card")).toHaveLength(0);
    expect(screen.queryByText(ingestText("compilerDimensions"))).toBeNull();
    // A probe, not copy: no block means nothing to say about the array, and this fails if a
    // future edit invents a "no hay dimensiones" warning for an absence nobody reported.
    expect(container.textContent ?? "").not.toMatch(/sin dimensiones|ninguna dimensi/i);
  });
});

// ---------------------------------------------------------------------------
// The stage stepper: no history, no durations
// ---------------------------------------------------------------------------

describe("IngestJobView: the stepper separates its labels instead of gluing them", () => {
  /**
   * THE SCREENSHOT BUG, PINNED AS A PROPERTY.
   *
   * A real render read `detecting source typefetchingextracting contentpreparing…`: the step
   * spans were adjacent siblings with no text between them, and no stylesheet rule existed for
   * `.stage-stepper__steps` either, so the labels came out welded together. A CSS `gap` alone
   * would have made it LOOK fixed while `textContent` stayed glued, so this asserts the rendered
   * TEXT: the nodes that carry text must alternate step / separator / step, which makes the
   * number of separators exactly one fewer than the number of labels.
   */
  it("puts a VISIBLE separator between consecutive stage labels, not just a CSS gap", () => {
    render(
      <IngestJobView
        job={job({
          ingest: { status: "running", stage: "extracting", attempts: [] },
          compile: { status: "running", stage: "page_generation", progress: null },
        })}
      />,
    );

    const steppers = screen.getAllByTestId("stage-stepper");
    const stageLists = [INGEST_STAGES, COMPILE_STAGES];

    steppers.forEach((stepper, index) => {
      const stages = stageLists[index]!;
      const box = stepper.querySelector(".stage-stepper__steps") as HTMLElement | null;
      expect(box).not.toBeNull();

      // Each step still reads as the pipeline's own stage label, unchanged.
      const steps = [...(box as HTMLElement).querySelectorAll("[data-stage]")];
      expect(steps.map((step) => step.textContent)).toEqual(
        stages.map((stage) => stageLabel(stage)),
      );

      const carriers = [...(box as HTMLElement).childNodes].filter(
        (node) => (node.textContent ?? "").trim() !== "",
      );
      const shapes = carriers.map((node) =>
        node instanceof HTMLElement && node.hasAttribute("data-stage") ? "step" : "separator",
      );
      const expected = stages.flatMap((_, position) =>
        position === 0 ? ["step"] : ["separator", "step"],
      );
      // Two adjacent "step" entries is the defect: nothing sits between the labels.
      expect(shapes).toEqual(expected);

      for (const [position, node] of carriers.entries()) {
        if (shapes[position] !== "separator") continue;
        // Visible means visible to everyone: a separator hidden from assistive tech would
        // leave the labels glued for a screen reader while the pixels moved.
        expect(((node as Element).textContent ?? "").trim()).not.toBe("");
        expect(
          node instanceof HTMLElement ? node.closest('[aria-hidden="true"]') : null,
        ).toBeNull();
      }

      // The glued rendering itself cannot come back: no two consecutive labels may appear
      // with nothing between them.
      const text = (box as HTMLElement).textContent ?? "";
      for (let position = 0; position < stages.length - 1; position += 1) {
        expect(text).not.toContain(
          `${stageLabel(stages[position])}${stageLabel(stages[position + 1])}`,
        );
      }
    });
  });
});

describe("IngestJobView: the stepper marks where the work is, not where it has been", () => {
  it("renders the canonical stage order and marks only the current stage", () => {
    render(
      <IngestJobView
        job={job({
          ingest: { status: "running", stage: "extracting", attempts: [] },
          compile: { status: "running", stage: "page_generation", progress: { completed: 3, total: 8 } },
        })}
      />,
    );

    const steppers = screen.getAllByTestId("stage-stepper");
    expect(steppers).toHaveLength(2);

    const order = (node: HTMLElement) =>
      [...node.querySelectorAll("[data-stage]")].map((step) => step.getAttribute("data-stage"));
    expect(order(steppers[0] as HTMLElement)).toEqual([...INGEST_STAGES]);
    expect(order(steppers[1] as HTMLElement)).toEqual([...COMPILE_STAGES]);

    const current = (node: HTMLElement) =>
      [...node.querySelectorAll('[data-current="true"]')].map((step) => step.getAttribute("data-stage"));
    expect(current(steppers[0] as HTMLElement)).toEqual(["extracting"]);
    expect(current(steppers[1] as HTMLElement)).toEqual(["page_generation"]);
  });

  it("claims no completed stage and no duration anywhere in the job view", () => {
    const { container } = render(
      <IngestJobView
        job={job({
          ingest: { status: "running", stage: "committing", attempts: [] },
          compile: { status: "running", stage: "extraction", progress: null },
        })}
      />,
    );

    const steppers = screen.getAllByTestId("stage-stepper");
    for (const stepper of steppers) {
      // No check marks, no "done", no elapsed time: the snapshot has no history to draw.
      const marks = stepper.querySelectorAll("[data-passed], [data-completed]");
      expect(marks).toHaveLength(0);
      // Every step that is not current is neutral, never painted as passed.
      for (const step of stepper.querySelectorAll("[data-stage]")) {
        expect(step.getAttribute("data-state")).toBe(
          step.getAttribute("data-current") === "true" ? "current" : "neutral",
        );
      }
    }

    // And no duration text anywhere on the surface.
    expect(container.textContent ?? "").not.toMatch(
      /completado a las|transcurrido|duró|duración|iniciado a las|en \d+ (s|min)\b/i,
    );
  });

  it("says the stage is not reported when the payload carries none, instead of guessing", () => {
    render(<IngestJobView job={job({ ingest: { status: "queued", attempts: [] } })} />);

    const steppers = screen.getAllByTestId("stage-stepper");
    expect(steppers[0]?.textContent ?? "").toContain(ingestText("stageNotReported"));
    expect(steppers[0]?.querySelector('[data-current="true"]')).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// Progress belongs to the compile alone
// ---------------------------------------------------------------------------

describe("IngestJobView: progress appears for the compile and never for the ingest", () => {
  it("shows the payload's own pair when progress carries numbers", () => {
    render(
      <IngestJobView
        job={job({ compile: { status: "running", stage: "page_generation", progress: { completed: 3, total: 8 } } })}
      />,
    );

    const progress = screen.getByTestId("compile-progress");
    expect(progress.textContent).toContain("3");
    expect(progress.textContent).toContain("8");
    // A percentage is never computed here.
    expect(progress.textContent ?? "").not.toMatch(/\d+\s*%/);
  });

  it("shows an indeterminate state when progress is null", () => {
    render(
      <IngestJobView
        job={job({
          ingest: { status: "running", stage: "committing", attempts: [] },
          compile: { status: "running", stage: "extraction", progress: null },
        })}
      />,
    );

    expect(screen.getByTestId("compile-progress")).toBeDefined();
    expect(screen.getByTestId("progress-indeterminate")).toBeDefined();
    // Indeterminate is not a number and never pretends to be one.
    expect(screen.queryByRole("progressbar")).toBeNull();
  });

  it("never renders progress inside the ingest block", () => {
    render(
      <IngestJobView
        job={job({
          ingest: { status: "running", stage: "committing", attempts: [] },
          compile: { status: "queued", progress: null },
        })}
      />,
    );

    expect(screen.getByTestId("dimension-ingest").querySelector('[data-testid="compile-progress"]')).toBeNull();
    expect(screen.getAllByTestId("compile-progress")).toHaveLength(1);
  });
});

// ---------------------------------------------------------------------------
// Ordering, and no history
// ---------------------------------------------------------------------------

describe("IngestJobView: the blocks read in pipeline order", () => {
  it("renders the lint strip AFTER the compile it comments on", () => {
    const { container } = render(
      <IngestJobView job={job({ lint: lint({ findingCount: 1, findingsByThreat: { LOW: 1 } }) })} />,
    );

    const compile = screen.getByTestId("dimension-compile");
    const lintStrip = screen.getByTestId("lint-strip");
    // DOM order, not CSS: lint runs after the compile, so it is read after it.
    expect(
      compile.compareDocumentPosition(lintStrip) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    // And the whole order, top to bottom: Ingest, Compile, Lint. The three labels are READ from
    // the module, so the selector and the expectation cannot outlive a reworded heading.
    const labels = [
      ingestText("ingestTitle"),
      ingestText("compileTitle"),
      ingestText("lintDecisionTitle"),
    ];
    const blocks = [
      ...container.querySelectorAll(
        labels.map((label) => `.job__dimensions > [aria-label="${label}"]`).join(", "),
      ),
    ];
    expect(blocks.map((node) => node.getAttribute("aria-label"))).toEqual(labels);
  });

  it("keeps no lint history: a replaced lint replaces the strip", () => {
    const { rerender } = render(
      <IngestJobView job={job({ lint: lint({ findingCount: 2, findingsByThreat: { HIGH: 2 } }) })} />,
    );
    expect(screen.getAllByTestId("lint-strip")).toHaveLength(1);
    expect(screen.getByTestId("lint-state-reported")).toBeDefined();

    rerender(<IngestJobView job={job({ lint: lint({ findingCount: 0 }) })} />);

    // One strip, the latest: the key is a single value, so nothing accumulates and no
    // "previous lint" is rendered.
    expect(screen.getAllByTestId("lint-strip")).toHaveLength(1);
    expect(screen.getByTestId("lint-state-clean")).toBeDefined();
    expect(screen.queryByTestId("lint-state-reported")).toBeNull();
  });
});

describe("IngestJobView: rendering a job asks the host nothing", () => {
  it("issues no request while drawing every state it knows", () => {
    // The view is a pure function of the snapshot it is handed: no fetch, no client prop.
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    try {
      render(
        <IngestJobView
          job={job({
            lint: lint({ findingCount: 3, findingsByThreat: { HIGH: 2, LOW: 1 }, verdict: "review" }),
            dimensions: [
              { name: "wiki", status: "succeeded", summary: "wiki:created" },
              { name: "kg", status: "skipped", reason: "not-attempted" },
            ],
          })}
        />,
      );
      expect(fetchSpy).not.toHaveBeenCalled();
    } finally {
      fetchSpy.mockRestore();
    }
  });
});

// ---------------------------------------------------------------------------
// Each dimension's OWN contribution to the job's lint
// ---------------------------------------------------------------------------

/**
 * FIVE STATES PER DIMENSION, FIVE SENTENCES, AND NO TWO OF THEM MAY SHARE TEXT.
 *
 * The job strip has one aggregate verdict. `lint.byDimension` carries what each output
 * CONTRIBUTED to it, and the three traps this suite pins are the ones that turn a report into a
 * claim:
 *
 *   - absent `byDimension` (this build does not carry the field) drawn as `byDimension: {}`
 *     (the payload measured nothing). Two different sentences, and neither is an error;
 *   - `skippedReason` drawn as "found nothing": a dimension that did not run measured nothing,
 *     and zero is a measurement;
 *   - `blocked` deciding which state a box is in. It decides NOTHING, exactly as on the strip.
 *
 * On top of that sits the invariant the CLIENT enforces rather than trusts: the per-dimension
 * counts plus the unstamped ones have to close against the job total, and when they do not, no
 * box is drawn at all and both numbers are named.
 */
describe("IngestJobView: each dimension's lint contribution, in its own block", () => {
  /**
   * One dimension's cut of the lint, with the `untieredCount` the producer ships per dimension.
   *
   * The datum is DECLARED AT ZERO and that is not decoration: absent is UNKNOWN (never `0`), which
   * answers `incomplete` and withholds the whole per-dimension picture. So every case here that is
   * about boxes, buckets, measurements or the gate line states the datum the arithmetic needs and
   * tests what it claims to; the cases about the unknown state omit it on purpose.
   */
  function dim(overrides: Partial<DimensionLintState> = {}): DimensionLintState {
    return dimTiers({ findingCount: 0, findingsByThreat: {}, blocked: false, ...overrides }, 0);
  }

  /** A `byDimension` value the wire type forbids, handed to the panel anyway. */
  function rawByDimension(value: unknown): NonNullable<JobLintState["byDimension"]> {
    return value as NonNullable<JobLintState["byDimension"]>;
  }

  /*
    THE FIVE SENTENCES, AND THE GATE LINE, READ FROM THE TEXTS MODULE.

    Each one is `ingestText(key)` rather than a second copy of the sentence: the assertions below
    compare rendered text against the module, so the module owns the words and this suite owns the
    PROPERTY — five states whose sentences must stay pairwise different, three reasons that must
    stay three, and a gate line that must not appear inside a box.
  */
  const NOTHING_MEASURED = ingestText("lintDimensionNothingMeasured");
  /** The same fact once the job total is non-zero: one statement, both halves, no second voice. */
  const nothingMeasuredWithTotal = (total: number) =>
    ingestText("lintDimensionUnattributed")(total);
  const NOT_RUN_DISABLED = ingestText("lintDimensionDidNotRun")(
    ingestText("lintReasonDisabled"),
  );
  const NOT_RUN_DECLINED = ingestText("lintDimensionDidNotRun")(
    ingestText("lintReasonDeclined"),
  );
  const NOT_RUN_NOT_ATTEMPTED = ingestText("lintDimensionDidNotRun")(
    ingestText("lintReasonNotAttempted"),
  );
  const NOT_RUN_NOT_IN_ROUTE = ingestText("lintDimensionDidNotRun")(
    ingestText("lintReasonNotInRoute"),
  );
  const FOUND_NOTHING = ingestText("lintDimensionFoundNothing");
  const FOUND_THREE = ingestText("lintDimensionFound")(3);
  /**
   * WHAT AN UNKNOWN MEASUREMENT MAY SAY, and why this family grew a third counting form.
   *
   * `measurement` ABSENT means the payload does not say whether these counts are complete or a floor.
   * So the box may claim only what the job REPORTS - never what the lint FOUND, and never a measured
   * zero. Every fixture below that omits `measurement` reads through these two.
   */
  const REPORTED_NOTHING = ingestText("lintDimensionReportsNothing");
  const reported = (count: number) => ingestText("lintDimensionReports")(count);
  const NO_ENTRY = ingestText("lintDimensionNoEntry");
  const WIKI_GATE = ingestText("wikiGateParticipation");
  /**
   * `wiki.blocked: true` is a payload this contract does not describe: the gate's blocking list
   * holds the KG alone, so a blocked wiki is declared instead of read as a gate that does not
   * apply to it.
   */
  const WIKI_BLOCKED_UNEXPECTED = ingestText("wikiBlockedUnexpected");

  function block(): HTMLElement | null {
    return screen.queryByTestId("lint-dimensions");
  }

  function boxes(): Element[] {
    const owner = block();
    return owner === null ? [] : [...owner.querySelectorAll("[data-lint-box]")];
  }

  function box(name: "wiki" | "kg"): HTMLElement {
    return screen.getByTestId(`lint-dimension-box-${name}`);
  }

  function sentence(name: "wiki" | "kg"): string {
    return screen.getByTestId(`lint-dimension-sentence-${name}`).textContent ?? "";
  }

  /** A box's TITLE, read from the element the surface renders it in - not from a test id. */
  function title(name: "wiki" | "kg"): string {
    return box(name).querySelector(".dimension__title")?.textContent ?? "";
  }

  /** Two boxes from one payload that reconciles: the shape every box render starts from. */
  function cleanBoxes(): JobLintState {
    return lint({ findingCount: 0, byDimension: { wiki: dim(), kg: dim() } });
  }

  /**
   * ONE FIXTURE PER BOX STATE THIS SURFACE CAN DRAW, and every one of them is rendered below.
   *
   * The scope line is not a happy-path footnote: a wiki box that was SKIPPED, one that ran and found
   * nothing, and one that found citations all talk about citations, and in ALL of them the reader has
   * to be told that the 26 corpus rules did not run. A single fixture lets the line be wired to one
   * state and silently dropped from the rest, which is exactly the claim this suite exists to stop, so
   * the five states plus the missing-KG-entry payload are each rendered and each asserted alone.
   */
  const BOX_STATES: Array<[state: string, payload: JobLintState]> = [
    [
      "did not run — disabled",
      lint({ findingCount: 0, byDimension: { wiki: dim({ skippedReason: "disabled" }), kg: dim() } }),
    ],
    [
      "did not run — declined",
      lint({ findingCount: 0, byDimension: { wiki: dim({ skippedReason: "declined" }), kg: dim() } }),
    ],
    [
      "did not run — not-attempted",
      lint({
        findingCount: 0,
        byDimension: { wiki: dim({ skippedReason: "not-attempted" }), kg: dim() },
      }),
    ],
    ["ran and found nothing", cleanBoxes()],
    [
      "ran and found three",
      lint({
        findingCount: 3,
        findingsByThreat: { HIGH: 2, LOW: 1 },
        byDimension: {
          wiki: dim({ findingCount: 3, findingsByThreat: { HIGH: 2, LOW: 1 } }),
          kg: dim(),
        },
      }),
    ],
    [
      "found something while the payload says nothing about the KG",
      // The `no-entry` KG box is drawn too, and it must not inherit the wiki's scope: the KG's
      // linter DOES run at ingest, whatever this particular payload left out.
      lint({
        findingCount: 2,
        findingsByThreat: { HIGH: 2 },
        byDimension: { wiki: dim({ findingCount: 2, findingsByThreat: { HIGH: 2 } }) },
      }),
    ],
  ];

  it("names each box by what produced it, and the wiki box is never the dimension name alone", () => {
    /*
      THE DEFECT THIS PINS.

      A box titled `wiki` claims the WIKI LINTER, and no such linter runs at ingest: the ingest-time
      wiki check is ONE rule (malformed citations), while the 26 wiki-linter rules run over the whole
      corpus. So the box is named for what it IS, never for the dimension it belongs to - a title that
      reads `wiki` is coverage this panel does not have.

      The title words are the texts module's, so renaming is one edit there and this assertion compares
      against it; what mord here is the SHAPE of the title, which is the claim.
    */
    render(<IngestJobView job={job({ lint: cleanBoxes() })} />);

    const wikiTitle = title("wiki");
    // Trimmed and case-insensitively NOT the dimension's name: this is the regression assertion.
    expect(wikiTitle.trim().toLowerCase()).not.toBe("wiki");
    // And it is the module's title, so no component can invent a second wording.
    expect(wikiTitle).toBe(ingestText("dimensionBoxTitle")("wiki"));
    expect(title("kg")).toBe(ingestText("dimensionBoxTitle")("kg"));
    // Two boxes, two names: the wiki's is not a copy of the KG linter's.
    expect(wikiTitle).not.toBe(title("kg"));
    // A name this build cannot describe keeps its OWN wire name: no label is invented for it.
    expect(ingestText("dimensionBoxTitle")("embeddings")).toBe("embeddings");
  });

  it.each(BOX_STATES)(
    "states the wiki's ingest scope INSIDE its box, once, and in no other box — %s",
    (_state, payload) => {
      /*
        The title alone cannot carry this: `Comprobación de citas malformadas` says what runs, and the
        reader still has to be told that the 26 corpus rules do NOT. That sentence is a line in the
        wiki box — not a tooltip and not a footnote at the end of the block — and it is the reason a
        reader will not believe this box is the wiki linter.

        THE STATE IS PART OF THE RULE. "Did not run" is the box where the temptation is strongest to
        draw the reason alone, and a wiki that found citations is the box where the title looks most
        like a complete verdict; the sentence is a property of the BOX, not of one of its states, so
        every state renders it and every state is asserted here.
      */
      render(<IngestJobView job={job({ lint: payload })} />);

      const scope = ingestText("wikiIngestScope");
      expect(scope.trim()).not.toBe("");

      // In the wiki's box, where the claim would otherwise be made.
      expect(box("wiki").textContent ?? "").toContain(scope);
      // Not in the KG box: its linter does run at ingest, so the wiki's scope is not its scope.
      expect(box("kg").textContent ?? "").not.toContain(scope);
      // ONCE in the whole block: inside the box, and not also said again at section level.
      const blockText = block()?.textContent ?? "";
      expect(blockText.split(scope)).toHaveLength(2);
      // The sentence is copy in the box, never smuggled into the title.
      expect(title("wiki")).not.toContain(scope);
    },
  );

  it("renders five pairwise DIFFERENT sentences for the five states", () => {
    // One fixture per state, and the dimension that carries the state. The set is the proof: five
    // states whose sentences collided would let two different facts about a run read as one.
    const FIXTURES: Array<["wiki" | "kg" | null, JobLintState]> = [
      [null, lint({ findingCount: 0, byDimension: {} })],
      [
        "wiki",
        lint({ findingCount: 0, byDimension: { wiki: dim({ skippedReason: "disabled" }), kg: dim() } }),
      ],
      ["wiki", lint({ findingCount: 0, byDimension: { wiki: dim(), kg: dim() } })],
      [
        "wiki",
        lint({
          findingCount: 3,
          findingsByThreat: { HIGH: 2, LOW: 1 },
          byDimension: {
            wiki: dim({ findingCount: 3, findingsByThreat: { HIGH: 2, LOW: 1 } }),
            kg: dim(),
          },
        }),
      ],
      [
        "kg",
        // The unreachable-today state, declared rather than painted as one of the other four:
        // `byDimension` reports the wiki and says nothing at all about the KG.
        lint({
          findingCount: 2,
          findingsByThreat: { HIGH: 2 },
          byDimension: { wiki: dim({ findingCount: 2, findingsByThreat: { HIGH: 2 } }) },
        }),
      ],
    ];

    const texts = FIXTURES.map(([dimension, payload]) => {
      const { unmount } = render(<IngestJobView job={job({ lint: payload })} />);
      // The "nothing measured" state has no boxes at all, so its sentence is the only one there.
      const text =
        dimension === null
          ? screen.getByTestId("lint-dimension-nothing-measured").textContent ?? ""
          : (screen.getByTestId(`lint-dimension-sentence-${dimension}`).textContent ?? "");
      unmount();
      return text;
    });

    expect(texts.every((text) => text.trim() !== "")).toBe(true);
    expect(new Set(texts).size).toBe(5);
    expect(texts[0]).toBe(NOTHING_MEASURED);
    expect(texts[1]).toBe(NOT_RUN_DISABLED);
    expect(texts[2]).toBe(REPORTED_NOTHING);
    expect(texts[3]).toBe(reported(3));
    expect(texts[4]).toBe(NO_ENTRY);
  });

  it("draws NO block when the build does not carry `byDimension` at all", () => {
    // Not an error and not an absence to report: a build whose producer sends no per-dimension
    // lint has nothing to say here, and saying anything would be a claim about coverage.
    render(
      <IngestJobView job={job({ lint: lint({ findingCount: 3, findingsByThreat: { HIGH: 3 } }) })} />,
    );

    expect(block()).toBeNull();
    expect(boxes()).toHaveLength(0);
    expect(screen.queryByTestId("lint-dimension-mismatch")).toBeNull();
    expect(screen.queryByTestId("lint-dimension-nothing-measured")).toBeNull();
    expect(screen.queryByTestId("lint-unstamped")).toBeNull();
  });

  it("says nothing was MEASURED for an empty `byDimension`, which is not `did not run`", () => {
    render(<IngestJobView job={job({ lint: lint({ findingCount: 0, byDimension: {} }) })} />);

    expect(screen.getByTestId("lint-dimension-nothing-measured").textContent).toBe(NOTHING_MEASURED);
    expect(boxes()).toHaveLength(0);
    // And the reading is not the "did not run" one: a run nothing measured is not a dimension
    // that was skipped, and it is not two boxes either.
    expect(block()?.textContent ?? "").not.toMatch(/Did not run/);
    // With a zero total there is no consequence to spell out, so the sentence keeps its plain
    // form and nothing is raised: the second clause only exists when numbers cannot be attributed.
    expect(screen.queryAllByRole("alert")).toHaveLength(0);
  });

  it("states ONE fact, in one sentence, when `{}` cannot explain a non-zero job total", () => {
    // Two lines used to say this: the "nothing measured" statement AND a mismatch declaration that
    // repeated the same numbers in another voice. One statement replaces both.
    render(
      <IngestJobView
        job={job({
          lint: lint({ findingCount: 5, findingsByThreat: { HIGH: 5 }, byDimension: {} }),
        })}
      />,
    );

    const alerts = screen.queryAllByRole("alert");
    expect(alerts).toHaveLength(1);
    expect(alerts[0]?.textContent).toBe(nothingMeasuredWithTotal(5));

    // The old two-text form is gone: no separate mismatch line, and no truncated first half.
    expect(screen.queryByTestId("lint-dimension-mismatch")).toBeNull();
    const text = block()?.textContent ?? "";
    expect(text).not.toContain(NOTHING_MEASURED);
    expect(text).not.toMatch(/do not close against the job total/i);
    // The statement appears ONCE (its own full stop also matches the semicolon of the longer
    // form, so a second voice would count 2) and never as the plain zero-total sentence.
    expect(text.match(new RegExp(ingestText("lintDimensionNothingMeasured"), "g"))).toHaveLength(1);
    // Still no boxes: half a breakdown is not a breakdown.
    expect(boxes()).toHaveLength(0);
  });

  it("names the reason a dimension did not run, and the three reasons are three sentences", () => {
    const sentences = (["disabled", "declined", "not-attempted"] as const).map((skippedReason) => {
      const { unmount } = render(
        <IngestJobView
          job={job({
            lint: lint({
              findingCount: 0,
              byDimension: { wiki: dim({ skippedReason }), kg: dim() },
            }),
          })}
        />,
      );
      const text = sentence("wiki");
      unmount();
      return text;
    });

    expect(sentences).toEqual([NOT_RUN_DISABLED, NOT_RUN_DECLINED, NOT_RUN_NOT_ATTEMPTED]);
    expect(new Set(sentences).size).toBe(3);
  });

  it("names `not-in-route` with its own sentence: a topology fact, not a decision", () => {
    // The producer emits FOUR values at `byDimension[].skippedReason`, and the fourth says this
    // dimension is outside this job's route. That is neither `disabled` nor `declined` (somebody
    // decided) and not `not-attempted` (the pipeline admits it never got there): it was never on the
    // path, so the sentence states the topology and borrows none of the other three.
    render(
      <IngestJobView
        job={job({
          lint: lint({
            findingCount: 0,
            byDimension: { wiki: dim({ skippedReason: "not-in-route" }), kg: dim() },
          }),
        })}
      />,
    );

    expect(sentence("wiki")).toBe(NOT_RUN_NOT_IN_ROUTE);
    expect(sentence("wiki")).not.toBe(NOT_RUN_DISABLED);
    expect(sentence("wiki")).not.toBe(NOT_RUN_DECLINED);
    expect(sentence("wiki")).not.toBe(NOT_RUN_NOT_ATTEMPTED);
    expect(box("wiki").getAttribute("data-lint-box")).toBe("not-run");
    // KNOWN, so the ignorance marker is ABSENT: it is the one channel that says the build knows.
    expect(box("wiki").hasAttribute("data-lint-reason-unknown")).toBe(false);
  });

  it("reads a zero count with no reason as its own state, not as a skip, and claims no measurement for it", () => {
    // The STATE is unchanged and it is not a skip: the box still reports `found-nothing` and still
    // draws its three zero tiers. What the sentence may not do is call that zero a MEASUREMENT: with
    // `measurement` absent nothing says the count is complete, so it reports the zero instead.
    render(
      <IngestJobView job={job({ lint: lint({ findingCount: 0, byDimension: { wiki: dim(), kg: dim() } }) })} />,
    );

    expect(sentence("wiki")).toBe(REPORTED_NOTHING);
    expect(sentence("wiki")).not.toBe(FOUND_NOTHING);
    expect(sentence("wiki")).not.toBe(NOT_RUN_DISABLED);
    expect(box("wiki").getAttribute("data-lint-box")).toBe("found-nothing");
  });

  it("reports a dimension's total and the buckets it actually published", () => {
    render(
      <IngestJobView
        job={job({
          lint: lint({
            findingCount: 3,
            findingsByThreat: { HIGH: 2, LOW: 1 },
            verdict: "review",
            byDimension: {
              wiki: dim({ findingCount: 3, findingsByThreat: { HIGH: 2, LOW: 1 } }),
              kg: dim(),
            },
          }),
        })}
      />,
    );

    // The reconciliation closes, so the boxes are drawn at all.
    expect(boxes()).toHaveLength(2);
    expect(sentence("wiki")).toBe(reported(3));
    expect(screen.getByTestId("lint-dimension-threat-wiki-HIGH").textContent).toContain("2");
    expect(screen.getByTestId("lint-dimension-threat-wiki-LOW").textContent).toContain("1");
    // A tier this box did not report renders nothing, never a `0`: only HIGH and LOW were
    // published, so HIGH and LOW are the only rows.
    expect(screen.queryByTestId("lint-dimension-threat-wiki-MEDIUM")).toBeNull();
    expect(box("wiki").textContent ?? "").not.toMatch(/MEDIUM/);
    // The dimension that RAN AND FOUND NOTHING states all three tiers at zero (see the zero-box
    // test below): a measured zero is not the same claim as a tier nobody reported.
    expect(screen.getByTestId("lint-dimension-threat-kg-HIGH").textContent).toContain("0");
  });

  it("draws the tiers HIGH, MEDIUM, LOW in that order, one distinct hook each", () => {
    render(
      <IngestJobView
        job={job({
          lint: lint({
            findingCount: 6,
            findingsByThreat: { HIGH: 3, MEDIUM: 2, LOW: 1 },
            verdict: "review",
            byDimension: {
              wiki: dim({ findingCount: 6, findingsByThreat: { HIGH: 3, MEDIUM: 2, LOW: 1 } }),
              kg: dim(),
            },
          }),
        })}
      />,
    );

    // The reconciliation closes, so the boxes are drawn at all.
    expect(boxes()).toHaveLength(2);

    /*
      ORDER IS ENFORCED IN CODE, NOT BY THE STYLESHEET.

      The box walks `THREAT_ORDER` — the producer's descending severity order — and filters it, so
      the rendered order is a property of the list in `IngestJobView.tsx` and not of layout: a later
      `order:`, `flex-direction` or `column-reverse` cannot reorder the severities, and a stylesheet
      that hid one would leave the DOM order (what a screen reader and a copy-paste carry) intact.
      Asserting the DOM is therefore asserting the guarantee, not the rendering.

      `[data-threat]` matches the severity hook only: a zero row carries `data-threat-zero` and
      `data-threat-count` and NEITHER of those is this attribute.
    */
    const tiers = [...box("wiki").querySelectorAll("[data-threat]")];
    expect(tiers.map((node) => node.getAttribute("data-threat"))).toEqual([
      "HIGH",
      "MEDIUM",
      "LOW",
    ]);
    expect(tiers.map((node) => node.textContent)).toEqual([
      ingestText("threatRow")("HIGH", 3),
      ingestText("threatRow")("MEDIUM", 2),
      ingestText("threatRow")("LOW", 1),
    ]);
    // Distinct hooks, one per tier: the stylesheet keys one colour per value, so a tier that
    // borrowed another's attribute would borrow its colour too, and colour would stop being a
    // second channel beside the word.
    expect(new Set(tiers.map((node) => node.getAttribute("data-threat"))).size).toBe(3);

    /*
      AND A WIKI `HIGH` IS DRAWN. Not being able to block a run is not being able to be HIGH: this
      box has no filter, no suppression and no special case for the wiki, so a payload that stamps
      a HIGH finding with `wiki` shows it.
    */
    expect(box("wiki").textContent).toContain(ingestText("threatRow")("HIGH", 3));
    expect(box("wiki").querySelector('[data-threat="HIGH"]')).not.toBeNull();
  });

  it("keeps the tier tone out of the JOB-LEVEL strip, which is a total and not a severity", () => {
    /*
      THE TWO SURFACES WEAR DIFFERENT LOOKS ON PURPOSE, and this is the seam between them.

      A per-dimension BOX speaks about one tier per row, so its row carries the tone hook
      (`data-threat`, the attribute the stylesheet keys a colour on). The job-level STRIP speaks
      about the job's own aggregate: one number per tier of the whole run. It keeps the plain
      `lint-strip__threat` look it has always had, and the per-dimension work has no business
      repainting it.

      Pinned as an ABSENCE on one surface and a PRESENCE on the other, in the SAME render: an edit
      that handed the hook to every threat row would satisfy the presence assertion while silently
      colouring the job total, so the absence is the half that bites. And it is absent rather than
      overridden, so no later rule can key a colour onto it.
    */
    render(
      <IngestJobView
        job={job({
          lint: lint({
            findingCount: 2,
            findingsByThreat: { HIGH: 2 },
            byDimension: {
              wiki: dim({ findingCount: 2, findingsByThreat: { HIGH: 2 } }),
              kg: dim(),
            },
          }),
        })}
      />,
    );

    // A REPORTED lint with findings: the only state that draws a job-level threat row at all.
    expect(strip().getAttribute("data-lint-state")).toBe("reported");

    // The job-level row: its previous look intact, and NO tone hook — not overridden, absent.
    const jobRow = screen.getByTestId("lint-threat-HIGH");
    expect(jobRow.className).toBe("lint-strip__threat");
    expect(jobRow.getAttribute("data-threat")).toBeNull();

    // On the same payload, the per-dimension row DOES carry it: the tone is a per-dimension fact.
    expect(screen.getByTestId("lint-dimension-threat-wiki-HIGH").getAttribute("data-threat")).toBe(
      "HIGH",
    );
  });

  it("invents no per-dimension verdict: the verdict is the job's, a box shows a contribution", () => {
    render(
      <IngestJobView
        job={job({
          lint: lint({
            findingCount: 2,
            findingsByThreat: { HIGH: 2 },
            verdict: "review",
            byDimension: {
              wiki: dim({ findingCount: 1, findingsByThreat: { HIGH: 1 } }),
              kg: dim({ findingCount: 1, findingsByThreat: { HIGH: 1 } }),
            },
          }),
        })}
      />,
    );

    expect(boxes()).toHaveLength(2);
    for (const node of boxes()) {
      expect((node.textContent ?? "").trim()).not.toBe("");
      expect(node.textContent ?? "").not.toMatch(/proceed|review|dismiss/i);
    }
  });

  it("refuses to draw a single box when the counts do not close, and names BOTH numbers", () => {
    // The client enforces the invariant instead of trusting the producer: a job that reports 8
    // findings while its dimensions account for 3 is a payload this panel cannot draw honestly.
    render(
      <IngestJobView
        job={job({
          lint: lint({
            findingCount: 8,
            findingsByThreat: { HIGH: 8 },
            // `unstampedCount: 0` is DECLARED so this sum is computable at all: an absent addend is
            // its own `incomplete` (an unattributed five would explain the gap), and the subject
            // here is the mismatch sentence, not the absence.
            unstampedCount: 0,
            byDimension: { wiki: dim({ findingCount: 3, findingsByThreat: { HIGH: 3 } }), kg: dim() },
          }),
        })}
      />,
    );

    expect(boxes()).toHaveLength(0);
    const warned = screen.getByTestId("lint-dimension-mismatch");
    expect(warned.getAttribute("role")).toBe("alert");
    const text = warned.textContent ?? "";
    expect(text).toContain(ingestText("lintMismatchTotal")(3, 8));
    // "inconsistent" alone would be a warning nobody can act on: both numbers are named.
    expect(text).toContain("3");
    expect(text).toContain("8");
  });

  it("relaxes the bucket leg to `≤` only when the payload reports findings with no provenance", () => {
    // With `unstampedCount` the job's HIGH bucket may be larger than the dimensions' share: the
    // difference is the part nobody attributed.
    const relaxed = render(
      <IngestJobView
        job={job({
          lint: lint({
            findingCount: 5,
            findingsByThreat: { HIGH: 5 },
            unstampedCount: 3,
            byDimension: { wiki: dim({ findingCount: 2, findingsByThreat: { HIGH: 2 } }), kg: dim() },
          }),
        })}
      />,
    );
    expect(boxes()).toHaveLength(2);
    expect(screen.queryByTestId("lint-dimension-mismatch")).toBeNull();
    relaxed.unmount();

    // With a DECLARED zero the same relationship is a MISMATCH: nothing in the payload explains
    // the gap, so a bucket smaller than the job's is a contradiction and is declared. (An ABSENT
    // `unstampedCount` would answer `incomplete` instead - the gap could be the unattributed ones.)
    render(
      <IngestJobView
        job={job({
          lint: lint({
            findingCount: 5,
            findingsByThreat: { HIGH: 5 },
            unstampedCount: 0,
            // The dimension's OWN sum has to close, or the total leg answers first and this case
            // would be testing that one instead of the bucket leg it is about.
            byDimension: {
              wiki: dimTiers(dim({ findingCount: 5, findingsByThreat: { HIGH: 2 } }), 3),
              kg: dim(),
            },
          }),
        })}
      />,
    );
    expect(boxes()).toHaveLength(0);
    const text = screen.getByTestId("lint-dimension-mismatch").textContent ?? "";
    expect(text).toContain("HIGH");
    expect(text).toContain("2");
    expect(text).toContain("5");
  });

  it("names the findings with no provenance only when there are some", () => {
    const some = render(
      <IngestJobView
        job={job({
          lint: lint({
            findingCount: 5,
            findingsByThreat: { HIGH: 5 },
            unstampedCount: 3,
            byDimension: { wiki: dim({ findingCount: 2, findingsByThreat: { HIGH: 2 } }), kg: dim() },
          }),
        })}
      />,
    );
    expect(screen.getByTestId("lint-unstamped").textContent ?? "").toContain("3");
    expect(block()?.getAttribute("data-unstamped-count")).toBe("3");
    some.unmount();

    // A MEASURED zero: there are none, and the block states that by not appearing.
    const zero = render(
      <IngestJobView
        job={job({
          lint: lint({
            findingCount: 2,
            findingsByThreat: { HIGH: 2 },
            unstampedCount: 0,
            byDimension: { wiki: dim({ findingCount: 2, findingsByThreat: { HIGH: 2 } }), kg: dim() },
          }),
        })}
      />,
    );
    expect(screen.queryByTestId("lint-unstamped")).toBeNull();
    expect(block()?.getAttribute("data-unstamped-count")).toBe("0");
    zero.unmount();

    // ABSENT is a different claim - this build does not report the field - so it is marked
    // differently instead of being drawn as a zero it never measured. The payload is a literal for
    // that reason: the shared `lint()` helper now DECLARES `unstampedCount: 0`, and the absence is
    // this case's subject, so it is spelled by omission instead of by a default.
    render(
      <IngestJobView
        job={job({
          lint: {
            verdict: "proceed",
            findingsByThreat: { HIGH: 2 },
            findingCount: 2,
            untieredCount: 0,
            blocked: false,
            byDimension: { wiki: dim({ findingCount: 2, findingsByThreat: { HIGH: 2 } }), kg: dim() },
          },
        })}
      />,
    );
    expect(screen.queryByTestId("lint-unstamped")).toBeNull();
    expect(block()?.getAttribute("data-unstamped-count")).toBe("unreported");
  });

  it("says the wiki does not take part in the gate ONCE, for the section and never in a box", () => {
    // `blocked: false` on the wiki is NOT a pass: only the KG can reject a run today, so a HIGH
    // finding from the wiki changes nothing. The sentence is a property of the GATE and not of one
    // dimension's box, so it is drawn once for the section: inside the box it made an empty box
    // read as a broken one, with an admonition about what its dimension does NOT do as the only
    // other thing it said.
    render(
      <IngestJobView job={job({ lint: lint({ findingCount: 0, byDimension: { wiki: dim(), kg: dim() } }) })} />,
    );

    // Section level: exactly one gate line, and it is the module's sentence.
    const gateLines = block()?.querySelectorAll('[data-testid="lint-dimension-gate-wiki"]') ?? [];
    expect(gateLines).toHaveLength(1);
    expect(gateLines[0]?.textContent).toBe(WIKI_GATE);
    // And NO box carries it — neither the wiki's, which is the one it used to sit in, nor the KG's.
    expect(box("wiki").textContent ?? "").not.toContain(WIKI_GATE);
    expect(box("kg").textContent ?? "").not.toContain(WIKI_GATE);
    // A box is not a place for an admonition: the wiki's box says what it measured, and that is
    // its sentence plus the three zero tiers.
    expect(box("wiki").textContent ?? "").toContain(sentence("wiki"));
    // The gate sentence belongs to `blocked: false` and to nothing else.
    expect(screen.queryByTestId("lint-dimension-wiki-blocked-unexpected")).toBeNull();
  });

  it("draws a zero box with the three tiers stated as zeros, in the finding box's format", () => {
    // "Se ejecutó y no encontró nada." with no numbers reads flat and leaves "there is nothing"
    // indistinguishable from "nobody told me anything". A measured zero IS a measurement, so all
    // three tiers are drawn — same row, same format as a box with findings — and only the tiers
    // it did not measure are absent there.
    render(
      <IngestJobView job={job({ lint: lint({ findingCount: 0, byDimension: { wiki: dim(), kg: dim() } }) })} />,
    );

    const zero = box("wiki");
    const tiers = [...zero.querySelectorAll(".lint-strip__threat")];
    expect(tiers.map((node) => node.textContent)).toEqual(
      (["HIGH", "MEDIUM", "LOW"] as const).map((threat) => ingestText("threatRow")(threat, 0)),
    );
    /*
      Marked as the measured zeros they are, so no stylesheet can give one a severity tone: a zero
      is a value, not an absent tier.

      The tone hook is ABSENT rather than overridden. `data-threat` is the attribute the stylesheet
      keys a colour on, so a zero that carried it would wear HIGH's red no matter what a later rule
      said — and colour would be claiming severity where the payload measured none. A zero carries
      `data-threat-zero` and `data-threat-count` instead, and no `data-threat`.
    */
    for (const tier of tiers) {
      expect(tier.getAttribute("data-threat-zero")).toBe("true");
      expect(tier.getAttribute("data-threat-count")).toBe("0");
      expect(tier.getAttribute("data-threat")).toBeNull();
    }
    // The sentence still states the fact in words - as what the payload REPORTS, because this box
    // carries no `measurement` - and the row states it in numbers.
    expect(sentence("wiki")).toBe(REPORTED_NOTHING);
  });

  it("declares a blocked wiki as an UNEXPECTED payload instead of drawing the gate line", () => {
    // The two lines would contradict each other and both would be wrong: the gate line is only
    // true while the wiki cannot block a run, and a silent pass over a block the payload reports
    // would be worse than either.
    render(
      <IngestJobView
        job={job({ lint: lint({ findingCount: 0, byDimension: { wiki: dim({ blocked: true }), kg: dim() } }) })}
      />,
    );

    const wiki = box("wiki");
    expect(wiki.querySelector('[data-testid="lint-dimension-gate-wiki"]')).toBeNull();
    expect(wiki.textContent ?? "").not.toContain(WIKI_GATE);

    const unexpected = screen.getByTestId("lint-dimension-wiki-blocked-unexpected");
    expect(unexpected.textContent).toBe(WIKI_BLOCKED_UNEXPECTED);
    expect(unexpected.textContent).not.toBe(WIKI_GATE);
    // The two sentences never appear together, in either direction.
    expect(wiki.textContent ?? "").not.toContain(WIKI_GATE);
    expect(box("kg").textContent ?? "").not.toContain(WIKI_BLOCKED_UNEXPECTED);
  });

  it("keeps `blocked` out of the state decision, exactly as on the strip", () => {
    // The trap: a blocked dimension with no findings reads like the loudest evidence it ran. It
    // stays "ran and found nothing", because the block is a contribution and not a measurement.
    render(
      <IngestJobView
        job={job({
          lint: lint({ findingCount: 0, byDimension: { wiki: dim({ blocked: true }), kg: dim() } }),
        })}
      />,
    );

    expect(sentence("wiki")).toBe(REPORTED_NOTHING);
    expect(box("wiki").getAttribute("data-lint-box")).toBe("found-nothing");
    // The contribution is reported beside the state, never instead of it.
    expect(screen.getByTestId("lint-dimension-blocked-wiki").textContent).toBe(
      ingestText("lintDimensionBlocked"),
    );
    expect(screen.queryByTestId("lint-dimension-blocked-kg")).toBeNull();
  });

  it("declares a per-dimension payload it cannot read instead of drawing nothing", () => {
    render(
      <IngestJobView
        job={job({
          lint: lint({ findingCount: 0, byDimension: rawByDimension({ wiki: { findingCount: "0" } }) }),
        })}
      />,
    );

    expect(screen.getByTestId("lint-dimension-unreadable")).toBeDefined();
    expect(boxes()).toHaveLength(0);
  });

  it("is its OWN block: still exactly one lint strip, and the boxes are not a second one", () => {
    render(
      <IngestJobView
        job={job({
          lint: lint({
            findingCount: 2,
            findingsByThreat: { HIGH: 2 },
            byDimension: {
              wiki: dim({ findingCount: 1, findingsByThreat: { HIGH: 1 } }),
              kg: dim({ findingCount: 1, findingsByThreat: { HIGH: 1 } }),
            },
          }),
        })}
      />,
    );

    const strips = screen.getAllByTestId("lint-strip");
    expect(strips).toHaveLength(1);
    expect(boxes()).toHaveLength(2);
    for (const node of boxes()) {
      // The job-level strip owns one box and no dimension; the per-dimension boxes live in their
      // own titled block, so neither can be read as the other's coverage.
      expect((strips[0] as HTMLElement).contains(node as Node)).toBe(false);
      expect(node.closest('[data-testid="lint-dimensions"]')).not.toBeNull();
    }
  });

  it("mounts the findings list inside the box that owns it, with its shared count and its page", () => {
    /*
      THE SEAM IS FILLED. The producer ships `lint.findingsByDimension[name]`, so a box that found
      findings now draws them under the counts they belong to. This pins the MOUNT and nothing
      else: the section lives inside the dimension's own box, the page reaches it without being
      retyped at the call site, and the box keeps drawing everything it already owned.

      The reading rules - grouping, truncation, the length invariant, an unreadable entry, the
      composed location - are `dimension-findings.test.tsx`'s, asserted there against the component.
    */
    render(
      <IngestJobView
        job={job({
          lint: lint({
            findingCount: 3,
            findingsByThreat: { HIGH: 3 },
            byDimension: {
              wiki: dim({ findingCount: 3, findingsByThreat: { HIGH: 3 } }),
              kg: dim(),
            },
            findingsByDimension: {
              wiki: {
                findings: [
                  {
                    rule: "broken-citation",
                    severity: "warning",
                    threat: "HIGH",
                    message: "Page cites a page that does not exist",
                    file: "web/docs/a.md",
                    line: 12,
                  },
                ],
                truncated: true,
                omittedCount: 2,
              },
            },
          }),
        })}
      />,
    );

    expect(boxes()).toHaveLength(2);
    // Inside the WIKI's box, not the section and not the KG's box.
    const mounted = box("wiki").querySelector(
      `[data-testid="${DIMENSION_FINDINGS_TESTID}-wiki"]`,
    );
    expect(mounted).not.toBeNull();
    // THE LIST IS REQUESTED, NOT POURED: on mount the box carries the control that opens it and
    // not one row, and the page reaches it without being retyped at the call site.
    expect(
      mounted?.querySelectorAll(`[data-testid="${DIMENSION_FINDINGS_TESTID}-row"]`),
    ).toHaveLength(0);
    const toggle = box("wiki").querySelector(
      `[data-testid="${DIMENSION_FINDINGS_TESTID}-wiki-toggle"]`,
    );
    expect(toggle?.textContent).toBe(ingestText("dimensionFindingsToggle")(3));
    fireEvent.click(toggle as HTMLElement);
    expect(
      mounted?.querySelectorAll(`[data-testid="${DIMENSION_FINDINGS_TESTID}-row"]`),
    ).toHaveLength(1);
    expect(box("kg").querySelector(`[data-testid="${DIMENSION_FINDINGS_TESTID}-kg"]`)).toBeNull();
    // The seam displaced nothing: the tiers a box with findings owns are still drawn.
    expect(screen.getByTestId("lint-dimension-threat-wiki-HIGH").textContent).toContain("3");
  });

  it("issues no request while drawing the per-dimension boxes", () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    try {
      render(
        <IngestJobView
          job={job({
            lint: lint({
              findingCount: 5,
              findingsByThreat: { HIGH: 5 },
              unstampedCount: 3,
              byDimension: { wiki: dim({ findingCount: 2, findingsByThreat: { HIGH: 2 } }), kg: dim() },
            }),
          })}
        />,
      );
      expect(boxes()).toHaveLength(2);
      expect(fetchSpy).not.toHaveBeenCalled();
    } finally {
      fetchSpy.mockRestore();
    }
  });
});

// ---------------------------------------------------------------------------
// The THIRD answer: the arithmetic could not be checked at all
// ---------------------------------------------------------------------------

/**
 * A JOB WHOSE TIER ARITHMETIC CANNOT BE CHECKED IS NOT A CLEAN JOB.
 *
 * `lintReconciliation` answers three things now, and the third one - `incomplete` - is the one this
 * surface used to swallow: with `untieredCount` absent from the payload the client cannot close
 * `HIGH + MEDIUM + LOW + untieredCount`, so it knows NOTHING, and rendering that silence as the tidy
 * per-dimension picture made an unchecked job pass for a measured one. `ok` means "no mismatch was
 * found" and it is never a statement that the numbers are right, so the two must not look the same
 * on screen.
 *
 * The sentence replaces the picture: no box, no `encontró N`, and one compact list naming the scopes
 * whose datum is unknown - because the payload decides WHICH scopes those are, and a copy that
 * guessed one of them would be a claim the payload did not make. A proven `mismatch` still wins: it is
 * evidence, and evidence outranks a silence.
 */
describe("IngestJobView: an unchecked tier arithmetic is never drawn as a clean job", () => {
  /**
   * One dimension's cut of the lint, WITHOUT `untieredCount` - that omission IS the fixture here.
   *
   * The datum is what the whole state is about: a payload that publishes it is the case the other
   * describes already cover, so a default here would erase the subject of these.
   */
  function dim(overrides: Partial<DimensionLintState> = {}): DimensionLintState {
    return { findingCount: 0, findingsByThreat: {}, blocked: false, ...overrides };
  }

  /** The sentence this state is, read from the module so the words live in ONE place. */
  const INCOMPLETE = ingestText("lintIncompleteTiers");

  function block(): HTMLElement {
    return screen.getByTestId("lint-dimensions");
  }

  function boxes(): Element[] {
    return [...block().querySelectorAll("[data-lint-box]")];
  }

  /**
   * A payload whose TOTAL closes and whose tiers cannot be closed.
   *
   * The dimensions account for the job's four findings, so the authoritative leg passes; what the
   * wire never publishes is `untieredCount`, at the job AND on the wiki, so both scopes are the ones
   * `missing` has to name.
   */
  function uncheckedTiers(): JobLintState {
    // Built as a literal, NOT through `lint()`: that helper declares `untieredCount: 0`, and the
    // absence of the field is the subject here.
    return {
      verdict: "proceed",
      findingsByThreat: { HIGH: 4 },
      findingCount: 4,
      blocked: false,
      // `unstampedCount` is DECLARED here: it is not the subject of these cases, and an absent one
      // is its own `incomplete` - the datum under test is `untieredCount`.
      unstampedCount: 0,
      byDimension: { wiki: dim({ findingCount: 4, findingsByThreat: { HIGH: 4 } }) },
    };
  }

  it("states the incomplete reading instead of the per-dimension picture", () => {
    render(<IngestJobView job={job({ lint: uncheckedTiers() })} />);

    const sentence = screen.getByTestId("lint-dimension-incomplete");
    // The owner's sentence, verbatim: Spanish prose around the wire's own word `tier`.
    expect(INCOMPLETE).toBe("información de tier incompleta para este trabajo");
    expect(sentence.textContent).toBe(INCOMPLETE);
    // A reader has to ACT on this, so it is not painted as a footnote.
    expect(sentence.getAttribute("role")).toBe("alert");

    // THE DEFECT: the tidy picture was drawn for a job nothing could check.
    expect(boxes()).toHaveLength(0);
    expect(block().textContent ?? "").not.toContain("encontró");
    expect(screen.queryByTestId("lint-dimension-sentence-wiki")).toBeNull();
    expect(screen.queryByTestId("lint-dimension-box-wiki")).toBeNull();
    // And it is not a mismatch either: nothing in the payload contradicts itself.
    expect(screen.queryByTestId("lint-dimension-mismatch")).toBeNull();
  });

  it("names every scope whose datum is unknown, and never picks one of them", () => {
    render(<IngestJobView job={job({ lint: uncheckedTiers() })} />);

    const scopes = screen.getByTestId("lint-dimension-incomplete-scopes");
    const rows = [...scopes.querySelectorAll("li")].map((row) => row.textContent ?? "");
    // Both scopes the payload left open, each with its own row: the job aggregate AND the wiki.
    expect(rows).toEqual([
      ingestText("lintIncompleteScopeRow")("job", "untieredCount"),
      ingestText("lintIncompleteScopeRow")("wiki", "untieredCount"),
    ]);
    // The datum is what is unknown, never the scope, and the word is on screen.
    expect(scopes.textContent ?? "").toContain("desconocido");
    expect(scopes.getAttribute("aria-label")).toBe(ingestText("lintIncompleteScopesLabel"));
    // ONE sentence plus this list: no box for the scopes it names, and no second sentence.
    expect(boxes()).toHaveLength(0);
    const paragraphs = [...block().querySelectorAll("p")]
      .map((node) => (node.textContent ?? "").trim())
      .filter((text) => text !== "");
    expect(paragraphs).toContain(INCOMPLETE);
    expect(paragraphs).toHaveLength(1);
  });

  it("says nothing about incompleteness when the arithmetic closes", () => {
    const measured = render(
      <IngestJobView
        job={job({
          lint: lint({
            findingCount: 0,
            untieredCount: 0,
            byDimension: { wiki: dimTiers(dim(), 0), kg: dimTiers(dim(), 0) },
          }),
        })}
      />,
    );

    // `ok` is still `ok`: the boxes this surface always drew are untouched, and no new block appears.
    expect(boxes()).toHaveLength(2);
    expect(screen.queryByTestId("lint-dimension-incomplete")).toBeNull();
    expect(screen.queryByTestId("lint-dimension-incomplete-scopes")).toBeNull();
    measured.unmount();
  });

  it("still prefers a proven mismatch over a sum it could not check", () => {
    // The total leg closes (4 = 4), `untieredCount` is absent at BOTH scopes, and the wiki's HIGH
    // bucket says 3 while the job says 4. A contradiction is evidence; a silence is not.
    render(
      <IngestJobView
        job={job({
          lint: {
            verdict: "proceed",
            findingsByThreat: { HIGH: 4 },
            findingCount: 4,
            blocked: false,
            // The unattributed addend is DECLARED so the bucket leg is computable: what this case
            // proves is that a proven contradiction outranks a silence, and the silence is
            // `untieredCount` here, not the attribution.
            unstampedCount: 0,
            byDimension: { wiki: dim({ findingCount: 4, findingsByThreat: { HIGH: 3 } }) },
          },
        })}
      />,
    );

    expect(screen.getByTestId("lint-dimension-mismatch")).toBeDefined();
    expect(screen.queryByTestId("lint-dimension-incomplete")).toBeNull();
    expect(screen.queryByTestId("lint-dimension-incomplete-scopes")).toBeNull();
    expect(boxes()).toHaveLength(0);
  });
});

// ---------------------------------------------------------------------------
// The run record, and the floor it can carry
// ---------------------------------------------------------------------------

/**
 * THE FOURTH MEMBER OF THE SAME FAMILY.
 *
 * This surface already refuses to draw absent as empty, empty as zero, or zero as "did not run".
 * A FLOOR is the fourth: `HIGH 2` from a lint that was cut is not two, it is "at least two", and a
 * box that draws it bare lies with a published number. So the floor gets a visible mark ON the
 * numbers and a sentence of its own, `complete` gets its own sentence, and an old job that says
 * nothing is UNKNOWN - never upgraded to `complete`, and never given the floor's mark.
 *
 * The run record lives in the same describe because it is the same trap from the other side: a run
 * skipped for budget or failed did not measure, so it may not be drawn as a run that measured zero -
 * and because it is the one part of this surface that is a fact about the JOB: its block is drawn ONCE
 * at job level, never per dimension, so it cannot vanish when the per-dimension breakdown is missing.
 */
describe("IngestJobView: the job's declared runs, and the measurement under each box", () => {
  /**
   * One dimension's cut of the lint, with the `untieredCount` the producer ships per dimension.
   *
   * The datum is DECLARED AT ZERO and that is not decoration: absent is UNKNOWN (never `0`), which
   * answers `incomplete` and withholds the whole per-dimension picture. So every case here that is
   * about boxes, buckets, measurements or the gate line states the datum the arithmetic needs and
   * tests what it claims to; the cases about the unknown state omit it on purpose.
   */
  function dim(overrides: Partial<DimensionLintState> = {}): DimensionLintState {
    return dimTiers({ findingCount: 0, findingsByThreat: {}, blocked: false, ...overrides }, 0);
  }

  /** One invocation of the lint, exactly as `readLintRuns` hands it over. */
  function run(overrides: Partial<LintRun> = {}): LintRun {
    return {
      dimension: "kg",
      scope: "page-local",
      outcome: "completed",
      rulesRun: 7,
      startedAt: "2026-01-01T00:00:01.000Z",
      endedAt: "2026-01-01T00:00:02.500Z",
      durationMs: 1500,
      findings: 2,
      ...overrides,
    };
  }

  function box(name: "wiki" | "kg"): HTMLElement {
    return screen.getByTestId(`lint-dimension-box-${name}`);
  }

  /** A payload whose two dimensions reconcile and carry no measurement and no runs at all. */
  function bareBoxes(): JobLintState {
    return lint({ findingCount: 0, byDimension: { wiki: dim(), kg: dim() } });
  }

  /**
   * ONE payload whose KG found `found` findings, measured as the caller says.
   *
   * `absent` is one of the FOUR states: the field is simply not there, which is an old job saying
   * nothing - NOT `complete` and NOT a floor. The other three are the wire's own `status` values, in
   * the object the producer actually sends: `complete`, `not-measured` (a floor, with its reason)
   * and `not-run`. Every payload here reconciles, so the boxes are drawn.
   */
  type Measured = "complete" | "not-measured" | "not-run" | "absent";

  /**
   * A dimension entry the wire TYPE forbids, handed to the panel anyway.
   *
   * The producer always publishes a `reason` with `not-measured`, so a floor without one is not a
   * shape `DimensionMeasurementRecord` describes - and the reader tolerates it on purpose, because
   * dropping a stated cut to "unknown" would turn a minimum into a value. The tolerance is pinned
   * by feeding the payload in as raw data, which is what the renderer reads.
   */
  function forbiddenDimension(overrides: Record<string, unknown>): DimensionLintState {
    return {
      findingCount: 0,
      findingsByThreat: {},
      blocked: false,
      ...overrides,
    } as unknown as DimensionLintState;
  }

  function kgFound(found: number, measurement: Measured): JobLintState {
    const buckets = found === 0 ? {} : { HIGH: found };
    return lint({
      findingCount: found,
      findingsByThreat: buckets,
      byDimension: {
        wiki: dim(),
        kg: dim({
          findingCount: found,
          findingsByThreat: buckets,
          ...(measurement === "absent"
            ? {}
            : measurement === "complete"
              ? { measurement: { status: "complete" } }
              : measurement === "not-run"
                ? { measurement: { status: "not-run" } }
                : { measurement: { status: "not-measured", reason: "lint-timeout" } }),
        }),
      },
    });
  }


  it("invents NOTHING when the payload carries no run record", () => {
    /*
      THE WHOLE POINT OF THE SEAM. A block that filled the gap with `corpus`, `0 ms` or `0 reglas`
      would manufacture a run the producer never reported, and nothing on screen would let a reader
      tell it from a reported one. So: no container, no placeholder, no `data-testid`, no scope word,
      no duration, no rule count - and, with 0 runs, not even the block's own wrapper.

      The KG's box is the one asserted for text: the wiki's box legitimately says `corpus` and
      `reglas` in `wikiIngestScope`, which is a sentence about the 26 corpus rules and not a run.
    */
    const { container } = render(<IngestJobView job={job({ lint: bareBoxes() })} />);

    // No block at all, and no record anywhere inside it.
    expect(screen.queryByTestId("lint-runs")).toBeNull();
    expect(screen.queryAllByTestId("lint-runs-record")).toHaveLength(0);
    expect(container.querySelectorAll(".lint-runs__run")).toHaveLength(0);

    for (const name of ["wiki", "kg"] as const) {
      const text = box(name).textContent ?? "";
      expect(text).not.toMatch(/\d\s*(?:ms|s|min)\b/i);
      expect(box(name).querySelectorAll("time")).toHaveLength(0);
    }

    const kg = box("kg").textContent ?? "";
    expect(kg).not.toMatch(/\b(?:corpus|local|classifier)\b/i);
    expect(kg).not.toMatch(/reglas?/i);
  });

  it("draws nothing for an EMPTY run list either, which is a job that ran no lint", () => {
    render(
      <IngestJobView
        job={job({
          lint: lint({ findingCount: 0, byDimension: { wiki: dim(), kg: dim() }, lintRuns: [] }),
        })}
      />,
    );

    // Two boxes are drawn - the breakdown exists - and the run block is not, because 0 runs is a
    // fact with nothing in it: no wrapper node, no "0 corridas".
    expect(box("kg")).toBeDefined();
    expect(screen.queryByTestId("lint-runs")).toBeNull();
  });

  it("mounts ONE run block for the JOB, never one per dimension", () => {
    render(
      <IngestJobView
        job={job({
          lint: lint({
            findingCount: 0,
            byDimension: { wiki: dim(), kg: dim() },
            lintRuns: [
              run({ dimension: "kg", scope: "page-local" }),
              run({ dimension: "wiki", scope: "corpus", rulesRun: 26 }),
            ],
          }),
        })}
      />,
    );

    // ONE block for the whole job, and both invocations inside it.
    expect(screen.getAllByTestId("lint-runs")).toHaveLength(1);
    expect(screen.getAllByTestId("lint-runs-record")).toHaveLength(2);

    // And NOT one per box: a run is a fact about the job, so no box carries a record any more.
    for (const name of ["wiki", "kg"] as const) {
      expect(box(name).querySelectorAll(".lint-runs__run")).toHaveLength(0);
      expect(box(name).textContent ?? "").not.toContain(ingestText("lintRunsTitle"));
    }

    // Each record names its own dimension and its own scope: nothing is attributed by position.
    const records = screen.getAllByTestId("lint-runs-record");
    expect(records.map((node) => node.getAttribute("data-run-dimension"))).toEqual(["kg", "wiki"]);
    expect(records.map((node) => node.getAttribute("data-run-scope"))).toEqual([
      "page-local",
      "corpus",
    ]);
  });

  it("draws the runs even when the payload carries NO `byDimension` at all", () => {
    /*
      THE COMBINATION THIS CHANGE EXISTS FOR. The runs used to live inside the per-dimension boxes,
      so a payload with `lintRuns` and no `byDimension` rendered no boxes - and the runs, which ARE
      on the wire, had nowhere to go. What ran is information about the JOB, so the block must not
      depend on the breakdown existing.
    */
    const { container } = render(
      <IngestJobView
        job={job({
          lint: lint({
            findingCount: 2,
            findingsByThreat: { HIGH: 2 },
            lintRuns: [
              run({ dimension: "kg", scope: "page-local", findings: 2 }),
              run({ dimension: "wiki", scope: "corpus", rulesRun: 26, findings: 0 }),
            ],
          }),
        })}
      />,
    );

    // No breakdown to draw, and the block is drawn anyway.
    expect(screen.queryByTestId("lint-dimensions")).toBeNull();
    expect(screen.getAllByTestId("lint-runs")).toHaveLength(1);
    expect(screen.getAllByTestId("lint-runs-record")).toHaveLength(2);
    expect(container.textContent ?? "").toContain(ingestText("lintRunsTitle"));
    expect(screen.getAllByTestId("lint-runs-record").map((node) => node.getAttribute("data-run-dimension"))).toEqual([
      "kg",
      "wiki",
    ]);
  });

  it("mounts the run block BETWEEN the strip and the boxes, and OUTSIDE every dimension card", () => {
    /*
      PRESENCE IS NOT POSITION. The three job-level blocks have an order that states what each one
      is about: the strip decides, the runs say what ran, the boxes break the total down. A run
      block drawn above the strip - or drawn as part of the boxes - would be read as one of them, so
      the order is asserted from the DOM itself, in document order, and not from the component tree.
    */
    render(
      <IngestJobView
        job={job({
          lint: lint({
            findingCount: 0,
            byDimension: { wiki: dim(), kg: dim() },
            lintRuns: [run({ dimension: "kg", scope: "page-local" })],
          }),
        })}
      />,
    );

    const blockIds = new Set(["lint-strip", "lint-runs", "lint-dimensions"]);
    // `querySelectorAll` answers in document order, so this is the order the reader sees.
    const order = Array.from(
      screen.getByTestId("lint-strip").ownerDocument.querySelectorAll<HTMLElement>("[data-testid]"),
    )
      .map((node) => node.getAttribute("data-testid") ?? "")
      .filter((id) => blockIds.has(id));
    expect(order).toEqual(["lint-strip", "lint-runs", "lint-dimensions"]);

    /*
      AND NOT INSIDE A BOX. The block is a fact about the JOB, so its nearest box ancestor must not
      exist: a run filed under a dimension claims the run belongs to that dimension, which is the
      attribution this change removed - and one of the runs covers the whole corpus.
    */
    expect(screen.getByTestId("lint-runs").closest('[data-testid^="lint-dimension-box"]')).toBeNull();
    for (const record of screen.getAllByTestId("lint-runs-record")) {
      expect(record.closest('[data-testid^="lint-dimension-box"]')).toBeNull();
    }
  });

  it("draws the ONE run of a CLEAN job with no breakdown, where no box exists to hold it", () => {
    /*
      THE INDEPENDENCE, STATED AS A COUNT. This job is clean (`findingCount: 0`), carries no
      `byDimension` at all, and reports exactly one run. The run block cannot borrow its existence
      from the dimension boxes - there are none - so the single record drawn here is the whole
      proof that the block stands on the job's own payload.
    */
    render(
      <IngestJobView
        job={job({
          lint: lint({
            verdict: "proceed",
            findingCount: 0,
            findingsByThreat: {},
            blocked: false,
            lintRuns: [run({ dimension: "kg", scope: "page-local", findings: 0 })],
          }),
        })}
      />,
    );

    expect(screen.queryByTestId("lint-dimensions")).toBeNull();
    expect(screen.getAllByTestId("lint-runs-record")).toHaveLength(1);
  });

  it("writes a run's own two counts in the SINGULAR when the run reports one of each", () => {
    /*
      THE LITERALS ARE THE POINT, not the module. Calling `ingestText("runRuleCount")(1)` would
      agree with itself even if the module drifted to a plural, which is exactly the drift to catch:
      the singular is a promise about one rule and one finding, so it is pinned here in characters.
    */
    render(
      <IngestJobView
        job={job({
          lint: lint({
            findingCount: 0,
            byDimension: { wiki: dim(), kg: dim() },
            lintRuns: [run({ dimension: "kg", scope: "page-local", rulesRun: 1, findings: 1 })],
          }),
        })}
      />,
    );

    expect(screen.getByTestId("lint-runs-record-rules").textContent).toBe("1 regla");
    expect(screen.getByTestId("lint-runs-record-findings").textContent).toBe("1 finding");
  });

  it("declares an unreadable run list ONCE, at job level, and never per dimension", () => {
    // A payload whose records cannot be read is NOT a job with no runs: silence would be a claim.
    render(
      <IngestJobView
        job={job({
          lint: lint({
            findingCount: 0,
            byDimension: { wiki: dim(), kg: dim() },
            lintRuns: [{ dimension: "kg", rulesRun: "seven" } as unknown as LintRun],
          }),
        })}
      />,
    );

    // ONE declaration for the whole job, wherever the reader looks for it.
    const alerts = screen.getAllByTestId("lint-runs-unreadable");
    expect(alerts).toHaveLength(1);
    expect(alerts[0]?.textContent).toBe(ingestText("runUnreadable"));
    expect(screen.queryAllByTestId("lint-runs-record")).toHaveLength(0);
    for (const name of ["wiki", "kg"] as const) {
      expect(box(name).textContent ?? "").not.toContain(ingestText("runUnreadable"));
    }
  });

  /*
    THE P0, AS A TEST: the payload the producer actually sends.

    The wiki lint was cut by timeout with 889 findings and a free-text `detail`; the kg lint measured
    everything with 200 findings. The reader used to model `measurement` as a STRING plus a sibling
    `measurementReason` - an encoding this build invented and the wire never carried - so it answered
    `unreadable` for this exact payload: no boxes, no counts, and a line saying the per-dimension lint
    could not be read. The payload was legal and the reader was wrong.

    This is the assertion that would have caught it: the breakdown is DRAWN, the wiki is marked as a
    floor with its own sentence, the kg reads as complete, and `detail` never reaches the screen.
  */
  it("draws the payload the producer actually sends: a cut wiki at 889 and a complete kg at 200", () => {
    render(
      <IngestJobView
        job={job({
          lint: lint({
            findingCount: 1089,
            findingsByThreat: { HIGH: 1089 },
            byDimension: {
              wiki: dim({
                findingCount: 889,
                findingsByThreat: { HIGH: 889 },
                measurement: {
                  status: "not-measured",
                  reason: "lint-timeout",
                  detail: "corpus sweep stopped after 60000 ms",
                },
              }),
              kg: dim({
                findingCount: 200,
                findingsByThreat: { HIGH: 200 },
                measurement: { status: "complete" },
              }),
            },
          }),
        })}
      />,
    );

    // The breakdown IS drawn: not a shape rejection, and not an integrity one either.
    expect(screen.queryByTestId("lint-dimension-unreadable")).toBeNull();
    expect(screen.queryByTestId("lint-dimension-mismatch")).toBeNull();
    expect(box("wiki")).toBeDefined();
    expect(box("kg")).toBeDefined();

    // The wiki is a FLOOR: its own sentence with the reason in prose, and a mark on the number.
    expect(screen.getByTestId("lint-dimension-measurement-floor-wiki").textContent).toBe(
      ingestText("measurementFloor")(ingestText("measurementReasonLintTimeout")),
    );
    expect(box("wiki").getAttribute("data-lint-measurement")).toBe("not-measured");
    const wikiHigh = screen.getByTestId("lint-dimension-threat-wiki-HIGH");
    expect(wikiHigh.textContent).toBe(ingestText("threatRowFloor")("HIGH", 889));
    expect(wikiHigh.getAttribute("data-threat-floor")).toBe("true");
    expect(total("wiki")).toBe(ingestText("lintDimensionFoundFloor")(889));

    // The kg measured: no mark, its own sentence, and the count stated as found.
    expect(screen.getByTestId("lint-dimension-measurement-complete-kg").textContent).toBe(
      ingestText("measurementComplete"),
    );
    expect(box("kg").getAttribute("data-lint-measurement")).toBe("complete");
    const kgHigh = screen.getByTestId("lint-dimension-threat-kg-HIGH");
    expect(kgHigh.textContent).toBe(ingestText("threatRow")("HIGH", 200));
    expect(kgHigh.getAttribute("data-threat-floor")).toBeNull();
    expect(total("kg")).toBe(ingestText("lintDimensionFound")(200));

    // `detail` is CARRIED and NEVER DRAWN: it is free text the producer wrote, and no reviewed
    // wording exists for it, so it does not reach the screen.
    for (const drawn of [box("wiki").textContent ?? "", box("kg").textContent ?? ""]) {
      expect(drawn).not.toContain("corpus sweep stopped after 60000 ms");
    }
  });

  it("marks a FLOOR on the numbers and states it in its own sentence", () => {
    // The floor is the state that must never look exact: the mark rides every tier row and the
    // sentence says why, in prose, from the reason the payload published.
    render(
      <IngestJobView
        job={job({
          lint: lint({
            findingCount: 42,
            findingsByThreat: { HIGH: 2, LOW: 40 },
            byDimension: {
              kg: dim({
                findingCount: 42,
                findingsByThreat: { HIGH: 2, LOW: 40 },
                measurement: { status: "not-measured", reason: "lint-timeout" },
              }),
              wiki: dim(),
            },
          }),
        })}
      />,
    );

    const floor = screen.getByTestId("lint-dimension-measurement-floor-kg");
    expect(floor.textContent).toBe(
      ingestText("measurementFloor")(ingestText("measurementReasonLintTimeout")),
    );
    // The form the owner fixed, in the copy module and therefore on screen.
    expect(floor.textContent).toContain("estos números son un piso");
    // The English enum token never reaches the screen.
    expect(floor.textContent).not.toContain("lint-timeout");

    // A visible mark ON the numbers, not only a sentence below them.
    expect(screen.getByTestId("lint-dimension-threat-kg-HIGH").textContent).toBe(
      ingestText("threatRowFloor")("HIGH", 2),
    );
    expect(screen.getByTestId("lint-dimension-threat-kg-HIGH").getAttribute("data-threat-floor")).toBe(
      "true",
    );
    expect(screen.getByTestId("lint-dimension-threat-kg-LOW").textContent).toContain("≥40");
  });

  it("renders `not-measured` and `complete` with DIFFERENT text, so no copy edit can collapse them", () => {
    /*
      A COMPARISON, NOT A `toContain`. If a future edit gave the floor the sentence of a complete
      measurement, `HIGH 2` would read as exact and the panel would lie - so the two rendered strings
      are compared to each other and to the module, not just searched.
    */
    const { unmount } = render(
      <IngestJobView
        job={job({
          lint: lint({
            findingCount: 2,
            findingsByThreat: { HIGH: 2 },
            byDimension: {
              kg: dim({
                findingCount: 2,
                findingsByThreat: { HIGH: 2 },
                measurement: { status: "complete" },
              }),
              wiki: dim(),
            },
          }),
        })}
      />,
    );
    const completeText = screen.getByTestId("lint-dimension-measurement-complete-kg").textContent;
    const completeNumbers = screen.getByTestId("lint-dimension-threat-kg-HIGH").textContent;
    unmount();

    render(
      <IngestJobView
        job={job({
          lint: lint({
            findingCount: 2,
            findingsByThreat: { HIGH: 2 },
            byDimension: {
              kg: dim({
                findingCount: 2,
                findingsByThreat: { HIGH: 2 },
                measurement: { status: "not-measured", reason: "lint-failed" },
              }),
              wiki: dim(),
            },
          }),
        })}
      />,
    );
    const floorText = screen.getByTestId("lint-dimension-measurement-floor-kg").textContent;
    const floorNumbers = screen.getByTestId("lint-dimension-threat-kg-HIGH").textContent;

    expect(completeText).toBe(ingestText("measurementComplete"));
    expect(floorText).not.toBe(completeText);
    expect(floorText).toBe(
      ingestText("measurementFloor")(ingestText("measurementReasonLintFailed")),
    );
    // And the numbers themselves changed shape: a floor cannot be read as a value.
    expect(completeNumbers).toBe(ingestText("threatRow")("HIGH", 2));
    expect(floorNumbers).toBe(ingestText("threatRowFloor")("HIGH", 2));
    expect(floorNumbers).not.toBe(completeNumbers);
  });

  it("draws `not-run` as its OWN state: its own sentence, no floor mark, no completeness claim", () => {
    /*
      THE THIRD STATUS of the producer's record, and it is neither of the other two: the measurement
      did not run, so the counts are not a value AND not a floor. It says so in a sentence of its own,
      carries no `≥` mark on the numbers (nothing was cut short) and never claims completeness.
    */
    render(<IngestJobView job={job({ lint: kgFound(42, "not-run") })} />);

    const notRun = screen.getByTestId("lint-dimension-measurement-not-run-kg");
    expect(notRun.textContent).toBe(ingestText("measurementNotRun"));
    expect(box("kg").getAttribute("data-lint-measurement")).toBe("not-run");
    // Neither of the other two measurement nodes exists: one state, one node.
    expect(screen.queryByTestId("lint-dimension-measurement-floor-kg")).toBeNull();
    expect(screen.queryByTestId("lint-dimension-measurement-complete-kg")).toBeNull();
    expect(screen.queryByTestId("lint-dimension-measurement-unknown-kg")).toBeNull();
    // It reads as neither a floor nor a measured value.
    expect(notRun.textContent ?? "").not.toContain("piso");
    expect(notRun.textContent ?? "").not.toContain(ingestText("measurementComplete"));
    // No floor mark on the numbers: the payload never said the count was cut short.
    expect(screen.getByTestId("lint-dimension-threat-kg-HIGH").getAttribute("data-threat-floor")).toBeNull();
    // The box's own total claims neither a find nor cleanliness.
    const said = total("kg");
    expect(said).toBe(ingestText("lintDimensionReportsNotRun")(42));
    expect(said).not.toContain(ingestText("lintDimensionFound")(42));
    expect(said).not.toMatch(/no encontró nada/i);
    expect(said).toContain("42");
  });

  it("refuses to conclude cleanliness when `not-run` reports a ZERO", () => {
    // Zero under a measurement that never ran is not a clean sweep: nobody counted.
    render(<IngestJobView job={job({ lint: kgFound(0, "not-run") })} />);

    const said = total("kg");
    expect(said).toBe(ingestText("lintDimensionReportsNothingNotRun"));
    expect(said).not.toBe(ingestText("lintDimensionFoundNothing"));
    expect(said).not.toMatch(/no encontró nada/i);
    expect(said).toContain("0 findings");
    // And the zeros keep no `≥`: no floor, so no minimum to mark.
    for (const tier of ["HIGH", "MEDIUM", "LOW"] as const) {
      expect(
        screen.getByTestId(`lint-dimension-threat-kg-${tier}`).getAttribute("data-threat-floor"),
      ).toBeNull();
    }
  });

  it("declares a contradictory measurement instead of choosing one of its fields", () => {
    /*
      TWO WAYS A RECORD CONTRADICTS ITSELF, and neither may be read charitably: a `status` this
      build does not know, and `complete` beside the reason for a cut. Choosing either field would be
      inventing the policy that produced the payload, so the entry is unreadable and the panel says
      the breakdown cannot be read rather than drawing a box over a guess.
    */
    const forbidden = (entry: Record<string, unknown>): DimensionLintState =>
      entry as unknown as DimensionLintState;

    const CONTRADICTORY: Record<string, unknown>[] = [
      { findingCount: 0, findingsByThreat: {}, blocked: false, measurement: { status: "partial" } },
      {
        findingCount: 0,
        findingsByThreat: {},
        blocked: false,
        measurement: { status: "complete", reason: "lint-timeout" },
      },
      // The retired string encoding: one field, one owner, and no second accepted arm.
      { findingCount: 0, findingsByThreat: {}, blocked: false, measurement: "complete" },
    ];

    for (const entry of CONTRADICTORY) {
      const { unmount } = render(
        <IngestJobView
          job={job({
            lint: lint({ findingCount: 0, byDimension: { wiki: dim(), kg: forbidden(entry) } }),
          })}
        />,
      );
      expect(screen.getByTestId("lint-dimension-unreadable").textContent).toBe(
        ingestText("lintDimensionUnreadable"),
      );
      expect(screen.queryByTestId("lint-dimension-box-kg")).toBeNull();
      unmount();
    }
  });

  it("says it does NOT KNOW when the payload has no measurement: no floor mark, no complete claim", () => {
    // An old job is unknown, and unknown is a state - not a floor, and not a value dressed as one.
    render(<IngestJobView job={job({ lint: bareBoxes() })} />);

    const unknown = screen.getByTestId("lint-dimension-measurement-unknown-kg");
    expect(unknown.textContent).toBe(ingestText("measurementUnknown"));
    expect(unknown.getAttribute("data-lint-measurement")).toBe("unknown");
    // "no sé qué pasó" and "me cortaron" are not the same fact, and neither node is the other's.
    expect(screen.queryByTestId("lint-dimension-measurement-floor-kg")).toBeNull();
    expect(screen.queryByTestId("lint-dimension-measurement-complete-kg")).toBeNull();
    // It does not print the FLOOR's sentence, and it makes no "complete" claim either: it says it
    // does not know, which is the third state.
    expect(unknown.textContent).not.toContain("estos números son un piso");
    expect(unknown.textContent).not.toContain(ingestText("measurementComplete"));
    expect(unknown.textContent).toContain("no se sabe");
    // No floor mark on the numbers either.
    expect(
      screen.getByTestId("lint-dimension-threat-kg-HIGH").getAttribute("data-threat-floor"),
    ).toBeNull();
  });

  // -------------------------------------------------------------------------
  // The attribute claims only the measurement the box DRAWS, from ONE derivation
  // -------------------------------------------------------------------------

  /*
    AN ATTRIBUTE IS A PROMISE THAT SOMETHING ON SCREEN BACKS IT, and the box carries one
    (`data-lint-measurement`). Two ways it could come to lie:

      - a SECOND reading of the wire, so the attribute and the box's own wording derive the same
        value from two expressions - equal today, two owners tomorrow. The derivation therefore
        happens in exactly one expression and the attribute reads it;
      - a box that draws no measurement at all - `not-run`, `no-entry` - wearing a measurement the
        reader cannot see. No stylesheet keys on it today, so nothing on screen would contradict
        it, which is precisely how it would come to be believed. So it wears none.
  */

  it("derives the measurement in ONE expression, so the attribute cannot disagree with the box", () => {
    // The source itself, read by the bundler: no filesystem access and no path to get wrong.
    const sources = import.meta.glob("./IngestJobView.tsx", {
      query: "?raw",
      import: "default",
      eager: true,
    }) as Record<string, string>;
    const source = Object.values(sources)[0] ?? "";

    // Guard the guard: an empty glob would make the count below read as a passing zero.
    expect(source).toContain("export function IngestJobView");
    // `entry.measurement?.kind` is the derivation. Re-spelling it at the attribute - or anywhere
    // else in the box - is how one owner of "how were these counts measured" becomes two.
    expect(source.split("entry.measurement?.kind").length - 1).toBe(1);
  });

  it("states in the attribute exactly the measurement it draws, for all four states", () => {
    const cases = [
      { measurement: "complete", attribute: "complete", node: "complete" },
      { measurement: "not-measured", attribute: "not-measured", node: "floor" },
      { measurement: "not-run", attribute: "not-run", node: "not-run" },
      { measurement: "absent", attribute: "unknown", node: "unknown" },
    ] as const;

    for (const each of cases) {
      const drawn = render(<IngestJobView job={job({ lint: kgFound(2, each.measurement) })} />);
      expect(box("kg").getAttribute("data-lint-measurement")).toBe(each.attribute);
      // And the box draws the state the attribute states, so the mark is not a bare claim.
      expect(screen.getByTestId(`lint-dimension-measurement-${each.node}-kg`)).toBeDefined();
      drawn.unmount();
    }
  });

  it("carries no measurement attribute on a box that draws no measurement at all", () => {
    /*
      A `not-run` box whose payload still carries `measurement` is the dangerous shape: the reader
      KEEPS it (a cut run is real information), the box draws no measurement wording, so an
      attribute alone would state a measurement nothing on screen supports.
    */
    const skipped = render(
      <IngestJobView
        job={job({
          lint: lint({
            findingCount: 0,
            byDimension: {
              wiki: dim({
                skippedReason: "declined",
                measurement: { status: "not-measured", reason: "lint-failed" },
              }),
              kg: dim(),
            },
          }),
        })}
      />,
    );

    const notRun = screen.getByTestId("lint-dimension-box-wiki");
    expect(notRun.getAttribute("data-lint-box")).toBe("not-run");
    expect(notRun.getAttribute("data-lint-measurement")).toBeNull();
    // Nothing inside it either: no measurement line, so no measurement mark anywhere in the box.
    expect(notRun.querySelectorAll("[data-lint-measurement]")).toHaveLength(0);
    // The rule is about THIS box's rendering, not about switching the mark off everywhere: the KG
    // box states counts and carries its state, unknown one included.
    expect(box("kg").getAttribute("data-lint-measurement")).toBe("unknown");
    skipped.unmount();

    // `no-entry`: the payload reports the KG and says nothing about the wiki, so the wiki's box is a
    // declared absence - it draws no measurement, and it claims none.
    render(
      <IngestJobView job={job({ lint: lint({ findingCount: 0, byDimension: { kg: dim() } }) })} />,
    );
    const noEntry = screen.getByTestId("lint-dimension-box-wiki");
    expect(noEntry.getAttribute("data-lint-box")).toBe("no-entry");
    expect(noEntry.getAttribute("data-lint-measurement")).toBeNull();
    expect(noEntry.querySelectorAll("[data-lint-measurement]")).toHaveLength(0);
  });

  /**
   * The box's OWN total sentence: the claim about what the run found, above the tier rows.
   *
   * `Total` is the right word for it because the defect this suite pins lives exactly here: the tier
   * rows carry `≥` and the floor sentence arrives before the counts, and this sentence went on
   * declaring an exact count - or, worse, a measured nothing - right underneath them.
   */
  function total(dimension: "wiki" | "kg"): string {
    return screen.getByTestId(`lint-dimension-sentence-${dimension}`).textContent ?? "";
  }

  it("keeps the findings list and the counts untouched by a floor", () => {
    // The floor ADDS a mark and a sentence. It does not re-count, re-list or re-reconcile anything.
    render(
      <IngestJobView
        job={job({
          lint: lint({
            findingCount: 1,
            findingsByThreat: { HIGH: 1 },
            byDimension: {
              kg: dim({
                findingCount: 1,
                findingsByThreat: { HIGH: 1 },
                measurement: { status: "not-measured", reason: "lint-failed" },
              }),
              wiki: dim(),
            },
            findingsByDimension: {
              kg: {
                findings: [
                  {
                    rule: "broken-citation",
                    severity: "error",
                    threat: "HIGH",
                    message: "citation target missing",
                    file: "page.md",
                    line: 4,
                  },
                ],
                truncated: false,
                omittedCount: 0,
              },
            },
          }),
        })}
      />,
    );

    expect(screen.getByTestId("lint-dimension-sentence-kg").textContent).toBe(
      ingestText("lintDimensionFoundFloor")(1),
    );
    // The COUNT is untouched: the floor qualifies the number and never re-counts it.
    expect(screen.getByTestId("lint-dimension-sentence-kg").textContent).toContain("1 finding");
    expect(screen.getByTestId("lint-dimension-threat-kg-HIGH").textContent).toBe(
      ingestText("threatRowFloor")("HIGH", 1),
    );
    // And the list is not re-read, re-cut or re-reconciled over its own count.
    expect(screen.getByTestId("lint-dimension-findings-kg")).toBeDefined();
    // The floor changed nothing about the door either: the list is opened by the user, as always.
    fireEvent.click(screen.getByTestId("lint-dimension-findings-kg-toggle"));
    expect(screen.getByTestId("lint-dimension-findings-row").textContent).toBe(
      "broken-citation citation target missing page.md:4",
    );
  });

  // -------------------------------------------------------------------------
  // The box's OWN total is inside the floor's blast radius
  // -------------------------------------------------------------------------

  /*
    THE DEFECT THIS BLOCK CLOSES. The tier rows carried `≥` and the floor sentence arrived before the
    counts, and the box's own total went on declaring an EXACT measurement underneath them - the
    `complete` sentence under a cut run. The degenerate case was the clearest one: `Se ejecutó y no
    encontró nada.` asserts a measured zero directly below a line that says the recount was cut before
    it finished. A floor must never be drawn as if it were exact, and these tests compare rendered
    strings instead of searching for substrings, because a copy edit is exactly what they exist for.
  */

  it("does not let a floor read as an exact total: the count stays, stated as a MINIMUM", () => {
    const { unmount } = render(<IngestJobView job={job({ lint: kgFound(42, "complete") })} />);
    const exact = total("kg");
    unmount();

    render(<IngestJobView job={job({ lint: kgFound(42, "not-measured") })} />);
    const floored = total("kg");

    // The exact form is the one the defect drew under a cut run, and it is the comparison baseline.
    expect(exact).toBe("Se ejecutó y encontró 42 findings.");
    expect(floored).not.toBe(exact);
    expect(floored).not.toBe(ingestText("lintDimensionFound")(42));
    // The number survives: losing it would be worse than qualifying it.
    expect(floored).toContain("42");
    expect(floored).toContain("findings");
    // And the sentence floors ITSELF, in words a reader cannot mistake for a value.
    expect(floored).toMatch(/\bal menos\b|≥/);
  });

  it("refuses to assert a zero when the FLOOR is zero: a floor of 0 is `0 or more`", () => {
    render(<IngestJobView job={job({ lint: kgFound(0, "not-measured") })} />);
    const flooredZero = total("kg");

    // The sentence the panel used to draw here claims the lint looked and found nothing, right below
    // a line that declares the recount was cut. It is the assertion this test removes.
    expect(flooredZero).not.toContain(ingestText("lintDimensionFoundNothing"));
    expect(flooredZero).not.toMatch(/no encontró nada/i);
    expect(flooredZero).not.toBe("");
    // Floored in WORDING as well as in the mark above it.
    expect(flooredZero).toMatch(/\bal menos\b|≥|mínimo/);
    // It also says the count was cut, so a reader knows why nothing conclusive is claimed.
    expect(flooredZero).toMatch(/cort|incomplet/i);
  });

  // -------------------------------------------------------------------------
  // An ABSENT measurement is UNKNOWN, and unknown may claim only what is REPORTED
  // -------------------------------------------------------------------------

  /*
    THE SAME DEFECT ON THE OTHER ABSENCE. `measurement` absent means the payload does not say whether
    the count is complete or a floor, so the box cannot claim what the lint FOUND - only what the job
    REPORTS. Yet the sentence it used to draw here was `complete`'s, byte for byte: an exactness claim
    sitting directly under `no se sabe si el recuento está completo ni si es un piso`. Unknown changes
    the VERB, and it changes nothing else: the number stays visible, because the reader came for it
    and it is what the payload reports.
  */

  it("does not let an UNKNOWN measurement read as an exact find: the number is REPORTED, not found", () => {
    const { unmount } = render(<IngestJobView job={job({ lint: kgFound(42, "complete") })} />);
    const exact = total("kg");
    unmount();

    render(<IngestJobView job={job({ lint: kgFound(42, "absent") })} />);
    const unknown = total("kg");

    // The exact sentence is the one this state used to share with `complete`, and it is the baseline.
    expect(exact).toBe("Se ejecutó y encontró 42 findings.");
    expect(unknown).not.toBe(exact);
    // No exact-find claim in any form: not the shared sentence, and not a reworded twin of it.
    expect(unknown).not.toContain(ingestText("lintDimensionFound")(42));
    expect(unknown).not.toMatch(/se ejecutó y encontró/i);
    // The number survives, and the sentence says who is speaking: the job REPORTS it.
    expect(unknown).toContain("42 findings");
    expect(unknown).toMatch(/\binforma\b/);
    // And the count's standing is stated, so the reader is not left to assume it was measured.
    expect(unknown).toMatch(/no se sabe/i);
  });

  it("refuses to conclude cleanliness when the measurement is UNKNOWN and the report is zero", () => {
    render(<IngestJobView job={job({ lint: kgFound(0, "absent") })} />);
    const unknownZero = total("kg");

    // `0` here is what the payload reports, NOT a measured nothing: concluding cleanliness from it
    // would be the `complete` claim this state cannot make.
    expect(unknownZero).not.toBe(ingestText("lintDimensionFoundNothing"));
    expect(unknownZero).not.toMatch(/no encontró nada/i);
    expect(unknownZero).not.toBe("");
    // The zero is stated, and it is refused as a measurement in words.
    expect(unknownZero).toContain("0 findings");
    expect(unknownZero).toMatch(/no se sabe/i);
    expect(unknownZero).toMatch(/no se puede afirmar/i);
  });

  it("yields SIX pairwise different totals: four counting states, and unknown distinct from all", () => {
    /*
      ONE SENTENCE PER FACT. A shared string is how two different states start reading as one, and
      the two unknown forms are in this comparison on purpose: they are the ones that used to BE the
      exact forms, so they are the ones a copy edit can most easily put back.
    */
    function readTotal(state: JobLintState): string {
      const { unmount } = render(<IngestJobView job={job({ lint: state })} />);
      const said = total("kg");
      unmount();
      return said;
    }

    const completeCount = readTotal(kgFound(42, "complete"));
    const completeZero = readTotal(kgFound(0, "complete"));
    const floorCount = readTotal(kgFound(42, "not-measured"));
    const floorZero = readTotal(kgFound(0, "not-measured"));
    const unknownCount = readTotal(kgFound(42, "absent"));
    const unknownZero = readTotal(kgFound(0, "absent"));

    const all = [completeCount, completeZero, floorCount, floorZero, unknownCount, unknownZero];
    expect(all.every((said) => said.trim() !== "")).toBe(true);
    expect(new Set(all).size).toBe(6);

    // The four COUNTING states stay four different sentences.
    expect(new Set([completeCount, completeZero, floorCount, floorZero]).size).toBe(4);
    // And neither unknown form borrows one of them.
    for (const unknown of [unknownCount, unknownZero]) {
      for (const counting of [completeCount, completeZero, floorCount, floorZero]) {
        expect(unknown).not.toBe(counting);
      }
    }
  });

  it("keeps the states pairwise DIFFERENT: four measurement sentences, four totals", () => {
    /** Render one payload, read the two lines this test compares, and unmount before the next one. */
    function read(state: JobLintState): { measurement: string; total: string } {
      const { unmount } = render(<IngestJobView job={job({ lint: state })} />);
      const measurement =
        screen.queryByTestId("lint-dimension-measurement-complete-kg")?.textContent ??
        screen.queryByTestId("lint-dimension-measurement-unknown-kg")?.textContent ??
        screen.queryByTestId("lint-dimension-measurement-not-run-kg")?.textContent ??
        screen.getByTestId("lint-dimension-measurement-floor-kg").textContent ??
        "";
      const sentence = total("kg");
      unmount();
      return { measurement, total: sentence };
    }

    const complete = read(kgFound(42, "complete"));
    const unknown = read(kgFound(42, "absent"));
    const floorCount = read(kgFound(42, "not-measured"));
    const floorZero = read(kgFound(0, "not-measured"));
    const notRun = read(kgFound(42, "not-run"));
    const notRunZero = read(kgFound(0, "not-run"));

    // The measurement family is four sentences now: complete, unknown, floor, not-run.
    expect(
      new Set([
        complete.measurement,
        unknown.measurement,
        floorCount.measurement,
        notRun.measurement,
      ]).size,
    ).toBe(4);
    // The TOTALS stay four distinct sentences as well: exact, floored with a count, floored at zero,
    // and the one that reports a count nobody measured.
    expect(
      new Set([complete.total, floorCount.total, floorZero.total, notRun.total]).size,
    ).toBe(4);
    expect(notRunZero.total).not.toBe(floorZero.total);
    expect(notRunZero.total).not.toBe(complete.total);
  });

  it("pins all EIGHT total sentences to literals, so a copy edit cannot move one into another's claim", () => {
    /*
      LITERALS, on purpose. Every other assertion in this suite compares against the texts module,
      because the module owns the words. These compare against the CURRENT RENDERED TEXT, because
      the point is that a copy edit cannot silently move a sentence from one claim to another: the
      two exact forms must keep asserting a find, the two floor forms must keep saying `al menos` /
      `quedó cortado`, and the two unknown forms must keep saying `informa` and never a find. The two
      `not-run` forms are the newest pair: they report a count and state that nothing measured it, so
      they may keep `informa` and must never say `no encontró nada`.
    */
    const EXACT_FOUND_42 = "Se ejecutó y encontró 42 findings.";
    const EXACT_NOTHING = "Se ejecutó y no encontró nada.";
    const FLOOR_FOUND_42 = "Se ejecutó y encontró al menos 42 findings.";
    const FLOOR_NOTHING =
      "Se ejecutó, pero el recuento quedó cortado antes de terminar: 0 findings es solo el mínimo " +
      "contado, así que no se puede descartar que el lint haya encontrado más.";
    const REPORTED_FOUND_42 =
      "El trabajo informa 42 findings, y no se sabe si el recuento está completo.";
    const REPORTED_NOTHING =
      "El trabajo informa 0 findings, y no se sabe si el recuento está completo, así que no se " +
      "puede afirmar que el lint haya medido un cero.";
    const NOT_RUN_FOUND_42 =
      "El trabajo informa 42 findings, pero el lint no corrió para esta dimensión, así que ese " +
      "número no es una medición.";
    const NOT_RUN_NOTHING =
      "El trabajo informa 0 findings, pero el lint no corrió para esta dimensión, así que no se " +
      "puede concluir que no haya nada.";

    /** Render one payload fresh, read its total, and clean up before the next one mounts. */
    function readTotal(state: JobLintState): string {
      const { unmount } = render(<IngestJobView job={job({ lint: state })} />);
      const said = total("kg");
      unmount();
      return said;
    }

    expect(readTotal(kgFound(42, "complete"))).toBe(EXACT_FOUND_42);
    expect(readTotal(kgFound(0, "complete"))).toBe(EXACT_NOTHING);
    expect(readTotal(kgFound(0, "complete"))).toBe(ingestText("lintDimensionFoundNothing"));
    expect(readTotal(kgFound(42, "not-measured"))).toBe(FLOOR_FOUND_42);
    expect(readTotal(kgFound(0, "not-measured"))).toBe(FLOOR_NOTHING);
    expect(readTotal(kgFound(42, "absent"))).toBe(REPORTED_FOUND_42);
    expect(readTotal(kgFound(0, "absent"))).toBe(REPORTED_NOTHING);
    expect(readTotal(kgFound(42, "not-run"))).toBe(NOT_RUN_FOUND_42);
    expect(readTotal(kgFound(0, "not-run"))).toBe(NOT_RUN_NOTHING);
  });

  it("keeps the FLOOR of zero marked on every tier, not only in the prose", () => {
    /*
      THE ZERO IS THE CASE THAT LOOKS LIKE NO MARK IS NEEDED: there is nothing to inflate, so a floor
      of zero could be argued to need no `≥`. It does: the floor says the count was CUT, so `0` is
      where counting stopped and not where findings ran out, and an unmarked `HIGH: 0` beside a
      cut-run sentence is a measured zero the payload never measured.
    */
    render(<IngestJobView job={job({ lint: kgFound(0, "not-measured") })} />);

    for (const tier of ["HIGH", "MEDIUM", "LOW"] as const) {
      const row = screen.getByTestId(`lint-dimension-threat-kg-${tier}`);
      expect(row.textContent).toBe(ingestText("threatRowFloor")(tier, 0));
      expect(row.getAttribute("data-threat-floor")).toBe("true");
    }
  });

  it("states a floor that published NO reason, instead of a cut nobody explains", () => {
    // `not-measured` without a reason is still a floor: the cut is known and the cause is not.
    render(
      <IngestJobView
        job={job({
          lint: lint({
            findingCount: 0,
            byDimension: {
              wiki: dim(),
              kg: forbiddenDimension({ measurement: { status: "not-measured" } }),
            },
          }),
        })}
      />,
    );

    const floor = screen.getByTestId("lint-dimension-measurement-floor-kg");
    expect(floor.textContent).toBe(ingestText("measurementFloorUnstated"));
    expect(floor.getAttribute("data-lint-measurement")).toBe("floor");
  });
});


// ---------------------------------------------------------------------------
// The semantic contradictions the producer judges BESIDE the findings
// ---------------------------------------------------------------------------

/**
 * WHAT THESE TESTS ARE ALLOWED TO CATCH
 *
 * `lint.byDimension.kg.contradictions` is a SECOND ORIGIN on the same box: it is not a finding with a
 * tier, it adds no addend to any count and no reconciliation reads it. The defects pinned here:
 *
 *   - the durability arm (no `status`) drawn as a verified clear, because its empty lists are
 *     byte-identical to a judged run that found nothing;
 *   - a strip that disappears, leaving a reader to read the lists as a clearance;
 *   - a question capped, or hidden because it carries no `token` any more;
 *   - `reported`'s cap drawn as if it were a whole page, or its omissions charged to a question;
 *   - the contradictions mixed into the tier list, where they would look like findings;
 *   - the dimension's own `untieredCount` invisible whenever the paginated page carries no such rows.
 *
 * The fixtures are the producer's REAL bytes, kept as JSON TEXT so the escaped quotes in a message
 * stay exactly as they travel - the reader is proved never to parse the prose.
 */
describe("IngestJobView: the KG's semantic contradictions, a separate origin beside the counts", () => {
  /** (a) A judged run that found nothing: `status` is the only thing that makes this a clear answer. */
  const EVALUATED_CLEAR =
    '{"status":"evaluated","questions":[],"reported":[],"omittedCount":0}';

  /** (b) One question and one reported finding for the same contradiction, quoted and escaped. */
  const ONE_OF_EACH =
    '{"status":"evaluated","questions":[{"rule":"contradicts-command","subject":"install",' +
    '"message":"\\"run npm ci\\" contradicts \\"run npm install\\"","threat":"HIGH",' +
    '"findingId":"kgf:41","token":"res_9f2"}],"reported":[{"rule":"contradicts-command",' +
    '"subject":"install","message":"\\"run npm ci\\" contradicts \\"run npm install\\"",' +
    '"threat":"MEDIUM"}],"omittedCount":0}';

  /** (c) Nothing was judged, and the cause is a class of its own. */
  const FAILED_CREDENTIALS =
    '{"status":"failed","reason":"credentials: the provider refused the credential",' +
    '"questions":[],"reported":[],"omittedCount":0}';

  /** (d) The DURABILITY arm: a record written before `status` existed. Lists identical to (a). */
  const DURABLE_NO_STATUS = '{"questions":[],"reported":[],"omittedCount":0}';

  /** (d) The same arm carrying a NON-EMPTY published page: the data is real, the verdict is not. */
  const DURABLE_WITH_LISTS =
    '{"questions":[{"rule":"contradicts-command","subject":"install",' +
    '"message":"\\"a\\" contradicts \\"b\\"","threat":"HIGH","findingId":"kgf:77"}],' +
    '"reported":[{"rule":"contradicts-command","subject":"install",' +
    '"message":"\\"c\\" contradicts \\"d\\"","threat":"MEDIUM"}],"omittedCount":5}';

  const parse = (text: string): unknown => JSON.parse(text) as unknown;

  /**
   * A dimension entry WIDENED with the two fields this surface reads and the payload type does not
   * declare here: `untieredCount` (the producer ships it per dimension) and `contradictions` (the
   * member this suite is about). The cast lives at the fixture's own edge, which is exactly where
   * the untyped payload arrives in reality.
   */
  type WireDimension = DimensionLintState & {
    readonly untieredCount?: number;
    readonly contradictions?: unknown;
  };

  function dim(overrides: Partial<WireDimension> = {}): WireDimension {
    return dimTiers({ findingCount: 0, findingsByThreat: {}, blocked: false, ...overrides }, 0) as WireDimension;
  }

  /** The KG's entry with a contradictions member this build has to READ, handed over as raw wire. */
  function kgState(
    contradictions: unknown,
    overrides: Partial<WireDimension> = {},
  ): WireDimension {
    return {
      findingCount: 0,
      findingsByThreat: {},
      blocked: false,
      ...overrides,
      untieredCount: overrides.untieredCount ?? 0,
      contradictions,
    } as unknown as DimensionLintState;
  }

  /** Mount the panel with the KG carrying `contradictions`, and a job whose arithmetic closes. */
  function renderKg(contradictions: unknown, overrides: Partial<DimensionLintState> = {}) {
    const kg = kgState(contradictions, overrides);
    const byDimension = { wiki: dim(), kg };
    return render(
      <IngestJobView
        job={job({
          lint: lint({
            findingCount: kg.findingCount,
            findingsByThreat: kg.findingsByThreat,
            untieredCount: kg.untieredCount ?? 0,
            byDimension,
          }),
        })}
      />,
    );
  }

  function blockOf(name: "wiki" | "kg" = "kg"): HTMLElement | null {
    return screen.queryByTestId(`lint-dimension-contradictions-${name}`);
  }

  function blockText(name: "wiki" | "kg" = "kg"): string {
    return blockOf(name)?.textContent ?? "";
  }

  function stripOf(): string {
    return screen.getByTestId("lint-dimension-contradictions-kg-strip").textContent ?? "";
  }

  it("(a) draws a judged run that found nothing as the VERIFIED clear sentence", () => {
    renderKg(parse(EVALUATED_CLEAR));

    // The label is the one the owner fixed, and the strip is the clear answer and nothing else.
    expect(blockText()).toContain(ingestText("lintContradictionsTitle"));
    expect(stripOf()).toBe(ingestText("lintContradictionsClear"));
    expect(blockText()).not.toContain(ingestText("lintContradictionsUnknown"));
  });

  it("(b) draws the question with its `kgf:` id and token, and the reported entry beside it", () => {
    renderKg(parse(ONE_OF_EACH));

    const text = blockText();
    // The message is the wire's own sentence, quotes and all: never parsed, never re-quoted.
    expect(text).toContain('"run npm ci" contradicts "run npm install"');
    // A question carries the finding it belongs to and the token that answers it.
    const question = screen.getByTestId("lint-dimension-contradictions-kg-question");
    expect(question.textContent).toContain("kgf:41");
    expect(question.textContent).toContain("res_9f2");
    // A reported finding is the same shape without those two fields, and it is its own list.
    const reported = screen.getByTestId("lint-dimension-contradictions-kg-reported");
    expect(reported.textContent).toContain('"run npm ci" contradicts "run npm install"');
    expect(reported.textContent).not.toContain("kgf:41");
    // Both lists are declared with their own counts.
    expect(text).toContain(ingestText("lintContradictionsQuestionsHeading")(1));
    expect(text).toContain(ingestText("lintContradictionsReportedHeading")(1));
    // A page with entries is not a clearance, and the clear sentence may not appear beside it.
    expect(text).not.toContain(ingestText("lintContradictionsClear"));
  });

  it("(c) says it could not evaluate, with the producer's reason verbatim", () => {
    renderKg(parse(FAILED_CREDENTIALS));

    expect(blockText()).toContain(ingestText("lintContradictionsFailed"));
    expect(blockText()).toContain("credentials: the provider refused the credential");
    expect(blockText()).not.toContain(ingestText("lintContradictionsClear"));
    // Nothing was judged, so there is nothing to list and no list is drawn.
    expect(screen.queryByTestId("lint-dimension-contradictions-kg-question")).toBeNull();
  });

  it("(d) draws the lists the durability arm published under a `desconocido` strip", () => {
    /*
      THE ARM THAT LOOKS LIKE (a) AND IS NOT. A record written before `status` existed carries the
      same three keys; the LISTS are what the payload really shipped, so they are drawn, and the
      VERDICT is what degrades. This is the wire-over-prudence rule made visible.
    */
    renderKg(parse(DURABLE_WITH_LISTS));

    expect(stripOf()).toBe(ingestText("lintContradictionsUnknown"));
    const text = blockText();
    // The data is shown: a non-empty reported page and a question with its identity.
    expect(text).toContain('"c" contradicts "d"');
    expect(text).toContain('"a" contradicts "b"');
    expect(text).toContain("kgf:77");
    // The verdict is NOT claimed, in either wording.
    expect(text).not.toContain(ingestText("lintContradictionsClear"));
    expect(text.toLowerCase()).not.toContain("verificado");
    expect(text.toLowerCase()).not.toContain("sin contradicciones");
  });

  it("(d) reads the EMPTY durability arm as desconocido and never as a verified clear", () => {
    renderKg(parse(DURABLE_NO_STATUS));

    expect(stripOf()).toBe(ingestText("lintContradictionsUnknown"));
    expect(blockText()).not.toContain(ingestText("lintContradictionsClear"));
    expect(blockText()).not.toContain(ingestText("lintContradictionsAbsent"));
  });

  it("says desconocido in its own sentence for an ABSENT member, and draws no list at all", () => {
    renderKg(undefined);

    expect(blockText()).toBe(ingestText("lintContradictionsAbsent"));
    expect(blockOf()).not.toBeNull();
    expect(screen.queryByTestId("lint-dimension-contradictions-kg-question")).toBeNull();
    expect(screen.queryByTestId("lint-dimension-contradictions-kg-reported")).toBeNull();
    expect(screen.queryByTestId("lint-dimension-contradictions-kg-strip")).toBeNull();
  });

  it("draws EVERY question, uncapped, because a blocking question is never paginated", () => {
    const questions = Array.from({ length: 250 }, (_, index) => ({
      rule: "contradicts-command",
      subject: "install",
      message: `"a${index}" contradicts "b${index}"`,
      threat: "HIGH",
      findingId: `kgf:${index}`,
      token: `res_${index}`,
    }));
    renderKg({ status: "evaluated", questions, reported: [], omittedCount: 0 });

    expect(screen.getAllByTestId("lint-dimension-contradictions-kg-question")).toHaveLength(250);
    // And every one of them carries its own id, so every one is answerable by id.
    const ids = screen
      .getAllByTestId("lint-dimension-contradictions-kg-question")
      .map((row) => row.getAttribute("data-question-id"));
    expect(ids).toEqual(questions.map((question) => question.findingId));
  });

  it("lists a question that carries NO token, because an answered HIGH is still a question", () => {
    // `token` is absent once a human answered. The question stays listed and stays answerable by id.
    renderKg({
      status: "evaluated",
      questions: [
        {
          rule: "contradicts-command",
          subject: "install",
          message: '"a" contradicts "b"',
          threat: "HIGH",
          findingId: "kgf:91",
        },
      ],
      reported: [],
      omittedCount: 0,
    });

    const question = screen.getByTestId("lint-dimension-contradictions-kg-question");
    expect(question.textContent).toContain("kgf:91");
    expect(question.getAttribute("data-question-id")).toBe("kgf:91");
    // No placeholder for a field the wire did not carry.
    expect(question.textContent).not.toContain("undefined");
    expect(question.textContent).not.toContain("null");
  });

  it("draws the reported page with its cap DECLARED, counting reported only and never a question", () => {
    renderKg({
      status: "evaluated",
      questions: [
        {
          rule: "contradicts-command",
          subject: "install",
          message: '"a" contradicts "b"',
          threat: "HIGH",
          findingId: "kgf:1",
          token: "res_1",
        },
      ],
      reported: [
        {
          rule: "contradicts-command",
          subject: "install",
          message: '"c" contradicts "d"',
          threat: "MEDIUM",
        },
        {
          rule: "contradicts-command",
          subject: "uninstall",
          message: '"e" contradicts "f"',
          threat: "LOW",
        },
      ],
      omittedCount: 40,
    });

    expect(screen.getAllByTestId("lint-dimension-contradictions-kg-reported")).toHaveLength(2);
    // The question was never capped: the 40 omitted belong to `reported` and are declared as such.
    expect(screen.getAllByTestId("lint-dimension-contradictions-kg-question")).toHaveLength(1);
    expect(blockText()).toContain(ingestText("lintContradictionsReportedTruncated")(2, 40));
  });

  it("draws no truncation line for a reported page that omitted nothing", () => {
    renderKg(parse(ONE_OF_EACH));

    expect(screen.queryByTestId("lint-dimension-contradictions-kg-truncation")).toBeNull();
    expect(blockText()).not.toContain(ingestText("lintContradictionsReportedTruncated")(1, 0));
  });

  it("keeps the contradictions OUT of the tier list: the box still states its own counts", () => {
    renderKg(parse(ONE_OF_EACH));

    const box = screen.getByTestId("lint-dimension-box-kg");
    // The box's own state is decided by `findingCount` and nothing else: contradictions add no count.
    expect(box.getAttribute("data-lint-box")).toBe("found-nothing");
    const tierRow = screen.getByTestId("lint-dimension-threat-kg-HIGH");
    expect(tierRow.textContent ?? "").not.toContain("contradicts");
    // And the block is drawn AFTER the tier groups, as its own section.
    const block = blockOf();
    expect(block).not.toBeNull();
    expect(
      tierRow.compareDocumentPosition(block as Node) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it("draws no contradictions block on the wiki box, where the producer judges none", () => {
    renderKg(parse(ONE_OF_EACH));

    expect(blockOf("wiki")).toBeNull();
    // The wiki box is still drawn: the block's absence is not the box's absence.
    expect(screen.getByTestId("lint-dimension-box-wiki")).toBeDefined();
  });

  /**
   * (e) THE PRODUCER'S NEW SHAPE: a MEDIUM contradiction judged real enough to publish, so the SAME
   * finding arrives in `questions` AND in `reported`, and `token` - the handle an answer has to be
   * attributable to - is published on HIGH questions only. This one is therefore listed with no
   * handle: it stands on the page twice, and it is not resolvable.
   *
   * The fixture's own bytes carry no digit anywhere but the two counts, so "every number the block
   * draws" is a measurable set instead of a guess about prose.
   */
  const MEDIUM_IN_BOTH_LISTS =
    '{"status":"evaluated","questions":[{"rule":"contradicts-command","subject":"install",' +
    '"message":"\\"run npm ci\\" contradicts \\"run npm install\\"","threat":"MEDIUM",' +
    '"findingId":"kgf:install-ci"}],"reported":[{"rule":"contradicts-command",' +
    '"subject":"install","message":"\\"run npm ci\\" contradicts \\"run npm install\\"",' +
    '"threat":"MEDIUM"}],"omittedCount":0}';

  it("counts the twice-published finding ONCE PER LIST: questions 1 and reported 1, and no total", () => {
    renderKg(parse(MEDIUM_IN_BOTH_LISTS));

    const text = blockText();
    // Each list declares its own length, and neither heading was rewritten into a sum.
    expect(text).toContain(ingestText("lintContradictionsQuestionsHeading")(1));
    expect(text).toContain(ingestText("lintContradictionsReportedHeading")(1));
    // Two rows: the same finding MAY stand on the screen twice, because two origins published it.
    expect(screen.getAllByTestId("lint-dimension-contradictions-kg-question")).toHaveLength(1);
    expect(screen.getAllByTestId("lint-dimension-contradictions-kg-reported")).toHaveLength(1);
    /*
      WHAT IS FORBIDDEN IS THE TOTAL, not the duplicate row. `2` here would be the one number this
      block must never draw: it counts a single finding twice and reports the sum as a measurement.
      The rule is now read off the DECLARED COUNTS - every digit in the block is not a usable set any
      more, because the rows inside it carry ordinals (`reported #1`) that are identities and not
      counts - so the pin names the count nodes themselves: one per surface, each its own number,
      and no node anywhere that states the total.
    */
    const declared = [...(blockOf() as HTMLElement).querySelectorAll<HTMLElement>("[data-source-count]")]
      .map((node) => node.textContent);
    expect(declared).toEqual([
      ingestText("lintKgIndexCountBySource")("questions", 1),
      ingestText("lintKgIndexCountBySource")("reported", 1),
    ]);
    expect((blockOf() as HTMLElement).querySelectorAll("[data-row-count]")).toHaveLength(0);
  });

  it("draws the token only when the wire carries one, and never an `undefined` or a `NaN`", () => {
    renderKg(parse(MEDIUM_IN_BOTH_LISTS));

    // A MEDIUM question has no handle, so no token node exists - not an empty one, and no word for
    // the missing field. `undefined`/`NaN` on this block would be a broken read presented as data.
    const question = screen.getByTestId("lint-dimension-contradictions-kg-question");
    expect(question.querySelector(".dimension__contradictions-token")).toBeNull();
    expect(blockText()).not.toMatch(/undefined/);
    expect(blockText()).not.toMatch(/NaN/);

    // The other side of the same rule: a question the wire DID hand a token renders it.
    cleanup();
    renderKg(parse(ONE_OF_EACH));
    const withToken = screen.getByTestId("lint-dimension-contradictions-kg-question");
    expect(withToken.querySelector(".dimension__contradictions-token")?.textContent).toBe("res_9f2");
  });

  /*
    GAP A, PINNED: THE TIER A QUESTION CARRIES IS DRAWN, ON THE HOOK THE REPORTED ROW ALREADY WEARS.

    `questions` was read as "one entry per HIGH" for so long that the row was written without a tier
    and nothing showed it. The producer widened the list to every adjudicable finding, and a MEDIUM
    travels in BOTH lists by design - so a MEDIUM question rendered as a question with no tier at
    all, which is a fact the payload published and this block refused to show. The hook is the
    reported row's own: same attribute, same class, one palette.
  */
  it("draws a HIGH question's own tier, on the hook the reported rows already wear", () => {
    renderKg(parse(ONE_OF_EACH));

    const question = screen.getByTestId("lint-dimension-contradictions-kg-question");
    expect(question.getAttribute("data-threat")).toBe("HIGH");
    // The SAME class as the reported row beside it: the colour scheme stays one scheme.
    expect(question.className).toBe(
      screen.getByTestId("lint-dimension-contradictions-kg-reported").className,
    );
    expect(question.className).toBe("dimension__contradictions-row");
  });

  it("draws a MEDIUM question's tier, because a MEDIUM reaches this list too", () => {
    renderKg(parse(MEDIUM_IN_BOTH_LISTS));

    // The row the wire gave a MEDIUM says so, instead of borrowing no tier at all.
    const question = screen.getByTestId("lint-dimension-contradictions-kg-question");
    expect(question.getAttribute("data-threat")).toBe("MEDIUM");
    expect(question.textContent).toContain("kgf:install-ci");
  });

  /*
    THE TIER IS SHOWN, NOT MERELY STYLED, AND SHOWN IN THE WIRE'S OWN SPELLING.

    `data-threat` was the tier's ONLY channel until now: a hook a stylesheet keys on, and nothing a
    screen reader, jsdom or a printed page can see. So the row carries the tier as TEXT, and the
    text is the literal `HIGH`/`MEDIUM`/`LOW` the payload published - the same token the union
    names, never a translation of it, so a reader can match it against the wire and the server's log.
  */
  it("shows a HIGH question's tier as VISIBLE text, in the union's own spelling", () => {
    renderKg(parse(ONE_OF_EACH));

    const question = screen.getByTestId("lint-dimension-contradictions-kg-question");
    // The bare token, not `HIGH ` glued to the next word and not a word that merely contains it.
    expect(question.textContent ?? "").toMatch(/(^|\s)HIGH(\s|$)/);
  });

  it("shows a MEDIUM question's tier as VISIBLE text, because a MEDIUM reaches this list too", () => {
    renderKg(parse(MEDIUM_IN_BOTH_LISTS));

    const question = screen.getByTestId("lint-dimension-contradictions-kg-question");
    expect(question.textContent ?? "").toMatch(/(^|\s)MEDIUM(\s|$)/);
    expect(question.textContent ?? "").not.toMatch(/(^|\s)HIGH(\s|$)/);
  });

  /*
    THE ACCESSIBLE-NAME PIN, AND WHY IT IS A ROLE QUERY AND NOT A TESTID.

    A testid proves a NODE exists; it says nothing about whether the tier reaches a reader of the
    page by voice, which is the property this change is about. `listitem` does not take its name
    from content, so an element found BY ROLE **and** BY NAME can only be found if the tier made it
    into the row's ACCESSIBLE NAME - and that name is computed from what the row RENDERS (see the
    `aria-labelledby` note in the component), never authored beside it. Both ways of demoting the
    tier back to decoration fail HERE and nowhere else: `aria-hidden` on the token removes it from
    the computed name, and a colour-only token leaves nothing to compute from at all. The message
    and the id are named too, so the match can only be the QUESTION row and never a reported one.
  */
  it("names a question row by voice with its tier: the name is computed from what is RENDERED", () => {
    renderKg(parse(ONE_OF_EACH));

    const high = screen.getByRole("listitem", { name: /HIGH[\s\S]*kgf:41/ });
    expect(high.getAttribute("data-question-id")).toBe("kgf:41");

    cleanup();
    renderKg(parse(MEDIUM_IN_BOTH_LISTS));

    const medium = screen.getByRole("listitem", { name: /MEDIUM[\s\S]*kgf:install-ci/ });
    expect(medium.getAttribute("data-question-id")).toBe("kgf:install-ci");
  });

  it("leaves the reported row exactly as it was: its tier was never the question's problem", () => {
    renderKg(parse(ONE_OF_EACH));

    const reported = screen.getByTestId("lint-dimension-contradictions-kg-reported");
    expect(reported.getAttribute("data-threat")).toBe("MEDIUM");
    expect(reported.className).toBe("dimension__contradictions-row");
    expect(screen.getAllByTestId("lint-dimension-contradictions-kg-reported")).toHaveLength(1);
  });

  it("does not turn the tier into a cap or a filter: every question is still drawn", () => {
    /*
      250 HIGH plus one MEDIUM. A `threat === "HIGH"` gate added here to "make room" for the tier
      would drop the MEDIUM, and a cap would drop the rest: both are the same defect on this list,
      which is why the tier and the no-cap rule are pinned together.
    */
    const questions = [
      ...Array.from({ length: 250 }, (_, index) => ({
        rule: "contradicts-command",
        subject: "install",
        message: `"a${index}" contradicts "b${index}"`,
        threat: "HIGH" as const,
        findingId: `kgf:${index}`,
        token: `res_${index}`,
      })),
      {
        rule: "contradicts-command",
        subject: "install",
        message: '"run npm ci" contradicts "run npm install"',
        threat: "MEDIUM" as const,
        findingId: "kgf:medium",
      },
    ];
    renderKg({ status: "evaluated", questions, reported: [], omittedCount: 0 });

    const rows = screen.getAllByTestId("lint-dimension-contradictions-kg-question");
    expect(rows).toHaveLength(251);
    expect(rows.map((row) => row.getAttribute("data-question-id"))).toEqual(
      questions.map((question) => question.findingId),
    );
    // The tier rode along; it did not decide who is drawn.
    expect(rows.map((row) => row.getAttribute("data-threat"))).toEqual(
      questions.map((question) => question.threat),
    );
  });

  it("offers NO resolve action on a question that carries no handle", () => {
    renderKg(parse(MEDIUM_IN_BOTH_LISTS));

    const block = blockOf();
    expect(block).not.toBeNull();
    /*
      A resolve action, if one is ever added, MUST be gated on `token` presence and NEVER on threat:
      a MEDIUM question arrives with no handle, so a threat-based gate would draw a control that
      resolves nothing. Until that gate exists there is no ACTING control here at all - the only
      control the block draws is a row's anchor into this same document, which navigates and rules
      on nothing.
    */
    expect(
      (block as HTMLElement).querySelectorAll(
        'button, input, select, textarea, form, [role="button"], [contenteditable]',
      ),
    ).toHaveLength(0);
    const links = [...(block as HTMLElement).querySelectorAll("a")];
    expect(links.length).toBeGreaterThan(0);
    for (const link of links) {
      // A LINK, and never a route: in-document, and it lands on a node that exists.
      const id = (link.getAttribute("href") ?? "").slice(1);
      expect((link.getAttribute("href") ?? "").startsWith("#")).toBe(true);
      expect(document.getElementById(id)).not.toBeNull();
    }
  });

  /*
    THE DETAIL ROWS THEMSELVES STILL CARRY NO CONTROL, and the pin for the WHOLE arrangement lives in
    the index suite below, where it can see both sections and every row. What is asserted HERE is
    only that the detail is text: a row that carries a `res_` handle is a row, not a button, and the
    link to it is the row above it - the one the section draws for itself.
  */
  it("keeps the detail rows text-only: the link to them lives in the rows above, no control acts", () => {
    // A fixture that DOES carry a token, so the pin stands exactly where the temptation is.
    renderKg(parse(ONE_OF_EACH));

    const block = blockOf();
    expect(block).not.toBeNull();
    const detail = [
      ...(block as HTMLElement).querySelectorAll<HTMLElement>(
        '[data-testid="lint-dimension-contradictions-kg-question"]',
      ),
      ...(block as HTMLElement).querySelectorAll<HTMLElement>(
        '[data-testid="lint-dimension-contradictions-kg-reported"]',
      ),
    ];
    expect(detail.length).toBeGreaterThan(0);
    const ACTING =
      "button, a, input, select, textarea, form, " +
      '[role="button"], [role="link"], [role="textbox"], [role="searchbox"], ' +
      '[role="combobox"], [role="checkbox"], [role="radio"], [role="switch"], ' +
      '[role="slider"], [role="spinbutton"], [role="menuitem"], [role="option"], ' +
      "[contenteditable], [tabindex]";
    for (const node of detail) expect(node.querySelectorAll(ACTING)).toHaveLength(0);
  });

  /*
    TWO CAPS, TWO NUMBERS, TWO SENTENCES.

    `omittedCount` counts the `reported` page and `omittedQuestions` counts how many MEDIUM
    questions the producer's questions cap withheld. A capped `questions` list drawn bare is a
    truncated list presented as the whole one - the defect this block exists to refuse - so each
    cap gets its own sentence, its own testid and its own numbers, and neither sums the other.
  */
  const QUESTIONS_3 = [
    {
      rule: "contradicts-command",
      subject: "install",
      message: '"a1" contradicts "b1"',
      threat: "HIGH" as const,
      findingId: "kgf:q1",
      token: "res_q1",
    },
    {
      rule: "contradicts-command",
      subject: "install",
      message: '"a2" contradicts "b2"',
      threat: "MEDIUM" as const,
      findingId: "kgf:q2",
    },
    {
      rule: "contradicts-command",
      subject: "install",
      message: '"a3" contradicts "b3"',
      threat: "MEDIUM" as const,
      findingId: "kgf:q3",
    },
  ];

  it("declares the questions cap: 3 shown of 43, in its OWN sentence and its own testid", () => {
    renderKg({
      status: "evaluated",
      questions: QUESTIONS_3,
      reported: [],
      omittedCount: 0,
      omittedQuestions: 40,
    });

    const declared = screen.getByTestId("lint-dimension-contradictions-kg-questions-truncation");
    expect(declared.textContent).toBe(ingestText("lintContradictionsQuestionsTruncated")(3, 40));
    // The declared TOTAL, not the page: 3 shipped and 40 withheld make 43 questions.
    expect(declared.textContent).toContain("3");
    expect(declared.textContent).toContain("43");
    // The reported page omitted nothing, so its own truncation line stays absent.
    expect(screen.queryByTestId("lint-dimension-contradictions-kg-truncation")).toBeNull();
    // And the questions list is still drawn whole, uncapped by this client.
    expect(screen.getAllByTestId("lint-dimension-contradictions-kg-question")).toHaveLength(3);
  });

  it("draws NO truncation line for a questions cap that withheld nothing, because it was measured", () => {
    renderKg({
      status: "evaluated",
      questions: QUESTIONS_3,
      reported: [],
      omittedCount: 0,
      omittedQuestions: 0,
    });

    expect(screen.queryByTestId("lint-dimension-contradictions-kg-questions-truncation")).toBeNull();
    expect(screen.queryByTestId("lint-dimension-contradictions-kg-questions-not-reported")).toBeNull();
  });

  it("declares an ABSENT questions cap as unknown, never as nothing withheld", () => {
    renderKg({ status: "evaluated", questions: QUESTIONS_3, reported: [], omittedCount: 0 });

    const sentence = screen.getByTestId(
      "lint-dimension-contradictions-kg-questions-not-reported",
    ).textContent;
    expect(sentence).toBe(ingestText("lintContradictionsQuestionsNotReported"));
    // It says the payload does not say HOW MANY, and nothing a reader could take as a zero.
    expect(sentence ?? "").toContain("omittedQuestions");
    expect(sentence ?? "").not.toMatch(/cero|ninguna|no se retuvo|se retuvieron 0/i);
    expect(screen.queryByTestId("lint-dimension-contradictions-kg-questions-truncation")).toBeNull();
  });

  it("draws TWO separate truncation lines when both caps withheld something, and sums neither", () => {
    renderKg({
      status: "evaluated",
      questions: QUESTIONS_3,
      reported: [
        { rule: "contradicts-command", subject: "install", message: '"c1" contradicts "d1"', threat: "MEDIUM" },
        { rule: "contradicts-command", subject: "uninstall", message: '"c2" contradicts "d2"', threat: "LOW" },
      ],
      omittedCount: 40,
      omittedQuestions: 40,
    });

    const questionsLine = screen.getByTestId(
      "lint-dimension-contradictions-kg-questions-truncation",
    ).textContent ?? "";
    const reportedLine = screen.getByTestId("lint-dimension-contradictions-kg-truncation").textContent ?? "";

    // Two sentences, two bodies of numbers: 3 of 43 for questions, 2 of 42 for reported.
    expect(questionsLine).toBe(ingestText("lintContradictionsQuestionsTruncated")(3, 40));
    expect(reportedLine).toBe(ingestText("lintContradictionsReportedTruncated")(2, 40));
    expect(questionsLine).not.toBe(reportedLine);
    expect(questionsLine).not.toContain("42");
    expect(reportedLine).not.toContain("43");
    // And the not-reported line is gone: this record DID publish the questions cap.
    expect(screen.queryByTestId("lint-dimension-contradictions-kg-questions-not-reported")).toBeNull();
  });

  /*
    THE NARROW GUARD: A RECORD THAT CONTRADICTS ITSELF ABOUT ITS OWN QUESTIONS CAP.

    `questions: []` beside `omittedQuestions > 0` says the list is empty AND that the cap withheld
    questions from it. A renderer may not draw a favourable conclusion from a record whose own
    fields disagree, so that state is NOT the verified clear: the questions member is drawn as
    unknown/illegible, with the disagreement named. Every other empty-list case keeps today's
    wording byte for byte - `omittedQuestions: 0` is a measured nothing, and an ABSENT one is
    already its own line.

    NO EXISTING RECORD CHANGES: while the producer's cap exceeds zero, an empty `questions` page
    cannot be produced, so this branch is a guard and not a migration.
  */
  it("(guard) refuses the VERIFIED clear when the record's own field says questions were withheld", () => {
    renderKg({
      status: "evaluated",
      questions: [],
      reported: [],
      omittedCount: 0,
      omittedQuestions: 3,
    });

    const text = blockText();
    // No favourable conclusion in either wording, and no `verified` strip at all.
    expect(text).not.toContain(ingestText("lintContradictionsClear"));
    expect(text.toLowerCase()).not.toContain("verificado");
    expect(screen.queryByTestId("lint-dimension-contradictions-kg-strip")).toBeNull();
    // What it renders instead: the contradiction named, on the questions member.
    const selfContradiction = screen.getByTestId(
      "lint-dimension-contradictions-kg-questions-self-contradiction",
    );
    expect(selfContradiction.textContent).toBe(
      ingestText("lintContradictionsQuestionsSelfContradiction"),
    );
    expect(selfContradiction.textContent).toContain("omittedQuestions");
    expect(selfContradiction.textContent).not.toMatch(/\bsin contradicciones\b/i);
  });

  it("(guard) keeps the VERIFIED clear for empty lists with `omittedQuestions: 0`", () => {
    renderKg({
      status: "evaluated",
      questions: [],
      reported: [],
      omittedCount: 0,
      omittedQuestions: 0,
    });

    expect(stripOf()).toBe(ingestText("lintContradictionsClear"));
    expect(
      screen.queryByTestId("lint-dimension-contradictions-kg-questions-self-contradiction"),
    ).toBeNull();
  });

  it("(guard) keeps the VERIFIED clear for empty lists with `omittedQuestions` ABSENT", () => {
    renderKg({ status: "evaluated", questions: [], reported: [], omittedCount: 0 });

    expect(stripOf()).toBe(ingestText("lintContradictionsClear"));
    expect(
      screen.queryByTestId("lint-dimension-contradictions-kg-questions-self-contradiction"),
    ).toBeNull();
  });

  it("(guard) leaves a NON-EMPTY questions page with a declared cap exactly as it was", () => {
    renderKg({
      status: "evaluated",
      questions: QUESTIONS_3,
      reported: [],
      omittedCount: 0,
      omittedQuestions: 3,
    });

    // The truncation line from `c7d3e03`, unchanged, and no self-contradiction node beside it.
    const declared = screen.getByTestId("lint-dimension-contradictions-kg-questions-truncation");
    expect(declared.textContent).toBe(ingestText("lintContradictionsQuestionsTruncated")(3, 3));
    expect(
      screen.queryByTestId("lint-dimension-contradictions-kg-questions-self-contradiction"),
    ).toBeNull();
    expect(blockText()).not.toContain(ingestText("lintContradictionsClear"));
  });
});

// ---------------------------------------------------------------------------
// The KG's index: ONE row per finding above, and the block below is its detail
// ---------------------------------------------------------------------------

/**
 * WHAT THIS SUITE PINS, AND WHY THE SPLIT IS THE POINT
 *
 * The KG's findings were painted in five places and none of them was an index: three tier rows in
 * the box, the findings page in its own block behind its own door, and `questions`/`reported` in a
 * contradictions block further down. A HIGH that lived only in `contradictions.questions[]` DID
 * render - below the tiers, in a third shape - while the list an operator reads as the index sat
 * collapsed somewhere else. Nothing was missing; nothing was together.
 *
 * The rows were then collected into ONE list above both sections, and each row named its surface and
 * carried the tier the wire gave it, ordered by `THREAT_ORDER` (HIGH before MEDIUM). The rows are now
 * drawn INSIDE the section that owns them - the `questions` and `reported` rows in the contradictions
 * block, the `findings` rows in the findings page's own section - and the DETAIL below each list is
 * those rows' expansion and not a second rendering of them: a `questions` row is an ANCHOR to the
 * detail's id, and the detail carries the message that quotes both assertions, the tier's row hook
 * and the token - once. The findings page keeps its own section, its own door and its own counts,
 * because it is a different population and it is not joined to the contradictions block.
 *
 * The pins below are written so each one dies on the defect it exists for: a row per surface instead
 * of per finding, a section named after a tier, a row that copies the detail, a link that lands
 * nowhere, a silently dropped row, a MEDIUM that reads as a HIGH missing a field, an index that
 * moved a number, and - since the split - a row drawn in the section next door.
 */
describe("IngestJobView: the KG's index, one row per finding, and the block below as its detail", () => {
  function dimension(overrides: Partial<DimensionLintState> = {}): DimensionLintState {
    return dimTiers({ findingCount: 0, findingsByThreat: {}, blocked: false, ...overrides }, 0);
  }

  /** The producer's sentence, quoting both assertions - the string a row must NOT copy. */
  const MESSAGE = '"run npm ci" contradicts "run npm install"';

  /** `lint.findingsByDimension.kg`: the producer's PAGE, all three fields present. */
  function page(findings: readonly Record<string, unknown>[], omittedCount = 0) {
    return { findings, truncated: omittedCount > 0, omittedCount };
  }

  function question(overrides: Record<string, unknown> = {}) {
    return {
      rule: "contradicts-command",
      subject: "install",
      message: MESSAGE,
      threat: "MEDIUM",
      findingId: "kgf:install-ci",
      ...overrides,
    };
  }

  function reported(overrides: Record<string, unknown> = {}) {
    return {
      rule: "contradicts-command",
      subject: "install",
      message: MESSAGE,
      threat: "MEDIUM",
      ...overrides,
    };
  }

  function listedFinding(overrides: Record<string, unknown> = {}) {
    return {
      rule: "contradicts-command",
      severity: "warning",
      threat: "MEDIUM",
      message: MESSAGE,
      file: "kg/install.md",
      line: 7,
      ...overrides,
    };
  }

  /**
   * Mount the panel with a KG whose arithmetic CLOSES.
   *
   * `kgCount` is the KG's `findingCount` and it is also the job's total, because the wiki reports
   * zero: the page has to account for exactly that number, and the tier bucket is declared so the
   * reconciliation answers `ok` and the boxes are drawn at all.
   */
  function renderKg({
    questions = [],
    reported: reportedRows = [],
    omittedCount = 0,
    omittedQuestions,
    status = "evaluated",
    pageFindings,
    pageOmitted = 0,
    kgCount = 0,
  }: {
    questions?: readonly Record<string, unknown>[];
    reported?: readonly Record<string, unknown>[];
    omittedCount?: number;
    omittedQuestions?: number;
    status?: string;
    pageFindings?: readonly Record<string, unknown>[];
    pageOmitted?: number;
    kgCount?: number;
  } = {}) {
    const bucket = kgCount > 0 ? ({ MEDIUM: kgCount } as const) : {};
    const kg = {
      findingCount: kgCount,
      findingsByThreat: bucket,
      blocked: false,
      untieredCount: 0,
      contradictions: {
        status,
        questions,
        reported: reportedRows,
        omittedCount,
        ...(omittedQuestions === undefined ? {} : { omittedQuestions }),
      },
    };
    const overrides = {
      findingCount: kgCount,
      findingsByThreat: bucket,
      byDimension: { wiki: dimension(), kg },
      ...(pageFindings === undefined ? {} : { findingsByDimension: { kg: page(pageFindings, pageOmitted) } }),
    };
    return render(
      <IngestJobView
        job={job({ lint: lint(overrides as unknown as Partial<JobLintState>) })}
      />,
    );
  }

  /**
   * The contradictions section's own list - the block's oldest id, and it still names one list.
   *
   * A row lives in the section that expands it, so there are TWO lists and each has its own ids: a
   * query can never read one section's population as the other's.
   */
  function index(): HTMLElement {
    return screen.getByTestId("lint-kg-index-kg");
  }

  function indexRows(): readonly HTMLElement[] {
    return within(index()).getAllByTestId("lint-kg-index-kg-row");
  }

  /** The findings section's own list, inside the page's wrapper. */
  function findingsIndex(): HTMLElement {
    return screen.getByTestId("lint-kg-index-kg-findings");
  }

  function findingsRows(): readonly HTMLElement[] {
    return within(findingsIndex()).getAllByTestId("lint-kg-index-kg-findings-row");
  }

  /** The DETAIL rows the contradictions section draws below its own list: the expansion, not a copy. */
  function contradictionsDetailRows(): readonly HTMLElement[] {
    const block = screen.getByTestId("lint-dimension-contradictions-kg");
    return [
      ...block.querySelectorAll<HTMLElement>(
        '[data-testid="lint-dimension-contradictions-kg-question"]',
      ),
      ...block.querySelectorAll<HTMLElement>(
        '[data-testid="lint-dimension-contradictions-kg-reported"]',
      ),
    ];
  }

  /**
   * The ordinal a `findings` row CARRIES AS TEXT.
   *
   * Read through its own test id and never through the row's `textContent`, because the row also
   * carries the producer's message, the source chip and the handle: a `toContain("#1")` over the
   * whole row would pass on a row that repeats the number in a chip and names nothing.
   */
  function ordinalOf(row: HTMLElement): string | null {
    return (
      row.querySelector<HTMLElement>('[data-testid="lint-kg-index-kg-findings-ordinal"]')
        ?.textContent ?? null
    );
  }

  it("draws ONE row per finding from all three surfaces, each inside the section that owns it", () => {
    renderKg({ questions: [question()], reported: [reported()], pageFindings: [listedFinding()], kgCount: 1 });

    // Three surfaces, three rows - and every row is in the section that expands it, never in both.
    const contradictions = indexRows();
    const page = findingsRows();
    expect(contradictions.map((row) => row.getAttribute("data-source"))).toEqual([
      "questions",
      "reported",
    ]);
    expect(page.map((row) => row.getAttribute("data-source"))).toEqual(["findings"]);
    // The population is counted PER SOURCE, and each count is stated where its rows live.
    expect([...index().querySelectorAll("[data-source-count]")].map((node) => node.textContent)).toEqual([
      ingestText("lintKgIndexCountBySource")("questions", 1),
      ingestText("lintKgIndexCountBySource")("reported", 1),
    ]);
    expect(
      [...findingsIndex().querySelectorAll("[data-source-count]")].map((node) => node.textContent),
    ).toEqual([ingestText("lintKgIndexCountBySource")("findings", 1)]);
    // The label is VISIBLE, and it is the wire's own token, not a translation of it.
    expect(
      contradictions.map((row) => within(row).getByTestId("lint-kg-index-kg-source").textContent),
    ).toEqual([
      ingestText("lintKgIndexSource")("questions"),
      ingestText("lintKgIndexSource")("reported"),
    ]);
    expect(within(page[0] as HTMLElement).getByTestId("lint-kg-index-kg-findings-source").textContent).toBe(
      ingestText("lintKgIndexSource")("findings"),
    );
  });

  it("orders the rows HIGH before MEDIUM through `THREAT_ORDER`, and names no section after a tier", () => {
    // Arrival order is MEDIUM first: the ORDER is the list's, not the payload's.
    renderKg({
      questions: [
        question(),
        question({ findingId: "kgf:blocking", threat: "HIGH", token: "res_9f2", message: '"a" contradicts "b"' }),
      ],
    });

    expect(indexRows().map((row) => row.getAttribute("data-threat"))).toEqual(["HIGH", "MEDIUM"]);
    // ONE list and ONE heading per section: a heading named HIGH or MEDIUM would be a second owner
    // of a row-level fact, and two owners drift.
    expect(index().querySelectorAll("ul")).toHaveLength(1);
    expect(index().querySelectorAll("h4, h5")).toHaveLength(1);
    // No findings row was published, so that section draws no list at all - never an empty one.
    expect(screen.queryByTestId("lint-kg-index-kg-findings")).toBeNull();
  });

  it("POINTS at the detail instead of copying it: the message lives in the block below, once", () => {
    renderKg({ questions: [question()], reported: [reported()], pageFindings: [listedFinding()], kgCount: 1 });

    // The prose a finding is made of is NOT in the index: the row carries identity, source and tier.
    expect(index().textContent ?? "").not.toContain(MESSAGE);
    // Every link lands on a node that EXISTS, and the question's link lands on the detail itself.
    const links = [...index().querySelectorAll("a[href^='#']")];
    // TWO links for three rows: the `findings` row is a LABEL, not a door (see the ordinal test).
    expect(links).toHaveLength(2);
    for (const link of links) {
      const id = (link.getAttribute("href") ?? "").slice(1);
      expect(document.getElementById(id)).not.toBeNull();
    }
    const detail = screen.getByTestId("lint-dimension-contradictions-kg-question");
    expect((links[0] as HTMLAnchorElement).getAttribute("href")).toBe(`#${detail.id}`);
    expect(detail.textContent).toContain(MESSAGE);
  });

  it("links by `findingId` where the wire has one, and by source + ordinal where it does not", () => {
    renderKg({
      questions: [question(), question({ findingId: "kgf:other", message: '"x" contradicts "y"' })],
      reported: [reported({ message: '"c" contradicts "d"' })],
    });

    const rows = indexRows();
    // The wire's ids are the keys, and the row is CALLED by the id it will be answered by.
    expect(rows.map((row) => row.getAttribute("data-detail-key"))).toEqual([
      "question:kgf:install-ci",
      "question:kgf:other",
      "reported:0",
    ]);
    // The ordinal arm is INTERIM, and it says so in its own words instead of pretending to be an id.
    expect(rows.map((row) => within(row).getByTestId("lint-kg-index-kg-link").textContent)).toEqual([
      "kgf:install-ci",
      "kgf:other",
      ingestText("lintKgIndexOrdinalIdentity")("reported", 1),
    ]);
    // Every index row and every detail node are matched: no row points at a key the detail lost.
    for (const row of rows) {
      const detailId = within(row).getByTestId("lint-kg-index-kg-link").getAttribute("href") ?? "";
      expect(document.getElementById(detailId.slice(1))?.getAttribute("data-detail-key")).toBe(
        row.getAttribute("data-detail-key"),
      );
    }
  });

  it("draws the same MEDIUM on two surfaces as TWO rows, drops none, and explains it once", () => {
    // The MEDIUM arrives on `questions[]` AND on `reported[]` by design: one finding, two surfaces.
    renderKg({ questions: [question()], reported: [reported()], pageFindings: [listedFinding()], kgCount: 1 });

    const rows = indexRows();
    // NO TEXT-BASED DEDUPE: dropping a row by its message would delete the surface that sent it.
    expect(rows).toHaveLength(2);
    // The page's row is the third one, and it is in ITS section: the split moves rows, it drops none.
    expect(findingsRows()).toHaveLength(1);
    // What makes it read as one finding reported twice is the SOURCE, visible on every row.
    expect(rows.map((row) => row.getAttribute("data-source"))).toEqual(["questions", "reported"]);
    // The explanation lives with the rows it explains: the two surfaces that share a sentence.
    const explained = within(index()).getByTestId("lint-kg-index-kg-duplicate");
    expect(explained.textContent).toBe(ingestText("lintKgIndexDuplicate"));
    // It says a finding informed by two surfaces is ONE finding, and names no row.
    expect(explained.textContent).not.toContain("kgf:install-ci");
    expect(explained.textContent).not.toContain(MESSAGE);
    // A single row has nothing to explain, so its own section says nothing about repetition.
    expect(within(findingsIndex()).queryByTestId("lint-kg-index-kg-findings-duplicate")).toBeNull();
  });

  it("collapses rows that share a `findingId`, and only those", () => {
    // Two questions, one id: one finding published twice, so ONE row - and the collapse is declared.
    renderKg({
      questions: [question(), question({ message: '"other" contradicts "pair"' })],
    });
    expect(indexRows()).toHaveLength(1);
    expect(within(index()).getAllByTestId("lint-kg-index-kg-duplicate")).toHaveLength(1);
    // The block below still draws what the payload published: the index collapses, the wire does not.
    expect(screen.getAllByTestId("lint-dimension-contradictions-kg-question")).toHaveLength(2);

    cleanup();

    // Two questions, two ids, ONE sentence: two findings that quote the same assertions.
    renderKg({
      questions: [question(), question({ findingId: "kgf:second" })],
    });
    expect(indexRows()).toHaveLength(2);
    // The repetition is NOTICED and explained; nothing is merged.
    expect(within(index()).getAllByTestId("lint-kg-index-kg-duplicate")).toHaveLength(1);
  });

  it("draws no explanation when nothing repeats", () => {
    renderKg({ questions: [question()] });

    expect(indexRows()).toHaveLength(1);
    expect(within(index()).queryByTestId("lint-kg-index-kg-duplicate")).toBeNull();
  });

  it("keeps a HIGH that lives only in `questions[]`: a labelled row, and its detail below", () => {
    renderKg({
      questions: [
        question({ findingId: "kgf:41", threat: "HIGH", token: "res_9f2", message: '"a" contradicts "b"' }),
      ],
    });

    const row = indexRows()[0] as HTMLElement;
    expect(row.getAttribute("data-source")).toBe("questions");
    expect(row.getAttribute("data-threat")).toBe("HIGH");
    expect(row.textContent).toContain("kgf:41");
    // The detail it points at carries the tier, the token and the message - once.
    const detail = screen.getByTestId("lint-dimension-contradictions-kg-question");
    expect(row.querySelector("a")?.getAttribute("href")).toBe(`#${detail.id}`);
    expect(detail.getAttribute("data-threat")).toBe("HIGH");
    expect(detail.textContent).toContain("res_9f2");
  });

  it("separates a HIGH row from a MEDIUM row, so the missing handle reads as INTENDED", () => {
    renderKg({
      questions: [
        question({
          findingId: "kgf:blocking",
          threat: "HIGH",
          token: "res_9f2",
          message: '"a" contradicts "b"',
        }),
        question(),
      ],
    });

    const [high, medium] = indexRows() as [HTMLElement, HTMLElement];
    // A HIGH carries the handle it was given, marked as the handle it is.
    expect(high.getAttribute("data-handle")).toBe("present");
    expect(within(high).getByTestId("lint-kg-index-kg-handle").textContent).toBe(
      ingestText("lintKgIndexHandle")("res_9f2"),
    );
    // A MEDIUM declares its absence in words: no reader can take it for a field that failed to draw.
    expect(medium.getAttribute("data-handle")).toBe("absent");
    expect(within(medium).getByTestId("lint-kg-index-kg-handle").textContent).toBe(
      ingestText("lintKgIndexInformational"),
    );
    expect(within(medium).getByTestId("lint-kg-index-kg-handle").textContent).not.toBe("");
    // And the rule is stated once, above the rows, instead of being inferred from the two shapes.
    expect(within(index()).getByTestId("lint-kg-index-kg-legend").textContent).toBe(
      ingestText("lintKgIndexLegend"),
    );
  });

  it("declares a HIGH with NO handle instead of leaving the column blank", () => {
    // The token is ABSENT once a human answered, and the question is still listed.
    renderKg({ questions: [question({ threat: "HIGH", findingId: "kgf:answered" })] });

    const row = indexRows()[0] as HTMLElement;
    expect(row.getAttribute("data-threat")).toBe("HIGH");
    expect(row.getAttribute("data-handle")).toBe("absent");
    expect(within(row).getByTestId("lint-kg-index-kg-handle").textContent).toBe(
      ingestText("lintKgIndexHandleAbsent"),
    );
  });

  it("draws the index and the detail OPEN by default, and leaves the page to its own door", () => {
    renderKg({ questions: [question()], pageFindings: [listedFinding()], kgCount: 1 });

    // No click anywhere: each section's row list and the detail it expands are in the DOM on mount.
    expect(indexRows()).toHaveLength(1);
    expect(findingsRows()).toHaveLength(1);
    expect(screen.getByTestId("lint-dimension-contradictions-kg-question")).toBeDefined();
    // The findings page's PRODUCER rows are its own population: they stay behind ITS control.
    expect(screen.queryAllByTestId("lint-dimension-findings-row")).toHaveLength(0);
    expect(screen.getByTestId("lint-dimension-findings-kg-toggle")).toBeDefined();
    fireEvent.click(screen.getByTestId("lint-dimension-findings-kg-toggle"));
    expect(screen.getAllByTestId("lint-dimension-findings-row")).toHaveLength(1);
  });

  /*
    THE INERTNESS PIN, RE-SCOPED AND NOT DELETED.

    It used to say "no control at all may enter this block", and that wording was a stand-in for the
    real rule: what must never exist is a control that ACTS on a finding. A HIGH is a refusal whose
    ruling does NOT resume the run - `token` is a handle on a run that is already over - so a
    resolve/answer/submit control would invent a producer that resumes on an answer. Navigating to
    the detail is not acting, so a LINK is allowed, and a disclosure would be allowed too (it would
    have to declare `aria-expanded`, which is what tells the two apart). Everything that edits,
    submits or pretends to rule is still red.
  */
  it("draws no control that ACTS on a finding: a link to the detail is allowed, a ruling is not", () => {
    // A fixture that DOES carry a token, so the pin stands exactly where the temptation is.
    renderKg({
      questions: [question({ threat: "HIGH", token: "res_9f2" })],
      reported: [reported()],
      pageFindings: [listedFinding()],
      kgCount: 1,
    });

    const scope = [
      index(),
      findingsIndex(),
      screen.getByTestId("lint-dimension-contradictions-kg"),
      screen.getByTestId("lint-dimension-box-kg"),
    ];
    const ACTING =
      "form, input, select, textarea, [contenteditable], " +
      '[role="button"], [role="textbox"], [role="searchbox"], [role="combobox"], ' +
      '[role="checkbox"], [role="radio"], [role="switch"], [role="slider"], ' +
      '[role="spinbutton"], [role="menuitem"], [role="option"]';
    for (const section of scope) {
      expect(section.querySelectorAll(ACTING)).toHaveLength(0);
    }

    // A button may exist only as a pure DISCLOSURE: it says what it opens, and nothing else. That is
    // the whole difference between a door that reveals a finding and a door that rules on one.
    for (const section of scope) {
      for (const button of section.querySelectorAll("button")) {
        expect(button.getAttribute("aria-expanded")).not.toBeNull();
        expect(button.getAttribute("aria-controls")).not.toBeNull();
      }
    }

    // The one kind of control here is a link INTO THIS DOCUMENT, never a route and never a request.
    // Both sections are read: a row's anchor is allowed wherever its section draws it.
    for (const section of [index(), findingsIndex()]) {
      for (const link of section.querySelectorAll("a")) {
        expect((link.getAttribute("href") ?? "").startsWith("#")).toBe(true);
      }
    }
    expect([...index().querySelectorAll("a")].length).toBeGreaterThan(0);
    // The section that holds the page's rows draws NO anchor at all: those rows are labels.
    expect(findingsIndex().querySelectorAll("a")).toHaveLength(0);

    // The handle is drawn and NEVER wired: the token's own node is text, and it is in the block.
    const detail = screen.getByTestId("lint-dimension-contradictions-kg");
    expect(detail.querySelector(".dimension__contradictions-token")?.textContent).toBe("res_9f2");
    for (const row of contradictionsDetailRows()) {
      expect(row.querySelectorAll("button, a, [tabindex]")).toHaveLength(0);
    }
  });

  it("changes NO count: the box's numbers and `lintReconciliation` answer the same with and without the index", () => {
    const read = (withContradictions: boolean) => {
      const kg = {
        findingCount: 1,
        findingsByThreat: { MEDIUM: 1 },
        blocked: false,
        untieredCount: 0,
        ...(withContradictions
          ? {
              contradictions: {
                status: "evaluated",
                questions: [question()],
                reported: [reported()],
                omittedCount: 0,
              },
            }
          : {}),
      };
      const payload = lint({
        findingCount: 1,
        findingsByThreat: { MEDIUM: 1 },
        byDimension: { wiki: dimension(), kg },
        findingsByDimension: { kg: page([listedFinding()]) },
      } as unknown as Partial<JobLintState>);
      const built = job({ lint: payload });
      render(<IngestJobView job={built} />);
      const rendered = [
        screen.getByTestId("lint-dimension-sentence-kg").textContent,
        ...["HIGH", "MEDIUM", "LOW"].map(
          (threat) => screen.queryByTestId(`lint-dimension-threat-kg-${threat}`)?.textContent ?? null,
        ),
        screen.queryByTestId("lint-dimension-untiered-kg")?.textContent ?? null,
        screen.queryByTestId("lint-dimension-mismatch") === null,
        screen.queryByTestId("lint-dimension-incomplete") === null,
        // ONE counter per tier: the index adds no second counter and rewrites none.
        screen.getAllByTestId("lint-dimension-threat-kg-MEDIUM").length,
      ];
      cleanup();
      return { rendered, reconciliation: lintReconciliation(built) };
    };

    const withIndex = read(true);
    const withoutIndex = read(false);
    // The SAME payload numbers, byte for byte, whether the index draws rows or not.
    expect(withIndex.rendered).toEqual(withoutIndex.rendered);
    // And the reconciliation the box is gated on was not moved either.
    expect(withIndex.reconciliation).toEqual(withoutIndex.reconciliation);
  });

  it("draws no index at all when the KG published nothing to point at", () => {
    renderKg();

    // Neither section draws a list: a section with no rows is not drawn as an empty one.
    expect(screen.queryByTestId("lint-kg-index-kg")).toBeNull();
    expect(screen.queryByTestId("lint-kg-index-kg-findings")).toBeNull();
    // The contradictions block still answers for itself: its verdict is not the index's.
    expect(screen.getByTestId("lint-dimension-contradictions-kg-strip").textContent).toBe(
      ingestText("lintContradictionsClear"),
    );
  });

  /*
    THE ROW IS A LABEL, NOT A DOOR.

    A `findings` row used to be an ANCHOR, and every one of them pointed at the SAME node: the page's
    own section. A real job draws 73 of those rows, so the index drew 73 controls to ONE destination
    - and the destination was the section the reader was already standing in front of, whose own
    control already says `ver findings (73)`. The page publishes no per-row node and no `findingId`,
    so the row can say WHERE the finding sits and nothing more: the ordinal, as TEXT. The section
    keeps its own door, and the row keeps its source, its tier and its handle.
  */
  it("labels a findings row with its ordinal as text, and draws no door to the shared section", () => {
    renderKg({
      pageFindings: [listedFinding(), listedFinding({ message: '"x" contradicts "y"' })],
      kgCount: 2,
    });

    // The rows live in the findings section - the one whose page they belong to - and nowhere else.
    const rows = findingsRows();
    expect(rows).toHaveLength(2);
    expect(screen.queryByTestId("lint-kg-index-kg")).toBeNull();
    // 1-based and READ OFF THE RENDER ORDER, not a constant: `#1` then `#2`.
    expect(rows.map(ordinalOf)).toEqual(["#1", "#2"]);
    // NO DOOR, and not merely a door that leads somewhere else: the row holds no anchor at all, and
    // in particular none pointing at the one node all of them used to share.
    for (const row of rows) {
      expect(row.querySelectorAll("a")).toHaveLength(0);
      expect(row.querySelector('a[href="#lint-dimension-page-findings-kg"]')).toBeNull();
    }
    // EVERYTHING ELSE ON THE ROW IS UNCHANGED: source, tier chip and the MEDIUM's absent handle.
    const first = rows[0] as HTMLElement;
    expect(within(first).getByTestId("lint-kg-index-kg-findings-source").textContent).toBe(
      ingestText("lintKgIndexSource")("findings"),
    );
    expect(
      within(first).getByTestId("lint-kg-index-kg-findings-tier").getAttribute("data-threat"),
    ).toBe("MEDIUM");
    expect(within(first).getByTestId("lint-kg-index-kg-findings-handle").textContent).toBe(
      ingestText("lintKgIndexInformational"),
    );
    // And the header still states the page's own population, in the wire's own words - as ITS number.
    expect(within(findingsIndex()).getByTestId("lint-kg-index-kg-findings-count").textContent).toBe(
      ingestText("lintKgIndexCountBySource")("findings", 2),
    );
  });

  /*
    A REAL NODE IS NOT A VISIBLE NODE.

    The findings page's wrapper is in the DOM on mount; the page inside it is behind its own control,
    which starts closed. A `findings` index row therefore names a section whose CONTENT is not on
    screen, and the marker below is the row saying so while it is true. The door is the section's own
    control - the row is a label and holds no anchor - and the marker is read off that control's
    state, which is why it disappears the moment the section opens and never becomes a permanent
    badge.
  */
  it("names the section that accounts for a findings row, and leaves the only door to it open", () => {
    renderKg({ questions: [question()], pageFindings: [listedFinding()], kgCount: 1 });

    const toggle = screen.getByTestId("lint-dimension-findings-kg-toggle");
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    // Closed is ABSENT, not hidden: the rows the row belongs to are not in the DOM yet.
    expect(screen.queryAllByTestId("lint-dimension-findings-row")).toHaveLength(0);

    // The row is INSIDE the very section it names: the wrapper holds its list.
    const row = findingsRows()[0] as HTMLElement;
    expect(row.getAttribute("data-source")).toBe("findings");
    expect((document.getElementById("lint-dimension-page-findings-kg") as HTMLElement).contains(row)).toBe(
      true,
    );
    // THE ROW NAMES a node that EXISTS, and that node carries the very key the row declares.
    const detail = document.getElementById("lint-dimension-page-findings-kg");
    expect(detail).not.toBeNull();
    expect(detail?.getAttribute("data-detail-key")).toBe(
      (row as HTMLElement).getAttribute("data-detail-key"),
    );
    // AND THE DOOR IS THE SECTION'S OWN: the row holds no anchor, so the only way in is the control
    // whose state the marker above reads.
    expect(row.querySelector("a")).toBeNull();
    fireEvent.click(toggle);

    // THE SECTION'S OWN CONTROL reports it: it is the only owner of "is it open".
    expect(screen.getByTestId("lint-dimension-findings-kg-toggle").getAttribute("aria-expanded")).toBe(
      "true",
    );
    // And what the door was hiding is drawn now.
    expect(screen.getAllByTestId("lint-dimension-findings-row")).toHaveLength(1);
  });

  /*
    THE ROW IS A ROW, NOT A SENTENCE ABOUT THE SECTION.

    A real job draws 232 `findings` rows, and the collapsed-section marker used to be drawn on EVERY
    ONE of them: the same sentence 232 times, for a fact that holds once for the whole list. So the
    row carries none of it - no marker phrasing in its text, no collapsed-state node inside it - and
    the section states it at most once, beside the control that owns the state.

    BOTH HALVES ARE ASSERTED, because removing the marker and forgetting to keep it anywhere would
    pass a test that only forbids it on the row: the reader still has to be told, once, that the
    detail they are looking for is behind a closed control.
  */
  it("keeps the collapsed-section marker off the rows and states it at most once for the section", async () => {
    renderKg({
      questions: [question()],
      pageFindings: [listedFinding(), listedFinding()],
      kgCount: 2,
    });

    const rows = findingsRows();
    expect(rows.length).toBeGreaterThan(1);
    rows.forEach((row) => {
      // (1) THE MARKER PHRASING IS NOT IN THE ROW'S TEXT - 232 rows cannot repeat one sentence.
      expect(row.textContent ?? "").not.toContain(ingestText("lintKgIndexCollapsedMarker"));
      // (2) AND NO COLLAPSED-STATE NODE IS INSIDE THE ROW: scoped to the ROW, never the section.
      expect(row.querySelector('[data-testid$="-collapsed"]')).toBeNull();
    });

    // (3) THE SECTION SAYS IT, ONCE, WHILE THE SECTION IS CLOSED.
    expect(
      screen.getAllByTestId("lint-kg-index-kg-findings-collapsed").length,
    ).toBeLessThanOrEqual(1);
    expect(screen.getByTestId("lint-kg-index-kg-findings-collapsed").textContent).toBe(
      ingestText("lintKgIndexCollapsedMarker"),
    );

    // (4) AND IT GOES WHEN THE SECTION OPENS: the state is the control's, not the row's.
    fireEvent.click(screen.getByTestId("lint-dimension-findings-kg-toggle"));
    await waitFor(() => {
      expect(screen.queryAllByTestId("lint-kg-index-kg-findings-collapsed")).toHaveLength(0);
    });
  });

  /*
    THE MARKER'S STATE IS READ FROM THE SECTION'S CONTROL BY IDENTITY, NOT BY ATTRIBUTE.

    `useSectionOpen` resolves the control with `[data-testid=...]`, and it used to be the anchor's
    mechanism that did so with a loose `[aria-expanded]`: a dependency on DOM neighbours the reader
    does not own, where the first collapsible control anyone rendered inside that section would be
    the one read. This fixture puts exactly such a control inside the section and FIRST in document
    order, so a loose attribute selector reads the decoy and never sees the section open.

    THE THREE FACTS ARE READ IN THE ONLY ORDER THAT MEANS ANYTHING: the marker was there, the
    section's control opened, and the decoy was touched by nobody. (1) is what makes (3) a fact
    rather than an absence - "the decoy was not clicked" would also pass if nothing had happened.
  */
  it("reads the section's own control for the marker, not a decoy inside it that also says aria-expanded", async () => {
    renderKg({ pageFindings: [listedFinding()], kgCount: 1 });

    const section = document.getElementById("lint-dimension-page-findings-kg") as HTMLElement;
    expect(section).not.toBeNull();
    const decoy = document.createElement("button");
    decoy.setAttribute("type", "button");
    decoy.setAttribute("aria-expanded", "false");
    decoy.setAttribute("data-testid", "decoy-collapsible");
    decoy.addEventListener("click", () => decoy.setAttribute("aria-expanded", "true"));
    section.prepend(decoy);

    // (1) THE MARKER IS THERE, read off the section's own control and not off the decoy. It is the
    // SECTION's marker, so it is read from the section's index and not from a row.
    expect(within(findingsIndex()).getByTestId("lint-kg-index-kg-findings-collapsed")).toBeDefined();

    fireEvent.click(screen.getByTestId("lint-dimension-findings-kg-toggle"));

    // (2) THE SECTION'S OWN CONTROL opened, and the state it reports reaches the marker.
    await waitFor(() => {
      expect(within(findingsIndex()).queryByTestId("lint-kg-index-kg-findings-collapsed")).toBeNull();
    });
    // (3) THE DECOY IS UNTOUCHED, read off its own attribute and not off a spy.
    expect(decoy.getAttribute("aria-expanded")).toBe("false");
  });

  it("states a collapsed section once, in its header, and stops once the section is open", async () => {
    renderKg({ pageFindings: [listedFinding()], kgCount: 1 });

    const marker = within(findingsIndex()).getByTestId("lint-kg-index-kg-findings-collapsed");
    expect(marker.textContent).toBe(ingestText("lintKgIndexCollapsedMarker"));
    // ONCE FOR THE SECTION, never once per row: the marker sits outside the list of rows.
    expect(marker.closest('[data-testid="lint-kg-index-kg-findings-row"]')).toBeNull();
    expect(findingsRows().length).toBeGreaterThan(0);

    // OPENED BY THE SECTION'S OWN CONTROL: there is ONE source of truth for "is it open", and this
    // marker is read off it, so it goes when the section goes.
    fireEvent.click(screen.getByTestId("lint-dimension-findings-kg-toggle"));
    await waitFor(() => {
      expect(within(findingsIndex()).queryByTestId("lint-kg-index-kg-findings-collapsed")).toBeNull();
    });
  });

  it("leaves a row alone when its detail is already visible: no marker, and the click still lands", () => {
    renderKg({ questions: [question()] });

    const row = indexRows()[0] as HTMLElement;
    expect(row.getAttribute("data-source")).toBe("questions");
    // Its detail is text on the page from mount, so there is nothing to warn about and nothing to open.
    expect(within(row).queryByTestId("lint-kg-index-kg-collapsed")).toBeNull();

    const link = within(row).getByTestId("lint-kg-index-kg-link");
    fireEvent.click(link);
    const detail = document.getElementById((link.getAttribute("href") ?? "").slice(1));
    expect(detail).not.toBeNull();
    expect(detail?.getAttribute("data-detail-key")).toBe(row.getAttribute("data-detail-key"));
  });

  /*
    SCANNABLE, NOT TRUNCATED.

    `questions[]` is uncapped on purpose: 250 HIGH rows is the honest picture of a job with 250 blocking
    questions, and hiding rows to look tidy would hide the one thing that must never be hidden. So the
    list is made scannable - a sticky header that states the count, one ordered list, the tier on every
    row - and the 250-row case is asserted as 250 rows RENDERED, which is the pin a cap of any size dies
    on.
  */
  it("states the count at the top, in a sticky header, and caps nothing: 250 rows draw 250 rows", () => {
    const many = Array.from({ length: 250 }, (_unused, position) =>
      listedFinding({ message: `"run a${position}" contradicts "run b${position}"` }),
    );
    renderKg({ pageFindings: many, kgCount: 250 });

    const header = findingsIndex().querySelector(".kg-index__header");
    expect(header).not.toBeNull();
    // The header is the FIRST thing in the list, and the heading and the count are both inside it.
    expect(findingsIndex().firstElementChild).toBe(header);
    expect(header?.querySelector(".kg-index__title")).not.toBeNull();

    const rows = findingsRows();
    const count = within(findingsIndex()).getByTestId("lint-kg-index-kg-findings-count");
    expect(header?.contains(count)).toBe(true);
    // NO CAP: the count is the number of rows RENDERED, stated per surface and never as a total.
    expect(rows).toHaveLength(250);
    expect(count.textContent).toContain(String(rows.length));
    expect(count.textContent).toBe(ingestText("lintKgIndexCountBySource")("findings", 250));
    // Nothing is declared as withheld, because nothing is: no truncation sentence anywhere here.
    expect(findingsIndex().textContent ?? "").not.toMatch(/mostrando|omitid|truncad/i);
    // And it STICKS: the declaration is inline precisely so this pin can exist - jsdom applies no
    // external stylesheet, so a rule in `styles.css` would be a claim no test could contradict.
    expect((header as HTMLElement).style.position).toBe("sticky");
    expect((header as HTMLElement).style.top).toBe("0px");
  });

  /*
    EVERY ROW LIVES IN ITS OWN SECTION.

    The rows were ONE list above both sections that expand them: a `questions` row, a `reported` row
    and a page row sat in the same `<ul>`, and the section each one belongs to was drawn somewhere
    else on the screen. The split is WHERE a row lives and not what a row says, so these pins are
    written against the SECTION CONTAINER - the row is looked for INSIDE the section that owns it.

    AND THE SELECTOR IS NOT A BLOCK'S TEST ID, on purpose: `[data-source][data-detail-key]` is the
    marker of an index row wherever a block draws it, so a query that comes back empty says "no row
    of this section is in its section" instead of "this build stopped naming a node" - the second
    would be a missing id wearing the first's failure.
  */
  function indexedRowsIn(section: HTMLElement): readonly HTMLElement[] {
    return [...section.querySelectorAll<HTMLElement>("[data-source][data-detail-key]")];
  }

  /** The findings page's own section: the wrapper the page's detail key names. */
  function findingsSection(): HTMLElement {
    const section = document.getElementById("lint-dimension-page-findings-kg");
    expect(section).not.toBeNull();
    return section as HTMLElement;
  }

  function contradictionsSection(): HTMLElement {
    return screen.getByTestId("lint-dimension-contradictions-kg");
  }

  it("renders a contradictions row INSIDE the contradictions section", () => {
    renderKg({ questions: [question()] });

    // The row that belongs to this section is IN it, and it is the only one there.
    expect(indexedRowsIn(contradictionsSection()).map((row) => row.getAttribute("data-source"))).toEqual([
      "questions",
    ]);
    expect(findingsSection().querySelectorAll("[data-source][data-detail-key]")).toHaveLength(0);
  });

  it("renders a findings row INSIDE the findings section, and NOT inside the contradictions one", () => {
    renderKg({ pageFindings: [listedFinding()], kgCount: 1 });

    expect(indexedRowsIn(findingsSection()).map((row) => row.getAttribute("data-source"))).toEqual([
      "findings",
    ]);
    expect(indexedRowsIn(contradictionsSection())).toHaveLength(0);
  });

  it("states, in EACH section, a count per surface equal to the rows that section holds", () => {
    renderKg({
      questions: [question()],
      reported: [reported()],
      pageFindings: [listedFinding(), listedFinding({ message: '"x" contradicts "y"' })],
      kgCount: 2,
    });

    /*
      What one section DECLARES about a surface, beside what it actually HOLDS of it. Equal, or the
      section is lying about its own population - and the number is the SURFACE'S OWN: the two
      surfaces that hold one finding each declare 1 and 1, never the 2 they add up to, because a
      total over surfaces counts a single finding twice (see the block's own no-total pin).
    */
    const declared = (section: HTMLElement, source: "questions" | "reported" | "findings") => {
      const held = indexedRowsIn(section).filter(
        (row) => row.getAttribute("data-source") === source,
      ).length;
      const node = section.querySelector<HTMLElement>(`[data-source-count="${source}"]`);
      return { declared: node?.textContent ?? null, held };
    };
    const expected = (source: "questions" | "reported" | "findings", held: number) => ({
      declared: ingestText("lintKgIndexCountBySource")(source, held),
      held,
    });
    expect(declared(contradictionsSection(), "questions")).toEqual(expected("questions", 1));
    expect(declared(contradictionsSection(), "reported")).toEqual(expected("reported", 1));
    expect(declared(findingsSection(), "findings")).toEqual(expected("findings", 2));
    // NOTHING SUMS THEM: no node states the 4 rows the two sections hold between them, and no node
    // states the 2 rows the contradictions section holds either.
    const stated = [...document.querySelectorAll<HTMLElement>("[data-row-count]")].map((node) =>
      node.getAttribute("data-row-count"),
    );
    expect(stated).toEqual([]);
  });
});

describe("IngestJobView: the dimension's own untieredCount, DECLARED beside the rows", () => {
  function dim(overrides: Partial<DimensionLintState> = {}): DimensionLintState {
    return dimTiers({ findingCount: 0, findingsByThreat: {}, blocked: false, ...overrides }, 0);
  }

  /**
   * A job whose arithmetic CLOSES, with the KG publishing 12 findings of which 2 carry no tier.
   *
   * `findingsByDimension` is absent on purpose: the producer's page is paginated, so the rows for
   * those 2 findings are exactly what the reader does NOT have here.
   */
  function kgWithUntiered(untieredCount: number): JobLintState {
    const tiered = 12 - untieredCount;
    return lint({
      findingCount: 12,
      findingsByThreat: { HIGH: tiered },
      untieredCount,
      byDimension: {
        wiki: dim(),
        kg: dimTiers(
          { findingCount: 12, findingsByThreat: { HIGH: tiered }, blocked: false },
          untieredCount,
        ),
      },
    });
  }

  it("states the dimension's untiered count as a declared count, separate from the rows", () => {
    render(<IngestJobView job={job({ lint: kgWithUntiered(2) })} />);

    const declared = screen.getByTestId("lint-dimension-untiered-kg");
    expect(declared.textContent).toBe(ingestText("lintDimensionUntieredDeclared")(2));
    expect(declared.textContent).toBe("2 sin tier");
    // SEPARATE FROM THE ROWS: the tier rows above it are the payload's, and they do not carry it.
    expect(screen.getByTestId("lint-dimension-threat-kg-HIGH").textContent).toBe(
      ingestText("threatRow")("HIGH", 10),
    );
    // It is visible even though no page carried rows for those two findings.
    expect(screen.queryByTestId("lint-dimension-findings-kg")).toBeNull();
  });

  it("draws the declared zero too, because a measured zero is not an absence", () => {
    render(<IngestJobView job={job({ lint: kgWithUntiered(0) })} />);

    expect(screen.getByTestId("lint-dimension-untiered-kg").textContent).toBe("0 sin tier");
  });

  it("draws no declared line on a box that found nothing, where no untiered count can live", () => {
    // A dimension with no findings cannot have untiered ones, and `found-nothing` has no field to
    // carry the number: the reader declares that contradiction unreadable, so nothing to draw here.
    render(
      <IngestJobView
        job={job({ lint: lint({ findingCount: 0, byDimension: { wiki: dim(), kg: dim() } }) })}
      />,
    );

    expect(screen.getByTestId("lint-dimension-box-kg").getAttribute("data-lint-box")).toBe(
      "found-nothing",
    );
    expect(screen.queryByTestId("lint-dimension-untiered-kg")).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// Three absences the panel used to answer with a crash, a wrong subject, or a lie
// ---------------------------------------------------------------------------

/**
 * WHAT THESE THREE CASES ARE FOR
 *
 * A 19-member absence audit found three defects on this surface, and each one is a different way
 * of answering a question the payload never asked:
 *
 *   1. an absent `findingsByThreat` while the job reports findings CRASHED the whole panel - the
 *      strip read its counts off the raw key instead of the guarded reading, so
 *      `state.findingsByThreat[threat]` met `undefined`;
 *   2. a mismatch on ONE DIMENSION was stated with the JOB as its subject, so the sentence named
 *      the wrong body for the numbers beside it;
 *   3. a dimension with NO ENTRY was arithmetised as a zero, which turned "an entry is missing"
 *      into "the counts contradict each other" and made the honest sentence unreachable.
 */
describe("IngestJobView: absent members are declared, and a sentence names its own subject", () => {
  function dim(overrides: Partial<DimensionLintState> = {}): DimensionLintState {
    return dimTiers({ findingCount: 0, findingsByThreat: {}, blocked: false, ...overrides }, 0);
  }

  function boxes(): Element[] {
    return [...screen.getByTestId("lint-dimensions").querySelectorAll("[data-lint-box]")];
  }

  it("renders an absent `findingsByThreat` instead of throwing, and draws no invented bucket", () => {
    // DEFECT 1. Three findings reported, no breakdown published. The strip's count is real and the
    // tiers it never received must draw nothing - but before this, reading them off the raw key
    // threw `TypeError: Cannot read properties of undefined (reading 'HIGH')` inside render.
    const payload = rawLint({
      verdict: "proceed",
      findingCount: 3,
      blocked: false,
      untieredCount: 0,
    });

    expect(() => render(<IngestJobView job={job({ lint: payload })} />)).not.toThrow();

    // The DECLARED sentence for the state the guard read, with the count the payload published,
    // and not a blank panel: the strip is on screen and says which state it is in.
    expect(strip().getAttribute("data-lint-state")).toBe("reported");
    expect(screen.getByTestId("lint-state-reported").textContent).toBe(
      ingestText("lintReported")(3),
    );
    // Absent stays absent: no row claims a zero nobody measured.
    expect(screen.queryByTestId("lint-threat-HIGH")).toBeNull();
    expect(screen.queryByTestId("lint-threat-MEDIUM")).toBeNull();
    expect(screen.queryByTestId("lint-threat-LOW")).toBeNull();
  });

  it("declares a member it cannot read as unreadable, still without throwing", () => {
    // The other absence on the same key, for the record: a member that is PRESENT and is not an
    // object is `unreadable`, and that sentence - never a crash and never a clean bill - is the
    // one this build declares.
    const payload = rawLint({
      verdict: "proceed",
      findingCount: 3,
      blocked: false,
      findingsByThreat: 7,
    });

    expect(() => render(<IngestJobView job={job({ lint: payload })} />)).not.toThrow();
    expect(screen.getByTestId("lint-state-unreadable").textContent).toBe(
      ingestText("lintUnreadable"),
    );
  });

  it("names the DIMENSION whose own counts failed, and never the job", () => {
    // DEFECT 2. The wiki reports 5 findings with HIGH 5 and LOW 2, so its own buckets already
    // exceed its own count: the failing leg is the wiki's, and `scope` says so. A sentence whose
    // subject is the wrong body lies about which number it is reporting.
    render(
      <IngestJobView
        job={job({
          lint: lint({
            findingCount: 5,
            findingsByThreat: { HIGH: 5 },
            byDimension: {
              wiki: dim({ findingCount: 5, findingsByThreat: { HIGH: 5, LOW: 2 } }),
              kg: dim(),
            },
          }),
        })}
      />,
    );

    const text = screen.getByTestId("lint-dimension-mismatch").textContent ?? "";
    expect(text).toBe(ingestText("lintMismatchTotal")(7, 5, "wiki"));
    expect(text).toContain("wiki");
    // The job's own total closes, so nothing here may claim anything about the job.
    expect(text).not.toContain("del trabajo");
    expect(boxes()).toHaveLength(0);
  });

  it("declares the dimension with NO entry instead of accusing the total", () => {
    // DEFECT 3. The job reports 8 findings, the wiki publishes 3, and the KG has no entry at all.
    // That absence is not a contradiction about the numbers - it is a missing entry, and the box
    // that owns it has the sentence for it. Arithmetising the absent entry as 0 produced a
    // mismatch sentence and made this one unreachable.
    render(
      <IngestJobView
        job={job({
          lint: lint({
            findingCount: 8,
            findingsByThreat: { HIGH: 8 },
            // `unstampedCount: 0` is DECLARED: the subject here is the MISSING ENTRY, and without a
            // published addend the sum is not computable at all - which is its own answer (`incomplete`)
            // and would hide the box this case exists to read.
            unstampedCount: 0,
            byDimension: { wiki: dim({ findingCount: 3, findingsByThreat: { HIGH: 3 } }) },
          }),
        })}
      />,
    );

    expect(screen.queryByTestId("lint-dimension-mismatch")).toBeNull();
    const kg = screen.getByTestId("lint-dimension-box-kg");
    expect(kg.getAttribute("data-lint-box")).toBe("no-entry");
    // The honest sentence, verbatim from the module...
    expect(kg.textContent ?? "").toContain(ingestText("lintDimensionNoEntry"));
    // ...inside a box whose own title NAMES the dimension it is about.
    expect(kg.textContent ?? "").toContain(ingestText("dimensionBoxTitle")("kg"));
    // And the entry that IS there is drawn: the picture is not withheld over an absence.
    expect(screen.getByTestId("lint-dimension-box-wiki")).toBeDefined();
  });
});

// ---------------------------------------------------------------------------
// A total that needed an addend the payload never published
// ---------------------------------------------------------------------------

/**
 * THE RENDERED CONSEQUENCE OF AN ABSENT ADDEND.
 *
 * `unstampedCount` is the addend the total leg needs and the wire made optional. Substituting `0`
 * for it produced a MISMATCH sentence the payload never supported - "las dimensiones suman 3,
 * mientras que el trabajo informa 8" - when the five missing findings could perfectly well be the
 * unattributed ones nobody counted. The pair below is the whole rule on screen: ABSENT is not
 * computable, and a PRESENT `0` is a measurement that produces the same sentence it always did.
 */
describe("IngestJobView: never sums an addend the payload did not publish", () => {
  function dim(overrides: Partial<DimensionLintState> = {}): DimensionLintState {
    return dimTiers({ findingCount: 0, findingsByThreat: {}, blocked: false, ...overrides }, 0);
  }

  /** 3 attributed of the 8 the job reports: the five missing could be the unattributed ones. */
  function fiveShort(unstampedCount?: number): JobLintState {
    return {
      verdict: "proceed",
      findingsByThreat: { HIGH: 8 },
      findingCount: 8,
      untieredCount: 0,
      blocked: false,
      byDimension: { wiki: dim({ findingCount: 3, findingsByThreat: { HIGH: 3 } }), kg: dim() },
      ...(unstampedCount === undefined ? {} : { unstampedCount }),
    };
  }

  it("states the uncomputable sum instead of a mismatch, and names the absent addend", () => {
    render(<IngestJobView job={job({ lint: fiveShort() })} />);

    // NOT the sum: no sentence claims what the dimensions add up to.
    expect(screen.queryByTestId("lint-dimension-mismatch")).toBeNull();
    const block = screen.getByTestId("lint-dimensions");
    expect(block.textContent ?? "").not.toContain("suman");
    expect(block.textContent ?? "").not.toContain("mientras que el trabajo informa");

    // The third answer, in words, and the datum the arithmetic needed is NAMED.
    expect(screen.getByTestId("lint-dimension-incomplete").textContent).toBe(
      ingestText("lintIncompleteTiers"),
    );
    const rows = [...screen.getByTestId("lint-dimension-incomplete-scopes").querySelectorAll("li")].map(
      (row) => row.textContent ?? "",
    );
    expect(rows).toContain(ingestText("lintIncompleteScopeRow")("job", "unstampedCount"));
  });

  it("proceeds exactly as before when the producer PUBLISHES that zero", () => {
    render(<IngestJobView job={job({ lint: fiveShort(0) })} />);

    // A published zero is a measurement: the sum is computable and the mismatch is evidence, so
    // both numbers are stated - unchanged from before this rule existed.
    const warned = screen.getByTestId("lint-dimension-mismatch");
    expect(warned.textContent).toBe(ingestText("lintMismatchTotal")(3, 8));
    expect(screen.queryByTestId("lint-dimension-incomplete")).toBeNull();
  });
});

/**
 * A SKIP REASON THIS BUILD DOES NOT KNOW, MARKED AS SUCH IN THE MARKUP AND NOT ONLY IN PROSE.
 *
 * `DimensionLintSkipReason` now types the FOUR values the producer emits at this position
 * (`disabled`, `declined`, `not-attempted`, `not-in-route`), and this channel is the defence for the
 * FIFTH — a value nobody has typed on either side. Those tests only prove the channel exists while a
 * value outside the union reaches the renderer, so they use one (`future-reason`) instead of a real
 * token: a real one that later joins the union would quietly turn them into known-reason tests.
 * The sentence already declares the ignorance; these tests hold the SECOND channel that makes it
 * machine-distinguishable, and it carries the RAW reason rather than a flag: a flag cannot say
 * WHICH reason went unrecognised.
 */
describe("IngestJobView: an unrecognised skip reason is marked with the reason itself", () => {
  function dimWith(reason: string): DimensionLintState {
    return dimTiers(
      {
        findingCount: 0,
        findingsByThreat: {},
        blocked: false,
        skippedReason: reason as DimensionLintSkipReason,
      },
      0,
    );
  }

  /** The KG box, beside a known wiki box, so the panel draws and the numbers close. */
  function renderKg(reason: string): HTMLElement {
    render(
      <IngestJobView
        job={job({
          lint: lint({
            findingCount: 0,
            byDimension: { wiki: dimWith("disabled"), kg: dimWith(reason) },
          }),
        })}
      />,
    );
    return screen.getByTestId("lint-dimension-box-kg");
  }

  const knownSentence = (
    key:
      | "lintReasonDisabled"
      | "lintReasonDeclined"
      | "lintReasonNotAttempted"
      | "lintReasonNotInRoute",
  ) => ingestText("lintDimensionDidNotRun")(ingestText(key));

  it("marks a value outside the union with the raw reason, and keeps the honest sentence", () => {
    const box = renderKg("future-reason");

    // The marker IS the reason, so a reader learns which value this build cannot name.
    expect(box.getAttribute("data-lint-reason-unknown")).toBe("future-reason");
    // And the prose is exactly the one measured before this change: unknown reason, spelled out.
    expect(screen.getByTestId("lint-dimension-sentence-kg").textContent).toBe(
      ingestText("lintDimensionDidNotRun")(
        ingestText("lintDimensionUnknownReason")("future-reason"),
      ),
    );
    // No `undefined` leaks into the sentence or onto the element.
    expect(box.textContent ?? "").not.toContain("undefined");
    expect(box.getAttribute("data-lint-reason-unknown")).not.toContain("undefined");
  });

  it("leaves every KNOWN reason unmarked, so the attribute is not decoration", () => {
    const cases = [
      ["disabled", "lintReasonDisabled"],
      ["declined", "lintReasonDeclined"],
      ["not-attempted", "lintReasonNotAttempted"],
      ["not-in-route", "lintReasonNotInRoute"],
    ] as const;

    for (const [reason, key] of cases) {
      const { unmount } = render(
        <IngestJobView
          job={job({
            lint: lint({
              findingCount: 0,
              byDimension: { wiki: dimWith("declined"), kg: dimWith(reason) },
            }),
          })}
        />,
      );
      const box = screen.getByTestId("lint-dimension-box-kg");

      // ABSENT, not empty and not "false": the build knows this reason, so it says nothing about it.
      expect(box.hasAttribute("data-lint-reason-unknown")).toBe(false);
      expect(screen.getByTestId("lint-dimension-sentence-kg").textContent).toBe(
        knownSentence(key),
      );
      expect(box.textContent ?? "").not.toContain("undefined");
      unmount();
    }
  });
});
