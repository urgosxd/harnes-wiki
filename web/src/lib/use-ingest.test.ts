import { describe, it, expect } from "vitest";
import { act, renderHook, waitFor } from "@testing-library/react";
import { ApiClient } from "./api.ts";
import type { IngestJob } from "./ingest.ts";
import { ingestText } from "./ingest-texts.ts";
import { useIngest } from "./use-ingest.ts";

/**
 * WHY THESE ASSERTIONS
 *
 * Re-compiling a document is a WRITE plus a FOLLOW, and the two facts that matter are both
 * on the wire: what the POST carries (`compile: true` and the resolved Stack) and what the
 * row is left holding when the request is refused or the accepted job ends. A mocked
 * `startIngestForDocument` would prove neither, so every test here drives the REAL
 * `ApiClient` over a stubbed transport and reads the request bodies it actually serialized.
 *
 * The rejected POST is its own case on purpose: a refusal is not a job, so nothing may be
 * followed and the row must still say what the backend said.
 */

/** One job snapshot, built so each test can settle it the way it needs. */
function job(overrides: Partial<IngestJob> = {}): IngestJob {
  return {
    id: "job_recompile_1",
    source: "document:d1",
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:05.000Z",
    ingest: { status: "succeeded", stage: "journaling", attempts: [] },
    compile: {
      status: "succeeded",
      stage: "finalize",
      progress: null,
      detail: { chunks: 12, requests: 4 },
    },
    ...overrides,
  };
}

