import { describe, it, expect } from "vitest";
import { render, screen } from "@testing-library/react";
import { DIMENSION_RUN_TESTID, DimensionRunHeader } from "./dimension-run-header.tsx";
import { readLintRuns, type LintRun } from "../lib/ingest.ts";
import { ingestText } from "../lib/ingest-texts.ts";

/**
 * THE SEAM, PROVEN IN BOTH DIRECTIONS.
 *
 * A job carries 0 to 3 invocations of ONE lint - the threat classifier over a document, the KG
 * stack lint inside the transaction, the wiki corpus lint after the compile - and this header is
 * the ONE shape they are all drawn with, so three runs read as three runs of the same lint instead
 * of three different boxes.
 *
 * Two properties decide whether that is honest:
 *
 *   1. WITHOUT a record it draws NOTHING - not an empty container, not a placeholder, not a
 *      `data-testid` node. A seam that fills the gap with `corpus` or `0 ms` manufactures a fact
 *      the producer never sent, and a reader cannot tell an invented run from a reported one;
 *   2. WITH a record it draws the scope, the time and the rule count, so the seam is proven to
 *      work when the wire lands rather than merely proven inert.
 *
 * The fixtures below are the record AS `readLintRuns` HANDS IT OVER - validated, normalised, and
 * with `scope` / `outcome` left as strings, because a token this build cannot translate is drawn as
 * itself rather than deleted.
 */

/** One run, exactly as the reader hands it to this header. */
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

function part(dimension: string, name: string): HTMLElement {
  return screen.getByTestId(`${DIMENSION_RUN_TESTID}-${dimension}-${name}`);
}

describe("DimensionRunHeader: a record that is not there is not drawn", () => {
  it("draws NOTHING AT ALL when the payload carries no run record", () => {
    // `innerHTML` and not `textContent`: an empty wrapper or a placeholder carrying a `data-testid`
    // would pass a text assertion while still putting a fabricated run on screen.
    const { container } = render(<DimensionRunHeader dimension="kg" />);
    expect(container.innerHTML).toBe("");
  });

  it("draws nothing for an EMPTY list either, which is a job that ran no lint", () => {
    const { container } = render(<DimensionRunHeader dimension="kg" runs={[]} />);
    expect(container.innerHTML).toBe("");
  });

  it("leaves no node behind: no scope word, no duration, no rule count", () => {
    const { container } = render(<DimensionRunHeader dimension="kg" runs={[]} />);
    const text = container.textContent ?? "";
    expect(text).not.toMatch(/\b(?:corpus|local|classifier)\b/i);
    expect(text).not.toMatch(/\d\s*(?:ms|s|min)\b/i);
    expect(text).not.toMatch(/reglas?/i);
    expect(container.querySelectorAll("time")).toHaveLength(0);
  });
});

describe("DimensionRunHeader: a record that IS there declares the run", () => {
  it("draws the scope, the start, the duration and the rule count of one run", () => {
    render(<DimensionRunHeader dimension="kg" runs={[run()]} />);

    expect(part("kg", "scope").textContent).toBe(ingestText("runScopeWord")("page-local"));
    // The instant is the payload's, verbatim: reformatting it would let the line disagree with the
    // payload and with the reader's timezone.
    expect(part("kg", "started").textContent).toBe("2026-01-01T00:00:01.000Z");
    expect(part("kg", "ended").textContent).toBe("2026-01-01T00:00:02.500Z");
    expect(part("kg", "duration").textContent).toBe(ingestText("runDurationMs")(1500));
    expect(part("kg", "rules").textContent).toBe(ingestText("runRuleCount")(7));
    expect(part("kg", "outcome").textContent).toBe(ingestText("runOutcomeCompleted"));
  });

  it("labels every row, so no value is drawn alone", () => {
    render(<DimensionRunHeader dimension="kg" runs={[run()]} />);

    const wizard = screen.getByTestId(`${DIMENSION_RUN_TESTID}-kg`).textContent ?? "";
    // The scope word is vocabulary and stays English; the LABEL around it is Spanish prose.
    expect(wizard).toContain(ingestText("runScopeLabel"));
    expect(wizard).toContain(ingestText("runStartedLabel"));
    expect(wizard).toContain(ingestText("runDurationLabel"));
    expect(wizard).toContain(ingestText("runRulesLabel"));
  });

  it("draws ONE shape for the wiki and for the KG", () => {
    // The point of the seam: the same invocation rendered under two dimensions differs only in the
    // test id prefix and the run's own values - never in structure, order or labels.
    const markup = (dimension: "wiki" | "kg"): string => {
      const { container, unmount } = render(
        <DimensionRunHeader dimension={dimension} runs={[run({ dimension })]} />,
      );
      const html = (container.firstElementChild?.innerHTML ?? "").split(dimension).join("<dim>");
      unmount();
      return html;
    };

    expect(markup("wiki")).toBe(markup("kg"));
  });

  it("draws every run of one dimension, in the payload's order", () => {
    render(
      <DimensionRunHeader
        dimension="kg"
        runs={[
          run({ scope: "page-local", rulesRun: 1 }),
          run({ scope: "corpus", rulesRun: 2 }),
        ]}
      />,
    );

    const records = screen.getAllByTestId(`${DIMENSION_RUN_TESTID}-kg-record`);
    expect(records).toHaveLength(2);
    expect(records.map((node) => node.getAttribute("data-run-scope"))).toEqual([
      "page-local",
      "corpus",
    ]);
    expect(
      screen.getAllByTestId(`${DIMENSION_RUN_TESTID}-kg-rules`).map((node) => node.textContent),
    ).toEqual([ingestText("runRuleCount")(1), ingestText("runRuleCount")(2)]);
  });

  it("does not invent an end stamp or a duration the payload did not publish", () => {
    render(
      <DimensionRunHeader
        dimension="kg"
        runs={[run({ endedAt: undefined, durationMs: undefined })]}
      />,
    );

    expect(screen.queryByTestId(`${DIMENSION_RUN_TESTID}-kg-ended`)).toBeNull();
    expect(screen.queryByTestId(`${DIMENSION_RUN_TESTID}-kg-duration`)).toBeNull();
    // And no `0 ms` sneaks in as the substitute.
    expect(screen.getByTestId(`${DIMENSION_RUN_TESTID}-kg`).textContent ?? "").not.toMatch(
      /\b0 ms\b/,
    );
  });
});

