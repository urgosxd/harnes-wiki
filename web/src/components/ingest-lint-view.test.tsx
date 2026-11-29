import { describe, it, expect, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { IngestJobView } from "./IngestJobView.tsx";
import {
  COMPILE_STAGES,
  INGEST_STAGES,
  stageLabel,
  type DimensionLintState,
  type DimensionOutcome,
  type IngestJob,
  type JobLintState,
} from "../lib/ingest.ts";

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
    // The absence is stated as an absence. "clean" and "no findings" both describe a run
    // that happened; neither may stand in for one that did not.
    expect(strip().textContent ?? "").not.toMatch(/clean/i);
    expect(strip().textContent ?? "").not.toMatch(/no findings/i);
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
  });

  it("says the ingest was blocked when the lint blocked it", () => {
    render(
      <IngestJobView
        job={job({ lint: lint({ findingCount: 1, findingsByThreat: { HIGH: 1 }, blocked: true }) })}
      />,
    );

    expect(screen.getByTestId("lint-blocked").textContent ?? "").toMatch(/blocked/i);
  });

  it("says the per-rule detail is not exposed, without linking anywhere", () => {
    render(
      <IngestJobView
        job={job({ lint: lint({ findingCount: 1, findingsByThreat: { HIGH: 1 } }) })}
      />,
    );

    expect(strip().textContent ?? "").toMatch(/per-rule detail is not exposed/i);
    expect(strip().querySelector("a")).toBeNull();
  });

  it("shows no per-rule note when there is nothing to detail", () => {
    render(<IngestJobView job={job({ lint: lint({ findingCount: 0 }) })} />);

    expect(strip().textContent ?? "").not.toMatch(/per-rule detail is not exposed/i);
  });
});

