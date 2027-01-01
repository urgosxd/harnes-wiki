import { describe, it, expect } from "vitest";
import { act, renderHook, waitFor } from "@testing-library/react";
import { ApiClient } from "./api.ts";
import { useIngest } from "./use-ingest.ts";

/**
 * WHY THESE ASSERTIONS
 *
 * The consumer half of the cross-repository compile-job contract (compile-job-consumer S4/S7):
 * «Recompilar todo» ATTEMPTS the compile job first and FOLLOWS it with 3-5 s backoff polling, and
 * falls back to the exact synchronous four-POST sequence only when the route is absent — a `501`
 * regardless of its code, or a `404` that carries NO code at all (a non-envelope legacy body or
 * no body) — or when the answer carries no readable `jobId`. A `404` with any code is a real
 * answer from a host that has the route, so it stays an error with no fallback. Every case drives
 * the REAL `ApiClient` over a recording transport — no mocked client method — and injects a
 * deterministic sleep so the poll curve is proven without fake timers.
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
const JOB_ID = "cmp_01JAZZZZZZZZZZZZZZZZZZZZZZ";
const CREATE_URL = `/api/stacks/${STACK}/compile-jobs`;
const POLL_URL = `${CREATE_URL}/${JOB_ID}`;
const SYNC_URLS = [
  `/api/stacks/${STACK}/compile`,
  `/api/stacks/${STACK}/compile-kg`,
  `/api/stacks/${STACK}/lint-kg`,
  "/api/lint/corpus",
] as const;

/** The exact KG facts the default sync `compile-kg` 200 produces. */
const KG_ONE_COMPILED = {
  documents: 1,
  compiled: 1,
  skipped: 0,
  failed: 0,
  skippedGroups: [],
  failedNotes: [],
} as const;

const STEP_ORDER = [
  `POST /api/stacks/${STACK}/compile`,
  `POST /api/stacks/${STACK}/compile-kg`,
  `POST /api/stacks/${STACK}/lint-kg`,
  "POST /api/lint/corpus",
];

/** How many consecutive failed reads the follow tolerates before it stops (S4 bounded follow). */
const MAX_CONSECUTIVE_FAILURES = 5;

/** A real host detail payload's `id` is read back onto the output `jobId`, nothing else changes. */
function readDetail(payload: Record<string, unknown>): Record<string, unknown> {
  const { id, ...rest } = payload;
  return { jobId: id, ...rest };
}

interface Script {
  create?: () => Response;
  poll?: (index: number) => Response;
  list?: (index: number) => Response;
  sync?: (call: Call) => Response | undefined;
}

/**
 * A real client over a recording transport that validates path and method for every case.
 *
 * The create and poll routes are handled FIRST and only on their exact paths, so a test that
 * expects the sync fallback gets the default four-step answers and a test that expects the
 * compile path proves the sync routes were never touched.
 */
