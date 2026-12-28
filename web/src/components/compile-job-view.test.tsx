import { describe, it, expect } from "vitest";
import { render, screen, within } from "@testing-library/react";
import { CompileJobView } from "./CompileJobView.tsx";
import { COMPILE_STEP_NAMES, readCompileJob, type CompileJob } from "../lib/compile-job.ts";
import { ingestText } from "../lib/ingest-texts.ts";

/**
 * THE COMPILE-JOB VIEW IS A TWIN, NOT A SECOND VERSION OF THE INGEST VIEW.
 *
 * A compile job is its own contract (`odd/tasks/compile-job-consumer.md`, S6 / `## Pair`): five
 * steps `wiki`, `kg`, `lintKg`, `lintCorpus`, `prose`; a job status and `statusReason`; a `prose`
 * step that is `skipped` WITH A REASON when the contradiction engine is unavailable, and that
 * publishes counters when it ran; lint dimensions with `byDimension[].findingCount` beside
 * `findingsByDimension[dim]` pages; and the reminder that the prose findings stay in «Acciones
 * sobre contradicciones».
 *
 * Three properties decide whether the view is honest:
 *
 *   1. THE FIVE STEPS ARE ALWAYS VISIBLE, in the contract's order. A step the payload did not
 *      publish (or whose status token this build cannot read) is drawn as an EXPLICIT absent state -
 *      never as `ok`, never invented. Its `data-compile-step-state` attribute is written only when
 *      a readable status exists;
 *   2. NOTHING IS FABRICATED. A counter, reason or `findingCount` the payload did not carry renders
 *      nothing (a missing counter is not `0`; a dimension without a `findingCount` mounts no
 *      `DimensionFindings`), and a `skipped` step's reason is the payload's exact string, read from
 *      `statusReason` in BOTH forms (`string` or `{ reason, kind }`), then `reasons[]`, then
 *      `summary`;
 *   3. EVERY PAYLOAD REACHES THE VIEW THROUGH THE REAL TOLERANT READER (`readCompileJob`). The
 *      fixtures below are RAW payloads handed to that reader, so a malformed token exercises the
 *      seam the way production does - unknown statuses and unknown step names are dropped there and
 *      must not throw here.
 */

/** One job, produced through the REAL tolerant reader from a raw payload. */
function jobFrom(payload: Record<string, unknown>): CompileJob {
  const read = readCompileJob(payload);
  if (read === undefined) throw new Error("fixture must carry a readable jobId to reach the view");
  return read;
}

/** The five step nodes the view drew, in DOM order. */
function stepNodes(root: HTMLElement): HTMLElement[] {
  return [...root.querySelectorAll<HTMLElement>("[data-compile-step]")];
}

/** One step node by its contract name; throws instead of returning null so assertions stay direct. */
function stepNode(root: HTMLElement, name: string): HTMLElement {
  const node = root.querySelector<HTMLElement>(`[data-compile-step="${name}"]`);
  if (node === null) throw new Error(`the view drew no step node for "${name}"`);
  return node;
}

