import { describe, it, expect } from "vitest";
import { act, render, screen, fireEvent, waitFor } from "@testing-library/react";
import { IngestJobsPanel } from "./IngestJobsPanel.tsx";
import { COMPILE_JOB_VIEW_TESTID } from "./CompileJobView.tsx";
import { ApiClient, type DocumentIngestState, type ListedDocument } from "../lib/api.ts";
import { describeJob, type IngestJob } from "../lib/ingest.ts";
import { ingestText } from "../lib/ingest-texts.ts";
import { useIngest } from "../lib/use-ingest.ts";

interface Call { method: string; url: string; body: string | undefined; headers: Record<string, string>; }
function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}
const STACK = "A";
const INGEST_JOB_ID = "ing_probe";
const COMPILE_JOB_ID = "cmp_probe";
const INGEST_LIST_URL = `/api/ingest/jobs?stackId=${STACK}`;
const INGEST_DETAIL_URL = `/api/ingest/jobs/${INGEST_JOB_ID}?stackId=${STACK}`;
const COMPILE_LIST_URL = `/api/stacks/${STACK}/compile-jobs`;
const COMPILE_DETAIL_URL = `${COMPILE_LIST_URL}/${COMPILE_JOB_ID}`;
const CONTRADICTIONS_URL = `/api/stacks/${STACK}/contradictions`;
const RELATIONSHIPS_URL = `/api/stacks/${STACK}/relationships?include_retired=false`;

const INGEST_JOB: IngestJob = {
  id: INGEST_JOB_ID,
  source: "https://example.com/article",
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
  ingest: { status: "succeeded", stage: "committing", attempts: [] },
  compile: { status: "succeeded", stage: "finalize", progress: null },
};
function ingestState(overrides: Partial<DocumentIngestState> = {}): DocumentIngestState {
  return { jobId: "job_1", requestedAt: "2026-01-01T00:00:00.000Z", ingestedAt: "2026-01-01T00:00:10.000Z", known: true, ...overrides };
}
const LISTED_DOCUMENT: ListedDocument = {
  id: "d1", filename: "contrato.pdf", bytes: 2048, contentType: "application/pdf",
  createdAt: "2026-01-01T00:00:00.000Z", contentHash: "a3".repeat(32), ingest: ingestState({ current: true }),
};
function payload(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: COMPILE_JOB_ID, kind: "compile", stackId: STACK, source: "recompile", status: "done",
    createdAt: "2026-12-28T10:00:00.000Z",
    steps: [
      { name: "wiki", status: "ok" }, { name: "kg", status: "ok" }, { name: "lintKg", status: "ok" },
      { name: "lintCorpus", status: "ok" }, { name: "prose", status: "ok" },
    ],
    ...overrides,
  };
}

interface Script {
  ingestJobs?: () => Response;
  compileList?: () => Response;
  compileDetail?: (i: number) => Response | Promise<Response>;
  ingestDetail?: () => Response;
  documents?: () => Response;
  answer?: (call: Call) => Response | Promise<Response> | undefined;
  deferredSleep?: boolean;
}

function harness(script: Script = {}) {
  const seen: Call[] = [];
  let compileDetailReads = 0;
  const sleepResolvers: Array<() => void> = [];
  const fetchImpl = (async (url: string, init?: RequestInit) => {
    const href = String(url);
    const method = init?.method ?? "GET";
    const call: Call = {
      method, url: href,
      body: typeof init?.body === "string" ? (init.body as string) : undefined,
      headers: { ...((init?.headers as Record<string, string> | undefined) ?? {}) },
    };
    seen.push(call);
    const custom = script.answer?.(call);
    if (custom) return custom;
    if (method === "GET" && href === "/api/stacks") return json({ stackIds: [STACK] });
    if (method === "GET" && href === "/api/documents") return script.documents ? script.documents() : json({ documents: [] });
    if (method === "GET" && href === INGEST_LIST_URL) return script.ingestJobs ? script.ingestJobs() : json({ jobs: [] });
    if (method === "GET" && href === INGEST_DETAIL_URL) return script.ingestDetail ? script.ingestDetail() : json(INGEST_JOB);
    if (method === "GET" && href === COMPILE_LIST_URL) return script.compileList ? script.compileList() : json({ jobs: [] });
    if (method === "GET" && href === COMPILE_DETAIL_URL) {
      const i = compileDetailReads++;
      return script.compileDetail ? script.compileDetail(i) : json(payload());
    }
    if (method === "GET" && href === CONTRADICTIONS_URL) return json([]);
    if (method === "GET" && href === RELATIONSHIPS_URL) return json({ relationships: [] });
    throw new Error(`unexpected ${method} ${href}`);
  }) as unknown as typeof fetch;
  const client = new ApiClient({ baseUrl: "/api", headers: () => ({}), fetchImpl });
  const pollSleep = script.deferredSleep
    ? (_ms: number) => new Promise<void>((resolve) => sleepResolvers.push(resolve))
    : async (_ms: number) => {};
  return { client, seen, sleepResolvers, pollSleep };
}