interface Recorded {
  method: string;
  url: string;
  body: Record<string, unknown> | undefined;
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

/**
 * A real client over a recording transport.
 *
 * `answer` gets first refusal; everything else answers an accepted job plus a poll that is
 * already settled, so a follow ends on its first read unless the test says otherwise.
 */
function harness(answer?: (record: Recorded) => Response | undefined) {
  const seen: Recorded[] = [];
  const fetchImpl = (async (url: string, init?: RequestInit) => {
    const href = String(url);
    const method = init?.method ?? "GET";
    const record: Recorded = {
      method,
      url: href,
      body:
        typeof init?.body === "string"
          ? (JSON.parse(init.body) as Record<string, unknown>)
          : undefined,
    };
    seen.push(record);

    const custom = answer?.(record);
    if (custom) return custom;

    if (method === "POST" && href.endsWith("/ingest/jobs")) {
      return json(
        {
          jobId: job().id,
          status: "queued",
          stage: "queued",
          ingest: { status: "queued", attempts: [] },
          compile: { status: "queued", progress: null },
        },
        202,
      );
    }
    if (href.includes("/ingest/jobs/")) return json(job());
    if (href.endsWith("/documents")) return json({ documents: [] });
    return json({ jobs: [] });
  }) as unknown as typeof fetch;

  const client = new ApiClient({
    baseUrl: "/api",
    headers: () => ({}),
    fetchImpl,
  });

  return {
    seen,
    client,
    posts: () => seen.filter((record) => record.method === "POST"),
    polls: () => seen.filter((record) => record.method === "GET" && record.url.includes("/ingest/jobs/")),
  };
}

async function renderIngest(
  stackId: string | null,
  answer?: (record: Recorded) => Response | undefined,
) {
  const h = harness(answer);
  const view = renderHook(() => useIngest({ client: h.client, stackId }));
  await waitFor(() => expect(view.result.current.loadingList).toBe(false));
  return { ...h, view };
}

describe("useIngest recompileDocument", () => {
  it("POSTs compile: true with the resolved Stack and follows the accepted job", async () => {
    const { posts, polls, view } = await renderIngest("A");

    await act(async () => {
      await view.result.current.recompileDocument("d1", { stackId: "B" });
    });

    // ONE write, and the body is the shape the server route reads: a document, an explicit
    // compile, and the Stack chosen for this call.
    expect(posts()).toHaveLength(1);
    expect(posts()[0]!.url).toBe("/api/ingest/jobs");
    expect(posts()[0]!.body).toEqual({ documentId: "d1", compile: true, stackId: "B" });

    await waitFor(() => expect(view.result.current.following).toBe(false));
    // ONE follow of that job, in the Stack the write was scoped by: never a second poller.
    expect(polls().map((record) => record.url)).toEqual([
      "/api/ingest/jobs/job_recompile_1?stackId=B",
    ]);

    expect(view.result.current.recompilingIds.has("d1")).toBe(false);
    expect(view.result.current.recompileOutcomes["d1"]).toEqual({
      kind: "done",
      documentId: "d1",
      jobId: "job_recompile_1",
      ingestStatus: "succeeded",
      compileStatus: "succeeded",
      chunks: 12,
      requests: 4,
    });
  });

  it("falls back to the link's Stack when the call chooses none", async () => {
    const { posts, view } = await renderIngest("A");

    await act(async () => {
      await view.result.current.recompileDocument("d1");
    });

    expect(posts()[0]!.body).toEqual({ documentId: "d1", compile: true, stackId: "A" });
    await waitFor(() => expect(view.result.current.following).toBe(false));
  });

  it("sends nothing and reports the unresolved Stack notice when no Stack is named", async () => {
    const { seen, view } = await renderIngest(null);
    const tenantRequests = () => seen.filter((record) => !record.url.endsWith("/stacks"));

    await act(async () => {
      await view.result.current.recompileDocument("d1");
    });

    expect(tenantRequests()).toEqual([]);
    expect(view.result.current.pollNotice).toEqual({
      kind: "error",
      message: ingestText("unresolvedStackIdNotice"),
    });
    expect(view.result.current.recompileOutcomes["d1"]).toBeUndefined();
    expect(view.result.current.recompilingIds.has("d1")).toBe(false);
  });

  it("records a failed outcome from the backend's own words when the POST is rejected", async () => {
    const SAID = 'no Stack "Z" exists. Ask the service for its Stacks and use one of those.';
    const { posts, polls, view } = await renderIngest("A", (record) =>
      record.method === "POST" && record.url.endsWith("/ingest/jobs")
        ? json({ error: { code: "unknown_stack", message: SAID } }, 400)
        : undefined,
    );

    await act(async () => {
      await view.result.current.recompileDocument("d1", { stackId: "Z" });
    });

    expect(posts()).toHaveLength(1);
    // A refusal is not a job: there is nothing to follow, and nothing was.
    expect(polls()).toEqual([]);
    expect(view.result.current.recompileOutcomes["d1"]).toEqual({
      kind: "failed",
      documentId: "d1",
      jobId: null,
      message: SAID,
    });
    expect(view.result.current.recompilingIds.has("d1")).toBe(false);
  });

  it("records the job's compile error when the followed job settles with a failed compile", async () => {
    const SAID = "compile failed: 3 unresolved contradictions";
    const { view } = await renderIngest("A", (record) =>
      record.method === "GET" && record.url.includes("/ingest/jobs/")
        ? json(
            job({
              compile: {
                status: "failed",
                stage: "extraction",
                progress: null,
                error: SAID,
              },
            }),
          )
        : undefined,
    );

    await act(async () => {
      await view.result.current.recompileDocument("d1");
    });

    await waitFor(() =>
      expect(view.result.current.recompileOutcomes["d1"]).toEqual({
        kind: "failed",
        documentId: "d1",
        jobId: "job_recompile_1",
        message: SAID,
      }),
    );
    expect(view.result.current.recompilingIds.has("d1")).toBe(false);
  });

  it("clears the previous verdict as soon as a new run is asked for", async () => {
    let failNext = true;
    const { view } = await renderIngest("A", (record) =>
      record.method === "POST" && failNext
        ? json({ error: { code: "unknown_stack", message: "first run refused" } }, 400)
        : undefined,
    );

    await act(async () => {
      await view.result.current.recompileDocument("d1");
    });
    expect(view.result.current.recompileOutcomes["d1"]?.kind).toBe("failed");

    failNext = false;
    await act(async () => {
      await view.result.current.recompileDocument("d1");
    });

    await waitFor(() =>
      expect(view.result.current.recompileOutcomes["d1"]?.kind).toBe("done"),
    );
  });

  it("records a failed outcome for a compile that settled busy, never done", async () => {
    // `busy` is terminal for the compile half (the source is on disk, the compile needs a
    // retry), so the followed job DOES settle — and a re-compile asked for a compile, so a
    // busy compile is not the success it was asked for. The row must say failed, keep the
    // job id it followed, and carry a message rather than an empty string.
    const { view } = await renderIngest("A", (record) =>
      record.method === "GET" && record.url.includes("/ingest/jobs/")
        ? json(job({ compile: { status: "busy", stage: "finalize", progress: null } }))
        : undefined,
    );

    await act(async () => {
      await view.result.current.recompileDocument("d1");
    });

    await waitFor(() =>
      expect(view.result.current.recompileOutcomes["d1"]?.kind).toBe("failed"),
    );
    const outcome = view.result.current.recompileOutcomes["d1"]!;
    expect(outcome.kind).toBe("failed");
    // The kind discriminates the union: only the failed variant carries a message.
    if (outcome.kind !== "failed") throw new Error("unreachable: kind was asserted above");
    expect(outcome.jobId).toBe("job_recompile_1");
    expect(outcome.message.trim().length).toBeGreaterThan(0);
    expect(view.result.current.recompilingIds.has("d1")).toBe(false);
  });

  it("still records a non-empty failed message when the refused POST answered an empty body", async () => {
    // A gateway that answers 502 with NO body is the refusal whose envelope carries nothing:
    // `noticeFor` still has to produce a sentence (never an empty alert), the refusal is not a
    // job so nothing is followed, and the row's marker drops.
    const { seen, view } = await renderIngest("A", (record) =>
      record.method === "POST" && record.url.endsWith("/ingest/jobs")
        ? new Response("", { status: 502 })
        : undefined,
    );

    await act(async () => {
      await view.result.current.recompileDocument("d1");
    });

    const outcome = view.result.current.recompileOutcomes["d1"]!;
    expect(outcome.kind).toBe("failed");
    if (outcome.kind !== "failed") throw new Error("unreachable: kind was asserted above");
    expect(outcome.jobId).toBeNull();
    expect(outcome.message.trim()).not.toBe("");
    // No job existed, so no job was polled — and the per-id marker is not left behind.
    expect(seen.some((record) => record.url.includes("/ingest/jobs/job_recompile_1"))).toBe(false);
    expect(view.result.current.recompilingIds.size).toBe(0);
  });
});

describe("useIngest follow, unchanged by the recompile path", () => {
  it("still follows a job from the list with no recompile state attached", async () => {
    const { polls, view } = await renderIngest("A");

    act(() => view.result.current.follow("job_plain"));
    await waitFor(() => expect(view.result.current.following).toBe(false));

    expect(view.result.current.activeJob).not.toBeNull();
    expect(view.result.current.activeId).toBe("job_plain");
    expect(polls().map((record) => record.url)).toEqual([
      "/api/ingest/jobs/job_plain?stackId=A",
    ]);
    expect(view.result.current.recompileOutcomes).toEqual({});
    expect(view.result.current.recompilingIds.size).toBe(0);
  });
});
