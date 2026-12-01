import { describe, it, expect } from "vitest";
import { render, screen } from "@testing-library/react";
import { IngestJobView, jobBadgeVerdict } from "./IngestJobView.tsx";
import type { DimensionOutcome, IngestJob } from "../lib/ingest.ts";
import { ingestText } from "../lib/ingest-texts.ts";

/**
 * WHAT THESE TESTS ARE ALLOWED TO CATCH
 *
 * The job payload carries per-dimension results (`wiki`, `kg`, and whatever the producer
 * adds next). The panel used to declare only `ingest` and `compile` and render two fixed
 * sections, so a dimension's own words never reached the screen — and a failed `kg` under
 * a `succeeded` overall status was indistinguishable from success.
 *
 * So the rules pinned here are:
 *
 *   - the two fixed sections render ALWAYS: `ingest`/`compile` are the pipeline's two
 *     state machines, and `dimensions` is a per-output breakdown (S1 of the union);
 *   - one row per dimension, with that dimension's OWN name, status and summary, in
 *     addition to the fixed pair and after it (S2);
 *   - a dimension that merely repeats a fixed row's name is not rendered a second time
 *     (S3);
 *   - the Compile section shows the stage and the progress the payload carries, and
 *     omits a value it does not carry instead of inventing one (S4);
 *   - nothing in the array can throw or invent a value, and no array can blank the fixed
 *     pair (S5);
 *   - a dimension's badge is its own, not the job's overall status (S6).
 *
 * The rule these tests used to pin - "when `dimensions` renders, the two fixed sections
 * are not ALSO rendered" - is SUPERSEDED, and the test that asserted it is inverted below
 * on purpose. A real payload broke it: `compile` was still `running` on `page_generation`
 * while `dimensions` already reported `wiki` and `kg` as `succeeded`, so the array hid the
 * only row that said what the job was doing right now.
 */

function job(overrides: Partial<IngestJob> = {}): IngestJob {
  return {
    id: "ing_01J8Z4Q7X3",
    source: "https://example.com/article",
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:12.480Z",
    ingest: { status: "succeeded", stage: "committing", attempts: [] },
    compile: { status: "succeeded", stage: "finalize", progress: null },
    ...overrides,
  };
}

/**
 * Junk that a WHOLE `IngestJob` fixture has to carry to pin the tolerance rule.
 *
 * `IngestJob.dimensions` is the typed `DimensionOutcome[]` now, so a fixture that hands the
 * panel `42`, a bare string, an entry whose `name` is a number, a dimension whose name this
 * build's wire does not name, or an entry whose `summary` is not a string can only be built
 * through this cast. It lives here, at the fixture's own edge, so the wire type every real
 * reader depends on stays exact - and the assertions below are unchanged, which is the point:
 * they prove the panel still tolerates what the type now forbids.
 */
function rawDimensions(value: unknown): readonly DimensionOutcome[] {
  return value as readonly DimensionOutcome[];
}

/** The exact payload the requester pasted, with the counts filled in. */
const TWO_DIMENSIONS = job({
  compile: {
    status: "succeeded",
    stage: "finalize",
    progress: null,
    message: "Compiled wiki and kg.",
  },
  dimensions: [
    { name: "wiki", status: "succeeded", summary: "wiki:created" },
    { name: "kg", status: "succeeded", summary: "kg:12 chunks, 3 entities" },
  ],
});

function rows() {
  return screen.queryAllByTestId("dimension-card");
}