function PanelHarness({ client, stackId = STACK, listRefreshMs, pollSleep }: {
  client: ApiClient; stackId?: string | null; listRefreshMs?: number; pollSleep?: (ms: number) => Promise<void>;
}) {
  const ingest = useIngest({
    client, stackId,
    ...(listRefreshMs === undefined ? {} : { listRefreshMs }),
    ...(pollSleep === undefined ? {} : { pollSleep }),
  });
  return <IngestJobsPanel ingest={ingest} onClose={() => {}} />;
}
const callsTo = (seen: readonly Call[], method: string, url: string) => seen.filter((c) => c.method === method && c.url === url);
const compileRows = (): HTMLElement[] => screen.queryAllByTestId("compile-job-row");

describe("T2 independent probes (panel, S3/S4)", () => {
  it("S3 cleanup: unmounting the panel stops the always-on compile-list poll", async () => {
    const { client, seen } = harness({ compileList: () => json({ jobs: [] }) });
    const { unmount } = render(<PanelHarness client={client} listRefreshMs={20} />);
    await waitFor(() => expect(callsTo(seen, "GET", COMPILE_LIST_URL)).toHaveLength(1));
    unmount();
    const afterUnmount = callsTo(seen, "GET", COMPILE_LIST_URL).length;
    await new Promise((r) => setTimeout(r, 120));
    expect(callsTo(seen, "GET", COMPILE_LIST_URL).length).toBe(afterUnmount);
  });

  it("S3 boundary: with no resolved Stack the mounted panel issues no compile-list read or poll", async () => {
    const { client, seen } = harness();
    const { unmount } = render(<PanelHarness client={client} stackId={null} listRefreshMs={20} />);
    await new Promise((r) => setTimeout(r, 120));
    expect(callsTo(seen, "GET", COMPILE_LIST_URL)).toHaveLength(0);
    unmount();
  });

  it("S4: an external list row appears by poll alone and does NOT auto-select CompileJobView", async () => {
    let reads = 0;
    const external = payload({ id: "cmp_external", status: "running" });
    const { client, seen } = harness({
      compileList: () => { reads += 1; return json({ jobs: reads >= 2 ? [external] : [] }); },
      compileDetail: () => json(payload({ id: "cmp_external", status: "done" })),
    });
    const { unmount } = render(<PanelHarness client={client} listRefreshMs={20} />);
    const row = await waitFor(() => {
      const found = compileRows()[0];
      expect(found).toBeDefined();
      return found as HTMLElement;
    }, { timeout: 2_000 });
    expect(row.getAttribute("data-compile-job-id")).toBe("cmp_external");
    expect(screen.queryByTestId(COMPILE_JOB_VIEW_TESTID)).toBeNull();
    expect(callsTo(seen, "GET", `/api/stacks/${STACK}/compile-jobs/cmp_external`)).toHaveLength(0);
    await act(async () => { row.click(); });
    await waitFor(() => expect(screen.getByTestId(COMPILE_JOB_VIEW_TESTID)).toBeDefined());
    unmount();
  });

  it("S4: auto-select is keyed on jobId — an ingest selection is not stolen by a later snapshot of the same job", async () => {
    let created = false;
    const accepted = payload({ id: COMPILE_JOB_ID, status: "running" });
    const { client, seen, sleepResolvers, pollSleep } = harness({
      deferredSleep: true,
      documents: () => json({ documents: [LISTED_DOCUMENT] }),
      ingestJobs: () => json({ jobs: [INGEST_JOB] }),
      ingestDetail: () => json(INGEST_JOB),
      compileList: () => json({ jobs: created ? [accepted] : [] }),
      compileDetail: (i) => json(payload({ id: COMPILE_JOB_ID, status: i === 0 ? "running" : "done" })),
      answer: (call) => {
        if (call.method === "POST" && call.url === COMPILE_LIST_URL) {
          created = true;
          return json({ jobId: COMPILE_JOB_ID, kind: "compile", stackId: STACK, status: "queued", createdAt: "2026-12-28T10:00:00.000Z" }, 202);
        }
        return undefined;
      },
    });
    render(<PanelHarness client={client} pollSleep={pollSleep} />);
    await waitFor(() => expect(callsTo(seen, "GET", COMPILE_LIST_URL)).toHaveLength(1));
    await waitFor(() => expect(screen.getByText(describeJob(INGEST_JOB))).toBeDefined());

    fireEvent.click(await screen.findByRole("button", { name: ingestText("recompileDocumentLabel")("contrato.pdf") }));

    // The accepted job is auto-selected and CompileJobView is on screen.
    await waitFor(() => expect(screen.getByTestId(COMPILE_JOB_VIEW_TESTID)).toBeDefined());
    await waitFor(() => expect(callsTo(seen, "GET", COMPILE_DETAIL_URL)).toHaveLength(1));
    expect(screen.getByTestId("compile-job-id").textContent).toBe(COMPILE_JOB_ID);
    await waitFor(() => expect(sleepResolvers).toHaveLength(1));

    // The operator selects an INGEST row: the compile view is replaced.
    const ingestRow = screen.getByText(describeJob(INGEST_JOB)).closest("button");
    expect(ingestRow).not.toBeNull();
    await act(async () => { ingestRow!.click(); });
    await waitFor(() =>
      expect(screen.getByRole("region", { name: ingestText("jobSectionLabel")(INGEST_JOB_ID) })).toBeDefined(),
    );
    expect(screen.queryByTestId(COMPILE_JOB_VIEW_TESTID)).toBeNull();

    // The same compile job publishes its terminal snapshot (same jobId): it must not steal focus.
    await act(async () => { sleepResolvers[0]!(); });
    await waitFor(() => expect(callsTo(seen, "GET", COMPILE_DETAIL_URL)).toHaveLength(2));
    await new Promise((r) => setTimeout(r, 80));
    expect(screen.queryByTestId(COMPILE_JOB_VIEW_TESTID)).toBeNull();
    expect(screen.getByRole("region", { name: ingestText("jobSectionLabel")(INGEST_JOB_ID) })).toBeDefined();
    // One follow only: the auto-select effect never calls followCompileJob again.
    expect(callsTo(seen, "GET", COMPILE_DETAIL_URL)).toHaveLength(2);
  });

  it("S2/S3 race probe: an accepted create while a mount list read is in flight is recovered by the next poll", async () => {
    let releaseFirstList: ((r: Response) => void) | undefined;
    let listCalls = 0;
    const accepted = payload({ id: COMPILE_JOB_ID, status: "queued" });
    const { client, seen, pollSleep } = harness({
      documents: () => json({ documents: [LISTED_DOCUMENT] }),
      compileDetail: () => json(payload({ id: COMPILE_JOB_ID, status: "done" })),
      answer: (call) => {
        if (call.method === "GET" && call.url === COMPILE_LIST_URL) {
          listCalls += 1;
          if (listCalls === 1) {
            return new Promise<Response>((resolve) => { releaseFirstList = resolve; });
          }
          return json({ jobs: [accepted] });
        }
        if (call.method === "POST" && call.url === COMPILE_LIST_URL) {
          return json({ jobId: COMPILE_JOB_ID, kind: "compile", stackId: STACK, status: "queued", createdAt: "2026-12-28T10:00:00.000Z" }, 202);
        }
        return undefined;
      },
    });
    render(<PanelHarness client={client} listRefreshMs={20} pollSleep={pollSleep} />);
    await waitFor(() => expect(callsTo(seen, "GET", COMPILE_LIST_URL)).toHaveLength(1));
    fireEvent.click(
      await screen.findByRole("button", { name: ingestText("recompileDocumentLabel")("contrato.pdf") }),
    );
    // Accepted create's immediate refresh is dropped while the mount read is outstanding.
    await waitFor(() => expect(callsTo(seen, "POST", COMPILE_LIST_URL)).toHaveLength(1));
    await waitFor(() => expect(screen.getByTestId(COMPILE_JOB_VIEW_TESTID)).toBeDefined());
    await waitFor(() => expect(releaseFirstList).toBeDefined());
    await act(async () => { releaseFirstList!(json({ jobs: [] })); });
    // The always-on poll brings the job row on its own.
    const row = await waitFor(() => {
      const found = compileRows()[0];
      expect(found).toBeDefined();
      return found as HTMLElement;
    }, { timeout: 2_000 });
    expect(row.getAttribute("data-compile-job-id")).toBe(COMPILE_JOB_ID);
  });
});
