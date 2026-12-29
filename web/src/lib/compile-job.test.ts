import { describe, expect, it, vi } from "vitest";
import { readCompileJob, readCompileJobAccepted, readCompileJobs } from "./compile-job.ts";
import { ApiClient, ApiError } from "./api.ts";

/**
 * WHY THESE ASSERTIONS
 *
 * The engine compile-job branch does not exist (feature document L2), so this repository programs
 * against the documented contract (S1 / Pair) with TOLERANT readers: a key is written only when the
 * payload carried a readable value, closed vocabularies drop unknown tokens, numbers are never read
 * out of strings, and no section is turned into a fabricated `0` or `[]`. `readCompileJobAccepted`
 * returning `undefined` without a readable `jobId` is load-bearing: another work unit reads that
 * as "the compile-job route does not exist".
 */

function client(fetchImpl: typeof fetch) {
  return new ApiClient({
    baseUrl: "/api",
    headers: () => ({}),
    fetchImpl,
  });
}

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

const STEPS_QUEUED = [
  { name: "wiki", status: "queued" },
  { name: "kg", status: "queued" },
  { name: "lintKg", status: "queued" },
  { name: "lintCorpus", status: "queued" },
  { name: "prose", status: "queued" },
];

describe("readCompileJobAccepted (S3)", () => {
  it("reads a 202-shaped body and ignores unknown fields", () => {
    const body = {
      jobId: "cmp_01J0000000000000000000000",
      kind: "compile",
      stackId: "stack-1",
      status: "queued",
      createdAt: "2026-12-28T10:00:00.000Z",
      steps: STEPS_QUEUED,
      ignored: "extra",
      nested: { extra: true },
    };

    expect(readCompileJobAccepted(body)).toEqual({
      jobId: "cmp_01J0000000000000000000000",
      kind: "compile",
      stackId: "stack-1",
      status: "queued",
      createdAt: "2026-12-28T10:00:00.000Z",
      steps: STEPS_QUEUED,
    });
  });

  it("returns undefined when no readable non-blank jobId is present", () => {
    for (const body of [
      { jobs: [] },
      {},
      { jobId: "   " },
      { jobId: 42 },
      { jobId: null },
      null,
      "cmp_1",
      [],
    ]) {
      expect(readCompileJobAccepted(body)).toBeUndefined();
    }
  });

  it("drops an unknown status token and an unknown kind token without dropping the jobId", () => {
    const accepted = readCompileJobAccepted({
      jobId: "job-without-prefix",
      kind: "ingest",
      status: "exploded",
    });

    expect(accepted).toEqual({ jobId: "job-without-prefix" });
    expect("status" in accepted!).toBe(false);
    expect("kind" in accepted!).toBe(false);
  });

  it("drops unknown step names and unreadable optional fields from steps", () => {
    const accepted = readCompileJobAccepted({
      jobId: "cmp_1",
      createdAt: "   ",
      stackId: 7,
      steps: [
        { name: "wiki", status: "queued" },
        { name: "refactor", status: "queued" },
        "not-an-object",
        { name: "kg", status: "exploded" },
      ],
    });

    expect(accepted).toEqual({
      jobId: "cmp_1",
      steps: [{ name: "wiki", status: "queued" }, { name: "kg" }],
    });
  });

  it("stays jobId-only: the real 202 accept body carries jobId and never id", () => {
    expect(readCompileJobAccepted({ id: "cmp_1", status: "queued" })).toBeUndefined();
  });
});

