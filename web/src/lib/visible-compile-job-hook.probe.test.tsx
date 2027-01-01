import { describe, it, expect } from "vitest";
import { act, renderHook, waitFor } from "@testing-library/react";
import { ApiClient } from "./api.ts";
import { useIngest } from "./use-ingest.ts";

interface Call { method: string; url: string; body: string | undefined; headers: Record<string, string>; }
function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}
const STACK = "A";
const JOB_ID = "cmp_probe";
const CREATE_URL = `/api/stacks/${STACK}/compile-jobs`;
const POLL_URL = `${CREATE_URL}/${JOB_ID}`;

function harness(script: { create?: () => Response; poll?: (i: number) => Response; list?: (i: number) => Response } = {}) {
  const seen: Call[] = [];
  let pollIndex = 0;
  let listIndex = 0;
  const fetchImpl = (async (url: string, init?: RequestInit) => {
    const href = String(url);
    const method = init?.method ?? "GET";
    const call: Call = {
      method, url: href,
      body: typeof init?.body === "string" ? (init.body as string) : undefined,
      headers: { ...((init?.headers as Record<string, string> | undefined) ?? {}) },
    };
    seen.push(call);
    if (method === "POST" && href === CREATE_URL) {
      return script.create ? script.create() : json({ jobId: JOB_ID, kind: "compile", stackId: STACK, status: "queued", createdAt: "2026-12-28T10:00:00.000Z" }, 202);
    }
    if (method === "GET" && href === CREATE_URL) {
      const i = listIndex++; return script.list ? script.list(i) : json({ jobs: [] });
    }
    if (method === "GET" && href === POLL_URL) {
      const i = pollIndex++; return script.poll ? script.poll(i) : json({ id: JOB_ID, kind: "compile", status: "done" });
    }
    if (method === "POST" && href === `/api/stacks/${STACK}/compile`) return json({ compiled: true, status: "done", dimensions: { source: { status: "done", chunks: 7 } } });
    if (method === "POST" && href === `/api/stacks/${STACK}/compile-kg`) return json({ stackId: STACK, documents: [{ documentId: "d1", filename: "a.md", status: "compiled" }], totals: { documents: 1, compiled: 1, skipped: 0, failed: 0, findingsCreated: 1, durationMs: 4 } });
    if (method === "POST" && href === `/api/stacks/${STACK}/lint-kg`) return json({ stackId: STACK });
    if (method === "POST" && href === "/api/lint/corpus") return json({ ranAt: "2026-01-01T00:00:00.000Z" });
    if (method === "GET" && href.endsWith("/stacks")) return json({ stackIds: [STACK] });
    if (method === "GET" && href.endsWith("/documents")) return json({ documents: [] });
    return json({ jobs: [] });
  }) as unknown as typeof fetch;
  const client = new ApiClient({ baseUrl: "/api", headers: () => ({}), fetchImpl });
  return { seen, client, pollSleep: async (_ms: number) => {} };
}
const listReads = (seen: readonly Call[]) => seen.filter((c) => c.method === "GET" && c.url === CREATE_URL);
const detailReads = (seen: readonly Call[]) => seen.filter((c) => c.method === "GET" && c.url === POLL_URL);