function harness(script: Script = {}) {
  const seen: Call[] = [];
  let pollIndex = 0;
  let listIndex = 0;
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

    if (method === "POST" && href === CREATE_URL) {
      return script.create
        ? script.create()
        : json(
            {
              jobId: JOB_ID,
              kind: "compile",
              stackId: STACK,
              status: "queued",
              createdAt: "2026-12-28T10:00:00.000Z",
            },
            202,
          );
    }
    if (method === "GET" && href === CREATE_URL) {
      const index = listIndex;
      listIndex += 1;
      return script.list ? script.list(index) : json({ jobs: [] });
    }
    if (method === "GET" && href.startsWith(`${CREATE_URL}/`)) {
      const index = pollIndex;
      pollIndex += 1;
      return script.poll ? script.poll(index) : json({ id: JOB_ID, status: "done" });
    }

    const custom = script.sync?.(call);
    if (custom) return custom;

    if (method === "POST" && href === `/api/stacks/${STACK}/compile`) {
      return json({
        compiled: true,
        status: "done",
        dimensions: { source: { status: "done", chunks: 7 } },
      });
    }
    if (method === "POST" && href === `/api/stacks/${STACK}/compile-kg`) {
      return json({
        stackId: STACK,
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
    if (method === "POST" && href === `/api/stacks/${STACK}/lint-kg`) {
      return json({ stackId: STACK });
    }
    if (method === "POST" && href === "/api/lint/corpus") {
      return json({ ranAt: "2026-01-01T00:00:00.000Z" });
    }
    if (method === "GET" && href.endsWith("/stacks")) return json({ stackIds: [STACK] });
    if (method === "GET" && href.endsWith("/documents")) return json({ documents: [] });
    return json({ jobs: [] });
  }) as unknown as typeof fetch;

  const client = new ApiClient({ baseUrl: "/api", headers: () => ({}), fetchImpl });
  const sleeps: number[] = [];
  const pollSleep = async (ms: number): Promise<void> => {
    sleeps.push(ms);
  };
  return { seen, sleeps, pollSleep, client };
}

async function renderCompile(script: Script = {}) {
  const h = harness(script);
  const view = renderHook(() =>
    useIngest({ client: h.client, stackId: STACK, pollSleep: h.pollSleep }),
  );
  await waitFor(() => expect(view.result.current.loadingList).toBe(false));
  return { ...h, view };
}

const posts = (seen: readonly Call[]) =>
  seen.filter((call) => call.method === "POST").map((call) => `${call.method} ${call.url}`);
const polls = (seen: readonly Call[]) => seen.filter((call) => call.url.startsWith(`${CREATE_URL}/`));

/** The exact synchronous verdict shape the four POSTs produce (the existing sync flow, unchanged). */
const SYNC_DONE_OUTCOME = {
  documentId: "d1",
  kind: "done",
  steps: [
    {
      kind: "ok",
      step: "wiki",
      result: { compiled: true, status: "done", source: { status: "done", chunks: 7 } },
    },
    { kind: "ok", step: "kg", kg: KG_ONE_COMPILED },
    { kind: "ok", step: "lintKg" },
    { kind: "ok", step: "lintCorpus" },
  ],
};

/** The exact sync fallback: create attempt, then the unchanged four POSTs + local entry + counters. */
function expectExactSyncFallback(h: Awaited<ReturnType<typeof renderCompile>>) {
  expect(posts(h.seen)).toEqual([`POST ${CREATE_URL}`, ...STEP_ORDER]);
  const syncWrites = h.seen.filter((call) => (SYNC_URLS as readonly string[]).includes(call.url));
  expect(syncWrites.map((call) => `${call.method} ${call.url}`)).toEqual(STEP_ORDER);
  for (const call of syncWrites) {
    expect(call.body).toBeUndefined();
    expect(call.headers["content-type"]).toBeUndefined();
  }
  expect(syncWrites.slice(0, 3).every((call) => call.headers["x-stack-id"] === undefined)).toBe(
    true,
  );
  expect(syncWrites[3]!.headers["x-stack-id"]).toBe(STACK);

  expect(h.view.result.current.recompileOutcomes["d1"]).toEqual(SYNC_DONE_OUTCOME);
  expect(h.view.result.current.localRecompiles).toEqual([
    {
      key: `local:recompile:${STACK}`,
      stackId: STACK,
      outcome: SYNC_DONE_OUTCOME,
    },
  ]);
  expect(h.view.result.current.localRecompiles?.[0]?.outcome.kind).toBe("done");
  // The sync flow keeps today's counters: one settle bump and no findingsRefresh bump.
  expect(h.view.result.current.recompileSettled).toBe(1);
  expect(h.view.result.current.findingsRefresh).toBe(0);
  expect(h.view.result.current.activeCompileJob).toBeUndefined();
  expect(h.sleeps).toEqual([]);
  expect(h.view.result.current.recompilingIds.has("d1")).toBe(false);
}

describe("useIngest compile-job consumer: «Recompilar todo» creates and follows the job (S4)", () => {
  it("creates the job first, follows it with 3-5 s backoff polling, and never runs the four sync POSTs", async () => {
    const statuses = ["queued", "running", "running", "running", "done"] as const;
    const h = await renderCompile({
      create: () =>
        json(
          {
            jobId: JOB_ID,
            kind: "compile",
            stackId: STACK,
            status: "queued",
            createdAt: "2026-12-28T10:00:00.000Z",
            steps: [
              { name: "wiki", status: "queued" },
              { name: "kg", status: "queued" },
              { name: "lintKg", status: "queued" },
              { name: "lintCorpus", status: "queued" },
              { name: "prose", status: "queued" },
            ],
          },
          202,
        ),
      poll: (index) =>
        json({
          id: JOB_ID,
          kind: "compile",
          stackId: STACK,
          status: statuses[Math.min(index, statuses.length - 1)],
          createdAt: "2026-12-28T10:00:00.000Z",
        }),
    });

    await act(async () => {
      await h.view.result.current.recompileDocument("d1");
    });

    const creates = h.seen.filter(
      (call) => call.method === "POST" && call.url === CREATE_URL,
    );
    expect(creates).toHaveLength(1);
    expect(creates[0]!.method).toBe("POST");
    expect(creates[0]!.body).toBeUndefined();
    expect(creates[0]!.headers["content-type"]).toBeUndefined();
    expect(creates[0]!.headers["x-stack-id"]).toBeUndefined();

    const reads = polls(h.seen);
    expect(reads).toHaveLength(statuses.length);
    for (const poll of reads) {
      expect(poll.method).toBe("GET");
      expect(poll.url).toBe(POLL_URL);
      expect(poll.body).toBeUndefined();
    }

    // Backoff: starts at 3 s, grows, and never exceeds the 5 s ceiling.
    expect(h.sleeps[0]).toBe(3000);
    expect(h.sleeps[1]).toBeGreaterThan(h.sleeps[0]!);
    for (const ms of h.sleeps) {
      expect(ms).toBeGreaterThanOrEqual(3000);
      expect(ms).toBeLessThanOrEqual(5000);
    }
    expect(Math.max(...h.sleeps)).toBe(5000);
    expect(h.sleeps).toEqual([3000, 4500, 5000, 5000]);

    // The four sync POSTs never leave the browser, and nothing sync-shaped is published.
    for (const url of SYNC_URLS) {
      expect(h.seen.some((call) => call.url === url)).toBe(false);
    }
    expect(h.view.result.current.recompileOutcomes).toEqual({});
    expect(h.view.result.current.localRecompiles).toEqual([]);
  });

  it("settles on done: polling stops, activeCompileJob holds the job, and both counters bump by one", async () => {
    const settled = {
      id: JOB_ID,
      kind: "compile",
      stackId: STACK,
      status: "done",
      createdAt: "2026-12-28T10:00:00.000Z",
      startedAt: "2026-12-28T10:00:01.000Z",
      endedAt: "2026-12-28T10:00:09.000Z",
      summary: "wiki ok · kg ok · lints ok · prose ok",
      counts: { pagesEvaluated: 4, claimsEvaluated: 12 },
      steps: [
        { name: "wiki", status: "ok", counts: { compiled: 4 } },
        { name: "kg", status: "ok", counts: { compiled: 3, skipped: 1 } },
        { name: "lintKg", status: "ok" },
        { name: "lintCorpus", status: "ok" },
        { name: "prose", status: "ok", counts: { findingsCreated: 2, findingsUpdated: 1 } },
      ],
    };
    const h = await renderCompile({
      poll: (index) =>
        json(index === 0 ? { id: JOB_ID, kind: "compile", status: "running" } : settled),
    });
    expect(h.view.result.current.recompileSettled).toBe(0);
    expect(h.view.result.current.findingsRefresh).toBe(0);

    await act(async () => {
      await h.view.result.current.recompileDocument("d1");
    });

    expect(h.view.result.current.activeCompileJob).toEqual(readDetail(settled));
    expect(h.view.result.current.activeCompileJob?.jobId).toBe(JOB_ID);
    expect(h.view.result.current.activeCompileJob?.status).toBe("done");
    expect(h.view.result.current.recompileSettled).toBe(1);
    expect(h.view.result.current.findingsRefresh).toBe(1);

    // Polling stopped at settle: two reads, one wait between them, and nothing after.
    expect(polls(h.seen)).toHaveLength(2);
    expect(h.sleeps).toEqual([3000]);
    await act(async () => {
      await Promise.resolve();
    });
    expect(polls(h.seen)).toHaveLength(2);
    expect(h.sleeps).toEqual([3000]);
  });

  it("settles on done and on partial: polling stops and both refresh counters bump", async () => {
    for (const status of ["done", "partial"] as const) {
      const settled = {
        id: JOB_ID,
        kind: "compile",
        stackId: STACK,
        source: "recompile",
        status,
        counts: { pagesEvaluated: 2 },
        steps: [{ name: "prose", status: "skipped" }],
      };
      const h = await renderCompile({
        poll: (index) =>
          json(index === 0 ? { id: JOB_ID, kind: "compile", status: "running" } : settled),
      });

      await act(async () => {
        await h.view.result.current.recompileDocument("d1");
      });

      expect(h.view.result.current.activeCompileJob?.jobId, status).toBe(JOB_ID);
      expect(h.view.result.current.activeCompileJob?.status, status).toBe(status);
      expect(h.view.result.current.recompileSettled, status).toBe(1);
      expect(h.view.result.current.findingsRefresh, status).toBe(1);
      expect(polls(h.seen), status).toHaveLength(2);
      expect(h.sleeps, status).toEqual([3000]);
      expect(h.view.result.current.recompileOutcomes, status).toEqual({});
      h.view.unmount();
    }
  });

  it("treats every terminal job status (done, partial, failed, busy) as settled and stops polling", async () => {
    for (const status of ["done", "partial", "failed", "busy"] as const) {
      const h = await renderCompile({
        poll: (index) =>
          json(
            index === 0
              ? { id: JOB_ID, kind: "compile", status: "running" }
              : { id: JOB_ID, kind: "compile", status, summary: `ended ${status}` },
          ),
      });

      await act(async () => {
        await h.view.result.current.recompileDocument("d1");
      });

      expect(h.view.result.current.activeCompileJob?.jobId, status).toBe(JOB_ID);
      expect(h.view.result.current.activeCompileJob?.status, status).toBe(status);
      expect(h.view.result.current.recompileSettled, status).toBe(1);
      expect(h.view.result.current.findingsRefresh, status).toBe(1);
      expect(polls(h.seen), status).toHaveLength(2);
      expect(h.sleeps, status).toEqual([3000]);
      expect(h.view.result.current.recompileOutcomes, status).toEqual({});
      h.view.unmount();
    }
  });

  it("falls back to the exact sync flow when the create answers 404", async () => {
    const h = await renderCompile({
      create: () => json({ detail: "Not Found" }, 404),
    });

    await act(async () => {
      await h.view.result.current.recompileDocument("d1");
    });

    expectExactSyncFallback(h);
  });

  it("falls back to the exact sync flow when the create answers 404 with no body or a non-JSON body", async () => {
    for (const body of [null, "Not Found"]) {
      const h = await renderCompile({
        create: () => new Response(body, { status: 404 }),
      });

      await act(async () => {
        await h.view.result.current.recompileDocument("d1");
      });

      expectExactSyncFallback(h);
      h.view.unmount();
    }
  });

  it("does not fall back on a 404 carrying a domain error code: it publishes the failed first step and runs none of the sync POSTs", async () => {
    const cases = [
      { code: "unknown_stack", message: "stack A is not known to the compiler" },
      { code: "job_not_found", message: "no compile job with that id" },
      { code: "stack_inactive", message: "stack A is inactive" },
    ];
    for (const { code, message } of cases) {
      const h = await renderCompile({
        create: () => json({ error: { code, message } }, 404),
      });

      await act(async () => {
        await h.view.result.current.recompileDocument("d1");
      });

      for (const url of SYNC_URLS) {
        expect(h.seen.some((call) => call.url === url), `${code} ${url}`).toBe(false);
      }
      expect(posts(h.seen), code).toEqual([`POST ${CREATE_URL}`]);
      expect(h.view.result.current.recompileOutcomes["d1"], code).toEqual({
        documentId: "d1",
        kind: "failed",
        steps: [{ kind: "failed", step: "wiki", message }],
      });
      expect(h.view.result.current.localRecompiles, code).toEqual([
        {
          key: `local:recompile:${STACK}`,
          stackId: STACK,
          outcome: {
            documentId: "d1",
            kind: "failed",
            steps: [{ kind: "failed", step: "wiki", message }],
          },
        },
      ]);
      expect(h.view.result.current.recompileSettled, code).toBe(1);
      expect(h.view.result.current.findingsRefresh, code).toBe(0);
      expect(h.view.result.current.activeCompileJob, code).toBeUndefined();
      expect(h.sleeps, code).toEqual([]);
      expect(h.view.result.current.recompilingIds.has("d1"), code).toBe(false);
      h.view.unmount();
    }
  });

  it("does not fall back on a 404 carrying any code, including the BFF's own {error: \"not_found\"}", async () => {
    const h = await renderCompile({
      create: () => json({ error: "not_found" }, 404),
    });

    await act(async () => {
      await h.view.result.current.recompileDocument("d1");
    });

    for (const url of SYNC_URLS) {
      expect(h.seen.some((call) => call.url === url)).toBe(false);
    }
    expect(posts(h.seen)).toEqual([`POST ${CREATE_URL}`]);
    expect(h.view.result.current.recompileOutcomes["d1"]).toEqual({
      documentId: "d1",
      kind: "failed",
      steps: [
        { kind: "failed", step: "wiki", message: "El host rechazó esta petición: not_found." },
      ],
    });
    expect(h.view.result.current.localRecompiles?.[0]?.outcome.kind).toBe("failed");
    expect(h.view.result.current.recompileSettled).toBe(1);
    expect(h.view.result.current.findingsRefresh).toBe(0);
    expect(h.view.result.current.activeCompileJob).toBeUndefined();
    expect(h.sleeps).toEqual([]);
    expect(h.view.result.current.recompilingIds.has("d1")).toBe(false);
  });

  it("does not fall back on a 503 jobs_unavailable from the create: the refusal is a failed first step and the sync POSTs stay unissued", async () => {
    const message = "compile jobs are unavailable on this host";
    const h = await renderCompile({
      create: () => json({ error: { code: "jobs_unavailable", message } }, 503),
    });

    await act(async () => {
      await h.view.result.current.recompileDocument("d1");
    });

    for (const url of SYNC_URLS) {
      expect(h.seen.some((call) => call.url === url)).toBe(false);
    }
    expect(posts(h.seen)).toEqual([`POST ${CREATE_URL}`]);
    expect(h.view.result.current.recompileOutcomes["d1"]).toEqual({
      documentId: "d1",
      kind: "failed",
      steps: [{ kind: "failed", step: "wiki", message }],
    });
    expect(h.view.result.current.localRecompiles?.[0]?.outcome.kind).toBe("failed");
    expect(h.view.result.current.recompileSettled).toBe(1);
    expect(h.view.result.current.findingsRefresh).toBe(0);
    expect(h.view.result.current.activeCompileJob).toBeUndefined();
    expect(h.sleeps).toEqual([]);
    expect(h.view.result.current.recompilingIds.has("d1")).toBe(false);
  });

  it("falls back to the exact sync flow when the create answers 501", async () => {
    const h = await renderCompile({
      create: () =>
        json({ error: { code: "not_implemented", message: "compile jobs not served" } }, 501),
    });

    await act(async () => {
      await h.view.result.current.recompileDocument("d1");
    });

    expectExactSyncFallback(h);
  });

  it("falls back to the exact sync flow when the create succeeds without a readable jobId", async () => {
    for (const body of [{ jobs: [] }, {}]) {
      const h = await renderCompile({
        create: () => json(body, 200),
      });

      await act(async () => {
        await h.view.result.current.recompileDocument("d1");
      });

      expectExactSyncFallback(h);
      h.view.unmount();
    }
  });

  it("a 409 from the create keeps the busy verdict path and runs none of the four sync POSTs", async () => {
    const BUSY = "another compile is in progress";
    const h = await renderCompile({
      create: () => json({ error: { code: "busy", message: BUSY } }, 409),
    });

    await act(async () => {
      await h.view.result.current.recompileDocument("d1");
    });

    for (const url of SYNC_URLS) {
      expect(h.seen.some((call) => call.url === url)).toBe(false);
    }
    expect(posts(h.seen)).toEqual([`POST ${CREATE_URL}`]);
    expect(h.view.result.current.recompileOutcomes["d1"]).toEqual({
      documentId: "d1",
      kind: "busy",
      steps: [{ kind: "busy", step: "wiki", message: BUSY }],
    });
    expect(h.view.result.current.recompileSettled).toBe(1);
    expect(h.view.result.current.activeCompileJob).toBeUndefined();
    expect(h.sleeps).toEqual([]);
    expect(h.view.result.current.recompilingIds.has("d1")).toBe(false);
  });

  it("does not fall back on a 500 or 502 from the create: the refusal is a failed first step and the sync POSTs stay unissued", async () => {
    for (const status of [500, 502]) {
      const said = `the compile service answered ${status}`;
      const h = await renderCompile({
        create: () => json({ error: { code: "ingest_service_error", message: said } }, status),
      });

      await act(async () => {
        await h.view.result.current.recompileDocument("d1");
      });

      for (const url of SYNC_URLS) {
        expect(h.seen.some((call) => call.url === url)).toBe(false);
      }
      expect(h.view.result.current.recompileOutcomes["d1"]).toEqual({
        documentId: "d1",
        kind: "failed",
        steps: [{ kind: "failed", step: "wiki", message: said }],
      });
      expect(h.view.result.current.recompileSettled).toBe(1);
      expect(h.view.result.current.findingsRefresh).toBe(0);
      expect(h.sleeps).toEqual([]);
      h.view.unmount();
    }
  });

  it("keeps the prose step's skipped reason and readable counters in activeCompileJob, inventing nothing", async () => {
    const reason =
      "prose step skipped: contradiction engine is off (TYPESAFE_API_KEY is empty)";
    const settled = {
      id: JOB_ID,
      kind: "compile",
      stackId: STACK,
      source: "recompile",
      status: "partial",
      counts: { pagesEvaluated: 12, claimsEvaluated: 40 },
      steps: [
        { name: "wiki", status: "ok" },
        { name: "kg", status: "ok" },
        { name: "lintKg", status: "ok" },
        { name: "lintCorpus", status: "ok" },
        {
          name: "prose",
          status: "skipped",
          reasons: [reason],
          counts: {
            pagesEvaluated: 12,
            claimsEvaluated: 40,
            findingsCreated: 0,
            findingsUpdated: 0,
            pairsDroppedByCap: 3,
            errors: 0,
          },
        },
      ],
    };
    const h = await renderCompile({
      poll: () => json(settled),
    });

    await act(async () => {
      await h.view.result.current.recompileDocument("d1");
    });

    const prose = h.view.result.current.activeCompileJob?.steps?.find(
      (step) => step.name === "prose",
    );
    expect(prose).toEqual({
      name: "prose",
      status: "skipped",
      reasons: [reason],
      counts: {
        pagesEvaluated: 12,
        claimsEvaluated: 40,
        findingsCreated: 0,
        findingsUpdated: 0,
        pairsDroppedByCap: 3,
        errors: 0,
      },
    });
    expect(Object.keys(prose?.counts ?? {}).sort()).toEqual([
      "claimsEvaluated",
      "errors",
      "findingsCreated",
      "findingsUpdated",
      "pagesEvaluated",
      "pairsDroppedByCap",
    ]);
    expect(h.view.result.current.activeCompileJob?.status).toBe("partial");
  });

  it("stops a follow after a bounded number of consecutive read failures, keeping the last readable snapshot and not throwing", async () => {
    const running = {
      id: JOB_ID,
      kind: "compile",
      stackId: STACK,
      status: "running",
      steps: [{ name: "wiki", status: "ok" }],
    };
    const h = await renderCompile({
      poll: (index) =>
        index === 0
          ? json(running)
          : json({ error: { code: "internal_error", message: "host down" } }, 500),
    });

    await act(async () => {
      await expect(h.view.result.current.recompileDocument("d1")).resolves.toBeUndefined();
    });

    // One readable poll, then MAX_CONSECUTIVE_FAILURES failed reads, then the loop stops.
    expect(polls(h.seen)).toHaveLength(1 + MAX_CONSECUTIVE_FAILURES);
    expect(h.view.result.current.activeCompileJob).toEqual(readDetail(running));
    // Nothing ever settled, so nothing bumped.
    expect(h.view.result.current.recompileSettled).toBe(0);
    expect(h.view.result.current.findingsRefresh).toBe(0);
    // One wait per read that did not stop the loop: the readable snapshot plus the first
    // four failures; the fifth failure ends the follow without another wait.
    expect(h.sleeps).toHaveLength(MAX_CONSECUTIVE_FAILURES);
    expect(h.view.result.current.recompilingIds.has("d1")).toBe(false);

    await act(async () => {
      await Promise.resolve();
    });
    expect(polls(h.seen)).toHaveLength(1 + MAX_CONSECUTIVE_FAILURES);
    expect(h.sleeps).toHaveLength(MAX_CONSECUTIVE_FAILURES);
  });

  it("followCompileJob follows a job id directly and a 404, 409 or 501 read stops it without throwing", async () => {
    for (const status of [404, 409, 501]) {
      const h = await renderCompile({
        poll: () => json({ error: { code: "refused", message: `read ${status}` } }, status),
      });
      const follow = h.view.result.current.followCompileJob;
      expect(follow).toBeTypeOf("function");

      await act(async () => {
        await expect(follow!(JOB_ID, STACK)).resolves.toBeUndefined();
      });

      expect(polls(h.seen)).toHaveLength(1);
      expect(polls(h.seen)[0]!.url).toBe(POLL_URL);
      expect(h.view.result.current.recompileSettled).toBe(0);
      expect(h.view.result.current.findingsRefresh).toBe(0);
      expect(h.sleeps).toEqual([]);
      h.view.unmount();
    }
  });

  it("startCompileJob creates the job and follows it, settling into activeCompileJob and bumping both refresh counters", async () => {
    const settled = {
      id: JOB_ID,
      kind: "compile",
      stackId: STACK,
      status: "done",
      counts: { pagesEvaluated: 2 },
      steps: [{ name: "wiki", status: "ok" }],
    };
    const h = await renderCompile({
      poll: () => json(settled),
    });
    const start = h.view.result.current.startCompileJob;
    expect(start).toBeTypeOf("function");

    await act(async () => {
      await start!(STACK);
    });

    expect(posts(h.seen)).toEqual([`POST ${CREATE_URL}`]);
    expect(polls(h.seen)).toHaveLength(1);
    expect(polls(h.seen)[0]!.url).toBe(POLL_URL);
    expect(h.view.result.current.activeCompileJob).toEqual(readDetail(settled));
    expect(h.view.result.current.recompileSettled).toBe(1);
    expect(h.view.result.current.findingsRefresh).toBe(1);
    expect(h.view.result.current.recompileOutcomes).toEqual({});
    expect(h.view.result.current.localRecompiles).toEqual([]);
  });
});

describe("useIngest compile-job consumer: the combined compile list refreshes on create and terminal (S2)", () => {
  const listedJob = (status: string) =>
    json({ jobs: [{ id: JOB_ID, kind: "compile", stackId: STACK, status }] });
  const listReads = (seen: readonly Call[]) =>
    seen.filter((call) => call.method === "GET" && call.url === CREATE_URL);

  it("recompileDocument accepted: reads the combined compile list immediately and it holds the job", async () => {
    const h = await renderCompile({
      // A refused detail read ends the follow without a terminal status, so the only list read
      // this case can produce is the accepted-branch refresh.
      poll: () => json({ error: { code: "refused", message: "read 404" } }, 404),
      list: () => listedJob("running"),
    });

    await act(async () => {
      await h.view.result.current.recompileDocument("d1");
    });

    expect(listReads(h.seen)).toHaveLength(1);
    await waitFor(() =>
      expect(h.view.result.current.compileJobs).toEqual([
        { jobId: JOB_ID, kind: "compile", stackId: STACK, status: "running" },
      ]),
    );
  });

  it("recompileDocument terminal: re-reads the combined compile list when the job settles", async () => {
    const h = await renderCompile({
      poll: (index) =>
        json(
          index === 0
            ? { id: JOB_ID, kind: "compile", status: "running" }
            : {
                id: JOB_ID,
                kind: "compile",
                status: "done",
                steps: [{ name: "wiki", status: "ok" }],
              },
        ),
      list: (index) => (index === 0 ? json({ jobs: [] }) : listedJob("done")),
    });

    await act(async () => {
      await h.view.result.current.recompileDocument("d1");
    });

    expect(listReads(h.seen)).toHaveLength(2);
    await waitFor(() =>
      expect(h.view.result.current.compileJobs).toEqual([
        { jobId: JOB_ID, kind: "compile", stackId: STACK, status: "done" },
      ]),
    );
  });

  it("startCompileJob accepted: reads the combined compile list immediately and it holds the job", async () => {
    const h = await renderCompile({
      poll: () => json({ error: { code: "refused", message: "read 404" } }, 404),
      list: () => listedJob("queued"),
    });
    const start = h.view.result.current.startCompileJob;
    expect(start).toBeTypeOf("function");

    await act(async () => {
      await start!(STACK);
    });

    expect(listReads(h.seen)).toHaveLength(1);
    await waitFor(() =>
      expect(h.view.result.current.compileJobs).toEqual([
        { jobId: JOB_ID, kind: "compile", stackId: STACK, status: "queued" },
      ]),
    );
  });
});