describe("readCompileJob (S3)", () => {
  const fullJob = {
    id: "cmp_01J0000000000000000000001",
    kind: "compile",
    stackId: "stack-1",
    status: "done",
    createdAt: "2026-12-28T10:00:00.000Z",
    startedAt: "2026-12-28T10:00:01.000Z",
    endedAt: "2026-12-28T10:00:09.000Z",
    summary: "compiled wiki, kg, lint and prose",
    counts: { pages: 12, claims: 40 },
    reasons: ["all steps ok", "   ", 7],
    steps: [
      {
        name: "wiki",
        status: "ok",
        startedAt: "2026-12-28T10:00:01.000Z",
        endedAt: "2026-12-28T10:00:03.000Z",
        summary: "12 pages",
        counts: { pages: 12, deleted: 0 },
      },
      { name: "kg", status: "warning", summary: "2 findings", counts: { findingsCreated: 2 } },
      { name: "lintKg", status: "ok" },
      { name: "lintCorpus", status: "skipped", reasons: ["not-in-route"] },
      {
        name: "prose",
        status: "skipped",
        reasons: [
          'prose step skipped: contradiction engine is off (LLMWIKI_CONTRADICTION_ENGINE is not "1")',
        ],
        statusReason:
          "prose step skipped: contradiction engine is off (TYPESAFE_API_KEY is empty)",
        counts: {
          pagesEvaluated: 12,
          claimsEvaluated: 40,
          findingsCreated: 3,
          findingsUpdated: 1,
          pairsDroppedByCap: 5,
          errors: 0,
        },
      },
    ],
    dimensions: [
      { name: "wiki", status: "succeeded", summary: "12 pages" },
      { name: "kg", status: "skipped", reason: "disabled" },
      { name: "kg", status: "failed", error: "boom" },
      { name: "wiki", status: "succeeded", summary: "   " },
      { name: "wiki", status: "skipped", reason: "nope" },
      { name: "other", status: "succeeded", summary: "x" },
    ],
    lint: {
      byDimension: {
        wiki: {
          findingCount: 3,
          blocked: true,
          findingsByThreat: { HIGH: 1, MEDIUM: 2, LOW: 0, CRITICAL: 9 },
        },
        kg: { findingCount: 0 },
      },
      findingsByDimension: {
        wiki: {
          findings: [
            {
              rule: "no-contradiction",
              severity: "warning",
              threat: "MEDIUM",
              message: "claims A and B disagree",
              file: "wiki/a.md",
              line: 14,
            },
            {
              rule: "broken-link",
              severity: "error",
              threat: "HIGH",
              message: "link points at nothing",
              token: "res_abc",
              questions: [{ findingId: "f1", text: "which is right?" }],
            },
          ],
          truncated: true,
          omittedCount: 998,
        },
        kg: { findings: [], truncated: false, omittedCount: 0 },
      },
    },
    statusReason: { reason: "all steps ok", kind: "observed" },
    stalledSince: "2026-12-28T10:00:05.000Z",
    extra: "ignored",
  };

  it("reads the full job with its five steps in producer order and the prose skipped reason and counters", () => {
    const job = readCompileJob(fullJob);

    expect(job).toEqual({
      jobId: "cmp_01J0000000000000000000001",
      kind: "compile",
      stackId: "stack-1",
      status: "done",
      createdAt: "2026-12-28T10:00:00.000Z",
      startedAt: "2026-12-28T10:00:01.000Z",
      endedAt: "2026-12-28T10:00:09.000Z",
      summary: "compiled wiki, kg, lint and prose",
      counts: { pages: 12, claims: 40 },
      reasons: ["all steps ok"],
      steps: [
        {
          name: "wiki",
          status: "ok",
          startedAt: "2026-12-28T10:00:01.000Z",
          endedAt: "2026-12-28T10:00:03.000Z",
          summary: "12 pages",
          counts: { pages: 12, deleted: 0 },
        },
        { name: "kg", status: "warning", summary: "2 findings", counts: { findingsCreated: 2 } },
        { name: "lintKg", status: "ok" },
        { name: "lintCorpus", status: "skipped", reasons: ["not-in-route"] },
        {
          name: "prose",
          status: "skipped",
          reasons: [
            'prose step skipped: contradiction engine is off (LLMWIKI_CONTRADICTION_ENGINE is not "1")',
          ],
          statusReason:
            "prose step skipped: contradiction engine is off (TYPESAFE_API_KEY is empty)",
          counts: {
            pagesEvaluated: 12,
            claimsEvaluated: 40,
            findingsCreated: 3,
            findingsUpdated: 1,
            pairsDroppedByCap: 5,
            errors: 0,
          },
        },
      ],
      dimensions: [
        { name: "wiki", status: "succeeded", summary: "12 pages" },
        { name: "kg", status: "skipped", reason: "disabled" },
        { name: "kg", status: "failed", error: "boom" },
      ],
      lint: {
        byDimension: {
          wiki: {
            findingCount: 3,
            blocked: true,
            findingsByThreat: { HIGH: 1, MEDIUM: 2, LOW: 0 },
          },
          kg: { findingCount: 0 },
        },
        findingsByDimension: {
          wiki: {
            findings: [
              {
                rule: "no-contradiction",
                severity: "warning",
                threat: "MEDIUM",
                message: "claims A and B disagree",
                file: "wiki/a.md",
                line: 14,
              },
              {
                rule: "broken-link",
                severity: "error",
                threat: "HIGH",
                message: "link points at nothing",
                token: "res_abc",
                questions: [{ findingId: "f1", text: "which is right?" }],
              },
            ],
            truncated: true,
            omittedCount: 998,
          },
          kg: { findings: [], truncated: false, omittedCount: 0 },
        },
      },
      statusReason: { reason: "all steps ok", kind: "observed" },
      stalledSince: "2026-12-28T10:00:05.000Z",
    });

    const proseStep = job?.steps?.[4];
    expect(proseStep?.reasons).toEqual([
      'prose step skipped: contradiction engine is off (LLMWIKI_CONTRADICTION_ENGINE is not "1")',
    ]);
    expect(proseStep?.statusReason).toBe(
      "prose step skipped: contradiction engine is off (TYPESAFE_API_KEY is empty)",
    );
    expect(proseStep?.counts).toEqual({
      pagesEvaluated: 12,
      claimsEvaluated: 40,
      findingsCreated: 3,
      findingsUpdated: 1,
      pairsDroppedByCap: 5,
      errors: 0,
    });
  });

  it("preserves the DimensionFindingsPage cap/truncation data and the dimension findingCount", () => {
    const job = readCompileJob(fullJob);

    expect(job?.lint?.findingsByDimension?.wiki).toEqual({
      findings: [
        {
          rule: "no-contradiction",
          severity: "warning",
          threat: "MEDIUM",
          message: "claims A and B disagree",
          file: "wiki/a.md",
          line: 14,
        },
        {
          rule: "broken-link",
          severity: "error",
          threat: "HIGH",
          message: "link points at nothing",
          token: "res_abc",
          questions: [{ findingId: "f1", text: "which is right?" }],
        },
      ],
      truncated: true,
      omittedCount: 998,
    });
    expect(job?.lint?.findingsByDimension?.kg).toEqual({
      findings: [],
      truncated: false,
      omittedCount: 0,
    });
    expect(job?.lint?.byDimension?.wiki?.findingCount).toBe(3);
  });

  it("does not invent counts or sections when the payload does not carry them", () => {
    const bare = readCompileJob({
      id: "cmp_bare",
      steps: [{ name: "prose", status: "skipped" }],
      lint: {},
    });

    expect(bare).toEqual({
      jobId: "cmp_bare",
      steps: [{ name: "prose", status: "skipped" }],
    });
    for (const key of [
      "kind",
      "stackId",
      "status",
      "createdAt",
      "startedAt",
      "endedAt",
      "summary",
      "counts",
      "reasons",
      "dimensions",
      "lint",
      "statusReason",
      "stalledSince",
    ]) {
      expect(key in bare!).toBe(false);
    }
    expect("counts" in bare!.steps![0]!).toBe(false);
  });

  it("drops unknown step names, unknown tokens, numeric strings, blank strings and unreadable sections", () => {
    const job = readCompileJob({
      id: "cmp_bad",
      kind: "ingest",
      stackId: "   ",
      status: "exploded",
      summary: "",
      counts: { pages: "12", claims: 1.5, errors: -1 },
      reasons: ["", 7],
      steps: [
        { name: "refactor", status: "ok" },
        {
          name: "wiki",
          status: "exploded",
          summary: "  ",
          startedAt: "   ",
          counts: { pages: "2" },
        },
      ],
      dimensions: [{ name: "wiki", status: "succeeded", summary: 7 }],
      lint: {
        findingsByDimension: {
          wiki: { findings: "nope", truncated: false, omittedCount: 0 },
        },
        byDimension: { wiki: { findingCount: "3" } },
      },
      statusReason: "   ",
      stalledSince: 12,
    });

    expect(job).toEqual({
      jobId: "cmp_bad",
      reasons: [],
      steps: [{ name: "wiki" }],
      dimensions: [],
    });
    expect("kind" in job!).toBe(false);
    expect("status" in job!.steps![0]!).toBe(false);
    expect("counts" in job!.steps![0]!).toBe(false);
    expect("lint" in job!).toBe(false);
    expect("counts" in job!).toBe(false);
    expect("statusReason" in job!).toBe(false);
    expect("stalledSince" in job!).toBe(false);
  });

  it("returns undefined when the payload carries no readable id or jobId", () => {
    for (const body of [
      {},
      { id: "  " },
      { jobId: "  " },
      { id: null, jobId: 7 },
      null,
      "cmp_1",
      [],
    ]) {
      expect(readCompileJob(body)).toBeUndefined();
    }
  });

  it("reads the object-shaped statusReason and drops an unknown kind token", () => {
    expect(readCompileJob({ id: "cmp_1", statusReason: { reason: "stalled", kind: "derived" } }))
      .toEqual({ jobId: "cmp_1", statusReason: { reason: "stalled", kind: "derived" } });
    expect(readCompileJob({ id: "cmp_1", statusReason: { reason: "stalled", kind: "guessed" } }))
      .toEqual({ jobId: "cmp_1", statusReason: { reason: "stalled" } });
  });

  it("reads a real detail payload keyed by id (no jobId) and returns it as jobId", () => {
    const job = readCompileJob({
      id: "cmp_01JREALDETAIL",
      kind: "compile",
      stackId: "stack-1",
      source: "recompile",
      status: "done",
      createdAt: "2026-12-28T10:00:00.000Z",
      updatedAt: "2026-12-28T10:00:09.000Z",
      steps: [
        { name: "wiki", status: "ok", summary: "compiled", counts: {}, reasons: [] },
        { name: "kg", status: "ok", summary: "compiled", counts: {}, reasons: [] },
        { name: "lintKg", status: "warning", summary: "1 finding", counts: {}, reasons: [] },
        { name: "lintCorpus", status: "ok", summary: "clean", counts: {}, reasons: [] },
        { name: "prose", status: "ok", summary: "done", counts: { pagesEvaluated: 12 }, reasons: [] },
      ],
      dimensions: [{ name: "wiki", status: "succeeded", summary: "12 pages" }],
      lint: { verdict: "warning", byDimension: {}, findingsByDimension: {} },
      statusReason: { reason: "1 lint finding", kind: "derived" },
      stalledSince: undefined,
    });

    expect(job).toEqual({
      jobId: "cmp_01JREALDETAIL",
      kind: "compile",
      stackId: "stack-1",
      status: "done",
      createdAt: "2026-12-28T10:00:00.000Z",
      steps: [
        { name: "wiki", status: "ok", summary: "compiled", counts: undefined, reasons: [] },
        { name: "kg", status: "ok", summary: "compiled", counts: undefined, reasons: [] },
        { name: "lintKg", status: "warning", summary: "1 finding", counts: undefined, reasons: [] },
        { name: "lintCorpus", status: "ok", summary: "clean", counts: undefined, reasons: [] },
        { name: "prose", status: "ok", summary: "done", counts: { pagesEvaluated: 12 }, reasons: [] },
      ],
      dimensions: [{ name: "wiki", status: "succeeded", summary: "12 pages" }],
      statusReason: { reason: "1 lint finding", kind: "derived" },
    });
    expect(job?.jobId).toBe("cmp_01JREALDETAIL");
  });

  it("prefers id over jobId when both are present and still tolerates legacy jobId alone", () => {
    expect(readCompileJob({ id: "cmp_real", jobId: "cmp_legacy" })?.jobId).toBe("cmp_real");
    expect(readCompileJob({ jobId: "cmp_legacy" })?.jobId).toBe("cmp_legacy");
  });

  it("separates the job status vocabulary from the step status vocabulary", () => {
    for (const status of ["queued", "running", "done", "partial", "failed", "busy"] as const) {
      expect(readCompileJob({ id: "cmp_1", status })?.status, status).toBe(status);
    }
    for (const status of ["ok", "warning", "skipped", "unknown", "exploded"]) {
      const job = readCompileJob({ id: "cmp_1", status });
      expect(job, status).toEqual({ jobId: "cmp_1" });
      expect("status" in job!, status).toBe(false);
    }
    for (const status of ["ok", "warning", "skipped", "failed", "busy", "running", "queued"] as const) {
      expect(
        readCompileJob({ id: "cmp_1", steps: [{ name: "wiki", status }] })?.steps?.[0]?.status,
        status,
      ).toBe(status);
    }
    for (const status of ["done", "partial", "unknown", "exploded"]) {
      expect(
        readCompileJob({ id: "cmp_1", steps: [{ name: "wiki", status }] })?.steps?.[0],
        status,
      ).toEqual({ name: "wiki" });
    }
  });
});