describe("CompileJobView: the five steps and the prose step (S6)", () => {
  it("shows the five steps in contract order with their states, and prose ok with every published counter and no skip reason", () => {
    const job = jobFrom({
      jobId: "cmp_prose_ok",
      status: "ok",
      steps: [
        { name: "wiki", status: "ok" },
        { name: "kg", status: "ok" },
        { name: "lintKg", status: "ok" },
        { name: "lintCorpus", status: "ok" },
        {
          name: "prose",
          status: "ok",
          counts: {
            pages: 12,
            claims: 30,
            findingsCreated: 4,
            findingsUpdated: 2,
            pairsSkippedByCeiling: 7,
            errors: 0,
          },
        },
      ],
    });
    render(<CompileJobView job={job} />);
    const root = screen.getByTestId("compile-job-view");

    // The five contract steps, in the contract's order, no more and no less.
    const nodes = stepNodes(root);
    expect(nodes.map((node) => node.getAttribute("data-compile-step"))).toEqual([
      ...COMPILE_STEP_NAMES,
    ]);
    expect(nodes.map((node) => node.getAttribute("data-compile-step-state"))).toEqual([
      "ok",
      "ok",
      "ok",
      "ok",
      "ok",
    ]);

    // The job's own identity and status.
    expect(within(root).getByTestId("compile-job-id").textContent).toBe("cmp_prose_ok");
    expect(within(root).getByTestId("compile-job-status").textContent).toBe("ok");

    const prose = stepNode(root, "prose");
    const proseState = within(prose).getByTestId("compile-step-prose-state");
    expect(proseState.textContent).toBe("ok");
    expect(proseState.getAttribute("data-status")).toBe("ok");

    // Every published counter, verbatim label and number, in the payload's own order.
    const rows = within(prose).getAllByTestId("compile-step-prose-count");
    expect(rows.map((row) => row.getAttribute("data-count-key"))).toEqual([
      "pages",
      "claims",
      "findingsCreated",
      "findingsUpdated",
      "pairsSkippedByCeiling",
      "errors",
    ]);
    expect(rows.map((row) => row.getAttribute("data-count-value"))).toEqual([
      "12",
      "30",
      "4",
      "2",
      "7",
      "0",
    ]);
    expect(rows.map((row) => row.textContent)).toEqual([
      ingestText("compileJobCountRow")("pages", 12),
      ingestText("compileJobCountRow")("claims", 30),
      ingestText("compileJobCountRow")("findingsCreated", 4),
      ingestText("compileJobCountRow")("findingsUpdated", 2),
      ingestText("compileJobCountRow")("pairsSkippedByCeiling", 7),
      ingestText("compileJobCountRow")("errors", 0),
    ]);
    expect(within(prose).getByTestId("compile-step-prose-counts")).toBeTruthy();

    // NO skip-reason node on a step that was not skipped.
    expect(within(prose).queryByTestId("compile-step-prose-skip-reason-block")).toBeNull();
    expect(within(prose).queryByTestId("compile-step-prose-skip-reason")).toBeNull();
    expect(within(prose).queryByTestId("compile-step-prose-skip-reason-absent")).toBeNull();
  });

  it("renders the exact skipped reason of prose from a plain-string statusReason", () => {
    const reason =
      "LLMWIKI_CONTRADICTION_ENGINE!=1: el motor de contradicciones está deshabilitado";
    const job = jobFrom({
      jobId: "cmp_prose_skipped_string",
      status: "warning",
      steps: [{ name: "prose", status: "skipped", statusReason: reason }],
    });
    render(<CompileJobView job={job} />);
    const prose = stepNode(screen.getByTestId("compile-job-view"), "prose");

    expect(prose.getAttribute("data-compile-step-state")).toBe("skipped");
    expect(within(prose).getByTestId("compile-step-prose-state").textContent).toBe("skipped");
    // The reason string verbatim, in its own node, inside the prose step node.
    const reasonNode = within(prose).getByTestId("compile-step-prose-skip-reason");
    expect(reasonNode.textContent).toBe(reason);
    expect(within(prose).getByTestId("compile-step-prose-skip-reason-block")).toBeTruthy();
  });

  it("renders the exact skipped reason of prose from the { reason, kind } object form", () => {
    const reason = "TYPESAFE_API_KEY vacío: el motor de contradicciones no está configurado";
    const job = jobFrom({
      jobId: "cmp_prose_skipped_object",
      status: "warning",
      steps: [
        { name: "prose", status: "skipped", statusReason: { reason, kind: "observed" } },
      ],
    });
    render(<CompileJobView job={job} />);
    const prose = stepNode(screen.getByTestId("compile-job-view"), "prose");

    expect(prose.getAttribute("data-compile-step-state")).toBe("skipped");
    expect(within(prose).getByTestId("compile-step-prose-skip-reason").textContent).toBe(reason);
    // Never the object's serialisation, never a blank label.
    expect(within(prose).getByTestId("compile-step-prose-skip-reason").textContent).not.toContain(
      "kind",
    );
    expect(within(prose).getByTestId("compile-step-prose-skip-reason").textContent).not.toContain(
      "[object",
    );
  });

  it("falls back to reasons[] and then summary for a skipped reason", () => {
    const fromReasons = jobFrom({
      jobId: "cmp_prose_skipped_reasons",
      steps: [
        {
          name: "prose",
          status: "skipped",
          reasons: ["TYPESAFE_API_KEY vacío", "el motor de contradicciones está deshabilitado"],
        },
      ],
    });
    const first = render(<CompileJobView job={fromReasons} />);
    const proseWithReasons = stepNode(screen.getByTestId("compile-job-view"), "prose");
    expect(
      within(proseWithReasons)
        .getAllByTestId("compile-step-prose-skip-reason")
        .map((node) => node.textContent),
    ).toEqual(["TYPESAFE_API_KEY vacío", "el motor de contradicciones está deshabilitado"]);
    first.unmount();

    const fromSummary = jobFrom({
      jobId: "cmp_prose_skipped_summary",
      steps: [{ name: "prose", status: "skipped", summary: "sin motor de contradicciones" }],
    });
    render(<CompileJobView job={fromSummary} />);
    const proseWithSummary = stepNode(screen.getByTestId("compile-job-view"), "prose");
    expect(
      within(proseWithSummary).getByTestId("compile-step-prose-skip-reason").textContent,
    ).toBe("sin motor de contradicciones");
  });

  it("declares a skipped step with no published reason instead of inventing one", () => {
    const job = jobFrom({
      jobId: "cmp_prose_skipped_noreason",
      steps: [{ name: "prose", status: "skipped" }],
    });
    render(<CompileJobView job={job} />);
    const prose = stepNode(screen.getByTestId("compile-job-view"), "prose");

    expect(within(prose).queryByTestId("compile-step-prose-skip-reason")).toBeNull();
    expect(within(prose).getByTestId("compile-step-prose-skip-reason-absent").textContent).toBe(
      ingestText("compileJobStepSkipReasonNotReported"),
    );
  });

  it("renders a non-skipped step's published summary and reasons beside its status", () => {
    const job = jobFrom({
      jobId: "cmp_step_details",
      steps: [
        {
          name: "kg",
          status: "failed",
          summary: "la compilación del KG falló",
          reasons: ["timeout del compiler"],
        },
      ],
    });
    render(<CompileJobView job={job} />);
    const kg = stepNode(screen.getByTestId("compile-job-view"), "kg");

    expect(kg.getAttribute("data-compile-step-state")).toBe("failed");
    expect(within(kg).getByTestId("compile-step-kg-summary").textContent).toBe(
      "la compilación del KG falló",
    );
    expect(
      within(kg).getAllByTestId("compile-step-kg-reason").map((node) => node.textContent),
    ).toEqual(["timeout del compiler"]);
    // Not skipped: the skip-reason block stays out of the DOM.
    expect(within(kg).queryByTestId("compile-step-kg-skip-reason-block")).toBeNull();
  });
});