describe("T2 independent probes (hook, S2/S3/S4)", () => {
  it("S3 negative: hook without panel (listLive false) never polls the compile list", async () => {
    const h = harness();
    const view = renderHook(() => useIngest({ client: h.client, stackId: STACK, listRefreshMs: 20 }));
    await waitFor(() => expect(view.result.current.loadingList).toBe(false));
    await new Promise((r) => setTimeout(r, 120));
    expect(listReads(h.seen)).toHaveLength(0);
    view.unmount();
  });

  it("S2 boundary: non-terminal snapshots do not refresh; terminal refreshes exactly once", async () => {
    const h = harness({
      poll: (i) => json({ id: JOB_ID, kind: "compile", status: i < 2 ? "running" : "done" }),
      list: (i) => json({ jobs: [{ id: JOB_ID, kind: "compile", stackId: STACK, status: i === 0 ? "running" : "done" }] }),
    });
    const view = renderHook(() => useIngest({ client: h.client, stackId: STACK, pollSleep: h.pollSleep }));
    await waitFor(() => expect(view.result.current.loadingList).toBe(false));
    await act(async () => { await view.result.current.recompileDocument("d1"); });
    expect(detailReads(h.seen)).toHaveLength(3);
    expect(listReads(h.seen)).toHaveLength(2);
    await waitFor(() => expect(view.result.current.compileJobs).toEqual([{ jobId: JOB_ID, kind: "compile", stackId: STACK, status: "done" }]));
    expect(view.result.current.activeCompileJob?.status).toBe("done");
    view.unmount();
  });

  it("S2 negative: accepted create with a failing follow still refreshed the list once", async () => {
    const h = harness({
      poll: () => json({ error: { code: "refused", message: "nope" } }, 404),
      list: () => json({ jobs: [{ id: JOB_ID, kind: "compile", stackId: STACK, status: "queued" }] }),
    });
    const view = renderHook(() => useIngest({ client: h.client, stackId: STACK, pollSleep: h.pollSleep }));
    await waitFor(() => expect(view.result.current.loadingList).toBe(false));
    await act(async () => { await view.result.current.recompileDocument("d1"); });
    expect(listReads(h.seen)).toHaveLength(1);
    expect(view.result.current.activeCompileJob?.jobId).toBe(JOB_ID);
    view.unmount();
  });

  it("S2 negative: exact sync fallback (create 404 no code) never refreshes the compile list", async () => {
    const h = harness({ create: () => json({ detail: "Not Found" }, 404) });
    const view = renderHook(() => useIngest({ client: h.client, stackId: STACK, pollSleep: h.pollSleep }));
    await waitFor(() => expect(view.result.current.loadingList).toBe(false));
    await act(async () => { await view.result.current.recompileDocument("d1"); });
    expect(listReads(h.seen)).toHaveLength(0);
    expect(view.result.current.localRecompiles?.[0]?.outcome.kind).toBe("done");
    expect(view.result.current.activeCompileJob).toBeUndefined();
    view.unmount();
  });

  it("S2 negative: startCompileJob refusal (500) refreshes no list and creates no active job", async () => {
    const h = harness({ create: () => json({ error: { code: "boom", message: "boom" } }, 500) });
    const view = renderHook(() => useIngest({ client: h.client, stackId: STACK, pollSleep: h.pollSleep }));
    await waitFor(() => expect(view.result.current.loadingList).toBe(false));
    let accepted: unknown;
    await act(async () => { accepted = await view.result.current.startCompileJob?.(STACK); });
    expect(accepted).toBeUndefined();
    expect(listReads(h.seen)).toHaveLength(0);
    expect(detailReads(h.seen)).toHaveLength(0);
    expect(view.result.current.activeCompileJob).toBeUndefined();
    view.unmount();
  });

  it("S2: startCompileJob accepted refreshes list and terminal refreshes again", async () => {
    const h = harness({
      poll: () => json({ id: JOB_ID, kind: "compile", status: "done" }),
      list: (i) => json({ jobs: [{ id: JOB_ID, kind: "compile", stackId: STACK, status: i === 0 ? "queued" : "done" }] }),
    });
    const view = renderHook(() => useIngest({ client: h.client, stackId: STACK, pollSleep: h.pollSleep }));
    await waitFor(() => expect(view.result.current.loadingList).toBe(false));
    await act(async () => { await view.result.current.startCompileJob?.(STACK); });
    expect(listReads(h.seen)).toHaveLength(2);
    await waitFor(() => expect(view.result.current.compileJobs?.[0]?.status).toBe("done"));
    view.unmount();
  });
});