describe("readCompileJob findings tier parity (S3/S7)", () => {
  const UNTIERED_THREATS: Array<[string, Record<string, unknown>]> = [
    ["absent-1", {}],
    ["absent-2", {}],
    ["null-1", { threat: null }],
    ["null-2", { threat: null }],
    ["blank-1", { threat: "" }],
    ["blank-2", { threat: "" }],
    ["whitespace-1", { threat: "   " }],
    ["whitespace-2", { threat: "   " }],
  ];

  const MALFORMED_ENTRIES: Array<[string, Record<string, unknown>]> = [
    ["a missing rule", { severity: "warning", threat: "HIGH", message: "m" }],
    ["a blank rule", { rule: "   ", severity: "warning", threat: "HIGH", message: "m" }],
    ["a numeric threat", { rule: "r", severity: "warning", threat: 12, message: "m" }],
    ["an array threat", { rule: "r", severity: "warning", threat: ["HIGH"], message: "m" }],
    ["a numeric message", { rule: "r", severity: "warning", threat: "HIGH", message: 7 }],
  ];

  it("keeps untiered findings with no threat or unknownThreat key, preserves valid tiers and closes findingCount", () => {
    const tiered = [
      { rule: "tier-high", severity: "error", threat: "HIGH", message: "high finding" },
      { rule: "tier-medium", severity: "warning", threat: "MEDIUM", message: "medium finding" },
      { rule: "tier-low", severity: "info", threat: "LOW", message: "low finding" },
    ];
    const untiered = UNTIERED_THREATS.map(([shape, extra]) => ({
      rule: `untiered-${shape}`,
      severity: "warning",
      message: `untiered finding ${shape}`,
      ...extra,
    }));
    const total = tiered.length + untiered.length;
    const job = readCompileJob({
      id: "cmp_untiered",
      lint: {
        byDimension: { wiki: { findingCount: total } },
        findingsByDimension: {
          wiki: { findings: [...tiered, ...untiered], truncated: false, omittedCount: 0 },
        },
      },
    });

    const page = job?.lint?.findingsByDimension?.wiki;
    expect(page?.findings).toHaveLength(total);
    expect(page!.findings.length + page!.omittedCount).toBe(
      job?.lint?.byDimension?.wiki?.findingCount,
    );
    expect(job?.lint?.byDimension?.wiki?.findingCount).toBe(total);

    for (const [shape] of UNTIERED_THREATS) {
      const finding = page!.findings.find((entry) => entry.rule === `untiered-${shape}`);
      expect(finding, shape).toBeDefined();
      expect("threat" in finding!, shape).toBe(false);
      expect("unknownThreat" in finding!, shape).toBe(false);
    }
    for (const [rule, threat] of [
      ["tier-high", "HIGH"],
      ["tier-medium", "MEDIUM"],
      ["tier-low", "LOW"],
    ] as const) {
      const finding = page!.findings.find((entry) => entry.rule === rule);
      expect(finding?.threat, rule).toBe(threat);
      expect("unknownThreat" in finding!, rule).toBe(false);
    }
  });

  it("keeps an out-of-vocabulary threat token verbatim as unknownThreat with no threat key", () => {
    const job = readCompileJob({
      id: "cmp_unknown_tier",
      lint: {
        byDimension: { wiki: { findingCount: 2 } },
        findingsByDimension: {
          wiki: {
            findings: [
              { rule: "known", severity: "warning", threat: "HIGH", message: "known tier" },
              { rule: "future", severity: "warning", threat: "CRITICAL", message: "future tier" },
            ],
            truncated: false,
            omittedCount: 0,
          },
        },
      },
    });

    const findings = job?.lint?.findingsByDimension?.wiki?.findings;
    expect(findings).toHaveLength(2);
    const future = findings?.find((entry) => entry.rule === "future");
    expect(future).toEqual({
      rule: "future",
      severity: "warning",
      unknownThreat: "CRITICAL",
      message: "future tier",
    });
    expect("threat" in future!).toBe(false);
    expect(findings?.find((entry) => entry.rule === "known")?.threat).toBe("HIGH");
  });

  it("makes a page unreadable (never silently shortened) when any entry is malformed, keeping byDimension intact", () => {
    for (const [shape, malformed] of MALFORMED_ENTRIES) {
      const job = readCompileJob({
        id: "cmp_malformed_page",
        lint: {
          byDimension: { wiki: { findingCount: 472 }, kg: { findingCount: 0 } },
          findingsByDimension: {
            wiki: {
              findings: [
                { rule: "readable-one", severity: "warning", threat: "HIGH", message: "one" },
                malformed,
                { rule: "readable-two", severity: "warning", threat: "LOW", message: "two" },
              ],
              truncated: false,
              omittedCount: 0,
            },
            kg: { findings: [], truncated: false, omittedCount: 0 },
          },
        },
      });

      expect(job?.lint?.byDimension?.wiki?.findingCount, shape).toBe(472);
      expect(job?.lint?.findingsByDimension?.wiki, shape).toBeUndefined();
      expect("wiki" in (job?.lint?.findingsByDimension ?? {}), shape).toBe(false);
      expect(job?.lint?.findingsByDimension?.kg, shape).toEqual({
        findings: [],
        truncated: false,
        omittedCount: 0,
      });
    }
  });

  it("treats severity as optional (dropping an invalid token) and accepts a blank message like readEntry", () => {
    const job = readCompileJob({
      id: "cmp_optional_severity",
      lint: {
        findingsByDimension: {
          wiki: {
            findings: [
              { rule: "no-severity", threat: "HIGH", message: "" },
              { rule: "bad-severity", severity: "fatal", threat: "MEDIUM", message: "kept" },
            ],
            truncated: false,
            omittedCount: 0,
          },
        },
      },
    });

    const findings = job?.lint?.findingsByDimension?.wiki?.findings;
    expect(findings).toEqual([
      { rule: "no-severity", threat: "HIGH", message: "" },
      { rule: "bad-severity", threat: "MEDIUM", message: "kept" },
    ]);
    expect("severity" in findings![0]!).toBe(false);
    expect("severity" in findings![1]!).toBe(false);
  });
});