describe("CompileJobView: lint dimensions reuse DimensionFindings (S6)", () => {
  it("mounts DimensionFindings where a findingCount is readable, including a truncated page", () => {
    const job = jobFrom({
      jobId: "cmp_lint_page",
      status: "warning",
      steps: [{ name: "prose", status: "ok", counts: { pages: 1 } }],
      lint: {
        byDimension: { wiki: { findingCount: 3, blocked: false } },
        findingsByDimension: {
          wiki: {
            findings: [
              {
                rule: "broken-citation",
                severity: "warning",
                threat: "HIGH",
                message: "cita rota",
                file: "wiki/a.md",
                line: 12,
              },
              {
                rule: "orphan-link",
                severity: "warning",
                threat: "LOW",
                message: "sin enlace",
              },
            ],
            truncated: true,
            omittedCount: 1,
          },
        },
      },
    });
    render(<CompileJobView job={job} />);
    const root = screen.getByTestId("compile-job-view");

    expect(within(root).getByTestId("compile-job-lint")).toBeTruthy();
    // The page (2 findings + 1 omitted === findingCount 3, truncated) still mounts its root.
    expect(within(root).getByTestId("lint-dimension-findings-wiki")).toBeTruthy();
    expect(within(root).getByTestId("lint-dimension-findings-wiki-toggle")).toBeTruthy();
    // kg published no findingCount: nothing is mounted or fabricated for it.
    expect(within(root).queryByTestId("lint-dimension-findings-kg")).toBeNull();
    expect(within(root).queryByTestId("lint-dimension-findings-kg-toggle")).toBeNull();
  });

  it("never fabricates a findingCount: a page without byDimension.findingCount mounts nothing", () => {
    const job = jobFrom({
      jobId: "cmp_lint_nocount",
      steps: [{ name: "prose", status: "ok", counts: { pages: 1 } }],
      lint: {
        findingsByDimension: {
          wiki: { findings: [], truncated: false, omittedCount: 0 },
        },
      },
    });
    render(<CompileJobView job={job} />);
    const root = screen.getByTestId("compile-job-view");

    expect(within(root).queryByTestId("lint-dimension-findings-wiki")).toBeNull();
    expect(within(root).queryByTestId("lint-dimension-findings-wiki-toggle")).toBeNull();
    // And no "not in payload" claim either: the dimension is not mentioned at all.
    expect(within(root).queryByTestId("lint-dimension-findings-absent")).toBeNull();
    expect(within(root).queryByTestId("compile-job-lint")).toBeNull();
  });

  it("passes a count without a page through to DimensionFindings' own not-in-payload state", () => {
    const job = jobFrom({
      jobId: "cmp_lint_nopage",
      steps: [{ name: "prose", status: "ok", counts: { pages: 1 } }],
      lint: { byDimension: { kg: { findingCount: 2, blocked: false } } },
    });
    render(<CompileJobView job={job} />);
    const root = screen.getByTestId("compile-job-view");

    expect(within(root).getByTestId("lint-dimension-findings-absent")).toBeTruthy();
    expect(within(root).queryByTestId("lint-dimension-findings-kg")).toBeNull();
  });

  it("mounts no LintRuns when the lint carries no readable runs", () => {
    const job = jobFrom({
      jobId: "cmp_lint_noruns",
      steps: [{ name: "prose", status: "ok", counts: { pages: 1 } }],
      lint: { byDimension: { wiki: { findingCount: 0, blocked: false } } },
    });
    render(<CompileJobView job={job} />);

    expect(
      screen.getByTestId("compile-job-view").querySelector('[data-testid="lint-runs"]'),
    ).toBeNull();
  });
});