describe("IngestJobView: the payload's dimensions (S2)", () => {
  it("renders one row per dimension, with its own name, badge and summary", () => {
    render(<IngestJobView job={TWO_DIMENSIONS} />);

    const rendered = rows();
    expect(rendered).toHaveLength(2);

    // `wiki` arrives first in the payload and stays first: the producer's order is
    // the pipeline's own order, and sorting it here would invent a ranking.
    expect(rendered[0]?.getAttribute("data-dimension")).toBe("wiki");
    expect(rendered[0]?.textContent).toContain("wiki");
    expect(rendered[0]?.querySelector(".badge")?.getAttribute("data-status")).toBe("succeeded");
    expect(rendered[0]?.textContent).toContain("wiki:created");

    expect(rendered[1]?.getAttribute("data-dimension")).toBe("kg");
    expect(rendered[1]?.textContent).toContain("kg");
    expect(rendered[1]?.querySelector(".badge")?.getAttribute("data-status")).toBe("succeeded");
    expect(rendered[1]?.textContent).toContain("kg:12 chunks, 3 entities");
  });

  it("renders a dimension it has never heard of exactly like one it has", () => {
    // No fixed names: the panel has no list of dimensions to recognise, so `qa` must
    // render through the same path as `wiki` instead of being hidden as unknown.
    render(
      <IngestJobView
        job={job({
          dimensions: rawDimensions([
            { name: "qa", status: "failed", summary: "qa: 2 findings" },
          ]),
        })}
      />,
    );

    const rendered = rows();
    expect(rendered).toHaveLength(1);
    expect(rendered[0]?.textContent).toContain("qa");
    expect(rendered[0]?.querySelector(".badge")?.getAttribute("data-status")).toBe("failed");
    expect(rendered[0]?.textContent).toContain("qa: 2 findings");
  });

  it("renders a row for a dimension whose payload carries no summary", () => {
    // A missing summary is an absent fact, not an empty one: the row is shown with its
    // name and badge and no summary line, rather than a blank <p> or the word "null".
    render(
      <IngestJobView
        job={job({ dimensions: rawDimensions([{ name: "wiki", status: "succeeded" }]) })}
      />,
    );

    const rendered = rows();
    expect(rendered).toHaveLength(1);
    expect(rendered[0]?.textContent).toContain("wiki");
    expect(screen.queryByTestId("dimension-outcome")).toBeNull();
  });

  it("keeps the row and drops only an unusable summary", () => {
    // The summary is the one field a row can live without, so a non-string there does
    // not justify hiding a dimension whose name and status are perfectly readable.
    render(
      <IngestJobView
        job={job({ dimensions: rawDimensions([{ name: "kg", status: "succeeded", summary: 42 }]) })}
      />,
    );

    const rendered = rows();
    expect(rendered).toHaveLength(1);
    expect(rendered[0]?.textContent).toContain("kg");
    expect(rendered[0]?.textContent).not.toContain("42");
    expect(screen.queryByTestId("dimension-outcome")).toBeNull();
  });
});

/**
 * The exact job the requester pasted: the ingest closed, the compile still running on
 * `page_generation` at 0 of 43 pages, and both reported dimensions already `succeeded`.
 *
 * This is the payload the superseded rule mangled: the array was non-empty, so the two
 * fixed sections were dropped and the panel showed two green rows for a job that was
 * still working.
 */
const USER_PAYLOAD = job({
  id: "ing_01M7RDTQ37RE057Z4JZB1ZFCKW",
  updatedAt: "2026-11-18T22:54:30.000Z",
  ingest: {
    status: "succeeded",
    stage: "journaling",
    endedAt: "2026-11-18T22:54:28.000Z",
    message: "Source ingested.",
    attempts: [
      { attempt: 1, startedAt: "2026-11-18T22:54:20.000Z", endedAt: "2026-11-18T22:54:28.000Z" },
    ],
  },
  compile: {
    status: "running",
    stage: "page_generation",
    progress: { completed: 0, total: 43 },
  },
  dimensions: [
    { name: "wiki", status: "succeeded", summary: "wiki:created" },
    { name: "kg", status: "succeeded", summary: "kg:6 chunks, 154 entities" },
  ],
});