describe("readCompileJobs (S3)", () => {
  it("reads the real { jobs } list whose items carry id", () => {
    expect(
      readCompileJobs({
        jobs: [
          { id: "cmp_1", status: "running" },
          { id: "cmp_2", status: "partial" },
        ],
      }),
    ).toEqual([
      { jobId: "cmp_1", status: "running" },
      { jobId: "cmp_2", status: "partial" },
    ]);
  });

  it("reads the { jobs } envelope and drops unreadable entries", () => {
    expect(
      readCompileJobs({
        jobs: [
          { id: "cmp_1", status: "running" },
          { status: "done" },
          "nope",
          { id: "cmp_2" },
        ],
      }),
    ).toEqual([{ jobId: "cmp_1", status: "running" }, { jobId: "cmp_2" }]);
    expect(readCompileJobs({ jobs: [] })).toEqual([]);
    // Legacy jobId items are still tolerated alongside the real `id` shape.
    expect(readCompileJobs([{ jobId: "cmp_1" }])).toEqual([{ jobId: "cmp_1" }]);
  });

  it("returns undefined for a body carrying no readable jobs list", () => {
    for (const body of [undefined, null, "nope", {}, { jobs: "nope" }, { jobs: { 0: "x" } }]) {
      expect(readCompileJobs(body)).toBeUndefined();
    }
  });
});

