import { describe, it, expect } from "vitest";
import { act, render, screen, fireEvent, waitFor } from "@testing-library/react";
import { IngestJobsPanel } from "./IngestJobsPanel.tsx";
import { COMPILE_JOB_VIEW_TESTID } from "./CompileJobView.tsx";
import { ApiClient, type DocumentIngestState, type ListedDocument } from "../lib/api.ts";
import { COMPILE_STEP_NAMES } from "../lib/compile-job.ts";
import { describeJob, type IngestJob } from "../lib/ingest.ts";
import { ingestText } from "../lib/ingest-texts.ts";
import { useIngest } from "../lib/use-ingest.ts";

/**
 * WHY THESE ASSERTIONS
 *
 * The combined list in `IngestJobsPanel` (compile-job-consumer S5/S7): two GETs, two sources —
 * the ingest list the hook already reads, plus the Stack's compile-job list read from its own
 * path. The compile row is CLICKABLE and starts following the job; the local recompile entry
 * stays ephemeral and has nothing to press. Every case drives the REAL `ApiClient` over a
 * recording transport that validates method and exact path, and the interval seam is the hook's
 * own injectable `listRefreshMs` (no fake timers).
 */

interface Call {
  method: string;
  url: string;
  body: string | undefined;
  headers: Record<string, string>;
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

const STACK = "A";
const INGEST_JOB_ID = "ing_01J8Z4Q7X3";
const COMPILE_JOB_ID = "cmp_01JAZZZZZZZZZZZZZZZZZZZZZZ";
const INGEST_LIST_URL = `/api/ingest/jobs?stackId=${STACK}`;
const INGEST_DETAIL_URL = `/api/ingest/jobs/${INGEST_JOB_ID}?stackId=${STACK}`;
const COMPILE_LIST_URL = `/api/stacks/${STACK}/compile-jobs`;
const COMPILE_DETAIL_URL = `${COMPILE_LIST_URL}/${COMPILE_JOB_ID}`;
const CONTRADICTIONS_URL = `/api/stacks/${STACK}/contradictions`;
const RELATIONSHIPS_URL = `/api/stacks/${STACK}/relationships?include_retired=false`;
const LOCAL_KEY = `local:recompile:${STACK}`;

const INGEST_JOB: IngestJob = {
  id: INGEST_JOB_ID,
  source: "https://example.com/article",
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
  ingest: { status: "succeeded", stage: "committing", attempts: [] },
  compile: { status: "succeeded", stage: "finalize", progress: null },
};

function ingestState(overrides: Partial<DocumentIngestState> = {}): DocumentIngestState {
  return {
    jobId: "job_1",
    requestedAt: "2026-01-01T00:00:00.000Z",
    ingestedAt: "2026-01-01T00:00:10.000Z",
    known: true,
    ...overrides,
  };
}

const LISTED_DOCUMENT: ListedDocument = {
  id: "d1",
  filename: "contrato.pdf",
  bytes: 2048,
  contentType: "application/pdf",
  createdAt: "2026-01-01T00:00:00.000Z",
  contentHash: "a3".repeat(32),
  ingest: ingestState({ current: true }),
};

const FIVE_STEPS = [
  { name: "wiki", status: "ok" },
  { name: "kg", status: "ok" },
  { name: "lintKg", status: "ok" },
  { name: "lintCorpus", status: "ok" },
  { name: "prose", status: "ok", counts: { pagesEvaluated: 4, claimsEvaluated: 12 } },
];

function compileJobPayload(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: COMPILE_JOB_ID,
    kind: "compile",
    stackId: STACK,
    source: "recompile",
    status: "done",
    createdAt: "2026-12-28T10:00:00.000Z",
    steps: FIVE_STEPS,
    ...overrides,
  };
}

interface Script {
  ingestJobs?: () => Response;
  compileList?: () => Response;
  compileDetail?: (index: number) => Response;
  ingestDetail?: () => Response;
  documents?: () => Response;
  /** First refusal for a request the named routes below do not answer. */
  answer?: (call: Call) => Response | Promise<Response> | undefined;
}