describe("CompileJobView: the prose findings reminder (S6)", () => {
  it("says the prose findings stay in «Acciones sobre contradicciones», composed from the single title key", () => {
    const job = jobFrom({
      jobId: "cmp_notice",
      steps: [{ name: "prose", status: "ok", counts: { pages: 1 } }],
    });
    render(<CompileJobView job={job} />);
    const notice = screen.getByTestId("compile-step-prose-notice");

    expect(notice.textContent).toBe(
      ingestText("compileJobProseFindingsNotice")(ingestText("lintContradictionsActionsTitle")),
    );
    // The literal title lives in ONE key, and the reminder quotes it character for character.
    expect(ingestText("lintContradictionsActionsTitle")).toBe("Acciones sobre contradicciones");
    expect(notice.textContent).toContain("Acciones sobre contradicciones");
    // Inside the prose step node, always drawn - even when the payload published no prose step.
    expect(stepNode(screen.getByTestId("compile-job-view"), "prose").contains(notice)).toBe(true);
  });

  it("draws the reminder even when the payload published no prose step at all", () => {
    const job = jobFrom({ jobId: "cmp_notice_noprostep" });
    render(<CompileJobView job={job} />);

    const prose = stepNode(screen.getByTestId("compile-job-view"), "prose");
    expect(within(prose).getByTestId("compile-step-prose-notice").textContent).toContain(
      "Acciones sobre contradicciones",
    );
  });
});

