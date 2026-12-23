import { describe, it, expect } from "vitest";
import { act, renderHook, waitFor } from "@testing-library/react";
import { ApiClient } from "./api.ts";
import { ingestText } from "./ingest-texts.ts";
import { useIngest } from "./use-ingest.ts";

/**
 * WHY THESE ASSERTIONS
 *
 * «Recompilar» is the SYNCHRONOUS stack compile now (update-source-in-doc-row S12/S13/S14): ONE
 * body-less `POST /api/stacks/<stackId>/compile` and NO job. The facts that matter are all on the
 * wire or in the hook's public state: the path (the Stack in one encoded segment, never a header),
 * the absent body and content-type, the absence of any `/ingest/jobs` request or job follow, the
 * tolerant 200 outcome (compiled + `dimensions.source`), and the backend's own words for a
 * refusal (409 busy verbatim, 404/422/5xx kept). A mocked `compileStack` would prove none of that,
 * so every test here drives the REAL `ApiClient` over a stubbed transport and reads the requests
 * it actually serialized.
 */

interface Recorded {
  method: string;
  url: string;
  body: unknown;
  headers: Record<string, string>;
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
 * `answer` gets first refusal; everything else answers an empty listing so mount reads settle,
 * and the compile route answers the assumed 200 `{...CompileResult, dimensions}` unless a test
 * overrides it.
 */
function harness(answer?: (record: Recorded) => Response | undefined) {
  const seen: Recorded[] = [];
  const fetchImpl = (async (url: string, init?: RequestInit) => {
    const href = String(url);
    const method = init?.method ?? "GET";
    const record: Recorded = {
      method,
      url: href,
      body: init?.body,
      headers: { ...((init?.headers as Record<string, string> | undefined) ?? {}) },
    };
    seen.push(record);

    const custom = answer?.(record);
    if (custom) return custom;

    if (method === "POST" && /\/stacks\/[^/]+\/compile$/.test(href)) {
      return json({
        compiled: true,
        status: "done",
        dimensions: { source: { status: "done", chunks: 12, requests: 4 } },
      });
    }
    if (method === "GET" && href.endsWith("/stacks")) return json({ stackIds: ["A"] });
    if (method === "GET" && href.endsWith("/documents")) return json({ documents: [] });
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
    jobRequests: (from = 0) =>
      seen.slice(from).filter((record) => record.url.includes("/ingest/jobs")),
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
  it("POSTs the stack compile with the resolved Stack, NO body, no content-type, no x-stack-id, and touches no /ingest/jobs", async () => {
    const { seen, jobRequests, view } = await renderIngest("A");
    const before = seen.length;

    await act(async () => {
      await view.result.current.recompileDocument("d1", { stackId: "B" });
    });

    const afterClick = seen.slice(before);
    // ONE request after the click, and it is the stack compile: the Stack in the path as one
    // encoded segment, no body at all (not even `{}`), no content-type and no identity header.
    expect(afterClick).toHaveLength(1);
    const [compile] = afterClick;
    expect(compile!.method).toBe("POST");
    expect(compile!.url).toBe("/api/stacks/B/compile");
    expect(compile!.body).toBeUndefined();
    expect(compile!.headers["content-type"]).toBeUndefined();
    expect(compile!.headers["x-stack-id"]).toBeUndefined();
    // No job was created and nothing was followed.
    expect(jobRequests(before)).toEqual([]);
    expect(view.result.current.following).toBe(false);
    expect(view.result.current.recompilingIds.has("d1")).toBe(false);
    expect(view.result.current.recompileOutcomes["d1"]).toEqual({
      kind: "done",
      documentId: "d1",
      result: {
        compiled: true,
        status: "done",
        source: { status: "done", chunks: 12, requests: 4 },
      },
    });
  });

  it("falls back to the link's Stack when the call chooses none", async () => {
    const { seen, view } = await renderIngest("A");
    const before = seen.length;

    await act(async () => {
      await view.result.current.recompileDocument("d1");
    });

    expect(
      seen.slice(before).map((record) => `${record.method} ${record.url}`),
    ).toEqual(["POST /api/stacks/A/compile"]);
  });

  it("sends nothing and reports the unresolved Stack notice when no Stack is named", async () => {
    const { seen, view } = await renderIngest(null);
    const tenantRequests = () =>
      seen.filter((record) => !record.url.endsWith("/stacks"));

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

  it("holds the per-id in-flight marker until the single request answers, dropping a second click", async () => {
    const seen: Recorded[] = [];
    let releaseCompile: (response: Response) => void = () => {};
    const pendingCompile = new Promise<Response>((resolve) => {
      releaseCompile = resolve;
    });
    const fetchImpl = (async (url: string, init?: RequestInit) => {
      const href = String(url);
      const method = init?.method ?? "GET";
      seen.push({
        method,
        url: href,
        body: init?.body,
        headers: { ...((init?.headers as Record<string, string> | undefined) ?? {}) },
      });
      if (method === "POST" && href.includes("/compile")) return pendingCompile;
      if (method === "GET" && href.endsWith("/stacks")) return json({ stackIds: ["A"] });
      if (method === "GET" && href.endsWith("/documents")) return json({ documents: [] });
      return json({ jobs: [] });
    }) as unknown as typeof fetch;
    const client = new ApiClient({ baseUrl: "/api", headers: () => ({}), fetchImpl });
    const view = renderHook(() => useIngest({ client, stackId: "A" }));
    await waitFor(() => expect(view.result.current.loadingList).toBe(false));

    let first: Promise<void> = Promise.resolve();
    await act(async () => {
      first = view.result.current.recompileDocument("d1");
      await view.result.current.recompileDocument("d1");
    });
    // One request, the row's marker is up, and the second click was a no-op.
    expect(seen.filter((record) => record.method === "POST")).toHaveLength(1);
    expect(view.result.current.recompilingIds.has("d1")).toBe(true);

    await act(async () => {
      releaseCompile(
        json({ compiled: true, dimensions: { source: { status: "done", chunks: 2 } } }),
      );
      await first;
    });
    expect(view.result.current.recompilingIds.has("d1")).toBe(false);
    expect(view.result.current.recompileOutcomes["d1"]).toEqual({
      kind: "done",
      documentId: "d1",
      result: { compiled: true, source: { status: "done", chunks: 2 } },
    });
  });

  it("records 409 busy verbatim, with no job and no follow", async () => {
    const BUSY = "another compile is in progress";
    const { seen, jobRequests, view } = await renderIngest("A", (record) =>
      record.method === "POST" && record.url.includes("/compile")
        ? json({ error: { code: "busy", message: BUSY } }, 409)
        : undefined,
    );
    const before = seen.length;

    await act(async () => {
      await view.result.current.recompileDocument("d1", { stackId: "Z" });
    });

    expect(view.result.current.recompileOutcomes["d1"]).toEqual({
      kind: "failed",
      documentId: "d1",
      message: BUSY,
    });
    expect(jobRequests(before)).toEqual([]);
    expect(view.result.current.following).toBe(false);
    expect(view.result.current.recompilingIds.has("d1")).toBe(false);
  });

  it("records 404 and 422 in the backend's own words", async () => {
    const cases: Array<{ status: number; body: unknown; message: string }> = [
      {
        status: 404,
        body: { detail: "Stack 'A' not found", code: "stack_not_found" },
        message: "Stack 'A' not found",
      },
      { status: 422, body: { detail: [{ msg: "bad" }] }, message: "bad" },
    ];
    for (const entry of cases) {
      const { view } = await renderIngest("A", (record) =>
        record.method === "POST" && record.url.includes("/compile")
          ? json(entry.body, entry.status)
          : undefined,
      );

      await act(async () => {
        await view.result.current.recompileDocument("d1");
      });

      expect(view.result.current.recompileOutcomes["d1"]).toEqual({
        kind: "failed",
        documentId: "d1",
        message: entry.message,
      });
    }
  });

  it("records a 502 refusal in the backend's own words", async () => {
    const SAID = "the ingest service answered 500";
    const { view } = await renderIngest("A", (record) =>
      record.method === "POST" && record.url.includes("/compile")
        ? json({ error: "ingest_service_error", message: SAID }, 502)
        : undefined,
    );

    await act(async () => {
      await view.result.current.recompileDocument("d1");
    });

    expect(view.result.current.recompileOutcomes["d1"]).toEqual({
      kind: "failed",
      documentId: "d1",
      message: SAID,
    });
  });

  it("clears the previous verdict as soon as a new run is asked for", async () => {
    let failNext = true;
    const { view } = await renderIngest("A", (record) => {
      if (record.method !== "POST" || !record.url.includes("/compile")) return undefined;
      return failNext
        ? json({ error: { code: "busy", message: "another compile is in progress" } }, 409)
        : json({ compiled: true, dimensions: {} });
    });

    await act(async () => {
      await view.result.current.recompileDocument("d1");
    });
    expect(view.result.current.recompileOutcomes["d1"]?.kind).toBe("failed");

    failNext = false;
    await act(async () => {
      await view.result.current.recompileDocument("d1");
    });
    expect(view.result.current.recompileOutcomes["d1"]).toEqual({
      kind: "done",
      documentId: "d1",
      result: { compiled: true },
    });
  });

  it("still records a non-empty failed message when the refused compile answered an empty body", async () => {
    const { seen, jobRequests, view } = await renderIngest("A", (record) =>
      record.method === "POST" && record.url.includes("/compile")
        ? new Response("", { status: 502 })
        : undefined,
    );
    const before = seen.length;

    await act(async () => {
      await view.result.current.recompileDocument("d1");
    });

    const outcome = view.result.current.recompileOutcomes["d1"]!;
    expect(outcome.kind).toBe("failed");
    if (outcome.kind !== "failed") throw new Error("unreachable: kind was asserted above");
    expect(outcome.message.trim()).not.toBe("");
    // No job existed, so nothing was polled — and the per-id marker is not left behind.
    expect(jobRequests(before)).toEqual([]);
    expect(view.result.current.recompilingIds.size).toBe(0);
  });
});

describe("useIngest follow, unchanged by the recompile path", () => {
  it("still follows a job from the list with no recompile state attached", async () => {
    const { view } = await renderIngest("A");

    act(() => view.result.current.follow("job_plain"));
    await waitFor(() => expect(view.result.current.following).toBe(false));

    expect(view.result.current.recompileOutcomes).toEqual({});
    expect(view.result.current.recompilingIds.size).toBe(0);
  });
});

describe("probe T3: recompileDocument stays body-less even with a contract option (S12/S14)", () => {
  it("ignores ontologyContract and sends no body key", async () => {
    const { seen, view } = await renderIngest("A");
    const before = seen.length;

    await act(async () => {
      await view.result.current.recompileDocument("d1", {
        stackId: "A",
        ontologyContract: "strict",
      });
    });

    const afterClick = seen.slice(before);
    expect(afterClick).toHaveLength(1);
    expect(afterClick[0]!.method).toBe("POST");
    expect(afterClick[0]!.url).toBe("/api/stacks/A/compile");
    expect(afterClick[0]!.body).toBeUndefined();
    expect(afterClick[0]!.headers["content-type"]).toBeUndefined();
  });
});