describe("IngestJobView: the lint strip states its SCOPE, without promising coverage", () => {
  /** The exact scope label the owner decided on. Pinned character for character. */
  const SCOPE_LABEL = "Lint gate — job-level result";

  it("labels the strip as a job-level result, in those exact words", () => {
    // 77 findings with two dimensions in the payload: today's wording ("Lint ran and reported
    // 77 findings") reads as the lint of ONE dimension, which is a coverage claim nobody has
    // made yet. The label is what scopes it, so the label is what is pinned.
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

    expect(screen.getByTestId("lint-scope-label").textContent).toBe(SCOPE_LABEL);
    // The heading's accessible name is the visible heading, so no second wording can drift.
    expect(strip().getAttribute("aria-label")).toBe(SCOPE_LABEL);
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
      const text = strip().textContent ?? "";
      expect(text).not.toMatch(/\bwiki\b|\bkg\b/i);
      expect(text).toMatch(/job-level/i);
      unmount();
    }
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
      expect(strip().textContent ?? "").toMatch(/could not be read/i);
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
      expect(text).not.toMatch(/clean|found nothing/i);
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
      "The dimension is disabled in this deployment.",
    );

    // Their own section, under a name that cannot be mistaken for a phase.
    expect(screen.getByText("Compiler dimensions")).toBeDefined();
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
    expect(screen.queryByText("Compiler dimensions")).toBeNull();
    expect(container.textContent ?? "").not.toMatch(/no dimensions/i);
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
      /completed at|elapsed|took \d|duration|startedAt|completedAt|in \d+ m?s/i,
    );
  });

  it("says the stage is not reported when the payload carries none, instead of guessing", () => {
    render(<IngestJobView job={job({ ingest: { status: "queued", attempts: [] } })} />);

    const steppers = screen.getAllByTestId("stage-stepper");
    expect(steppers[0]?.textContent ?? "").toMatch(/stage is not reported/i);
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
    // And the whole order, top to bottom: Ingest, Compile, Lint.
    const blocks = [...container.querySelectorAll('.job__dimensions > [aria-label="Ingest"], .job__dimensions > [aria-label="Compile"], .job__dimensions > [aria-label="Lint gate — job-level result"]')];
    expect(blocks.map((node) => node.getAttribute("aria-label"))).toEqual([
      "Ingest",
      "Compile",
      "Lint gate — job-level result",
    ]);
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
  /** One dimension's cut of the lint, as the producer publishes it. */
  function dim(overrides: Partial<DimensionLintState> = {}): DimensionLintState {
    return { findingCount: 0, findingsByThreat: {}, blocked: false, ...overrides };
  }

  /** A `byDimension` value the wire type forbids, handed to the panel anyway. */
  function rawByDimension(value: unknown): NonNullable<JobLintState["byDimension"]> {
    return value as NonNullable<JobLintState["byDimension"]>;
  }

  // The five sentences, character for character. Pinned here so a rewording is a failure.
  const NOTHING_MEASURED = "No per-dimension measurement was reported for this run.";
  /** The same fact once the job total is non-zero: one statement, both halves, no second voice. */
  function nothingMeasuredWithTotal(total: number): string {
    return (
      "No per-dimension measurement was reported for this run; the job reports " +
      `${total} finding(s), so attribution by dimension is unavailable.`
    );
  }
  const NOT_RUN_DISABLED = "Did not run: it is disabled in this deployment.";
  const NOT_RUN_DECLINED = "Did not run: the service chose not to run it.";
  const NOT_RUN_NOT_ATTEMPTED = "Did not run: it was never attempted.";
  const FOUND_NOTHING = "Ran and found nothing.";
  const FOUND_THREE = "Ran and found 3 finding(s).";
  const NO_ENTRY = "No entry for this dimension, although the payload reports others.";
  const WIKI_GATE =
    "The wiki does not participate in the gate: a HIGH finding here cannot reject a run.";
  /**
   * `wiki.blocked: true` is a payload this contract does not describe: the gate's blocking list
   * holds the KG alone, so a blocked wiki is declared instead of read as a gate that does not
   * apply to it.
   */
  const WIKI_BLOCKED_UNEXPECTED =
    "Unexpected payload: this wiki reports blocked: true, but this build's contract says only the " +
    "KG can block a run, so nothing here explains what that block means.";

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
    expect(texts[2]).toBe(FOUND_NOTHING);
    expect(texts[3]).toBe(FOUND_THREE);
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
    expect(text.match(/No per-dimension measurement/g)).toHaveLength(1);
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

  it("reads a zero count with no reason as a measurement, not as a skip", () => {
    render(
      <IngestJobView job={job({ lint: lint({ findingCount: 0, byDimension: { wiki: dim(), kg: dim() } }) })} />,
    );

    expect(sentence("wiki")).toBe(FOUND_NOTHING);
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
    expect(sentence("wiki")).toBe(FOUND_THREE);
    expect(screen.getByTestId("lint-dimension-threat-wiki-HIGH").textContent).toContain("2");
    expect(screen.getByTestId("lint-dimension-threat-wiki-LOW").textContent).toContain("1");
    // A bucket nobody measured renders nothing, never a `0`.
    expect(screen.queryByTestId("lint-dimension-threat-wiki-MEDIUM")).toBeNull();
    expect(box("wiki").textContent ?? "").not.toMatch(/MEDIUM/);
    // The dimension that found nothing publishes no bucket at all.
    expect(screen.queryByTestId("lint-dimension-threat-kg-HIGH")).toBeNull();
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
            byDimension: { wiki: dim({ findingCount: 3, findingsByThreat: { HIGH: 3 } }), kg: dim() },
          }),
        })}
      />,
    );

    expect(boxes()).toHaveLength(0);
    const warned = screen.getByTestId("lint-dimension-mismatch");
    expect(warned.getAttribute("role")).toBe("alert");
    const text = warned.textContent ?? "";
    expect(text).toMatch(/not close against the job total/i);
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

    // Without the field the same relationship is a MISMATCH: nothing in the payload explains
    // the gap, so a bucket smaller than the job's is a contradiction and is declared.
    render(
      <IngestJobView
        job={job({
          lint: lint({
            findingCount: 5,
            findingsByThreat: { HIGH: 5 },
            byDimension: { wiki: dim({ findingCount: 5, findingsByThreat: { HIGH: 2 } }), kg: dim() },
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
    // differently instead of being drawn as a zero it never measured.
    render(
      <IngestJobView
        job={job({
          lint: lint({
            findingCount: 2,
            findingsByThreat: { HIGH: 2 },
            byDimension: { wiki: dim({ findingCount: 2, findingsByThreat: { HIGH: 2 } }), kg: dim() },
          }),
        })}
      />,
    );
    expect(screen.queryByTestId("lint-unstamped")).toBeNull();
    expect(block()?.getAttribute("data-unstamped-count")).toBe("unreported");
  });

  it("says the wiki does not take part in the gate, and never says it about the KG", () => {
    // `blocked: false` on the wiki is NOT a pass: only the KG can reject a run today, so a HIGH
    // finding from the wiki changes nothing. The box has to say that in words, because the flag
    // alone reads as "this dimension passed".
    render(
      <IngestJobView job={job({ lint: lint({ findingCount: 0, byDimension: { wiki: dim(), kg: dim() } }) })} />,
    );

    expect(box("wiki").textContent ?? "").toContain(WIKI_GATE);
    expect(box("kg").textContent ?? "").not.toMatch(/gate/i);
    // The gate sentence belongs to `blocked: false` and to nothing else.
    expect(screen.queryByTestId("lint-dimension-wiki-blocked-unexpected")).toBeNull();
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

    expect(sentence("wiki")).toBe(FOUND_NOTHING);
    expect(box("wiki").getAttribute("data-lint-box")).toBe("found-nothing");
    // The contribution is reported beside the state, never instead of it.
    expect(screen.getByTestId("lint-dimension-blocked-wiki").textContent ?? "").toMatch(/block/i);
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