describe("IngestJobView: the fixed pair and the dimensions are one union (S1, S2)", () => {
  /**
   * THE INVERTED TEST.
   *
   * This used to assert "does not render the two fixed sections beside the dimensions"
   * (S4 of `odd/tasks/ingest-dimensions-array.md`). That spec is SUPERSEDED, not broken:
   * the array is a per-output breakdown and the fixed pair is the job's two state
   * machines, so the fixed sections must render whether or not the array does. The
   * assertions are the old ones, reversed one by one.
   */
  it("renders the two fixed sections beside the dimensions", () => {
    const { container } = render(<IngestJobView job={TWO_DIMENSIONS} />);

    // The rows exist…
    expect(rows()).toHaveLength(2);
    // …and the two fixed columns are there with them, in structure and in role.
    expect(screen.getByTestId("dimension-ingest")).toBeDefined();
    expect(screen.getByTestId("dimension-compile")).toBeDefined();
    expect(screen.getByRole("region", { name: ingestText("ingestTitle") })).toBeDefined();
    expect(screen.getByRole("region", { name: ingestText("compileTitle") })).toBeDefined();
    // The phase blocks are the two fixed columns and nothing else: the payload's dimensions
    // render in their own labelled block BESIDE them, never among them.
    expect(container.querySelectorAll(".job__dimensions > .dimension")).toHaveLength(2);
    const layer = screen.getByRole("region", { name: ingestText("compilerDimensions") });
    expect(layer.querySelectorAll('[data-testid="dimension-card"]')).toHaveLength(2);
    // Both stage rows are rendered: they belong to the fixed columns, which always render.
    expect(screen.getAllByTestId("stage")).toHaveLength(2);
  });

  it("renders all four rows of the requester's job, the running compile among them", () => {
    const { container } = render(<IngestJobView job={USER_PAYLOAD} />);

    // The three top-level labels are the module's, read once here: a selector built from a
    // second copy of the copy would keep passing after the copy changed.
    const labels = [
      ingestText("ingestTitle"),
      ingestText("compileTitle"),
      ingestText("compilerDimensions"),
    ];
    const blocks = [
      ...container.querySelectorAll<HTMLElement>(
        labels.map((label) => `.job__dimensions > [aria-label="${label}"]`).join(", "),
      ),
    ];
    // The query below finds three TOP-LEVEL blocks, and the four things the requester gets are
    // those three rendered together: 2 phase blocks + 1 dimensions layer holding 2 cards = 4
    // things on screen, in three blocks, because the cards live inside their own layer. The old
    // rule rendered two of the four, and the two it dropped were the only ones that said what
    // the job was doing.
    expect(blocks).toHaveLength(3);

    // The fixed pair first, in its own order…
    expect(blocks[0]?.getAttribute("aria-label")).toBe(ingestText("ingestTitle"));
    expect(blocks[1]?.getAttribute("aria-label")).toBe(ingestText("compileTitle"));
    // …then the payload's dimensions, in their own block and in the producer's order.
    expect(blocks[2]?.getAttribute("aria-label")).toBe(ingestText("compilerDimensions"));
    const cards = [
      ...(blocks[2]?.querySelectorAll<HTMLElement>('[data-testid="dimension-card"]') ?? []),
    ];
    expect(cards).toHaveLength(2);
    expect(cards[0]?.getAttribute("data-dimension")).toBe("wiki");
    expect(cards[1]?.getAttribute("data-dimension")).toBe("kg");

    // The row that says what is happening RIGHT NOW.
    const compile = screen.getByTestId("dimension-compile");
    expect(compile.textContent).toContain("running");
    // Its stage, as the panel humanises every stage word.
    expect(compile.textContent).toContain(ingestText("stagePageGeneration"));
    // The progress the payload carries, as the payload's pair - never a percentage this
    // view computed. `of` is this panel's established separator for that pair.
    expect(compile.textContent).toContain(ingestText("progressCount")(0, 43));
    expect(compile.textContent).not.toMatch(/\d+\s*%/);

    // The ingest's own closure and attempts, which the payload did report.
    const ingest = screen.getByTestId("dimension-ingest");
    expect(ingest.textContent).toContain("succeeded");
    expect(ingest.textContent).toContain("Source ingested.");
    expect(ingest.textContent).toContain("2026-11-18T22:54:28.000Z");
    expect(ingest.textContent).toContain(ingestText("attemptDone"));

    // And the breakdown rows still carry their own words.
    expect(rows().map((row) => row.getAttribute("data-dimension"))).toEqual(["wiki", "kg"]);
  });

  it("omits the finished-at line and the attempt list only when the payload carries neither", () => {
    // Absent means absent: no invented timestamp, no "unknown" placeholder.
    render(
      <IngestJobView
        job={job({
          ingest: { status: "running", stage: "committing", attempts: [] },
        })}
      />,
    );

    expect(screen.queryAllByTestId("finished-at")).toHaveLength(0);
  });
});