describe("CompileJobView: tolerance in the view (S6, S7)", () => {
  it("renders without throwing for an unknown status token, an unknown step name and missing steps, and never reads absent as ok", () => {
    const job = jobFrom({
      jobId: "cmp_tolerant",
      status: "exploding",
      steps: [
        { name: "wiki", status: "ok" },
        { name: "kg", status: "bogus" },
        { name: "teleport", status: "ok" },
      ],
    });
    render(<CompileJobView job={job} />);
    const root = screen.getByTestId("compile-job-view");

    // Still the five contract steps, in order; the unknown step name was dropped by the reader.
    const nodes = stepNodes(root);
    expect(nodes.map((node) => node.getAttribute("data-compile-step"))).toEqual([
      ...COMPILE_STEP_NAMES,
    ]);
    expect(root.querySelector('[data-compile-step="teleport"]')).toBeNull();

    // Only wiki has a readable status; every other step writes NO state attribute.
    expect(nodes.map((node) => node.getAttribute("data-compile-step-state"))).toEqual([
      "ok",
      null,
      null,
      null,
      null,
    ]);

    // An unknown job status token never reaches the screen as a status.
    const status = within(root).getByTestId("compile-job-status");
    expect(status.textContent).toBe(ingestText("compileJobStatusNotReported"));
    expect(status.getAttribute("data-status")).toBeNull();

    // Each step without a readable status declares the absence and never reads as ok.
    for (const name of ["kg", "lintKg", "lintCorpus", "prose"] as const) {
      const node = stepNode(root, name);
      expect(node.getAttribute("data-compile-step-state")).toBeNull();
      const state = within(node).getByTestId(`compile-step-${name}-state`);
      expect(state.textContent).toBe(ingestText("compileJobStepStateNotReported"));
      expect(state.textContent).not.toBe("ok");
      expect(state.getAttribute("data-status")).toBeNull();
    }
  });
});

describe("CompileJobView: absent counts and reasons (S6, S7)", () => {
  it("renders no fabricated 0, no empty label and no invented reason when the payload carries no counts or reasons", () => {
    const job = jobFrom({
      jobId: "cmp_bare",
      steps: [{ name: "prose", status: "ok" }, { name: "kg", status: "skipped" }],
    });
    render(<CompileJobView job={job} />);
    const root = screen.getByTestId("compile-job-view");
    const prose = stepNode(root, "prose");

    // No counts wrapper, no count row, no invented job counters/reasons/summary.
    expect(within(prose).queryByTestId("compile-step-prose-counts")).toBeNull();
    expect(within(prose).queryByTestId("compile-step-prose-count")).toBeNull();
    expect(within(root).queryByTestId("compile-job-counts")).toBeNull();
    expect(within(root).queryByTestId("compile-job-reasons")).toBeNull();
    expect(within(root).queryByTestId("compile-job-summary")).toBeNull();

    // Not a single digit anywhere: nothing measured was turned into a zero.
    expect(root.textContent ?? "").not.toMatch(/[0-9]/);

    // The skipped step declares that no reason was published, and invents no reason string.
    const kg = stepNode(root, "kg");
    expect(within(kg).getByTestId("compile-step-kg-skip-reason-absent").textContent).toBe(
      ingestText("compileJobStepSkipReasonNotReported"),
    );
    expect(within(kg).queryByTestId("compile-step-kg-skip-reason")).toBeNull();

    // No rendered node carries an empty label.
    const labelled = [...root.querySelectorAll<HTMLElement>("[data-testid]")];
    expect(labelled.filter((node) => (node.textContent ?? "").trim() === "")).toEqual([]);
  });

  it("renders every published counter exactly, a published 0 included, and never a key the payload did not carry", () => {
    const job = jobFrom({
      jobId: "cmp_partial_counts",
      steps: [{ name: "prose", status: "ok", counts: { pages: 2, errors: 0 } }],
    });
    render(<CompileJobView job={job} />);
    const prose = stepNode(screen.getByTestId("compile-job-view"), "prose");

    const rows = within(prose).getAllByTestId("compile-step-prose-count");
    expect(rows.map((row) => row.getAttribute("data-count-key"))).toEqual(["pages", "errors"]);
    expect(rows.map((row) => row.textContent)).toEqual([
      ingestText("compileJobCountRow")("pages", 2),
      ingestText("compileJobCountRow")("errors", 0),
    ]);

    const text = prose.textContent ?? "";
    // A published 0 IS a measurement and renders; missing keys render nothing at all.
    expect(text).toContain("pages: 2");
    expect(text).toContain("errors: 0");
    expect(text).not.toContain("claims");
    expect(text).not.toContain("findingsCreated");
    expect(text).not.toContain("pairsSkippedByCeiling");
  });
});

