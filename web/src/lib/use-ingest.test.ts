import { describe, it, expect } from "vitest";
import { act, renderHook, waitFor } from "@testing-library/react";
import { ApiClient } from "./api.ts";
import { ingestText } from "./ingest-texts.ts";
import { useIngest } from "./use-ingest.ts";

/**
 * WHY THESE ASSERTIONS
 *
 * «Recompilar todo» is the FOUR-STEP sequence now (recompile-todo S6): the wiki compile, the
 * stack-wide KG compile, the KG lint and the corpus lint, each a body-less POST and none of them
 * a job. The facts that matter are all on the wire or in the hook's public state: the ORDER of the
 * four paths, the Stack in one encoded path segment (never a header) except on the corpus lint
 * which keeps `x-stack-id`, the absent body and content-type, the absence of any `/ingest/jobs`
 * request or job follow, the per-step outcome (the wiki compile's `dimensions.source` kept), and
 * the backend's own words for a refusal — with `409 busy` classified by CODE and stopping the
 * sequence. A mocked client would prove none of that, so every test here drives the REAL
 * `ApiClient` over a stubbed transport and reads the requests it actually serialized.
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

describe("useIngest recompileDocument: the «Recompilar todo» sequence", () => {
  const STEP_ORDER = [
    "POST /api/stacks/A/compile",
    "POST /api/stacks/A/compile-kg",
    "POST /api/stacks/A/lint-kg",
    "POST /api/lint/corpus",
  ];

  /** Every request the click left, as `METHOD url`, so order and count are visible. */
  const writes = (records: readonly Recorded[]) =>
    records
      .filter((record) => record.method !== "GET")
      .map((record) => `${record.method} ${record.url}`);

  it("runs the four steps in order with the resolved Stack, every one body-less and none touching /ingest/jobs", async () => {
    const { seen, jobRequests, view } = await renderIngest("A");
    const before = seen.length;

    await act(async () => {
      await view.result.current.recompileDocument("d1", { stackId: "B" });
    });

    const afterClick = seen.slice(before);
    // FOUR requests, in the order S6 names them, and nothing else written after the click.
    expect(writes(afterClick)).toEqual([
      "POST /api/stacks/B/compile",
      "POST /api/stacks/B/compile-kg",
      "POST /api/stacks/B/lint-kg",
      "POST /api/lint/corpus",
    ]);
    // Every one of them is body-less with no content-type; the `/stacks/*` family carries no
    // `x-stack-id` header and the corpus lint keeps its own.
    for (const record of afterClick) {
      expect(record.body).toBeUndefined();
      expect(record.headers["content-type"]).toBeUndefined();
    }
    expect(afterClick.slice(0, 3).every((record) => record.headers["x-stack-id"] === undefined)).toBe(
      true,
    );
    expect(afterClick[3]!.headers["x-stack-id"]).toBe("B");
    // No job was created and nothing was followed.
    expect(jobRequests(before)).toEqual([]);
    expect(view.result.current.following).toBe(false);
    expect(view.result.current.recompilingIds.has("d1")).toBe(false);
    expect(view.result.current.recompileOutcomes["d1"]).toEqual({
      documentId: "d1",
      kind: "done",
      steps: [
        {
          kind: "ok",
          step: "wiki",
          result: {
            compiled: true,
            status: "done",
            source: { status: "done", chunks: 12, requests: 4 },
          },
        },
        { kind: "ok", step: "kg" },
        { kind: "ok", step: "lintKg" },
        { kind: "ok", step: "lintCorpus" },
      ],
    });
    // The sequence settled once, so the findings surface has one refresh to consume.
    expect(view.result.current.recompileSettled).toBe(1);
  });

  it("falls back to the link's Stack when the call chooses none", async () => {
    const { seen, view } = await renderIngest("A");
    const before = seen.length;

    await act(async () => {
      await view.result.current.recompileDocument("d1");
    });

    expect(writes(seen.slice(before))).toEqual(STEP_ORDER);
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
    // Nothing ran, so nothing settled.
    expect(view.result.current.recompileSettled).toBe(0);
  });

  it("holds the per-id in-flight marker until the sequence settles, dropping a second click", async () => {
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
      // Only the FIRST step is held open, so the marker can be observed mid-sequence; the
      // remaining steps answer at once once it is released.
      if (method === "POST" && href === "/api/stacks/A/compile") return pendingCompile;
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
    expect(writes(seen)).toEqual(["POST /api/stacks/A/compile"]);
    expect(view.result.current.recompilingIds.has("d1")).toBe(true);

    await act(async () => {
      releaseCompile(
        json({ compiled: true, dimensions: { source: { status: "done", chunks: 2 } } }),
      );
      await first;
    });
    expect(view.result.current.recompilingIds.has("d1")).toBe(false);
    expect(writes(seen)).toEqual(STEP_ORDER);
    expect(view.result.current.recompileOutcomes["d1"]).toEqual({
      documentId: "d1",
      kind: "done",
      steps: [
        {
          kind: "ok",
          step: "wiki",
          result: { compiled: true, source: { status: "done", chunks: 2 } },
        },
        { kind: "ok", step: "kg" },
        { kind: "ok", step: "lintKg" },
        { kind: "ok", step: "lintCorpus" },
      ],
    });
  });

  it("a 409 busy stops the sequence there and records the host's sentence verbatim", async () => {
    const BUSY = "another compile is in progress";
    const { seen, jobRequests, view } = await renderIngest("A", (record) =>
      record.method === "POST" && record.url.includes("/compile")
        ? json({ error: { code: "busy", message: BUSY } }, 409)
        : undefined,
    );
    const before = seen.length;

    await act(async () => {
      await view.result.current.recompileDocument("d1", { stackId: "A" });
    });

    // The first step answered busy, so the other three never left the browser.
    expect(writes(seen.slice(before))).toEqual(["POST /api/stacks/A/compile"]);
    expect(view.result.current.recompileOutcomes["d1"]).toEqual({
      documentId: "d1",
      kind: "busy",
      steps: [{ kind: "busy", step: "wiki", message: BUSY }],
    });
    expect(jobRequests(before)).toEqual([]);
    expect(view.result.current.following).toBe(false);
    expect(view.result.current.recompilingIds.has("d1")).toBe(false);
  });

  it("classifies busy by the error CODE, never by the message text", async () => {
    const BUSY = "another compile is in progress";
    // A 409 whose code is NOT `busy` keeps its own meaning: the step failed and the rest still run.
    const notBusy = await renderIngest("A", (record) =>
      record.method === "POST" && record.url === "/api/stacks/A/compile"
        ? json({ error: { code: "job_changed", message: BUSY } }, 409)
        : undefined,
    );
    await act(async () => {
      await notBusy.view.result.current.recompileDocument("d1");
    });
    expect(notBusy.view.result.current.recompileOutcomes["d1"]?.steps).toHaveLength(4);
    // All four requests left the browser, in order: the STATUS alone aborts nothing, only the
    // code allow-list does.
    expect(writes(notBusy.seen)).toEqual(STEP_ORDER);
    expect(notBusy.view.result.current.recompileOutcomes["d1"]?.steps[0]).toEqual({
      kind: "failed",
      step: "wiki",
      message: BUSY,
    });
    // The three later steps still ran and answered 2xx.
    expect(notBusy.view.result.current.recompileOutcomes["d1"]?.steps.slice(1)).toEqual([
      { kind: "ok", step: "kg" },
      { kind: "ok", step: "lintKg" },
      { kind: "ok", step: "lintCorpus" },
    ]);
    expect(notBusy.view.result.current.recompileOutcomes["d1"]?.kind).toBe("failed");

    // And a `busy` code whose message says nothing about compiling still aborts the sequence.
    const busy = await renderIngest("A", (record) =>
      record.method === "POST" && record.url === "/api/stacks/A/compile"
        ? json({ error: { code: "busy", message: "lock held" } }, 409)
        : undefined,
    );
    await act(async () => {
      await busy.view.result.current.recompileDocument("d1");
    });
    expect(busy.view.result.current.recompileOutcomes["d1"]).toEqual({
      documentId: "d1",
      kind: "busy",
      steps: [{ kind: "busy", step: "wiki", message: "lock held" }],
    });
  });

  it("records 404 and 422 in the backend's own words and keeps running the remaining steps", async () => {
    const cases: Array<{ status: number; body: unknown; message: string }> = [
      {
        status: 404,
        body: { detail: "Stack 'A' not found", code: "stack_not_found" },
        message: "Stack 'A' not found",
      },
      { status: 422, body: { detail: [{ msg: "bad" }] }, message: "bad" },
    ];
    for (const entry of cases) {
      const { seen, view } = await renderIngest("A", (record) =>
        record.method === "POST" && record.url === "/api/stacks/A/compile"
          ? json(entry.body, entry.status)
          : undefined,
      );

      await act(async () => {
        await view.result.current.recompileDocument("d1");
      });

      expect(writes(seen)).toEqual(STEP_ORDER);
      expect(view.result.current.recompileOutcomes["d1"]?.steps[0]).toEqual({
        kind: "failed",
        step: "wiki",
        message: entry.message,
      });
      expect(view.result.current.recompileOutcomes["d1"]?.kind).toBe("failed");
    }
  });

  it("records a 502 refusal in the backend's own words", async () => {
    const SAID = "the ingest service answered 500";
    const { view } = await renderIngest("A", (record) =>
      record.method === "POST" && record.url === "/api/stacks/A/compile"
        ? json({ error: "ingest_service_error", message: SAID }, 502)
        : undefined,
    );

    await act(async () => {
      await view.result.current.recompileDocument("d1");
    });

    expect(view.result.current.recompileOutcomes["d1"]?.steps[0]).toEqual({
      kind: "failed",
      step: "wiki",
      message: SAID,
    });
  });

  it("clears the previous verdict as soon as a new run is asked for", async () => {
    let failNext = true;
    const { view } = await renderIngest("A", (record) => {
      if (record.method !== "POST" || record.url !== "/api/stacks/A/compile") return undefined;
      return failNext
        ? json({ error: { code: "busy", message: "another compile is in progress" } }, 409)
        : json({ compiled: true, dimensions: {} });
    });

    await act(async () => {
      await view.result.current.recompileDocument("d1");
    });
    expect(view.result.current.recompileOutcomes["d1"]?.kind).toBe("busy");

    failNext = false;
    await act(async () => {
      await view.result.current.recompileDocument("d1");
    });
    expect(view.result.current.recompileOutcomes["d1"]).toEqual({
      documentId: "d1",
      kind: "done",
      steps: [
        { kind: "ok", step: "wiki", result: { compiled: true } },
        { kind: "ok", step: "kg" },
        { kind: "ok", step: "lintKg" },
        { kind: "ok", step: "lintCorpus" },
      ],
    });
    // Two sequences settled, one per click.
    expect(view.result.current.recompileSettled).toBe(2);
  });

  it("still records a non-empty failed message when the refused compile answered an empty body", async () => {
    const { seen, jobRequests, view } = await renderIngest("A", (record) =>
      record.method === "POST" && record.url === "/api/stacks/A/compile"
        ? new Response("", { status: 502 })
        : undefined,
    );
    const before = seen.length;

    await act(async () => {
      await view.result.current.recompileDocument("d1");
    });

    const outcome = view.result.current.recompileOutcomes["d1"]!;
    expect(outcome.kind).toBe("failed");
    const first = outcome.steps[0]!;
    expect(first.kind).toBe("failed");
    if (first.kind !== "failed") throw new Error("unreachable: kind was asserted above");
    expect(first.message.trim()).not.toBe("");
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
    // All four steps stay body-less: the contract choice rides on no recompile request.
    expect(afterClick).toHaveLength(4);
    for (const record of afterClick) {
      expect(record.method).toBe("POST");
      expect(record.body).toBeUndefined();
      expect(record.headers["content-type"]).toBeUndefined();
    }
    expect(afterClick[0]!.url).toBe("/api/stacks/A/compile");
  });
});