describe("IngestJobView: a dimension that repeats a fixed row is not shown twice (S3)", () => {
  it("does not render an `ingest` or `compile` dimension as its own row", () => {
    render(
      <IngestJobView
        job={job({
          dimensions: rawDimensions([
            { name: "Ingest", status: "succeeded" },
            { name: "  COMPILE ", status: "running" },
            { name: "compile", status: "succeeded" },
            { name: "wiki", status: "succeeded", summary: "wiki:created" },
          ]),
        })}
      />,
    );

    // Case, surrounding whitespace and repetition change nothing: the fixed section
    // already carries that row, and the job is shown once.
    expect(rows().map((row) => row.getAttribute("data-dimension"))).toEqual(["wiki"]);
    // Both fixed sections render, exactly once each.
    expect(screen.getAllByTestId("dimension-ingest")).toHaveLength(1);
    expect(screen.getAllByTestId("dimension-compile")).toHaveLength(1);
    expect(screen.getAllByTestId("stage")).toHaveLength(2);
  });
});

describe("IngestJobView: the fallback is exactly today's render (S3)", () => {
  it("renders the two fixed sections, same labels, same testids, when there is no dimensions array", () => {
    const { container } = render(
      <IngestJobView
        job={job({
          ingest: { status: "running", stage: "committing", attempts: [] },
          compile: { status: "queued", progress: null },
        })}
      />,
    );

    expect(screen.getByTestId("dimension-ingest").textContent).toContain(
      ingestText("ingestTitle"),
    );
    expect(screen.getByTestId("dimension-compile").textContent).toContain(
      ingestText("compileTitle"),
    );
    expect(screen.getByTestId("dimension-ingest").textContent).toContain("running");
    expect(screen.getByTestId("dimension-compile").textContent).toContain("queued");

    // Exactly two sections, in the same wrapper, with the stage rows and attempt list
    // the old render had. This is the regression guard for every job already on screen.
    expect(container.querySelectorAll(".job__dimensions > .dimension")).toHaveLength(2);
    expect(screen.getAllByTestId("stage")).toHaveLength(2);
    expect(screen.getByText(ingestText("noAttempts"))).toBeDefined();
    expect(screen.queryAllByTestId("dimension-card")).toHaveLength(0);
  });
});

describe("IngestJobView: nothing in the payload can throw or be invented (S5)", () => {
  /**
   * Every shape here must fall back to the fixed pair: nothing in it can be rendered as
   * a dimension row without inventing a name or a status.
   */
  const UNUSABLE: Array<[string, unknown]> = [
    ["an empty array", []],
    ["a string instead of an array", "wiki"],
    ["an object instead of an array", { name: "wiki", status: "succeeded" }],
    ["null", null],
    ["a number", 7],
    ["entries that are not objects", [42, null, "wiki", true]],
    ["an entry with no name", [{ status: "succeeded", summary: "wiki:created" }]],
    ["an entry whose name is not a string", [{ name: 42, status: "succeeded" }]],
    ["an entry whose name is blank", [{ name: "   ", status: "succeeded" }]],
    ["an entry with no status", [{ name: "wiki" }]],
    ["an entry whose status is not a string", [{ name: "wiki", status: 200 }]],
    ["an entry whose status is blank", [{ name: "wiki", status: "  " }]],
  ];

  for (const [label, dimensions] of UNUSABLE) {
    it(`falls back to the two fixed sections for ${label}`, () => {
      const { container } = render(
        <IngestJobView job={job({ dimensions: rawDimensions(dimensions) })} />,
      );

      expect(rows()).toHaveLength(0);
      expect(screen.getByTestId("dimension-ingest")).toBeDefined();
      expect(screen.getByTestId("dimension-compile")).toBeDefined();
      expect(container.querySelectorAll(".job__dimensions > .dimension")).toHaveLength(2);
    });
  }

  it("renders the usable entries and skips only the unusable ones", () => {
    // Tolerance is per entry, not all-or-nothing: one broken row must not hide the two
    // dimensions the producer did report.
    render(
      <IngestJobView
        job={job({
          dimensions: rawDimensions([
            42,
            { name: "wiki", status: "succeeded", summary: "wiki:created" },
            { status: "failed" },
            null,
            { name: "kg", status: "succeeded", summary: "kg:12 chunks, 3 entities" },
          ]),
        })}
      />,
    );

    const rendered = rows();
    expect(rendered.map((row) => row.getAttribute("data-dimension"))).toEqual(["wiki", "kg"]);
    // A partly broken array drops only the broken entries: it can never take the fixed
    // pair with it.
    expect(screen.getByTestId("dimension-ingest")).toBeDefined();
    expect(screen.getByTestId("dimension-compile")).toBeDefined();
  });
});