describe("api.ts compile-job methods (S3/S7)", () => {
  it("createCompileJob POSTs /stacks/<encoded stackId>/compile-jobs with no body and no x-stack-id", async () => {
    const seen: Array<[string, RequestInit]> = [];
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      seen.push([url, init ?? {}]);
      return jsonResponse(202, {
        jobId: "cmp_1",
        kind: "compile",
        stackId: "stack/1 2",
        status: "queued",
        steps: STEPS_QUEUED,
      });
    });
    const api = client(fetchMock as unknown as typeof fetch);

    const accepted = await api.createCompileJob("stack/1 2");

    expect(seen).toHaveLength(1);
    const [url, init] = seen[0]!;
    expect(url).toBe("/api/stacks/stack%2F1%202/compile-jobs");
    expect(init.method).toBe("POST");
    expect(init.body).toBeUndefined();
    const headers = (init.headers ?? {}) as Record<string, string>;
    expect(headers["x-stack-id"]).toBeUndefined();
    expect(headers["content-type"]).toBeUndefined();
    expect(accepted).toEqual({
      jobId: "cmp_1",
      kind: "compile",
      stackId: "stack/1 2",
      status: "queued",
      steps: STEPS_QUEUED,
    });
  });

  it("createCompileJob returns undefined when the 202 body has no readable jobId or does not parse", async () => {
    for (const response of [
      () => jsonResponse(202, { jobs: [] }),
      () => new Response("not json", { status: 202 }),
      () => new Response(null, { status: 202 }),
    ]) {
      const fetchMock = vi.fn(async () => response());
      const api = client(fetchMock as unknown as typeof fetch);
      await expect(api.createCompileJob("stack-1")).resolves.toBeUndefined();
    }
  });

  it.each([404, 501])("createCompileJob raises ApiError with status %i", async (status) => {
    const fetchMock = vi.fn(async () => new Response(null, { status }));
    const api = client(fetchMock as unknown as typeof fetch);

    const error = await api.createCompileJob("stack-1").catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({ status, code: undefined });
  });

  it("listCompileJobs GETs /stacks/<encoded stackId>/compile-jobs with no body and no x-stack-id", async () => {
    const seen: Array<[string, RequestInit]> = [];
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      seen.push([url, init ?? {}]);
      return jsonResponse(200, {
        jobs: [{ id: "cmp_1", status: "queued" }, { id: "cmp_2", status: "done" }],
      });
    });
    const api = client(fetchMock as unknown as typeof fetch);

    const jobs = await api.listCompileJobs("stack/1 2");

    expect(seen).toHaveLength(1);
    const [url, init] = seen[0]!;
    expect(url).toBe("/api/stacks/stack%2F1%202/compile-jobs");
    expect(init.method).toBe("GET");
    expect(init.body).toBeUndefined();
    expect(((init.headers ?? {}) as Record<string, string>)["x-stack-id"]).toBeUndefined();
    expect(jobs).toEqual([{ jobId: "cmp_1", status: "queued" }, { jobId: "cmp_2", status: "done" }]);
  });

  it("listCompileJobs returns undefined when the body does not parse or carries no jobs list", async () => {
    for (const response of [
      () => new Response("not json", { status: 200 }),
      () => jsonResponse(200, { items: [] }),
    ]) {
      const fetchMock = vi.fn(async () => response());
      const api = client(fetchMock as unknown as typeof fetch);
      await expect(api.listCompileJobs("stack-1")).resolves.toBeUndefined();
    }
  });

  it.each([404, 501])("listCompileJobs raises ApiError with status %i", async (status) => {
    const fetchMock = vi.fn(async () => new Response(null, { status }));
    const api = client(fetchMock as unknown as typeof fetch);

    const error = await api.listCompileJobs("stack-1").catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({ status, code: undefined });
  });

  it("getCompileJob GETs /stacks/<encoded stackId>/compile-jobs/<encoded jobId> with no x-stack-id", async () => {
    const seen: Array<[string, RequestInit]> = [];
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      seen.push([url, init ?? {}]);
      return jsonResponse(200, { id: "cmp/1 2", stackId: "stack/1 2", status: "done" });
    });
    const api = client(fetchMock as unknown as typeof fetch);

    const job = await api.getCompileJob("cmp/1 2", "stack/1 2");

    expect(seen).toHaveLength(1);
    const [url, init] = seen[0]!;
    expect(url).toBe("/api/stacks/stack%2F1%202/compile-jobs/cmp%2F1%202");
    expect(init.method).toBe("GET");
    expect(init.body).toBeUndefined();
    expect(((init.headers ?? {}) as Record<string, string>)["x-stack-id"]).toBeUndefined();
    expect(job).toEqual({ jobId: "cmp/1 2", stackId: "stack/1 2", status: "done" });
  });

  it("getCompileJob returns undefined when the body does not parse or carries no readable jobId", async () => {
    for (const response of [
      () => new Response("not json", { status: 200 }),
      () => jsonResponse(200, { status: "done" }),
    ]) {
      const fetchMock = vi.fn(async () => response());
      const api = client(fetchMock as unknown as typeof fetch);
      await expect(api.getCompileJob("cmp_1", "stack-1")).resolves.toBeUndefined();
    }
  });

  it.each([404, 501])("getCompileJob raises ApiError with status %i", async (status) => {
    const fetchMock = vi.fn(async () => new Response(null, { status }));
    const api = client(fetchMock as unknown as typeof fetch);

    const error = await api.getCompileJob("cmp_1", "stack-1").catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({ status, code: undefined });
  });
});
