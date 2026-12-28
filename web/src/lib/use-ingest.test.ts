import { describe, it, expect, vi } from "vitest";
import { act, renderHook, waitFor } from "@testing-library/react";
import { ApiClient } from "./api.ts";
import { ingestText, recompileSummaryText } from "./ingest-texts.ts";
import { documentRecompileStepText, useIngest } from "./use-ingest.ts";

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
    if (method === "POST" && /\/stacks\/[^/]+\/compile-kg$/.test(href)) {
      return json({
        stackId: "A",
        documents: [{ documentId: "d1", filename: "a.md", status: "compiled" }],
        totals: {
          documents: 1,
          compiled: 1,
          skipped: 0,
          failed: 0,
          findingsCreated: 1,
          durationMs: 4,
        },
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

/**
 * The KG facts the harness's default `compile-kg` answer produces: ONE document, compiled, none
 * skipped, none failed. Readable totals with a readable `documents[]`, so no field is invented.
 */
const KG_ONE_COMPILED = {
  documents: 1,
  compiled: 1,
  skipped: 0,
  failed: 0,
  skippedGroups: [],
  failedNotes: [],
} as const;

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
      // compile-job-consumer S4: the create attempt is not a sync-flow step, so the sync-flow pins see only the four POSTs.
      .filter((record) => record.method !== "GET" && !record.url.includes("/compile-jobs"))
      .map((record) => `${record.method} ${record.url}`);

  it("runs the four steps in order with the resolved Stack, every one body-less and none touching /ingest/jobs", async () => {
    const { seen, jobRequests, view } = await renderIngest("A");
    const before = seen.length;

    await act(async () => {
      await view.result.current.recompileDocument("d1", { stackId: "B" });
    });

    // compile-job-consumer S4: the create attempt precedes the sync POSTs; these pins read only the sync steps.
    const afterClick = seen.slice(before).filter((record) => !record.url.includes("/compile-jobs"));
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
        { kind: "ok", step: "kg", kg: KG_ONE_COMPILED },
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
      if (method === "POST" && href === "/api/stacks/A/compile-kg") {
        return json({
          stackId: "A",
          documents: [{ documentId: "d1", filename: "a.md", status: "compiled" }],
          totals: {
            documents: 1,
            compiled: 1,
            skipped: 0,
            failed: 0,
            findingsCreated: 1,
            durationMs: 4,
          },
        });
      }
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
        { kind: "ok", step: "kg", kg: KG_ONE_COMPILED },
        { kind: "ok", step: "lintKg" },
        { kind: "ok", step: "lintCorpus" },
      ],
    });
  });

  it("a 409 busy stops the sequence there and records the host's sentence verbatim", async () => {
    const BUSY = "another compile is in progress";
    const { seen, jobRequests, view } = await renderIngest("A", (record) =>
      // compile-job-consumer S4: the create attempt keeps the route-less 200 `{jobs: []}` so the
      // fallback reaches the sync wiki step this pin names.
      record.method === "POST" && record.url === "/api/stacks/A/compile"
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
      { kind: "ok", step: "kg", kg: KG_ONE_COMPILED },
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
        { kind: "ok", step: "kg", kg: KG_ONE_COMPILED },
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

    // compile-job-consumer S4: the create attempt precedes the sync POSTs; these pins read only the sync steps.
    const afterClick = seen.slice(before).filter((record) => !record.url.includes("/compile-jobs"));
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

/**
 * WHY THESE ASSERTIONS
 *
 * The per-step state must say what the compiles ACTUALLY did (recompile-todo-honest-status
 * S1/S2/S3): a KG compile that skipped every document is NOT ok, a wiki compile that answered
 * `errors[]` is a warning and not a clean ok, and a `200` whose body is absent or unparseable is
 * an UNKNOWN outcome rather than an invented zero. Every case drives the REAL `ApiClient` over a
 * recording transport and reads the outcome the hook publishes plus the sentence the row draws,
 * so neither the wire shape nor the copy can drift without a test noticing.
 */
describe("useIngest recompileDocument: the honest per-step outcome (S1/S2/S3)", () => {
  const STEP_ORDER = [
    "POST /api/stacks/A/compile",
    "POST /api/stacks/A/compile-kg",
    "POST /api/stacks/A/lint-kg",
    "POST /api/lint/corpus",
  ];

  const writes = (records: readonly Recorded[]) =>
    records
      // compile-job-consumer S4: the create attempt is not a sync-flow step, so the sync-flow pins see only the four POSTs.
      .filter((record) => record.method !== "GET" && !record.url.includes("/compile-jobs"))
      .map((record) => `${record.method} ${record.url}`);

  /** Answers the KG compile with `body` and leaves every other route to the harness. */
  const kgAnswer =
    (body: unknown) =>
    (record: Recorded): Response | undefined =>
      record.method === "POST" && record.url === "/api/stacks/A/compile-kg"
        ? json(body)
        : undefined;

  it("KG all skipped with reason: kind skipped (never ok), with the grouped count and reason shown", async () => {
    const { view } = await renderIngest(
      "A",
      kgAnswer({
        stackId: "A",
        documents: [
          { documentId: "d1", filename: "a.md", status: "skipped", reason: "no_chunks" },
          { documentId: "d2", filename: "b.md", status: "skipped", reason: "no_chunks" },
        ],
        totals: { documents: 2, compiled: 0, skipped: 2, failed: 0, findingsCreated: 0, durationMs: 5 },
      }),
    );

    await act(async () => {
      await view.result.current.recompileDocument("d1");
    });

    const outcome = view.result.current.recompileOutcomes["d1"]!;
    const kg = outcome.steps[1]!;
    expect(kg).toEqual({
      kind: "skipped",
      step: "kg",
      kg: {
        documents: 2,
        compiled: 0,
        skipped: 2,
        failed: 0,
        skippedGroups: [{ count: 2, reason: "no_chunks" }],
        failedNotes: [],
      },
    });
    // Not a failure and not the lock: the sequence ran to the end.
    expect(outcome.kind).toBe("done");
    expect(outcome.steps.map((step) => step.kind)).toEqual(["ok", "skipped", "ok", "ok"]);
    // The sentence quotes the grouped count and the payload's own reason verbatim, and the copy
    // keys pin the exact wording the Spec quotes.
    const sentence = documentRecompileStepText(kg);
    expect(sentence).toContain(ingestText("recompileStepKg"));
    expect(sentence).toContain("2 documentos skipped (no_chunks)");
    expect(ingestText("recompileStepKgSkippedGroup")(2, "no_chunks")).toBe(
      "2 documentos skipped (no_chunks)",
    );
    expect(ingestText("recompileStepKgSkippedGroup")(1, "no_chunks")).toBe(
      "1 documento skipped (no_chunks)",
    );
    expect(recompileSummaryText(outcome.steps)).toBe(
      "wiki ok · kg sin compilar (2 skipped) · lints ok",
    );
  });

  it("KG compiles 1 and skips 1: kind ok, and the skipped document is still named with its reason", async () => {
    const { view } = await renderIngest(
      "A",
      kgAnswer({
        stackId: "A",
        documents: [
          { documentId: "d1", filename: "a.md", status: "compiled" },
          { documentId: "d2", filename: "b.md", status: "skipped", reason: "no_chunks" },
        ],
        totals: { documents: 2, compiled: 1, skipped: 1, failed: 0, findingsCreated: 2, durationMs: 9 },
      }),
    );

    await act(async () => {
      await view.result.current.recompileDocument("d1");
    });

    const outcome = view.result.current.recompileOutcomes["d1"]!;
    const kg = outcome.steps[1]!;
    expect(kg).toEqual({
      kind: "ok",
      step: "kg",
      kg: {
        documents: 2,
        compiled: 1,
        skipped: 1,
        failed: 0,
        skippedGroups: [{ count: 1, reason: "no_chunks" }],
        failedNotes: [],
      },
    });
    const sentence = documentRecompileStepText(kg);
    expect(sentence).toContain("1 documento skipped (no_chunks)");
    expect(sentence).toContain("compiled 1");
    expect(sentence).toContain("skipped 1");
    expect(recompileSummaryText(outcome.steps)).toBe("wiki ok · kg ok · lints ok");
  });

  it("KG 200 with 0 documents and 0 compiled: kind ok with the honest 0-documents detail", async () => {
    const { view } = await renderIngest(
      "A",
      kgAnswer({
        stackId: "A",
        documents: [],
        totals: { documents: 0, compiled: 0, skipped: 0, failed: 0, findingsCreated: 0, durationMs: 1 },
      }),
    );

    await act(async () => {
      await view.result.current.recompileDocument("d1");
    });

    const outcome = view.result.current.recompileOutcomes["d1"]!;
    expect(outcome.steps[1]).toEqual({
      kind: "ok",
      step: "kg",
      kg: {
        documents: 0,
        compiled: 0,
        skipped: 0,
        failed: 0,
        skippedGroups: [],
        failedNotes: [],
      },
    });
    const sentence = documentRecompileStepText(outcome.steps[1]!);
    expect(sentence).toContain("documents 0");
    expect(sentence).toContain(ingestText("recompileKgNothingToCompile"));
  });

  it("wiki compiled 0 / skipped 1: kind ok showing the real counts, and the later steps still run", async () => {
    const { seen, view } = await renderIngest("A", (record) =>
      record.method === "POST" && record.url === "/api/stacks/A/compile"
        ? json({ compiled: 0, skipped: 1, deleted: 0, concepts: 0, pages: 0, errors: [] })
        : undefined,
    );
    const before = seen.length;

    await act(async () => {
      await view.result.current.recompileDocument("d1");
    });

    const outcome = view.result.current.recompileOutcomes["d1"]!;
    const wiki = outcome.steps[0]!;
    expect(wiki).toEqual({
      kind: "ok",
      step: "wiki",
      result: { compiled: 0, skipped: 1, deleted: 0, concepts: 0, pages: 0, errors: [] },
    });
    expect(writes(seen.slice(before))).toEqual(STEP_ORDER);
    const sentence = documentRecompileStepText(wiki);
    // A skipped compile is expected and is NOT an error: it reads as ok, with the real counts.
    expect(sentence).toContain("compiled 0");
    expect(sentence).toContain("skipped 1");
    expect(sentence).toContain(ingestText("recompileStepOk")(ingestText("recompileStepWiki")));
  });

  it("wiki with errors[]: kind warning «con errores (1)», never a clean ok", async () => {
    const { view } = await renderIngest("A", (record) =>
      record.method === "POST" && record.url === "/api/stacks/A/compile"
        ? json({ compiled: 0, skipped: 1, deleted: 0, errors: ["page boom"] })
        : undefined,
    );

    await act(async () => {
      await view.result.current.recompileDocument("d1");
    });

    const outcome = view.result.current.recompileOutcomes["d1"]!;
    const wiki = outcome.steps[0]!;
    expect(wiki).toEqual({
      kind: "warning",
      step: "wiki",
      result: { compiled: 0, skipped: 1, deleted: 0, errors: ["page boom"] },
    });
    const sentence = documentRecompileStepText(wiki);
    expect(sentence).toContain("con errores (1)");
    expect(sentence).toContain("compiled 0");
    expect(ingestText("recompileStepWarning")(ingestText("recompileStepWiki"), 1)).toBe(
      "Compilar wiki: con errores (1)",
    );
    expect(recompileSummaryText(outcome.steps)).toBe("wiki con errores (1) · kg ok · lints ok");
  });

  it("KG answers 200 with failed > 0: kind failed with the count and each document's own error, later steps still run", async () => {
    const { seen, view } = await renderIngest(
      "A",
      kgAnswer({
        stackId: "A",
        documents: [
          { documentId: "d1", filename: "a.md", status: "failed", error: "provider exploded" },
          { documentId: "d2", filename: "b.md", status: "compiled" },
        ],
        totals: { documents: 2, compiled: 1, skipped: 0, failed: 1, findingsCreated: 1, durationMs: 8 },
      }),
    );
    const before = seen.length;

    await act(async () => {
      await view.result.current.recompileDocument("d1");
    });

    const outcome = view.result.current.recompileOutcomes["d1"]!;
    const kg = outcome.steps[1]!;
    expect(kg.kind).toBe("failed");
    if (kg.kind !== "failed") throw new Error("unreachable: kind was asserted above");
    expect(kg.message).toContain("failed 1");
    expect(kg.message).toContain("a.md: provider exploded");
    expect(ingestText("recompileKgFailedNote")("a.md", "provider exploded")).toBe(
      "a.md: provider exploded",
    );
    // The failure aborted nothing: the two lints still ran, in order.
    expect(writes(seen.slice(before))).toEqual(STEP_ORDER);
    expect(outcome.kind).toBe("failed");
    expect(recompileSummaryText(outcome.steps)).toBe("wiki ok · kg falló · lints ok");
  });

  it("KG 200 whose body is absent, not JSON or carries no readable totals/documents: kind unknown, never ok", async () => {
    const bodies: Array<() => Response> = [
      () => new Response("", { status: 200 }),
      () =>
        new Response("<html>not json</html>", {
          status: 200,
          headers: { "content-type": "text/html" },
        }),
      () => json({ stackId: "A" }),
      () => json({ stackId: "A", totals: { documents: "2" } }),
    ];
    for (const body of bodies) {
      const { view } = await renderIngest("A", (record) =>
        record.method === "POST" && record.url === "/api/stacks/A/compile-kg" ? body() : undefined,
      );

      await act(async () => {
        await view.result.current.recompileDocument("d1");
      });

      const outcome = view.result.current.recompileOutcomes["d1"]!;
      expect(outcome.steps[1]).toEqual({ kind: "unknown", step: "kg" });
      expect(documentRecompileStepText(outcome.steps[1]!)).toBe(
        ingestText("recompileStepUnknown")(ingestText("recompileStepKg")),
      );
      // Unknown is not a failure: the sequence settled, and the summary is what states it.
      expect(outcome.kind).toBe("done");
      expect(recompileSummaryText(outcome.steps)).toBe(
        "wiki ok · kg estado desconocido · lints ok",
      );
    }
  });

  it("preserves the lint steps' behaviour: a failing KG lint is a failure and the corpus lint still runs", async () => {
    const { seen, view } = await renderIngest("A", (record) =>
      record.method === "POST" && record.url === "/api/stacks/A/lint-kg"
        ? json({ error: { code: "internal_error", message: "lint blew up" } }, 500)
        : undefined,
    );
    const before = seen.length;

    await act(async () => {
      await view.result.current.recompileDocument("d1");
    });

    expect(writes(seen.slice(before))).toEqual(STEP_ORDER);
    const outcome = view.result.current.recompileOutcomes["d1"]!;
    expect(outcome.steps[2]).toEqual({ kind: "failed", step: "lintKg", message: "lint blew up" });
    expect(outcome.steps[3]).toEqual({ kind: "ok", step: "lintCorpus" });
    expect(outcome.kind).toBe("failed");
    // The non-ok lint is named instead of the grouped «lints ok».
    expect(recompileSummaryText(outcome.steps)).toBe(
      "wiki ok · kg ok · lint kg falló · lint corpus ok",
    );
  });

  it("KG all skipped with no readable reason states the count without inventing one", async () => {
    const { view } = await renderIngest(
      "A",
      kgAnswer({
        stackId: "A",
        documents: [
          { documentId: "d1", filename: "a.md", status: "skipped" },
          { documentId: "d2", filename: "b.md", status: "skipped" },
        ],
        totals: { documents: 2, compiled: 0, skipped: 2, failed: 0, findingsCreated: 0, durationMs: 2 },
      }),
    );

    await act(async () => {
      await view.result.current.recompileDocument("d1");
    });

    const outcome = view.result.current.recompileOutcomes["d1"]!;
    const kg = outcome.steps[1]!;
    expect(kg).toEqual({
      kind: "skipped",
      step: "kg",
      kg: {
        documents: 2,
        compiled: 0,
        skipped: 2,
        failed: 0,
        skippedGroups: [{ count: 2 }],
        failedNotes: [],
      },
    });
    const sentence = documentRecompileStepText(kg);
    expect(sentence).toContain("2 documentos skipped");
    // An absent reason is left out of the sentence, never filled in with something plausible.
    expect(sentence).not.toContain("skipped (");
    expect(recompileSummaryText(outcome.steps)).toBe(
      "wiki ok · kg sin compilar (2 skipped) · lints ok",
    );
  });

  it("KG totals skipped exceeds named groups: the remainder is reason-less", async () => {
    const { view } = await renderIngest(
      "A",
      kgAnswer({
        stackId: "A",
        documents: [
          { documentId: "d1", filename: "a.md", status: "skipped", reason: "no_chunks" },
        ],
        totals: { documents: 3, compiled: 0, skipped: 3, failed: 0, findingsCreated: 0, durationMs: 3 },
      }),
    );

    await act(async () => {
      await view.result.current.recompileDocument("d1");
    });

    const outcome = view.result.current.recompileOutcomes["d1"]!;
    const kg = outcome.steps[1]!;
    expect(kg).toEqual({
      kind: "skipped",
      step: "kg",
      kg: {
        documents: 3,
        compiled: 0,
        skipped: 3,
        failed: 0,
        skippedGroups: [{ count: 1, reason: "no_chunks" }, { count: 2 }],
        failedNotes: [],
      },
    });
    expect(documentRecompileStepText(kg)).toContain(
      "1 documento skipped (no_chunks) · 2 documentos skipped",
    );
    expect(recompileSummaryText(outcome.steps)).toBe(
      "wiki ok · kg sin compilar (3 skipped) · lints ok",
    );
  });

  it("KG compiled 1 with failed absent stays unknown, never ok", async () => {
    const { view } = await renderIngest(
      "A",
      kgAnswer({
        stackId: "A",
        totals: { documents: 1, compiled: 1, skipped: 0, findingsCreated: 1, durationMs: 3 },
      }),
    );

    await act(async () => {
      await view.result.current.recompileDocument("d1");
    });

    const outcome = view.result.current.recompileOutcomes["d1"]!;
    // `failed` was never published, so "failed === 0" could not be established: the honest
    // reading is unknown rather than a green ok.
    expect(outcome.steps[1]).toEqual({ kind: "unknown", step: "kg" });
    expect(recompileSummaryText(outcome.steps)).toBe(
      "wiki ok · kg estado desconocido · lints ok",
    );
  });

  it("KG totals unreadable: counts are derived from documents[] statuses, other entries only count as documents", async () => {
    const { view } = await renderIngest(
      "A",
      kgAnswer({
        stackId: "A",
        documents: [
          { documentId: "d1", filename: "a.md", status: "compiled" },
          { documentId: "d2", filename: "b.md", status: "skipped", reason: "no_chunks" },
          { documentId: "d3", filename: "c.md", status: "exploded" },
        ],
      }),
    );

    await act(async () => {
      await view.result.current.recompileDocument("d1");
    });

    const outcome = view.result.current.recompileOutcomes["d1"]!;
    expect(outcome.steps[1]).toEqual({
      kind: "ok",
      step: "kg",
      kg: {
        documents: 3,
        compiled: 1,
        skipped: 1,
        failed: 0,
        skippedGroups: [{ count: 1, reason: "no_chunks" }],
        failedNotes: [],
      },
    });
    expect(documentRecompileStepText(outcome.steps[1]!)).toContain(
      "1 documento skipped (no_chunks)",
    );
  });

  it("KG documents with no readable status and no totals: unknown, never a fabricated zero", async () => {
    const { view } = await renderIngest(
      "A",
      kgAnswer({
        stackId: "A",
        documents: [
          { documentId: "d1", filename: "a.md" },
          { documentId: "d2", filename: "b.md" },
        ],
      }),
    );

    await act(async () => {
      await view.result.current.recompileDocument("d1");
    });

    const outcome = view.result.current.recompileOutcomes["d1"]!;
    // No totals AND not one readable status: there is no count to read, so the step reports an
    // unknown outcome instead of asserting "0 compiled / 0 skipped".
    expect(outcome.steps[1]).toEqual({ kind: "unknown", step: "kg" });
    expect(recompileSummaryText(outcome.steps)).toBe(
      "wiki ok · kg estado desconocido · lints ok",
    );
  });

  it("wiki two errors warns «con errores (2)» and a failing lint is named, not grouped", async () => {
    const { view } = await renderIngest("A", (record) => {
      if (record.method !== "POST") return undefined;
      if (record.url === "/api/stacks/A/compile") {
        return json({ compiled: 0, skipped: 1, deleted: 0, errors: ["page A failed", "page B failed"] });
      }
      if (record.url === "/api/stacks/A/lint-kg") {
        return json({ error: { code: "internal_error", message: "lint blew up" } }, 500);
      }
      return undefined;
    });

    await act(async () => {
      await view.result.current.recompileDocument("d1");
    });

    const outcome = view.result.current.recompileOutcomes["d1"]!;
    const wiki = outcome.steps[0]!;
    expect(wiki.kind).toBe("warning");
    expect(documentRecompileStepText(wiki)).toContain("con errores (2)");
    expect(recompileSummaryText(outcome.steps)).toBe(
      "wiki con errores (2) · kg ok · lint kg falló · lint corpus ok",
    );
  });

  it("a failed step followed by 409 busy keeps the busy verdict", async () => {
    const BUSY = "another compile is in progress";
    const { seen, view } = await renderIngest("A", (record) => {
      if (record.method !== "POST") return undefined;
      if (record.url === "/api/stacks/A/compile") {
        return json({ error: { code: "internal_error", message: "wiki blew up" } }, 500);
      }
      if (record.url === "/api/stacks/A/compile-kg") {
        return json({ error: { code: "busy", message: BUSY } }, 409);
      }
      return undefined;
    });
    const before = seen.length;

    await act(async () => {
      await view.result.current.recompileDocument("d1");
    });

    const outcome = view.result.current.recompileOutcomes["d1"]!;
    // The lock is the stronger fact: the sequence stopped there, and the verdict says so.
    expect(outcome.kind).toBe("busy");
    expect(outcome.steps).toEqual([
      { kind: "failed", step: "wiki", message: "wiki blew up" },
      { kind: "busy", step: "kg", message: BUSY },
    ]);
    // The sequence aborted at the lock: the two lints never left the browser.
    expect(writes(seen.slice(before))).toEqual(STEP_ORDER.slice(0, 2));
    // The busy line carries the host's own sentence.
    const kgBusy = outcome.steps[1]!;
    expect(documentRecompileStepText(kgBusy)).toContain("busy");
    expect(documentRecompileStepText(kgBusy)).toContain(BUSY);
  });
});

/**
 * THE LOCAL, EPHEMERAL «RECOMPILAR TODO» ENTRY (local-recompile-entry S1/S2/S3/S8).
 *
 * «Recompilar todo» is four synchronous POSTs and mints no job, so the recent list — whatever the
 * server answered to `GET /ingest/jobs?stackId=` — never carried it. The hook derives ONE local
 * entry per target Stack, OUTSIDE `jobs`, under the exact key `local:recompile:<stackId>` with the
 * Stack captured at click time: there from the click, still there after a list refresh, settled
 * with the same `DocumentRecompileOutcome` the document row already holds, and gone with the
 * component because nothing is persisted. These cases drive the REAL client over a recording
 * transport and read the requests it actually serialized.
 */
describe("useIngest: the local, ephemeral «Recompilar todo» entry (S1/S2/S3/S8)", () => {
  /** A settled server job, so nothing auto-resumes when the server's list carries it. */
  const SERVER_JOB = {
    id: "job_server_1",
    source: "https://example.com/a",
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    ingest: { status: "succeeded", stage: "committing", attempts: [] },
    compile: { status: "succeeded", stage: "finalize", progress: null },
  };

  interface Gate {
    readonly client: ApiClient;
    readonly seen: Recorded[];
    /** What `GET /ingest/jobs?stackId=` answers; the test pushes onto it to move the list. */
    readonly serverJobs: unknown[];
    release(): void;
    posts(): string[];
    localRequests(): Recorded[];
  }

  /**
   * A real client over a recording transport.
   *
   * With `gateCompile` the wiki compile stays OPEN until `release()` is called, so the entry's
   * running state is observable deterministically — no timers, no sleeps. Every other route
   * answers at once, and the server's job list is `options.jobs` (the caller's own array, never
   * the local entry).
   */
  function gatedClient(
    stackId: string,
    options: {
      jobs?: unknown[];
      gateCompile?: boolean;
      answer?: (record: Recorded) => Response | undefined;
    } = {},
  ): Gate {
    const seen: Recorded[] = [];
    const serverJobs = options.jobs ?? [];
    let release: (response: Response) => void = () => {};
    const pendingCompile = new Promise<Response>((resolve) => {
      release = resolve;
    });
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

      const custom = options.answer?.(record);
      if (custom) return custom;

      if (method === "POST" && /\/stacks\/[^/]+\/compile$/.test(href)) {
        if (options.gateCompile) return pendingCompile;
        return json({ compiled: true, dimensions: { source: { status: "done", chunks: 2 } } });
      }
      if (method === "POST" && /\/stacks\/[^/]+\/compile-kg$/.test(href)) {
        return json({
          stackId,
          documents: [{ documentId: "d1", filename: "a.md", status: "compiled" }],
          totals: {
            documents: 1,
            compiled: 1,
            skipped: 0,
            failed: 0,
            findingsCreated: 1,
            durationMs: 4,
          },
        });
      }
      if (method === "POST" && /\/stacks\/[^/]+\/lint-kg$/.test(href)) return json({ stackId });
      if (method === "POST" && href === "/api/lint/corpus") {
        return json({ ranAt: "2026-01-01T00:00:00.000Z" });
      }
      if (method === "GET" && href.endsWith("/stacks")) return json({ stackIds: [stackId] });
      if (method === "GET" && href.endsWith("/documents")) return json({ documents: [] });
      if (method === "GET" && href.startsWith("/api/ingest/jobs?")) {
        return json({ jobs: serverJobs });
      }
      if (method === "GET" && /\/ingest\/jobs\/[^?]+/.test(href)) return json(SERVER_JOB);
      return json({ jobs: [] });
    }) as unknown as typeof fetch;

    const client = new ApiClient({ baseUrl: "/api", headers: () => ({}), fetchImpl });
    return {
      client,
      seen,
      serverJobs,
      release: () =>
        release(json({ compiled: true, dimensions: { source: { status: "done", chunks: 2 } } })),
      posts: () =>
        seen
          // compile-job-consumer S4: the create attempt is not a sync-flow step, so the sync-flow pins see only the four POSTs.
          .filter((record) => record.method === "POST" && !record.url.includes("/compile-jobs"))
          .map((record) => `${record.method} ${record.url}`),
      localRequests: () => seen.filter((record) => record.url.includes("local:recompile")),
    };
  }

  it("appears the moment the sequence starts, keyed by the Stack captured at click time, and settles in place", async () => {
    const h = gatedClient("A", { gateCompile: true });
    const view = renderHook(() => useIngest({ client: h.client, stackId: "A" }));
    await waitFor(() => expect(view.result.current.loadingList).toBe(false));

    // The click names Stack B: the entry belongs to B — the Stack `recompileDocument` resolved
    // for THIS run, not the link's A that a later render would resolve.
    let run: Promise<void> = Promise.resolve();
    await act(async () => {
      run = view.result.current.recompileDocument("d1", { stackId: "B" });
    });
    expect(view.result.current.localRecompiles).toEqual([
      {
        key: "local:recompile:B",
        stackId: "B",
        outcome: { documentId: "d1", kind: "running", steps: [] },
      },
    ]);
    // The jobs list is still the server's own: the local entry never enters `jobs`.
    expect(view.result.current.jobs).toEqual([]);

    await act(async () => {
      h.release();
      await run;
    });

    expect(view.result.current.localRecompiles).toEqual([
      {
        key: "local:recompile:B",
        stackId: "B",
        outcome: view.result.current.recompileOutcomes["d1"],
      },
    ]);
    expect(view.result.current.localRecompiles?.[0]?.outcome.kind).toBe("done");
    expect(view.result.current.localRecompiles?.[0]?.outcome.steps).toHaveLength(4);
    expect(view.result.current.jobs).toEqual([]);
    expect(h.localRequests()).toEqual([]);
  });

  it("survives a list refresh that returns only the server's jobs, and invents no request on its behalf", async () => {
    const h = gatedClient("A");
    const view = renderHook(() => useIngest({ client: h.client, stackId: "A" }));
    await waitFor(() => expect(view.result.current.loadingList).toBe(false));

    await act(async () => {
      await view.result.current.recompileDocument("d1");
    });
    expect(view.result.current.localRecompiles).toHaveLength(1);

    // The server now reports a job of its own, and never carries the local entry: the list read
    // is the server's answer and nothing else.
    h.serverJobs.push(SERVER_JOB);
    const before = h.seen.length;
    await act(async () => {
      await view.result.current.refreshList();
    });

    // The refresh really happened — exactly the one list read — and it only touched `jobs`.
    expect(h.seen.slice(before).map((record) => `${record.method} ${record.url}`)).toEqual([
      "GET /api/ingest/jobs?stackId=A",
    ]);
    expect(view.result.current.jobs.map((job) => job.id)).toEqual([SERVER_JOB.id]);
    expect(view.result.current.localRecompiles).toEqual([
      {
        key: "local:recompile:A",
        stackId: "A",
        outcome: view.result.current.recompileOutcomes["d1"],
      },
    ]);
    expect(h.localRequests()).toEqual([]);
  });

  it("settles the local entry with the outcome the document row already holds: ok, skipped, failed and busy", async () => {
    const BUSY = "another compile is in progress";
    const cases: Array<{
      name: string;
      answer: (record: Recorded) => Response | undefined;
      kind: string;
      summary: string;
    }> = [
      { name: "ok", answer: () => undefined, kind: "done", summary: "wiki ok · kg ok · lints ok" },
      {
        name: "skipped",
        answer: (record) =>
          record.method === "POST" && record.url === "/api/stacks/A/compile-kg"
            ? json({
                stackId: "A",
                documents: [
                  { documentId: "d1", filename: "a.md", status: "skipped", reason: "no_chunks" },
                  { documentId: "d2", filename: "b.md", status: "skipped", reason: "no_chunks" },
                ],
                totals: {
                  documents: 2,
                  compiled: 0,
                  skipped: 2,
                  failed: 0,
                  findingsCreated: 0,
                  durationMs: 2,
                },
              })
            : undefined,
        kind: "done",
        summary: "wiki ok · kg sin compilar (2 skipped) · lints ok",
      },
      {
        name: "failed",
        answer: (record) =>
          record.method === "POST" && record.url === "/api/stacks/A/compile-kg"
            ? json({ error: { code: "internal_error", message: "kg compile blew up" } }, 500)
            : undefined,
        kind: "failed",
        summary: "wiki ok · kg falló · lints ok",
      },
      {
        name: "busy",
        answer: (record) =>
          record.method === "POST" && record.url === "/api/stacks/A/compile"
            ? json({ error: { code: "busy", message: BUSY } }, 409)
            : undefined,
        kind: "busy",
        summary: "wiki busy",
      },
    ];

    for (const entry of cases) {
      const h = gatedClient("A", { answer: entry.answer });
      const view = renderHook(() => useIngest({ client: h.client, stackId: "A" }));
      await waitFor(() => expect(view.result.current.loadingList).toBe(false));

      await act(async () => {
        await view.result.current.recompileDocument("d1");
      });

      const local = view.result.current.localRecompiles ?? [];
      expect(local, entry.name).toHaveLength(1);
      expect(local[0]!.key, entry.name).toBe("local:recompile:A");
      expect(local[0]!.stackId, entry.name).toBe("A");
      // The local entry carries the SAME outcome the document row holds: reused, never recomposed.
      expect(local[0]!.outcome, entry.name).toEqual(view.result.current.recompileOutcomes["d1"]);
      expect(local[0]!.outcome.kind, entry.name).toBe(entry.kind);
      // The summary sentence is the existing one, unchanged.
      expect(recompileSummaryText(local[0]!.outcome.steps), entry.name).toBe(entry.summary);
      // The server's own list never carries it, and no request names it.
      expect(view.result.current.jobs, entry.name).toEqual([]);
      expect(h.localRequests(), entry.name).toEqual([]);
      view.unmount();
    }
  });

  it("keeps ONE entry per Stack: a second click updates the same entry, and another Stack gets its own", async () => {
    const h = gatedClient("A");
    const view = renderHook(() => useIngest({ client: h.client, stackId: "A" }));
    await waitFor(() => expect(view.result.current.loadingList).toBe(false));

    await act(async () => {
      await view.result.current.recompileDocument("d1");
    });
    expect(view.result.current.localRecompiles).toHaveLength(1);

    // A second click on another document of the SAME Stack updates that one entry: one per Stack.
    await act(async () => {
      await view.result.current.recompileDocument("d2");
    });
    const afterSecond = view.result.current.localRecompiles ?? [];
    expect(afterSecond.map((entry) => entry.key)).toEqual(["local:recompile:A"]);
    expect(afterSecond[0]!.outcome.documentId).toBe("d2");

    // A different target Stack keeps its own entry beside the first one.
    await act(async () => {
      await view.result.current.recompileDocument("d3", { stackId: "B" });
    });
    const keys = (view.result.current.localRecompiles ?? []).map((entry) => entry.key).sort();
    expect(keys).toEqual(["local:recompile:A", "local:recompile:B"]);
  });

  it("reports the unresolved Stack notice and creates no entry when no Stack resolves", async () => {
    const { seen, view } = await renderIngest(null);
    const before = seen.length;

    await act(async () => {
      await view.result.current.recompileDocument("d1");
    });

    expect(view.result.current.localRecompiles).toEqual([]);
    // The one notice this state reports, and nothing else on the wire.
    expect(view.result.current.pollNotice).toEqual({
      kind: "error",
      message: ingestText("unresolvedStackIdNotice"),
    });
    // Nothing ran: no step left the browser.
    expect(seen.slice(before)).toEqual([]);
  });

  /**
   * THE 5 s-POLLING SURVIVAL, TIMER-DRIVEN (local-recompile-entry S2/S3/S8).
   *
   * The other survival case refreshes the list explicitly; this one lets the REAL interval drive
   * it through the `listRefreshMs` seam while `setListLive(true)` says the panel is on screen, and
   * requires at least TWO rounds of `GET /ingest/jobs?stackId=` to land while the run is gated. The
   * server never returns the local entry — the list is its own answer — so what this pins is that
   * the entry lives OUTSIDE `jobs` and nothing about it is persisted or ever sent as a request.
   */
  it("survives the interval list polling while the run is gated, and nothing is persisted", async () => {
    const h = gatedClient("A", { gateCompile: true });
    const listReads = () =>
      h.seen.filter(
        (record) => record.method === "GET" && record.url.startsWith("/api/ingest/jobs?"),
      ).length;
    // Any attempt to persist the entry would land here; the storage assertion below is the backstop.
    const storageWrites: string[] = [];
    const setItem = vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (
      this: Storage,
      key: string,
    ) {
      storageWrites.push(key);
    });
    try {
      const view = renderHook(() =>
        useIngest({ client: h.client, stackId: "A", listRefreshMs: 20 }),
      );
      await waitFor(() => expect(view.result.current.loadingList).toBe(false));
      const before = listReads();

      // The panel is open, so the interval is live; the run names Stack B and its first step hangs.
      act(() => view.result.current.setListLive(true));
      let run: Promise<void> = Promise.resolve();
      await act(async () => {
        run = view.result.current.recompileDocument("d1", { stackId: "B" });
      });

      // At least TWO poll rounds land while the run is still in flight, each answering only the
      // server's own list (empty). The local entry is not in that answer and is not erased by it.
      await waitFor(() => expect(listReads()).toBeGreaterThanOrEqual(before + 2), {
        timeout: 2_000,
      });
      expect(view.result.current.jobs).toEqual([]);
      expect(view.result.current.localRecompiles).toEqual([
        {
          key: "local:recompile:B",
          stackId: "B",
          outcome: { documentId: "d1", kind: "running", steps: [] },
        },
      ]);

      // The server's list moves to a job of its own, and still never carries the local entry.
      h.serverJobs.push(SERVER_JOB);
      await waitFor(
        () => expect(view.result.current.jobs.map((job) => job.id)).toEqual([SERVER_JOB.id]),
        { timeout: 2_000 },
      );

      act(() => view.result.current.setListLive(false));
      await act(async () => {
        h.release();
        await run;
      });

      const local = view.result.current.localRecompiles ?? [];
      expect(local).toHaveLength(1);
      expect(local[0]!.key).toBe("local:recompile:B");
      // The entry holds the SAME object the document row holds, not a copy of it.
      expect(local[0]!.outcome).toBe(view.result.current.recompileOutcomes["d1"]);
      expect(recompileSummaryText(local[0]!.outcome.steps)).toBe("wiki ok · kg ok · lints ok");
      // `jobs` is still the server's own list, untouched by the local entry.
      expect(view.result.current.jobs.map((job) => job.id)).toEqual([SERVER_JOB.id]);
      // No request ever names the local entry, and nothing was stored.
      expect(h.localRequests()).toEqual([]);
      expect(storageWrites).toEqual([]);
      expect(window.localStorage.length).toBe(0);
      expect(window.sessionStorage.length).toBe(0);
    } finally {
      setItem.mockRestore();
    }
  });

  /**
   * THE CLICK-TIME KEY WHEN THE STACK MOVES MID-RUN (local-recompile-entry S8).
   *
   * The key's suffix is the Stack `recompileDocument` resolved AT THE CLICK, never the render-time
   * `resolvedStackId`: moving the panel's Stack control while the four steps run changes
   * `resolvedStackId` and must not relabel the run already in flight.
   */
  it("keeps the click-time key when the Stack changes while the run is in flight", async () => {
    const h = gatedClient("A", { gateCompile: true });
    const view = renderHook(() => useIngest({ client: h.client, stackId: "A" }));
    await waitFor(() => expect(view.result.current.loadingList).toBe(false));

    let run: Promise<void> = Promise.resolve();
    await act(async () => {
      run = view.result.current.recompileDocument("d1", { stackId: "B" });
    });
    expect(view.result.current.resolvedStackId).toBe("A");

    // The Stack control moves to C while the run is out: the render-time Stack is C now...
    act(() => view.result.current.chooseStackId("C"));
    expect(view.result.current.resolvedStackId).toBe("C");
    // ...and the entry still names B, the Stack captured at click time.
    expect(view.result.current.localRecompiles).toEqual([
      {
        key: "local:recompile:B",
        stackId: "B",
        outcome: { documentId: "d1", kind: "running", steps: [] },
      },
    ]);

    await act(async () => {
      h.release();
      await run;
    });
    const local = view.result.current.localRecompiles ?? [];
    expect(local.map((entry) => entry.key)).toEqual(["local:recompile:B"]);
    expect(local[0]!.stackId).toBe("B");
  });

  /**
   * A 409 BUSY IS ONE ROW, ONE STEP, ONE REQUEST (local-recompile-entry S1/S3).
   *
   * The lock stops the sequence at the first step, so the local entry holds exactly that one busy
   * step with the host's own sentence, the summary says `wiki busy`, and the other three POSTs
   * never leave the browser.
   */
  it("reflects a 409 busy once, with one busy step and only the first request issued", async () => {
    const BUSY = "another compile is in progress";
    const h = gatedClient("A", {
      answer: (record) =>
        record.method === "POST" && record.url === "/api/stacks/A/compile"
          ? json({ error: { code: "busy", message: BUSY } }, 409)
          : undefined,
    });
    const view = renderHook(() => useIngest({ client: h.client, stackId: "A" }));
    await waitFor(() => expect(view.result.current.loadingList).toBe(false));

    await act(async () => {
      await view.result.current.recompileDocument("d1");
    });

    const local = view.result.current.localRecompiles ?? [];
    expect(local).toHaveLength(1);
    expect(local[0]!.outcome.kind).toBe("busy");
    expect(local[0]!.outcome.steps).toEqual([{ kind: "busy", step: "wiki", message: BUSY }]);
    expect(local[0]!.outcome).toBe(view.result.current.recompileOutcomes["d1"]);
    expect(recompileSummaryText(local[0]!.outcome.steps)).toBe("wiki busy");
    // The lock stopped the sequence there: only the wiki compile left the browser.
    expect(h.posts()).toEqual(["POST /api/stacks/A/compile"]);
    expect(view.result.current.pollNotice).toBeNull();
    expect(h.localRequests()).toEqual([]);
  });
});