describe("IngestJobView: a dimension's badge is its own (S6)", () => {
  it("shows a failed kg as failed under a succeeded overall compile", () => {
    // The reason this feature exists: overall success plus a failed dimension used to
    // be indistinguishable from plain success.
    const { container } = render(
      <IngestJobView
        job={job({
          compile: {
            status: "succeeded",
            stage: "finalize",
            progress: null,
            message: "Compiled wiki and kg.",
          },
          dimensions: rawDimensions([
            { name: "wiki", status: "succeeded", summary: "wiki:created" },
            { name: "kg", status: "failed", summary: "kg: provider refused the batch" },
          ]),
        })}
      />,
    );

    const kg = container.querySelector('[data-dimension="kg"]') as HTMLElement | null;
    expect(kg).not.toBeNull();
    const kgBadge = kg?.querySelector(".badge") as HTMLElement | null;
    expect(kgBadge?.getAttribute("data-status")).toBe("failed");
    // The word AND the tone: colour is never the only channel, and the badge carries the
    // dimension's own status rather than the compile's `succeeded`.
    expect(kgBadge?.textContent).toBe("failed");
    expect(kgBadge?.className).toMatch(/badge--bad/);
    expect(kg?.textContent).toContain("kg: provider refused the batch");

    // And the healthy dimension beside it is still painted as the success it is.
    const wiki = container.querySelector('[data-dimension="wiki"]') as HTMLElement | null;
    expect(wiki?.querySelector(".badge")?.className).toMatch(/badge--good/);
  });

  it("shows a running dimension as running under a succeeded overall compile", () => {
    // Not only failures: a dimension that has not finished says so even when the job's
    // own statuses already read terminal.
    render(
      <IngestJobView
        job={job({
          dimensions: rawDimensions([
            { name: "wiki", status: "succeeded" },
            { name: "embeddings", status: "running" },
          ]),
        })}
      />,
    );

    const statuses = rows().map((row) => row.querySelector(".badge")?.getAttribute("data-status"));
    expect(statuses).toEqual(["succeeded", "running"]);
  });
});

/**
 * L28, PART (a): the job's headline badge is DERIVED from `dimensions[].status`.
 *
 * The live contradiction this pins: a job whose `ingest.status` is `succeeded` and whose
 * `dimensions[].status` for `kg` is `failed` drew a green `succeeded` badge at the top of the
 * same surface that drew a red `failed` card for `kg`. The per-dimension card was right; the
 * job's own verdict was the one lying, and it is the one a reader takes first.
 *
 * The derivation reads `dimensions[].status` and nothing else - not `compile.*`, and not a new
 * wire field. `succeeded` is NOT translated and no new status word is minted: the badge reads
 * the wire's own `failed`, and ONE line names the dimension(s) the wire reported as failed.
 * That line says nothing about the ingest having failed and nothing about what the compiler
 * wrote to the graph, because neither is what the line is about.
 *
 * PART (b) IS NOT PINNED HERE, ON PURPOSE: a failed dimension rising to the main band needs the
 * compiler spec's 'foreground' vocabulary, and it is frozen until that spec lands.
 */