describe("DimensionRunHeader: a run that did not measure is never drawn as one that measured zero", () => {
  it("draws `skipped-budget` with its OWN outcome, not a completed run with nothing found", () => {
    const { unmount } = render(<DimensionRunHeader dimension="kg" runs={[run()]} />);
    const completed = part("kg", "outcome").textContent ?? "";
    unmount();

    render(<DimensionRunHeader dimension="kg" runs={[run({ outcome: "skipped-budget" })]} />);
    const skipped = part("kg", "outcome").textContent ?? "";

    // The comparison IS the test: a copy edit that collapsed the two would pass a `toContain`.
    expect(skipped).not.toBe(completed);
    expect(skipped).not.toBe("");
    expect(skipped).toBe(ingestText("runOutcomeSkippedBudget"));
    expect(skipped).toMatch(/presupuesto/i);
    // The mark rides the record too, so the state is not only in a sentence.
    expect(
      screen
        .getAllByTestId(`${DIMENSION_RUN_TESTID}-kg-record`)[0]
        ?.getAttribute("data-run-outcome"),
    ).toBe("skipped-budget");
  });

  it("surfaces a `failed` run's reason instead of a silent zero", () => {
    render(
      <DimensionRunHeader
        dimension="kg"
        runs={[run({ outcome: "failed", reason: "provider refused the batch" })]}
      />,
    );

    const said = part("kg", "outcome").textContent ?? "";
    expect(said).toBe(ingestText("runOutcomeFailed")("provider refused the batch"));
    expect(said).toContain("provider refused the batch");
    expect(said).not.toBe(ingestText("runOutcomeCompleted"));
  });

  it("says a failure stated no reason, instead of drawing a clean run", () => {
    render(<DimensionRunHeader dimension="kg" runs={[run({ outcome: "failed" })]} />);
    expect(part("kg", "outcome").textContent).toBe(ingestText("runOutcomeFailedNoReason"));
  });

  it("declares an outcome this build cannot translate instead of reading it as completed", () => {
    render(<DimensionRunHeader dimension="kg" runs={[run({ outcome: "aborted" })]} />);
    const said = part("kg", "outcome").textContent ?? "";
    expect(said).toBe(ingestText("runOutcomeUnknown")("aborted"));
    expect(said).not.toBe(ingestText("runOutcomeCompleted"));
  });

  it("draws a scope this build cannot translate as the wire sent it", () => {
    render(<DimensionRunHeader dimension="kg" runs={[run({ scope: "stack-wide" })]} />);
    expect(part("kg", "scope").textContent).toBe("stack-wide");
  });
});

/**
 * THE TOKENS ARRIVE THROUGH THE READER, WHICH IS THE SEAM THAT CAN EAT THEM.
 *
 * The cases above hand this header a `LintRun` that was already built, so they prove the RENDER
 * keeps an untranslatable token - not that the token survives `readLintRuns`, which validates every
 * field and could drop the run over vocabulary. These two start from a RAW payload and walk it the
 * way a job does, because "the unknown token is drawn raw" is only true if the reader passed it on.
 */
describe("DimensionRunHeader: an untranslatable token survives the reader and renders raw", () => {
  /** A `lint` payload exactly as it arrives: untyped, unvalidated, with two vocabulary misses. */
  const RAW_LINT = {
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
    render(<DimensionRunHeader dimension="kg" runs={readRuns()} />);

    const said = part("kg", "outcome").textContent ?? "";
    expect(said).toBe(ingestText("runOutcomeUnknown")("aborted"));
    expect(said).not.toBe(ingestText("runOutcomeCompleted"));
    // Raw, so the reader sees the producer's own word and not a guess at one of the three.
    expect(said).toContain("aborted");
    // The mark says the same thing, so the state is never only in a sentence.
    expect(part("kg", "record").getAttribute("data-run-outcome")).toBe("aborted");
  });

  it("renders an unknown SCOPE token raw, and never as one of the three known scopes", () => {
    render(<DimensionRunHeader dimension="kg" runs={readRuns()} />);

    const said = part("kg", "scope").textContent ?? "";
    expect(said).toBe("stack-wide");
    for (const known of ["page-local", "corpus", "threat-classifier"] as const) {
      expect(said).not.toBe(ingestText("runScopeWord")(known));
    }
    expect(part("kg", "record").getAttribute("data-run-scope")).toBe("stack-wide");
    // And the unknown outcome in the same record is still not read as a finished measurement.
    expect(part("kg", "outcome").textContent).not.toBe(ingestText("runOutcomeCompleted"));
  });
});