/**
 * A real client over a recording transport that validates method and exact path.
 *
 * Every route is matched on its exact `METHOD url` pair; anything unnamed and unanswered throws,
 * so a stray request or a wrong query string fails loudly instead of slipping by.
 */
function harness(script: Script = {}) {
  const seen: Call[] = [];
  let compileDetailReads = 0;
  const fetchImpl = (async (url: string, init?: RequestInit) => {
    const href = String(url);
    const method = init?.method ?? "GET";
    const call: Call = {
      method,
      url: href,
      body: typeof init?.body === "string" ? (init.body as string) : undefined,
      headers: { ...((init?.headers as Record<string, string> | undefined) ?? {}) },
    };
    seen.push(call);

    const custom = script.answer?.(call);
    if (custom) return custom;

    if (method === "GET" && href === "/api/stacks") return json({ stackIds: [STACK] });
    if (method === "GET" && href === "/api/documents") {
      return script.documents ? script.documents() : json({ documents: [] });
    }
    if (method === "GET" && href === INGEST_LIST_URL) {
      return script.ingestJobs ? script.ingestJobs() : json({ jobs: [] });
    }
    if (method === "GET" && href === INGEST_DETAIL_URL) {
      return script.ingestDetail ? script.ingestDetail() : json(INGEST_JOB);
    }
    if (method === "GET" && href === COMPILE_LIST_URL) {
      return script.compileList ? script.compileList() : json({ jobs: [] });
    }
    if (method === "GET" && href === COMPILE_DETAIL_URL) {
      const index = compileDetailReads;
      compileDetailReads += 1;
      return script.compileDetail ? script.compileDetail(index) : json(compileJobPayload());
    }
    if (method === "GET" && href === CONTRADICTIONS_URL) return json([]);
    if (method === "GET" && href === RELATIONSHIPS_URL) return json({ relationships: [] });
    throw new Error(`unexpected ${method} ${href}`);
  }) as unknown as typeof fetch;

  const client = new ApiClient({ baseUrl: "/api", headers: () => ({}), fetchImpl });
  return { client, seen };
}

function PanelHarness({
  client,
  listRefreshMs,
}: {
  client: ApiClient;
  listRefreshMs?: number;
}) {
  const ingest = useIngest({
    client,
    stackId: STACK,
    ...(listRefreshMs === undefined ? {} : { listRefreshMs }),
  });
  return <IngestJobsPanel ingest={ingest} onClose={() => {}} />;
}

const callsTo = (seen: readonly Call[], method: string, url: string): Call[] =>
  seen.filter((call) => call.method === method && call.url === url);

const compileRows = (): HTMLElement[] => screen.queryAllByTestId("compile-job-row");

const jobListRows = (container: HTMLElement): NodeListOf<HTMLLIElement> =>
  container.querySelectorAll(".job-list > li");