describe("IngestJobView: the job's headline badge, derived from the dimensions (L28 a)", () => {
  /** The badge at the top of the `ingest` column - the job's headline verdict today. */
  function headline(): HTMLElement {
    const badge = screen.getByTestId("dimension-ingest").querySelector(".badge");
    expect(badge).not.toBeNull();
    return badge as HTMLElement;
  }

  const FAILED_KG = job({
    dimensions: rawDimensions([
      { name: "wiki", status: "succeeded", summary: "wiki:created" },
      { name: "kg", status: "failed", error: "provider refused the batch" },
    ]),
  });

  it("does not read success when a dimension is failed, and names that dimension", () => {
    // RED before part (a): `succeeded` under a `kg failed` card on the same screen.
    render(<IngestJobView job={FAILED_KG} />);

    expect(headline().getAttribute("data-status")).not.toBe("succeeded");
    // The wire's own word, not a minted `partially_failed`.
    expect(headline().textContent).toBe("failed");
    expect(headline().className).toMatch(/badge--bad/);

    // The line names the dimension and claims nothing else: not that the ingest failed, not
    // what the graph holds.
    const line = screen.getByTestId("job-failed-dimensions");
    expect(line.textContent).toBe("Dimensiones falladas: kg");
    // The healthy `wiki` is not swept into it: only the dimension the wire failed is named.
    expect(line.textContent).not.toContain("wiki");
  });

  it("keeps today's badge word when every dimension succeeded", () => {
    render(<IngestJobView job={TWO_DIMENSIONS} />);

    expect(headline().textContent).toBe("succeeded");
    expect(headline().className).toMatch(/badge--good/);
    expect(screen.queryByTestId("job-failed-dimensions")).toBeNull();
  });

  it("leaves an ingest failure alone when the dimensions are fine", () => {
    // The ingest's own failure still dominates: it is the reason nothing downstream ran.
    render(
      <IngestJobView
        job={job({
          ingest: { status: "failed", stage: "committing", attempts: [], error: "upload refused" },
          compile: { status: "skipped", progress: null },
          dimensions: rawDimensions([
            { name: "wiki", status: "succeeded", summary: "wiki:created" },
            { name: "kg", status: "succeeded", summary: "kg:12 chunks" },
          ]),
        })}
      />,
    );

    expect(headline().textContent).toBe("failed");
    expect(screen.queryByTestId("job-failed-dimensions")).toBeNull();
  });

  it("names every failed dimension in one line, with no second badge", () => {
    render(
      <IngestJobView
        job={job({
          dimensions: rawDimensions([
            { name: "kg", status: "failed", error: "provider refused the batch" },
            { name: "qa", status: "failed", error: "coverage floor" },
          ]),
        })}
      />,
    );

    expect(screen.getByTestId("job-failed-dimensions").textContent).toBe(
      "Dimensiones falladas: kg, qa",
    );
    // ONE line and ONE headline badge: the derivation never adds a badge per dimension.
    expect(screen.getAllByTestId("job-failed-dimensions")).toHaveLength(1);
    expect(screen.getByTestId("dimension-ingest").querySelectorAll(".badge")).toHaveLength(1);
  });

  it("derives nothing when the payload carries no `dimensions`: absence is not failure", () => {
    render(<IngestJobView job={job()} />);

    expect(headline().textContent).toBe("succeeded");
    expect(screen.queryByTestId("job-failed-dimensions")).toBeNull();
  });

  it("is a pure function over the job, readable on its own", () => {
    expect(jobBadgeVerdict(FAILED_KG)).toEqual({ status: "failed", failedDimensions: ["kg"] });
    expect(jobBadgeVerdict(TWO_DIMENSIONS)).toEqual({
      status: "succeeded",
      failedDimensions: [],
    });
    expect(jobBadgeVerdict(job())).toEqual({ status: "succeeded", failedDimensions: [] });
  });
});

/**
 * L29, CORRECTION: TWO SURFACES, TWO CLAIMS.
 *
 * The derivation above fired on ANY failed dimension, which made a job with
 * `ingest.status: "running"` and a failed dimension read `failed` - a terminal word on a live
 * job, the very defect the stale-job banner was built to fix. The correction splits the two
 * surfaces:
 *
 *   - the BADGE is the job's STATE: while the ingest has NOT settled (`queued`/`running`, read
 *     exactly the way `isIngestSettled` reads it) it shows the LIVE status, no exception; once
 *     settled, any failed dimension derives it to the wire's `failed`;
 *   - the LINE `Dimensiones falladas: ...` is the dimension's FACT, and it is drawn WHENEVER a
 *     failed dimension exists - including during the run. The failure is never hidden; it only
 *     stops seizing the badge.
 *
 * Each pair below asserts BOTH surfaces, on purpose: an implementation that suppresses the line
 * during the run would satisfy the badge half and must still go red on the line half.
 */
