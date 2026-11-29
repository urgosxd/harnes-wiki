import { describe, it, expect, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { IngestJobView } from "./IngestJobView.tsx";
import {
  COMPILE_STAGES,
  INGEST_STAGES,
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
    const blocks = [...container.querySelectorAll('.job__dimensions > [aria-label="Ingest"], .job__dimensions > [aria-label="Compile"], .job__dimensions > [aria-label="Lint"]')];
    expect(blocks.map((node) => node.getAttribute("aria-label"))).toEqual([
      "Ingest",
      "Compile",
      "Lint",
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