describe("CompileJobView: the job's own status, reason, stall stamp and a running job (S6)", () => {
  it("renders the job id, its readable status, an object statusReason with its kind and stalledSince", () => {
    const reason = "el paso prose quedó estancado";
    const job = jobFrom({
      jobId: "cmp_job_reason_object",
      status: "running",
      statusReason: { reason, kind: "derived" },
      stalledSince: "2026-12-28T10:00:00.000Z",
      steps: [{ name: "prose", status: "running" }],
    });
    render(<CompileJobView job={job} />);
    const root = screen.getByTestId("compile-job-view");

    const id = within(root).getByTestId("compile-job-id");
    expect(id.tagName).toBe("CODE");
    expect(id.textContent).toBe("cmp_job_reason_object");

    const status = within(root).getByTestId("compile-job-status");
    expect(status.textContent).toBe("running");
    expect(status.getAttribute("data-status")).toBe("running");

    expect(within(root).getByTestId("compile-job-status-reason").textContent).toBe(reason);
    expect(within(root).getByTestId("compile-job-status-reason-kind").textContent).toBe("derived");

    const stalled = within(root).getByTestId("compile-job-stalled-since");
    expect(stalled.tagName).toBe("TIME");
    expect(stalled.textContent).toBe("2026-12-28T10:00:00.000Z");
  });

  it("renders a plain-string statusReason verbatim and writes no kind node", () => {
    const reason = "quedó sin trabajo pendiente";
    const job = jobFrom({
      jobId: "cmp_job_reason_string",
      status: "warning",
      statusReason: reason,
    });
    render(<CompileJobView job={job} />);
    const root = screen.getByTestId("compile-job-view");

    expect(within(root).getByTestId("compile-job-status-reason").textContent).toBe(reason);
    expect(within(root).queryByTestId("compile-job-status-reason-kind")).toBeNull();
    expect(within(root).queryByTestId("compile-job-stalled-since")).toBeNull();
  });

  it("renders the job's own published summary, counts and reasons verbatim", () => {
    const job = jobFrom({
      jobId: "cmp_job_payload",
      status: "warning",
      summary: "compilación con advertencias",
      counts: { pages: 5, warnings: 2 },
      reasons: ["una advertencia de lint"],
    });
    render(<CompileJobView job={job} />);
    const root = screen.getByTestId("compile-job-view");

    expect(within(root).getByTestId("compile-job-summary").textContent).toBe(
      "compilación con advertencias",
    );
    expect(
      within(root).getAllByTestId("compile-job-count").map((row) => row.textContent),
    ).toEqual([
      ingestText("compileJobCountRow")("pages", 5),
      ingestText("compileJobCountRow")("warnings", 2),
    ]);
    expect(within(root).getByTestId("compile-job-reason").textContent).toBe(
      "una advertencia de lint",
    );
  });

  it("surfaces the runningJob when given one and draws nothing for it when omitted", () => {
    const job = jobFrom({
      jobId: "cmp_job_done",
      status: "ok",
      steps: [{ name: "prose", status: "ok" }],
    });
    const runningJob = jobFrom({
      jobId: "cmp_job_live",
      status: "running",
      steps: [{ name: "prose", status: "running" }],
    });

    const first = render(<CompileJobView job={job} />);
    expect(screen.queryByTestId("compile-running-job")).toBeNull();
    first.unmount();

    render(<CompileJobView job={job} runningJob={runningJob} />);
    const live = screen.getByTestId("compile-running-job");
    expect(within(live).getByTestId("compile-running-job-id").textContent).toBe("cmp_job_live");
    expect(within(live).getByTestId("compile-running-job-status").textContent).toBe("running");
    // The selected job is still drawn beside it.
    expect(screen.getByTestId("compile-job-view").textContent).toContain("cmp_job_done");
  });

  it("declares a runningJob without a readable status instead of inventing one", () => {
    const job = jobFrom({ jobId: "cmp_job_done_again" });
    const runningJob = jobFrom({ jobId: "cmp_job_live_nostatus", status: "bogus" });
    render(<CompileJobView job={job} runningJob={runningJob} />);
    const live = screen.getByTestId("compile-running-job");

    expect(within(live).getByTestId("compile-running-job-id").textContent).toBe(
      "cmp_job_live_nostatus",
    );
    const status = within(live).getByTestId("compile-running-job-status");
    expect(status.textContent).toBe(ingestText("compileJobStatusNotReported"));
    expect(status.getAttribute("data-status")).toBeNull();
  });
});