describe("IngestJobView: a live job keeps its live badge, and still names a failed dimension (L29 corr.)", () => {
  /** The badge at the top of the `ingest` column - the job's headline verdict. */
  function headline(): HTMLElement {
    const badge = screen.getByTestId("dimension-ingest").querySelector(".badge");
    expect(badge).not.toBeNull();
    return badge as HTMLElement;
  }

  const FAILED_DIMENSIONS = rawDimensions([
    { name: "wiki", status: "succeeded", summary: "wiki:created" },
    { name: "kg", status: "failed", error: "provider refused the batch" },
  ]);

  it("shows the LIVE badge while running, and still draws the failed-dimensions line", () => {
    // RED before the correction: `running` + `kg failed` drew the terminal word `failed`.
    render(
      <IngestJobView
        job={job({
          ingest: { status: "running", stage: "extracting", attempts: [] },
          compile: {
            status: "running",
            stage: "extraction",
            progress: { completed: 1, total: 4 },
          },
          dimensions: FAILED_DIMENSIONS,
        })}
      />,
    );

    expect(headline().getAttribute("data-status")).toBe("running");
    expect(headline().textContent).toBe("running");
    // The failure is never hidden: the dimension's fact is stated during the run too.
    expect(screen.getByTestId("job-failed-dimensions").textContent).toBe(
      "Dimensiones falladas: kg",
    );
  });

  it("shows the LIVE badge while queued, and still draws the failed-dimensions line", () => {
    render(
      <IngestJobView
        job={job({
          ingest: { status: "queued", attempts: [] },
          compile: { status: "queued", progress: null },
          dimensions: FAILED_DIMENSIONS,
        })}
      />,
    );

    expect(headline().getAttribute("data-status")).toBe("queued");
    expect(headline().textContent).toBe("queued");
    expect(screen.getByTestId("job-failed-dimensions").textContent).toBe(
      "Dimensiones falladas: kg",
    );
  });

  it("derives `failed` from a failed dimension once settled, with the same line", () => {
    // Unchanged from d3920bb: a settled job with a failed dimension reads `failed`.
    render(<IngestJobView job={job({ dimensions: FAILED_DIMENSIONS })} />);

    expect(headline().getAttribute("data-status")).toBe("failed");
    expect(headline().textContent).toBe("failed");
    expect(screen.getByTestId("job-failed-dimensions").textContent).toBe(
      "Dimensiones falladas: kg",
    );
  });

  it("is unchanged when every dimension succeeded, in every ingest state", () => {
    const healthy = rawDimensions([
      { name: "wiki", status: "succeeded", summary: "wiki:created" },
      { name: "kg", status: "succeeded", summary: "kg:12 chunks" },
    ]);

    for (const status of ["queued", "running", "succeeded", "failed"] as const) {
      const { unmount } = render(
        <IngestJobView
          job={job({
            ingest: { status, attempts: [] },
            dimensions: healthy,
          })}
        />,
      );

      expect(headline().getAttribute("data-status")).toBe(status);
      expect(screen.queryByTestId("job-failed-dimensions")).toBeNull();
      unmount();
    }
  });

  it("derives nothing when `dimensions` is absent, in every ingest state", () => {
    for (const status of ["queued", "running", "succeeded"] as const) {
      const { unmount } = render(
        <IngestJobView job={job({ ingest: { status, attempts: [] } })} />,
      );

      expect(headline().getAttribute("data-status")).toBe(status);
      expect(screen.queryByTestId("job-failed-dimensions")).toBeNull();
      unmount();
    }
  });

  it("keeps the failed dimension in the pure answer while the job is live", () => {
    // The BADGE word and the LINE's names answer different questions, and the pure function
    // reports both halves rather than dropping the failure while the job moves.
    expect(
      jobBadgeVerdict(
        job({
          ingest: { status: "running", stage: "extracting", attempts: [] },
          dimensions: FAILED_DIMENSIONS,
        }),
      ),
    ).toEqual({ status: "running", failedDimensions: ["kg"] });
  });
});