describe("IngestJobsPanel: the combined ingest + compile list (compile-job-consumer S5)", () => {
  it("shows both rows of the merged list, each from its own exact GET", async () => {
    const { client, seen } = harness({
      ingestJobs: () => json({ jobs: [INGEST_JOB] }),
      compileList: () => json({ jobs: [compileJobPayload()] }),
    });
    const { container } = render(<PanelHarness client={client} />);

    await waitFor(() => expect(jobListRows(container)).toHaveLength(2));

    // One ingest row and one clickable compile row in the SAME list.
    expect(screen.getByText(describeJob(INGEST_JOB))).toBeDefined();
    const compileRow = compileRows()[0]!;
    expect(compileRow.getAttribute("data-compile-job-id")).toBe(COMPILE_JOB_ID);
    expect(compileRow.textContent).toContain(COMPILE_JOB_ID);
    expect(compileRow.textContent).toContain("done");

    // The two exact GET paths, one per source.
    const requests = seen.map((call) => `${call.method} ${call.url}`);
    expect(requests).toContain(`GET ${INGEST_LIST_URL}`);
    expect(requests).toContain(`GET ${COMPILE_LIST_URL}`);
    expect(callsTo(seen, "GET", COMPILE_LIST_URL)).toHaveLength(1);
    expect(seen.filter((call) => call.url === COMPILE_LIST_URL).every((call) => call.method === "GET")).toBe(
      true,
    );
  });

  it("makes the compile row a button whose click opens CompileJobView and follows the job", async () => {
    const running = compileJobPayload({ status: "running" });
    const { client, seen } = harness({
      compileList: () => json({ jobs: [running] }),
      compileDetail: () => json(compileJobPayload({ status: "done" })),
    });
    render(<PanelHarness client={client} />);

    const row = await waitFor(() => {
      const found = compileRows()[0];
      expect(found).toBeDefined();
      return found as HTMLButtonElement;
    });
    expect(row.tagName).toBe("BUTTON");
    expect(row.getAttribute("data-testid")).toBe("compile-job-row");
    expect(row.getAttribute("data-compile-job-id")).toBe(COMPILE_JOB_ID);
    expect(row.textContent).toContain(COMPILE_JOB_ID);
    expect(row.textContent).toContain("running");
    expect(screen.queryByTestId(COMPILE_JOB_VIEW_TESTID)).toBeNull();

    await act(async () => {
      row.click();
    });

    const view = await waitFor(() => screen.getByTestId(COMPILE_JOB_VIEW_TESTID));
    // The five steps in contract order, drawn by the twin view.
    const steps = [...view.querySelectorAll("[data-compile-step]")].map((node) =>
      node.getAttribute("data-compile-step"),
    );
    expect(steps).toEqual([...COMPILE_STEP_NAMES]);
    // The click followed the job: the detail read was issued for that exact job id.
    await waitFor(() => expect(callsTo(seen, "GET", COMPILE_DETAIL_URL)).toHaveLength(1));
    expect(callsTo(seen, "GET", COMPILE_DETAIL_URL)[0]!.method).toBe("GET");
    expect(screen.getByTestId("compile-job-id").textContent).toBe(COMPILE_JOB_ID);
  });

  it("keeps the local recompile entry non-clickable beside the clickable compile row", async () => {
    const { client, seen } = harness({
      documents: () => json({ documents: [LISTED_DOCUMENT] }),
      compileList: () => json({ jobs: [compileJobPayload()] }),
      // The compile-job create route is absent: the exact sync fallback produces the local entry.
      answer: (call) => {
        if (call.method === "POST" && call.url === COMPILE_LIST_URL) {
          return json({ detail: "Not Found" }, 404);
        }
        if (call.method === "POST" && call.url === `/api/stacks/${STACK}/compile`) {
          return json({
            compiled: true,
            status: "done",
            dimensions: { source: { status: "done", chunks: 7 } },
          });
        }
        if (call.method === "POST" && call.url === `/api/stacks/${STACK}/compile-kg`) {
          return json({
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
        if (call.method === "POST" && call.url === `/api/stacks/${STACK}/lint-kg`) {
          return json({ stackId: STACK });
        }
        if (call.method === "POST" && call.url === "/api/lint/corpus") {
          return json({ ranAt: "2026-01-01T00:00:00.000Z" });
        }
        return undefined;
      },
    });
    const { container } = render(<PanelHarness client={client} />);

    fireEvent.click(
      await screen.findByRole("button", {
        name: ingestText("recompileDocumentLabel")("contrato.pdf"),
      }),
    );

    await waitFor(() =>
      expect(
        document.querySelector(`[data-local-recompile="${LOCAL_KEY}"] [data-recompile-state="done"]`),
      ).not.toBeNull(),
    );
    expect(callsTo(seen, "POST", COMPILE_LIST_URL)).toHaveLength(1);

    const localRow = document.querySelector(`[data-local-recompile="${LOCAL_KEY}"]`) as HTMLElement;
    // Ephemeral and nothing to press: no button, no id to follow.
    expect(localRow.querySelector("button")).toBeNull();
    expect(localRow.querySelector("code")).toBeNull();

    // The compile row beside it is a button, and the merged list holds both rows.
    expect(jobListRows(container)).toHaveLength(2);
    const compileRow = compileRows()[0]!;
    expect(compileRow.tagName).toBe("BUTTON");
    expect(compileRow.getAttribute("data-compile-job-id")).toBe(COMPILE_JOB_ID);
  });

  it("re-reads the compile list on the cadence while a job is queued or running", async () => {
    for (const status of ["queued", "running"] as const) {
      const { client, seen } = harness({
        compileList: () => json({ jobs: [compileJobPayload({ status })] }),
      });
      const { unmount } = render(<PanelHarness client={client} listRefreshMs={20} />);

      await waitFor(
        () => expect(callsTo(seen, "GET", COMPILE_LIST_URL).length).toBeGreaterThanOrEqual(2),
        { timeout: 2_000 },
      );
      expect(
        seen
          .filter((call) => call.url === COMPILE_LIST_URL)
          .every((call) => call.method === "GET"),
      ).toBe(true);
      unmount();
    }
  });

  it("keeps re-reading the compile list on the cadence when the list is empty or all-terminal", async () => {
    const bodies = [
      { jobs: [] },
      { jobs: [compileJobPayload({ status: "done" })] },
      {
        jobs: [
          compileJobPayload({ id: "cmp_1", status: "done" }),
          compileJobPayload({ id: "cmp_2", status: "failed" }),
        ],
      },
    ];
    for (const body of bodies) {
      const { client, seen } = harness({ compileList: () => json(body) });
      const { unmount } = render(<PanelHarness client={client} listRefreshMs={20} />);

      await waitFor(
        () => expect(callsTo(seen, "GET", COMPILE_LIST_URL).length).toBeGreaterThanOrEqual(2),
        { timeout: 2_000 },
      );
      expect(
        seen
          .filter((call) => call.url === COMPILE_LIST_URL)
          .every((call) => call.method === "GET"),
      ).toBe(true);
      unmount();
    }
  });

  it("drops a compile-list tick while a read is outstanding instead of stacking one", async () => {
    let release: (response: Response) => void = () => {};
    const pending = new Promise<Response>((resolve) => {
      release = resolve;
    });
    let reads = 0;
    const { client, seen } = harness({
      answer: (call) => {
        if (call.method === "GET" && call.url === COMPILE_LIST_URL) {
          reads += 1;
          return reads === 1 ? pending : json({ jobs: [] });
        }
        return undefined;
      },
    });
    const { unmount } = render(<PanelHarness client={client} listRefreshMs={20} />);

    await waitFor(() => expect(callsTo(seen, "GET", COMPILE_LIST_URL)).toHaveLength(1));
    // Several ticks land while the first read is still outstanding: none stacks a second GET.
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(callsTo(seen, "GET", COMPILE_LIST_URL)).toHaveLength(1);

    // Once it answers, the next tick carries on: the guard drops a tick, it does not stop the poll.
    await act(async () => {
      release(json({ jobs: [] }));
    });
    await waitFor(
      () => expect(callsTo(seen, "GET", COMPILE_LIST_URL).length).toBeGreaterThanOrEqual(2),
      { timeout: 2_000 },
    );
    unmount();
  });

  it("always-on list poll brings an externally created job with no interaction", async () => {
    let reads = 0;
    const external = compileJobPayload({ id: "cmp_external", status: "running" });
    const { client, seen } = harness({
      compileList: () => {
        reads += 1;
        return json({ jobs: reads >= 2 ? [external] : [] });
      },
    });
    const { unmount } = render(<PanelHarness client={client} listRefreshMs={20} />);

    const row = await waitFor(
      () => {
        const found = compileRows()[0];
        expect(found).toBeDefined();
        return found as HTMLElement;
      },
      { timeout: 2_000 },
    );
    expect(row.getAttribute("data-compile-job-id")).toBe("cmp_external");
    expect(row.textContent).toContain("running");
    // No write of any kind happened: the row came from the cadence alone.
    expect(seen.filter((call) => call.method !== "GET")).toEqual([]);
    unmount();
  });

  it("recompile shows the accepted compile job row and auto-selects CompileJobView with its steps", async () => {
    let created = false;
    const settled = compileJobPayload({ status: "done" });
    const { client, seen } = harness({
      documents: () => json({ documents: [LISTED_DOCUMENT] }),
      compileList: () => json({ jobs: created ? [settled] : [] }),
      compileDetail: () => json(settled),
      answer: (call) => {
        if (call.method === "POST" && call.url === COMPILE_LIST_URL) {
          created = true;
          return json(
            {
              jobId: COMPILE_JOB_ID,
              kind: "compile",
              stackId: STACK,
              status: "queued",
              createdAt: "2026-12-28T10:00:00.000Z",
            },
            202,
          );
        }
        return undefined;
      },
    });
    render(<PanelHarness client={client} />);

    await waitFor(() => expect(callsTo(seen, "GET", COMPILE_LIST_URL)).toHaveLength(1));
    expect(compileRows()).toHaveLength(0);
    expect(screen.queryByTestId(COMPILE_JOB_VIEW_TESTID)).toBeNull();

    fireEvent.click(
      await screen.findByRole("button", {
        name: ingestText("recompileDocumentLabel")("contrato.pdf"),
      }),
    );

    // The accepted job appears in the combined list without pressing Refresh.
    const row = await waitFor(() => {
      const found = compileRows()[0];
      expect(found).toBeDefined();
      return found as HTMLElement;
    });
    expect(row.getAttribute("data-compile-job-id")).toBe(COMPILE_JOB_ID);

    // The active compile job is auto-selected: CompileJobView is on screen with its five steps.
    const view = await waitFor(() => screen.getByTestId(COMPILE_JOB_VIEW_TESTID));
    expect(screen.getByTestId("compile-job-id").textContent).toBe(COMPILE_JOB_ID);
    const steps = [...view.querySelectorAll("[data-compile-step]")];
    expect(steps.map((node) => node.getAttribute("data-compile-step"))).toEqual([
      ...COMPILE_STEP_NAMES,
    ]);
    await waitFor(() =>
      expect(
        [...screen.getByTestId(COMPILE_JOB_VIEW_TESTID).querySelectorAll("[data-compile-step]")].every(
          (node) => node.getAttribute("data-compile-step-state") === "ok",
        ),
      ).toBe(true),
    );
    // No local fallback row: the create was accepted, so the job path ran.
    expect(document.querySelector("[data-local-recompile]")).toBeNull();
    expect(callsTo(seen, "POST", COMPILE_LIST_URL)).toHaveLength(1);
    for (const url of [
      `/api/stacks/${STACK}/compile`,
      `/api/stacks/${STACK}/compile-kg`,
      `/api/stacks/${STACK}/lint-kg`,
      "/api/lint/corpus",
    ]) {
      expect(callsTo(seen, "POST", url)).toHaveLength(0);
    }
  });

  it("a fallback recompile keeps LocalRecompileRow and never auto-selects CompileJobView", async () => {
    const { client, seen } = harness({
      documents: () => json({ documents: [LISTED_DOCUMENT] }),
      answer: (call) => {
        if (call.method === "POST" && call.url === COMPILE_LIST_URL) {
          return json({ detail: "Not Found" }, 404);
        }
        if (call.method === "POST" && call.url === `/api/stacks/${STACK}/compile`) {
          return json({
            compiled: true,
            status: "done",
            dimensions: { source: { status: "done", chunks: 7 } },
          });
        }
        if (call.method === "POST" && call.url === `/api/stacks/${STACK}/compile-kg`) {
          return json({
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
        if (call.method === "POST" && call.url === `/api/stacks/${STACK}/lint-kg`) {
          return json({ stackId: STACK });
        }
        if (call.method === "POST" && call.url === "/api/lint/corpus") {
          return json({ ranAt: "2026-01-01T00:00:00.000Z" });
        }
        return undefined;
      },
    });
    const { container } = render(<PanelHarness client={client} />);

    fireEvent.click(
      await screen.findByRole("button", {
        name: ingestText("recompileDocumentLabel")("contrato.pdf"),
      }),
    );

    const localRow = await waitFor(() => {
      const node = container.querySelector(
        `[data-local-recompile="${LOCAL_KEY}"]`,
      ) as HTMLElement | null;
      expect(node).not.toBeNull();
      return node as HTMLElement;
    });
    await waitFor(() =>
      expect(localRow.querySelector('[data-recompile-state="done"]')).not.toBeNull(),
    );
    expect(localRow.querySelector("button")).toBeNull();
    expect(localRow.querySelector("code")).toBeNull();
    expect(compileRows()).toHaveLength(0);
    expect(screen.queryByTestId(COMPILE_JOB_VIEW_TESTID)).toBeNull();
    // Only the mount read: a fallback/refusal creates no compile job to refresh for.
    expect(callsTo(seen, "GET", COMPILE_LIST_URL)).toHaveLength(1);
  });

  it("keeps IngestJobView for an ingest selection and never mounts the compile view", async () => {
    const { client, seen } = harness({
      ingestJobs: () => json({ jobs: [INGEST_JOB] }),
      compileList: () => json({ jobs: [compileJobPayload()] }),
      ingestDetail: () => json(INGEST_JOB),
    });
    render(<PanelHarness client={client} />);
    await waitFor(() => expect(compileRows()).toHaveLength(1));

    // Open the compile job first: the compile detail is the one on screen.
    await act(async () => {
      compileRows()[0]!.click();
    });
    await waitFor(() => expect(screen.getByTestId(COMPILE_JOB_VIEW_TESTID)).toBeDefined());

    // Then select the ingest job: its own view replaces the compile one.
    const ingestRow = screen.getByText(describeJob(INGEST_JOB)).closest("button");
    expect(ingestRow).not.toBeNull();
    await act(async () => {
      ingestRow!.click();
    });

    await waitFor(() =>
      expect(
        screen.getByRole("region", { name: ingestText("jobSectionLabel")(INGEST_JOB_ID) }),
      ).toBeDefined(),
    );
    expect(screen.queryByTestId(COMPILE_JOB_VIEW_TESTID)).toBeNull();
    expect(callsTo(seen, "GET", INGEST_DETAIL_URL)).toHaveLength(1);
  });

  it("a failing compile-list read (404) leaves the ingest list and the panel working, with no compile rows", async () => {
    const { client, seen } = harness({
      ingestJobs: () => json({ jobs: [INGEST_JOB] }),
      compileList: () =>
        json({ error: { code: "not_found", message: "no compile-jobs route" } }, 404),
      ingestDetail: () => json(INGEST_JOB),
    });
    const { container } = render(<PanelHarness client={client} />);

    await screen.findByText(describeJob(INGEST_JOB));
    await waitFor(() => expect(callsTo(seen, "GET", COMPILE_LIST_URL)).toHaveLength(1));
    expect(compileRows()).toHaveLength(0);
    expect(container.querySelector("[data-compile-job-id]")).toBeNull();
    expect(jobListRows(container)).toHaveLength(1);

    // The panel still works: the ingest row still opens its own detail.
    const ingestRow = screen.getByText(describeJob(INGEST_JOB)).closest("button");
    expect(ingestRow).not.toBeNull();
    await act(async () => {
      ingestRow!.click();
    });
    await waitFor(() =>
      expect(
        screen.getByRole("region", { name: ingestText("jobSectionLabel")(INGEST_JOB_ID) }),
      ).toBeDefined(),
    );
    expect(screen.queryByTestId(COMPILE_JOB_VIEW_TESTID)).toBeNull();
  });
});
