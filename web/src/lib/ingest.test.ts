import { describe, it, expect, vi } from "vitest";
import {
  describeJob,
  isUnchanged,
  MISSING_TOLERANCE,
  STALL_AFTER_MS,
  isJobSettled,
  nextPollDelay,
  pollJob,
  compileRetryable,
  compileBlockedByIngestFailure,
  dimensionRows,
  jobLintPresence,
  lintReconciliation,
  readDimensionContradictions,
  readDimensionLint,
  readFindingsPages,
  readJobLint,
  readLintRuns,
  POLL_INITIAL_MS,
  POLL_MAX_MS,
  stageLabel,
  type DimensionOutcome,
  type IngestJob,
  type JobLintState,
} from "./ingest.ts";
import { ingestText } from "./ingest-texts.ts";

/**
 * WHY THESE ASSERTIONS
 *
 * The UI's honesty depends on four rules that are easy to break silently:
 *
 *   1. A job is settled only when BOTH dimensions are terminal. Stopping early
 *      freezes the screen on work that is still happening.
 *   2. `503` and `404` lead to different outcomes. Merging them makes the UI
 *      declare a live job dead.
 *   3. The backoff is 250 ms -> 2 s and no faster. Polling a compile every 250 ms
 *      for ten minutes is a self-inflicted load problem.
 *   4. `busy` is not a failure, and `unchanged` is not `succeeded`.
 */

function job(overrides: Partial<IngestJob> = {}): IngestJob {
  return {
    id: "ing_1",
    source: "https://example.com/a",
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    ingest: { status: "running", stage: "fetching", attempts: [] },
    compile: { status: "queued", progress: null },
    ...overrides,
  };
}

/**
 * A lint the wire type forbids, handed to the presence rule anyway.
 *
 * `IngestJob.lint` is typed, so a `{verdict: "nope"}` can only reach `jobLintPresence` through
 * a cast — exactly where the untyped payload arrives in reality. The cast lives here, so the
 * wire type every real reader depends on stays exact.
 */
function castLint(value: unknown): JobLintState {
  return value as JobLintState;
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

/** A sleep that records the delays instead of waiting, so the curve is testable. */
function recordingSleep() {
  const delays: number[] = [];
  return {
    delays,
    sleep: async (ms: number) => {
      delays.push(ms);
    },
  };
}

describe("settling", () => {
  it("does not consider a finished ingest a finished job", () => {
    // The exact state that looks done and is not.
    expect(
      isJobSettled(
        job({
          ingest: { status: "succeeded", stage: "journaling", attempts: [] },
          compile: { status: "running", stage: "page_generation", progress: null },
        }),
      ),
    ).toBe(false);
  });

  it("treats compile.busy as terminal, because the source is already on disk", () => {
    expect(
      isJobSettled(
        job({
          ingest: { status: "succeeded", attempts: [] },
          compile: { status: "busy", progress: null },
        }),
      ),
    ).toBe(true);
  });

  it("treats ingest.unchanged as terminal but keeps it distinct from succeeded", () => {
    const unchanged = job({
      ingest: { status: "unchanged", attempts: [] },
      compile: { status: "skipped", progress: null },
    });
    expect(isJobSettled(unchanged)).toBe(true);
    expect(describeJob(unchanged)).toContain(ingestText("describeUnchanged"));

    const succeeded = job({
      ingest: { status: "succeeded", attempts: [] },
      compile: { status: "skipped", progress: null },
    });
    expect(describeJob(succeeded)).toContain(ingestText("describeSourceSaved"));
    expect(describeJob(succeeded)).not.toEqual(describeJob(unchanged));
  });

  it("keeps a busy compile out of the failure vocabulary", () => {
    const busy = job({
      ingest: { status: "succeeded", attempts: [] },
      compile: { status: "busy", progress: null },
    });
    // The two sentences are compared THROUGH the texts module, one key each: a `busy` compile
    // must read as the retry signal it is and never as the failure sentence beside it. A
    // second copy of either string here would let a reworded module go unnoticed.
    expect(describeJob(busy)).not.toBe(
      ingestText("describeCompileFailed")(ingestText("describeSourceSaved")),
    );
    expect(describeJob(busy)).toContain(
      ingestText("describeCompileBusy")(ingestText("describeSourceSaved")),
    );
    expect(compileRetryable(busy)).toBe(true);
  });

  it("does not offer a compile retry when there is nothing to retry", () => {
    const withCompile = (status: "succeeded" | "skipped" | "failed") =>
      job({
        ingest: { status: "succeeded", attempts: [] },
        compile: { status, progress: null },
      });
    expect(compileRetryable(withCompile("succeeded"))).toBe(false);
    expect(compileRetryable(withCompile("skipped"))).toBe(false);
    expect(compileRetryable(withCompile("failed"))).toBe(true);
  });

  it("does NOT claim the source is saved when the ingest failed", () => {
    // Found in a live run against real jobs, not in this suite: a lock-contention
    // failure reports `ingest: failed` with `compile: busy` and the service's own
    // message "Compile did not start". Checking the compile status alone made the UI
    // print "The source is saved. Only the compile needs a retry." directly beneath a
    // message saying the compile never started — two sentences contradicting each
    // other, and the wrong one told the user their file was safe.
    const lockFailure = job({
      ingest: {
        status: "failed",
        attempts: [],
        error: "Another mutation holds the project lock; retry.",
      },
      compile: {
        status: "busy",
        progress: null,
        message: "Compile did not start: another mutation held the project lock.",
      },
    });
    expect(compileRetryable(lockFailure)).toBe(false);
  });

  it("names which half is moving instead of reporting one status", () => {
    expect(
      describeJob(
        job({
          ingest: { status: "succeeded", attempts: [] },
          compile: { status: "running", stage: "finalize", progress: null },
        }),
      ),
    ).toBe(
      ingestText("describeCompiling")(
        ingestText("describeSourceSaved"),
        ingestText("stageFinalize"),
      ),
    );
  });
});

describe("stages", () => {
  it("renders the pipeline's own stage names", () => {
    expect(stageLabel("page_generation")).toBe(ingestText("stagePageGeneration"));
    expect(stageLabel("detect_changes")).toBe(ingestText("stageDetectChanges"));
  });

  it("shows an unknown stage as itself rather than hiding it", () => {
    expect(stageLabel("some_future_stage")).toBe("some_future_stage");
  });

  it("says 'waiting' when no stage is reported yet", () => {
    expect(stageLabel(undefined)).toBe(ingestText("stageWaiting"));
  });
});

describe("backoff", () => {
  it("doubles from 250 ms and stops at 2 s", () => {
    expect(POLL_INITIAL_MS).toBe(250);
    expect(POLL_MAX_MS).toBe(2_000);
    let delay = POLL_INITIAL_MS;
    const seen = [delay];
    for (let i = 0; i < 6; i += 1) {
      delay = nextPollDelay(delay);
      seen.push(delay);
    }
    expect(seen).toEqual([250, 500, 1_000, 2_000, 2_000, 2_000, 2_000]);
  });

  it("polls on that curve until the job settles", async () => {
    const snapshots = [
      job({ ingest: { status: "queued", attempts: [] }, compile: { status: "queued", progress: null } }),
      job({ ingest: { status: "running", stage: "committing", attempts: [] }, compile: { status: "queued", progress: null } }),
      job({ ingest: { status: "running", stage: "projecting", attempts: [] }, compile: { status: "queued", progress: null } }),
      job({ ingest: { status: "succeeded", attempts: [] }, compile: { status: "running", stage: "page_generation", progress: { completed: 1, total: 3 } } }),
      job({ ingest: { status: "succeeded", attempts: [] }, compile: { status: "succeeded", stage: "finalize", progress: { completed: 3, total: 3 } } }),
    ];
    let index = 0;
    const fetchMock = vi.fn(async () => jsonResponse(snapshots[Math.min(index++, snapshots.length - 1)]));
    const { delays, sleep } = recordingSleep();
    const updates: IngestJob[] = [];

    const outcome = await pollJob("ing_1", {
      fetchImpl: fetchMock as unknown as typeof fetch,
      headers: () => ({ "x-dev-token": "t" }),
      onUpdate: (j) => updates.push(j),
      sleep,
    });

    expect(outcome.reason).toBe("settled");
    expect(fetchMock).toHaveBeenCalledTimes(5);
    // Four waits between five reads: the last read settles, so it does not wait.
    expect(delays).toEqual([250, 500, 1_000, 2_000]);
    expect(updates).toHaveLength(5);
    // The exact progress pair survives untouched: nothing was recomputed.
    expect(updates[3]?.compile.progress).toEqual({ completed: 1, total: 3 });
  });

  it("stops on the first read when the job already settled", async () => {
    const settled = job({
      ingest: { status: "succeeded", attempts: [] },
      compile: { status: "succeeded", progress: null },
    });
    const fetchMock = vi.fn(async () => jsonResponse(settled));
    const { delays, sleep } = recordingSleep();

    const outcome = await pollJob("ing_1", {
      fetchImpl: fetchMock as unknown as typeof fetch,
      headers: () => ({}),
      onUpdate: () => {},
      sleep,
    });

    expect(outcome.reason).toBe("settled");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(delays).toEqual([]);
  });
});

describe("stop reasons that are not failures", () => {
  it("reports 503 as an unavailable host, and says so in words", async () => {
    const fetchMock = vi.fn(async () => jsonResponse({ error: { code: "jobs_unavailable" } }, 503));
    const outcome = await pollJob("ing_1", {
      fetchImpl: fetchMock as unknown as typeof fetch,
      headers: () => ({}),
      onUpdate: () => {},
      sleep: async () => {},
    });

    expect(outcome.reason).toBe("unavailable");
    expect(outcome.message).toBe(ingestText("pollUnavailable"));
  });

  it("reports 404 as an expired/unknown job, with the retention window named", async () => {
    const fetchMock = vi.fn(async () => jsonResponse({ error: { code: "job_not_found" } }, 404));
    const outcome = await pollJob("ing_1", {
      fetchImpl: fetchMock as unknown as typeof fetch,
      headers: () => ({}),
      onUpdate: () => {},
      sleep: async () => {},
    });

    expect(outcome.reason).toBe("unknown");
    expect(outcome.message).toBe(ingestText("pollUnknown"));
    // The two reasons must never be the same outcome.
    expect(outcome.reason).not.toBe("unavailable");
  });

  it("keeps the last snapshot when the job disappears", async () => {
    let call = 0;
    const running = job();
    const fetchMock = vi.fn(async () => {
      call += 1;
      return call === 1 ? jsonResponse(running) : jsonResponse({ error: { code: "job_not_found" } }, 404);
    });

    const outcome = await pollJob("ing_1", {
      fetchImpl: fetchMock as unknown as typeof fetch,
      headers: () => ({}),
      onUpdate: () => {},
      sleep: async () => {},
    });

    expect(outcome.reason).toBe("unknown");
    expect(outcome.job?.ingest.stage).toBe("fetching");
  });

  it("stops when a snapshot stops advancing, instead of polling forever", async () => {
    // The case the service's persistence makes reachable: a process killed mid-job
    // leaves its last snapshot frozen. Nothing will ever finish it, and a poller
    // without this check spins for as long as the tab stays open.
    const frozen = job({
      ingest: { status: "running", stage: "committing", attempts: [] },
      compile: { status: "queued", progress: null },
    });
    const fetchMock = vi.fn(async () => jsonResponse(frozen));
    const { delays, sleep } = recordingSleep();

    const outcome = await pollJob("ing_1", {
      fetchImpl: fetchMock as unknown as typeof fetch,
      headers: () => ({}),
      onUpdate: () => {},
      sleep,
      // A real duration, so the check is exercised rather than mocked away.
      stallAfterMs: 0,
    });

    expect(outcome.reason).toBe("stalled");
    // It DID return the last state: the UI can still show where it stopped.
    expect(outcome.job?.ingest.stage).toBe("committing");
    expect(outcome.message).toBe(ingestText("pollStalled"));
    expect(delays.length).toBeLessThan(5);
  });

  it("keeps polling while the snapshot advances", async () => {
    // The mirror of the previous test: movement must never be misread as a stall.
    let tick = 0;
    const fetchMock = vi.fn(async () => {
      tick += 1;
      const done = tick >= 5;
      return jsonResponse(
        job({
          updatedAt: `2026-01-01T00:00:0${tick}.000Z`,
          // BOTH dimensions must settle: a job whose ingest keeps "running" is
          // still work in progress, and asserting otherwise would encode the very
          // mistake this suite exists to prevent.
          ingest: done
            ? { status: "succeeded", stage: "journaling", attempts: [] }
            : { status: "running", stage: "committing", attempts: [] },
          compile: done
            ? { status: "succeeded", progress: null }
            : { status: "queued", progress: null },
        }),
      );
    });
    const outcome = await pollJob("ing_1", {
      fetchImpl: fetchMock as unknown as typeof fetch,
      headers: () => ({}),
      onUpdate: () => {},
      sleep: async () => {},
      // Zero tolerance for stalls, yet movement must still be tolerated.
      stallAfterMs: 0,
    });

    expect(outcome.reason).toBe("settled");
  });

  it("compares updatedAt, which every real transition rewrites", () => {
    const a = job({ updatedAt: "2026-01-01T00:00:01.000Z" });
    const b = job({ updatedAt: "2026-01-01T00:00:02.000Z" });
    expect(isUnchanged(undefined, a)).toBe(false);
    expect(isUnchanged(a, a)).toBe(true);
    expect(isUnchanged(a, b)).toBe(false);
    expect(STALL_AFTER_MS).toBeGreaterThan(2_000);
  });

  it("tolerates an early 404, because a foreign Stack's mirror can lag", async () => {
    // A foreign-Stack read is durable-only and the mirror write is fire-and-forget,
    // so a job started a moment ago can be missing for a tick. Reporting it as
    // expired on the first read would call a running job gone.
    let call = 0;
    const fetchMock = vi.fn(async () => {
      call += 1;
      if (call <= 2) return jsonResponse({ error: { code: "job_not_found" } }, 404);
      return jsonResponse(
        job({
          ingest: { status: "succeeded", attempts: [] },
          compile: { status: "skipped", progress: null },
        }),
      );
    });
    const { delays, sleep } = recordingSleep();

    const outcome = await pollJob("ing_1", {
      fetchImpl: fetchMock as unknown as typeof fetch,
      headers: () => ({}),
      onUpdate: () => {},
      sleep,
    });

    expect(outcome.reason).toBe("settled");
    expect(call).toBe(3);
    // It waited rather than stopping: three reads means two tolerated 404s.
    expect(delays).toEqual([250, 500]);
  });

  it("still reports expired when the 404 persists past the tolerance", async () => {
    // The bound on the tolerance: an unbounded one would make an expired job look
    // like a slow one forever.
    const fetchMock = vi.fn(async () => jsonResponse({ error: { code: "job_not_found" } }, 404));
    const outcome = await pollJob("ing_1", {
      fetchImpl: fetchMock as unknown as typeof fetch,
      headers: () => ({}),
      onUpdate: () => {},
      sleep: async () => {},
    });

    expect(outcome.reason).toBe("unknown");
    expect(outcome.message).toBe(ingestText("pollUnknown"));
    // Exactly tolerance+1 reads before giving up.
    expect((fetchMock as unknown as { mock: { calls: unknown[] } }).mock.calls.length).toBe(
      MISSING_TOLERANCE + 1,
    );
  });

  it("does not tolerate a 404 once a snapshot has arrived", async () => {
    // A job seen and then dropped is expired, not late.
    let call = 0;
    const fetchMock = vi.fn(async () => {
      call += 1;
      if (call === 1) return jsonResponse(job());
      return jsonResponse({ error: { code: "job_not_found" } }, 404);
    });

    const outcome = await pollJob("ing_1", {
      fetchImpl: fetchMock as unknown as typeof fetch,
      headers: () => ({}),
      onUpdate: () => {},
      sleep: async () => {},
    });

    expect(outcome.reason).toBe("unknown");
    expect(outcome.job?.ingest.stage).toBe("fetching");
  });

  it("stops when aborted instead of polling a cancelled view", async () => {
    const controller = new AbortController();
    const fetchMock = vi.fn(async () => {
      controller.abort();
      return jsonResponse(job());
    });
    const { delays, sleep } = recordingSleep();

    const outcome = await pollJob("ing_1", {
      fetchImpl: fetchMock as unknown as typeof fetch,
      headers: () => ({}),
      onUpdate: () => {},
      sleep,
      signal: controller.signal,
    });

    expect(outcome.reason).toBe("aborted");
    expect(delays).toEqual([]);
  });
});

describe("compileBlockedByIngestFailure", () => {
  const base = {
    id: "ing_x",
    source: "/tmp/x.md",
    createdAt: "2026-10-28T19:31:06.447Z",
    updatedAt: "2026-10-28T19:31:06.448Z",
  };

  it("is true for the exact shape the live service leaves behind", () => {
    // Copied from a real job: a source that does not exist fails the ingest and the
    // service leaves the compile at `queued` with a frozen updatedAt forever. Nothing
    // will ever start it, so an animated "Working" bar would be a lie about motion.
    const job = {
      ...base,
      ingest: {
        status: "failed" as const,
        attempts: [],
        stage: "fetching" as const,
        endedAt: "2026-10-28T19:31:06.448Z",
        error: "ENOENT: no such file or directory, open '/tmp/x.md'",
      },
      compile: { status: "queued" as const, progress: null },
    };
    expect(compileBlockedByIngestFailure(job)).toBe(true);
  });

  it("is true for the settled shape the service now reports", () => {
    // The service changed under my feet and the change is visible here: after the peer
    // fixed the frozen state upstream, a failed ingest now settles the compile as
    // `skipped` with its own message instead of leaving it `queued` forever. Both
    // shapes mean the same thing, so the guard covers both — a UI pinned to the old
    // shape would have started animating again the moment the fix landed.
    const job = {
      ...base,
      ingest: { status: "failed" as const, attempts: [] },
      compile: {
        status: "skipped" as const,
        progress: null,
        message: "Compile never started: the ingest failed, so there was nothing to compile.",
      },
    };
    expect(compileBlockedByIngestFailure(job)).toBe(true);
  });

  it("is false for a compile skipped ON REQUEST after a successful ingest", () => {
    // `skipped` alone does NOT mean blocked: the service also reports it when the
    // caller asked not to compile. The discriminator is the ingestion outcome, not
    // the compile status, and testing only `skipped` would have conflated two
    // opposite situations into one message.
    const job = {
      ...base,
      ingest: { status: "succeeded" as const, attempts: [] },
      compile: {
        status: "skipped" as const,
        progress: null,
        message: "Compile skipped on request.",
      },
    };
    expect(compileBlockedByIngestFailure(job)).toBe(false);
  });

  it("is false for a healthy queued job, which really is about to run", () => {
    const job = {
      ...base,
      ingest: { status: "running" as const, attempts: [], stage: "fetching" as const },
      compile: { status: "queued" as const, progress: null },
    };
    expect(compileBlockedByIngestFailure(job)).toBe(false);
  });
});

/**
 * The payload's `dimensions` array, and the settle rule that must NOT move onto it.
 *
 * The producer publishes per-dimension results beside the two state machines. Reading
 * them is a rendering concern; the job's lifecycle stays the `ingest`/`compile` pair
 * (S7), because nothing here observes whether a dimension can settle FIRST — and a
 * settle rule built on that guess either freezes the screen on live work or polls a
 * dead job forever.
 */
describe("dimensionRows", () => {
  /**
   * The junk carrier, and the whole point of it.
   *
   * `IngestJob.dimensions` is the typed `DimensionOutcome[]` now, so a fixture that hands the
   * reader `42`, `null`, a bare string, or an entry with a numeric `name` cannot be a whole
   * `IngestJob` any more. The tolerance rule did not move: it is pinned on this function's OWN
   * signature, which is the edge that has to survive an external payload, so the fixtures below
   * stay exactly as unusable as they were and are handed over through the loose carrier.
   */
  const withDimensions = (dimensions: unknown) => ({ dimensions });

  it("reads name, status and summary in the producer's order", () => {
    const rows = dimensionRows(
      withDimensions([
        { name: "wiki", status: "succeeded", summary: "wiki:created" },
        { name: "kg", status: "succeeded", summary: "kg:12 chunks, 3 entities" },
      ]),
    );

    expect(rows).toEqual([
      { name: "wiki", status: "succeeded", summary: "wiki:created" },
      { name: "kg", status: "succeeded", summary: "kg:12 chunks, 3 entities" },
    ]);
  });

  it("trims the fields it reads, so a padded payload is still one clean row", () => {
    // A badge whose text is " succeeded " and a row keyed on " wiki " are the same
    // fact printed confusingly; trimming is reading, not inventing.
    expect(
      dimensionRows(withDimensions([{ name: " wiki ", status: " succeeded ", summary: " x " }])),
    ).toEqual([{ name: "wiki", status: "succeeded", summary: "x" }]);
  });

  it("keeps duplicate names, because two rows really can report the same unit", () => {
    // Collapsing by name would delete a reported result. Order and repetition are the
    // payload's, and the reader is not a set.
    expect(
      dimensionRows(withDimensions([{ name: "kg", status: "failed" }, { name: "kg", status: "succeeded" }])),
    ).toEqual([
      { name: "kg", status: "failed" },
      { name: "kg", status: "succeeded" },
    ]);
  });

  it("returns no rows, rather than throwing, for every unusable shape", () => {
    for (const unusable of [
      undefined,
      null,
      7,
      "wiki",
      { name: "wiki", status: "succeeded" },
      [],
      [42, null, "wiki", true],
      [{ status: "succeeded" }],
      [{ name: 42, status: "succeeded" }],
      [{ name: "   ", status: "succeeded" }],
      [{ name: "wiki" }],
      [{ name: "wiki", status: 200 }],
      [{ name: "wiki", status: "" }],
    ]) {
      expect(dimensionRows(withDimensions(unusable))).toEqual([]);
    }
  });

  it("drops a non-string summary and keeps the row", () => {
    expect(
      dimensionRows(
        withDimensions([
          { name: "wiki", status: "succeeded", summary: 42 },
          { name: "kg", status: "succeeded", summary: "   " },
        ]),
      ),
    ).toEqual([
      { name: "wiki", status: "succeeded" },
      { name: "kg", status: "succeeded" },
    ]);
  });
});

/**
 * The wire's `dimensions` array, and the one field that identifies a dimension.
 *
 * The producer publishes one variant per outcome: a success carries a summary, a failure an
 * error, a skip a reason. The pin here is that the three are accepted as the wire declares them
 * AND that `status` is what narrows them - `name` only says which dimension a row is about, and
 * it is the same two-value type on every variant, so nothing may branch on it to learn an
 * outcome.
 */
describe("dimension outcomes on the wire", () => {
  const OUTCOMES: readonly DimensionOutcome[] = [
    { name: "wiki", status: "succeeded", summary: "wiki:created" },
    { name: "kg", status: "failed", error: "kg: provider refused the batch" },
    { name: "wiki", status: "skipped", reason: "not-in-route" },
  ];

  it("accepts all three variants on a job's dimensions", () => {
    const carrying = job({ dimensions: OUTCOMES });
    expect(carrying.dimensions).toHaveLength(3);

    // And they still reach the panel through the tolerant reader: a failure has no summary,
    // a skip has no summary either, and neither loses its row for it.
    expect(dimensionRows(carrying)).toEqual([
      { name: "wiki", status: "succeeded", summary: "wiki:created" },
      { name: "kg", status: "failed" },
      { name: "wiki", status: "skipped" },
    ]);
  });

  it("narrows each variant by status, while name only says which dimension", () => {
    const describeOutcome = (outcome: DimensionOutcome): string => {
      switch (outcome.status) {
        case "succeeded":
          return `${outcome.name}: ${outcome.summary}`;
        case "failed":
          return `${outcome.name} failed: ${outcome.error}`;
        case "skipped":
          return `${outcome.name} skipped: ${outcome.reason}`;
      }
    };
    expect(OUTCOMES.map(describeOutcome)).toEqual([
      "wiki: wiki:created",
      "kg failed: kg: provider refused the batch",
      "wiki skipped: not-in-route",
    ]);

    // `name` is shared by all three variants and has the same type on every one of them, so
    // it cannot be a discriminant: the only thing it answers is WHICH dimension.
    const names: ReadonlyArray<DimensionOutcome["name"]> = OUTCOMES.map((outcome) => outcome.name);
    expect(names).toEqual(["wiki", "kg", "wiki"]);

    const failed: DimensionOutcome = { name: "kg", status: "failed", error: "refused" };
    // @ts-expect-error a `failed` outcome has no `summary`: the payload is per-variant, and
    // `tsc --noEmit` is what holds this line to it.
    expect(failed.summary).toBeUndefined();
  });
});

/**
 * The lint half of the snapshot, and the two traps in reading it.
 *
 * A zero count is indistinguishable from an observed nothing, so the only discriminant is the
 * PRESENCE of the key. `blocked` answers a different question - whether the lint stopped the
 * run - and using it as a proxy for "it ran" is the mistake one of these cases pins. The other
 * trap is the absent key: lint is POST-HOC, so the same absence means "still coming" while the
 * ingest is moving and "never ran" once it has settled. Both are derived from the two fields the
 * wire already carries, and neither is a guess.
 *
 * The `jobLintPresence({})` case this suite used to carry is GONE ON PURPOSE: without the ingest
 * status, "did lint run" is unanswerable, and the type now refuses to let anyone ask it that
 * way instead of quietly answering with one of the two meanings.
 */
describe("jobLintPresence: presence and the ingest status, never a count and never `blocked`", () => {
  it("reads an absent lint on a settled, succeeded ingest as NOT RUN", () => {
    expect(jobLintPresence(job({ ingest: { status: "succeeded", attempts: [] } }))).toBe("not-run");
  });

  it("reads an absent lint on `unchanged` as NOT RUN", () => {
    // Nothing was written and nothing was journalled, but the ingest still HAS an answer: the
    // lint that answer never arrived is a fact about this run.
    expect(jobLintPresence(job({ ingest: { status: "unchanged", attempts: [] } }))).toBe("not-run");
  });

  it("reads an absent lint on a FAILED ingest as NOT RUN", () => {
    // A failed ingest is still a settled one, so it still gets an answer about lint rather than
    // the "still coming" benefit of the doubt.
    expect(
      jobLintPresence(job({ ingest: { status: "failed", attempts: [], error: "boom" } })),
    ).toBe("not-run");
  });

  it("reads an absent lint on a QUEUED ingest as PENDING, not as did-not-run", () => {
    expect(jobLintPresence(job({ ingest: { status: "queued", attempts: [] } }))).toBe("pending");
  });

  it("reads an absent lint on a RUNNING ingest as PENDING, not as did-not-run", () => {
    // The fixture the rest of this suite builds: ingest running, no lint. Lint is post-hoc, so
    // there is nothing to report yet - and reporting "did not run" would answer a question whose
    // answer has not been written.
    expect(jobLintPresence(job())).toBe("pending");
  });

  it("keeps a blocked lint with no findings clean, because `blocked` is not `it ran`", () => {
    // The trap: `blocked: true` reads like the loudest possible evidence that lint ran, and a
    // reader that leans on it here would report findings this job does not have. The ingest is
    // still running, so only the PRESENT key can save this from reading as pending.
    expect(
      jobLintPresence({
        ingest: { status: "running", attempts: [] },
        lint: { verdict: "dismiss", findingsByThreat: {}, findingCount: 0, blocked: true },
      }),
    ).toBe("clean");
  });

  it("reads a present lint with findings as reported, whatever the buckets say", () => {
    expect(
      jobLintPresence({
        ingest: { status: "succeeded", attempts: [] },
        lint: { verdict: "review", findingsByThreat: { HIGH: 2, LOW: 1 }, findingCount: 3, blocked: false },
      }),
    ).toBe("reported");
  });

  it("reads a garbage lint as UNREADABLE on a RUNNING ingest, never as pending", () => {
    // The trap: this function used to trust its parameter's type, so a cast `{verdict: "nope"}`
    // fell through the count test and answered "clean". Garbage must not borrow the "not yet"
    // of a running ingest either - that is a different fact from a payload that cannot be read.
    expect(
      jobLintPresence({
        ingest: { status: "running", attempts: [] },
        lint: castLint({ verdict: "nope" }),
      }),
    ).toBe("unreadable");
  });

  it("reads a garbage lint as UNREADABLE on a SETTLED ingest, never as not-run", () => {
    expect(
      jobLintPresence({
        ingest: { status: "succeeded", attempts: [] },
        lint: castLint({ verdict: "nope" }),
      }),
    ).toBe("unreadable");
  });
});

/**
 * The guard, exercised on the values it exists for.
 *
 * Every entry below is something the wire could plausibly carry and this build cannot read, and
 * the answer for all of them is the same: `unreadable`, with the raw value attached. The defect
 * being pinned is the one a cast makes reachable - a decoder that trusts the type renders
 * `{verdict: "nope"}` as a lint that ran, found nothing and cleared the job.
 */
describe("readJobLint: garbage is unreadable, never clean", () => {
  const GARBAGE: Array<[string, unknown]> = [
    ["an unknown verdict", { verdict: "nope" }],
    ["a count that is a string", { findingCount: "3" }],
    ["a bare string", "yes"],
    ["an array", []],
    ["null", null],
    ["an empty object", {}],
    [
      "a blocked that is not a boolean",
      { verdict: "proceed", findingCount: 0, blocked: "yes", findingsByThreat: {} },
    ],
    [
      "a negative count",
      { verdict: "proceed", findingCount: -1, blocked: false, findingsByThreat: {} },
    ],
    [
      "a NaN count",
      { verdict: "proceed", findingCount: Number.NaN, blocked: false, findingsByThreat: {} },
    ],
    [
      "a threat bucket that is not a number",
      { verdict: "proceed", findingCount: 1, blocked: false, findingsByThreat: { HIGH: "2" } },
    ],
    [
      "an `untieredCount` that is a string",
      { verdict: "proceed", findingCount: 1, blocked: false, untieredCount: "2" },
    ],
    [
      "a negative `untieredCount`",
      { verdict: "proceed", findingCount: 0, blocked: false, untieredCount: -1 },
    ],
    [
      "an `untieredCount` that is null",
      { verdict: "proceed", findingCount: 0, blocked: false, untieredCount: null },
    ],
  ];

  for (const [label, raw] of GARBAGE) {
    it(`reads ${label} as unreadable, with the raw value attached`, () => {
      expect(readJobLint(raw)).toEqual({ kind: "unreadable", raw });
    });
  }

  it("reads undefined as absent, because absence is not garbage", () => {
    // The producer saying nothing is the case `jobLintPresence` reasons about; a payload this
    // build cannot read is a broken contract. Collapsing them would report breakage as a
    // measured absence.
    expect(readJobLint(undefined)).toEqual({ kind: "absent" });
  });

  it("reads a valid object as reported, echoing the same state", () => {
    const readable = {
      verdict: "review",
      findingsByThreat: { HIGH: 2, LOW: 1 },
      findingCount: 3,
      blocked: false,
    };
    expect(readJobLint(readable)).toEqual({ kind: "reported", state: readable });
  });

  it("keeps the job's `untieredCount` when it is published, and writes none when it is absent", () => {
    // `0` is a measurement of "none untiered", so the field survives with its zero.
    expect(
      readJobLint({ verdict: "proceed", findingCount: 2, blocked: false, untieredCount: 0 }),
    ).toStrictEqual({
      kind: "reported",
      state: {
        verdict: "proceed",
        findingsByThreat: {},
        findingCount: 2,
        blocked: false,
        untieredCount: 0,
      },
    });

    // Absent is UNKNOWN, never a zero: the key is not written at all.
    const absent = readJobLint({ verdict: "proceed", findingCount: 2, blocked: false });
    const state = absent.kind === "reported" ? absent.state : undefined;
    expect(state !== undefined && "untieredCount" in state).toBe(false);
  });
});

describe("the settle rule stays on ingest/compile (S7)", () => {
  const settledPair = {
    ingest: { status: "succeeded" as const, attempts: [] },
    compile: { status: "succeeded" as const, progress: null },
  };

  it("settles a job that carries no dimensions at all", () => {
    expect(isJobSettled(job(settledPair))).toBe(true);
  });

  it("does NOT settle on dimensions alone when the compile is still running", async () => {
    // The pin on the decision: every dimension already reads terminal, and the compile
    // has not finished. Stopping the poll here would freeze the screen on work that is
    // still happening — and the ordering that would justify it is unverified.
    const running = job({
      ...settledPair,
      compile: { status: "running", stage: "page_generation", progress: null },
      dimensions: [
        { name: "wiki", status: "succeeded", summary: "wiki:created" },
        { name: "kg", status: "succeeded", summary: "kg:12 chunks, 3 entities" },
      ],
    });
    const done = job({ ...settledPair, dimensions: running.dimensions ?? [] });

    expect(isJobSettled(running)).toBe(false);

    const snapshots = [running, done];
    let index = 0;
    const fetchMock = vi.fn(async () => jsonResponse(snapshots[Math.min(index++, 1)]));
    const { delays, sleep } = recordingSleep();

    const outcome = await pollJob("ing_1", {
      fetchImpl: fetchMock as unknown as typeof fetch,
      headers: () => ({}),
      onUpdate: () => {},
      sleep,
    });

    // Two reads and one wait: the finished dimensions did not end the poll, the
    // terminal compile did.
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(delays).toEqual([250]);
    expect(outcome.reason).toBe("settled");
  });

  it("settles a settled pair that ALSO carries dimensions", async () => {
    const settled = job({
      ...settledPair,
      dimensions: [{ name: "wiki", status: "succeeded", summary: "wiki:created" }],
    });
    const fetchMock = vi.fn(async () => jsonResponse(settled));
    const { delays, sleep } = recordingSleep();

    const outcome = await pollJob("ing_1", {
      fetchImpl: fetchMock as unknown as typeof fetch,
      headers: () => ({}),
      onUpdate: () => {},
      sleep,
    });

    expect(outcome.reason).toBe("settled");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(delays).toEqual([]);
    // And the array survives the read untouched, for the panel to render.
    expect(outcome.job?.dimensions).toEqual([
      { name: "wiki", status: "succeeded", summary: "wiki:created" },
    ]);
  });
});

// ---------------------------------------------------------------------------
// The per-dimension half of the lint, and the arithmetic the client enforces
// ---------------------------------------------------------------------------

/**
 * WHAT THESE ASSERTIONS ARE FOR
 *
 * `lint.byDimension` is the producer's report of what each output CONTRIBUTED to the job's lint.
 * Two rules here cannot be left to a renderer:
 *
 *   1. reading it, where absent (`undefined`, this build does not carry the field), empty (`{}`,
 *      nothing was measured) and unreadable (garbage) are three different facts and none of them
 *      may be drawn as another;
 *   2. the invariant a client that trusts the producer would skip: the per-dimension counts plus
 *      the findings nobody attributed have to ADD UP to the job total, and every threat bucket
 *      has to close too. A panel that draws boxes over a payload that does not add up is
 *      repeating a contradiction as if it were data.
 */
describe("readDimensionLint: absent, empty, measured and unreadable are four facts", () => {
  const withDimension = (byDimension: unknown, unstampedCount?: unknown) => ({
    verdict: "proceed",
    findingsByThreat: {},
    findingCount: 0,
    blocked: false,
    ...(byDimension === undefined ? {} : { byDimension }),
    ...(unstampedCount === undefined ? {} : { unstampedCount }),
  });

  it("reads a payload with no `byDimension` key as ABSENT", () => {
    // Not empty and not an error: the build simply does not carry the field, so there is nothing
    // to draw and nothing to say.
    expect(readDimensionLint(withDimension(undefined))).toEqual({ kind: "absent" });
  });

  it("reads `byDimension: {}` as NOTHING MEASURED, which is not the same as absent", () => {
    expect(readDimensionLint(withDimension({}))).toEqual({
      kind: "nothing-measured",
      unstampedCount: undefined,
    });
  });

  it("reads a missing lint as absent, because absence is not garbage", () => {
    // A job with no `lint` key at all has no per-dimension half either, and that is the producer
    // saying nothing - not a payload this build failed to read.
    expect(readDimensionLint(undefined)).toEqual({ kind: "absent" });
    expect(readDimensionLint(null)).toEqual({ kind: "unreadable", raw: null });
  });

  it("reads a measured entry with the box state the renderer must paint", () => {
    expect(
      readDimensionLint(
        withDimension({
          wiki: { findingCount: 3, findingsByThreat: { HIGH: 2, LOW: 1 }, blocked: false },
          kg: { findingCount: 0, findingsByThreat: {}, blocked: false },
        }),
      ),
    ).toEqual({
      kind: "measured",
      unstampedCount: undefined,
      dimensions: [
        {
          name: "wiki",
          blocked: false,
          box: { kind: "found-findings", findingCount: 3, findingsByThreat: { HIGH: 2, LOW: 1 } },
        },
        { name: "kg", blocked: false, box: { kind: "found-nothing" } },
      ],
    });
  });

  it("lets `skippedReason` win over the counts, because a skipped dimension measured nothing", () => {
    // A not-run entry that also carried counts is a contradiction, and the reason is the part
    // that explains it: the box says DID NOT RUN, whatever the numbers say.
    expect(
      readDimensionLint(
        withDimension({
          wiki: { findingCount: 4, findingsByThreat: { HIGH: 4 }, blocked: false, skippedReason: "declined" },
        }),
      ),
    ).toEqual({
      kind: "measured",
      unstampedCount: undefined,
      dimensions: [
        { name: "wiki", blocked: false, box: { kind: "not-run", reason: "declined" } },
        { name: "kg", blocked: undefined, box: { kind: "no-entry" } },
      ],
    });
  });

  it("keeps `unstampedCount: 0` distinct from an absent field", () => {
    // Zero is a measurement ("there are none"); absent is "this build does not report it".
    const measured = readDimensionLint(
      withDimension({ wiki: { findingCount: 0, findingsByThreat: {}, blocked: false } }, 0),
    );
    expect(measured.kind).toBe("measured");
    expect(measured.kind === "measured" ? measured.unstampedCount : "wrong").toBe(0);
  });

  it("carries a dimension's `untieredCount` when it is published, and invents none when it is absent", () => {
    const measured = readDimensionLint(
      withDimension({
        wiki: { findingCount: 3, findingsByThreat: { HIGH: 1 }, blocked: false, untieredCount: 0 },
        kg: { findingCount: 2, findingsByThreat: { HIGH: 2 }, blocked: false },
      }),
    );
    const boxes = measured.kind === "measured" ? measured.dimensions.map((entry) => entry.box) : [];

    // `0` present is a measurement, so the box carries the zero.
    expect(boxes[0]).toStrictEqual({
      kind: "found-findings",
      findingCount: 3,
      findingsByThreat: { HIGH: 1 },
      untieredCount: 0,
    });

    // Absent is UNKNOWN: the key is not written, so nothing downstream can read a measured zero.
    expect(boxes[1]).toStrictEqual({
      kind: "found-findings",
      findingCount: 2,
      findingsByThreat: { HIGH: 2 },
    });
    const kgBox = boxes[1];
    expect(kgBox !== undefined && "untieredCount" in kgBox).toBe(false);
  });

  const GARBAGE: Array<[string, unknown]> = [
    ["a `byDimension` that is a string", withDimension("yes")],
    ["a `byDimension` that is an array", withDimension([])],
    ["an entry that is not an object", withDimension({ wiki: 42 })],
    ["an entry with a string count", withDimension({ wiki: { findingCount: "0" } })],
    ["an entry with no `blocked`", withDimension({ wiki: { findingCount: 0 } })],
    [
      "an entry whose bucket is a string",
      withDimension({ wiki: { findingCount: 1, blocked: false, findingsByThreat: { HIGH: "1" } } }),
    ],
    ["a dimension this build cannot name", withDimension({ pdf: { findingCount: 1, blocked: false } })],
    ["a negative `unstampedCount`", withDimension({}, -1)],
    ["a `unstampedCount` that is a string", withDimension({}, "3")],
    [
      "an entry whose `untieredCount` is a string",
      withDimension({ wiki: { findingCount: 1, blocked: false, untieredCount: "2" } }),
    ],
    [
      "an entry with a NEGATIVE `untieredCount`",
      withDimension({ wiki: { findingCount: 1, blocked: false, untieredCount: -1 } }),
    ],
    [
      "an entry with no findings that still reports untiered ones",
      withDimension({
        wiki: { findingCount: 0, findingsByThreat: {}, blocked: false, untieredCount: 2 },
      }),
    ],
  ];

  for (const [label, raw] of GARBAGE) {
    it(`reads ${label} as unreadable, with the raw value attached`, () => {
      // Garbage is never "nothing measured" and never "did not run": it is this build failing
      // to hear what the payload said.
      expect(readDimensionLint(raw)).toEqual({ kind: "unreadable", raw });
    });
  }
});

describe("a count is an INTEGER: a fraction is unreadable, never truncated", () => {
  /*
    A COUNT is something a counter produced, so a fraction is not a measurement this build failed
    to round - it is a payload this build cannot read. Truncating `1.5` to `1` would invent a
    number nobody counted, and drawing it would put "1.5 findings" on screen.
  */
  it("reads the JOB's fractional `findingCount` as unreadable", () => {
    const raw = { verdict: "proceed", findingCount: 1.5, blocked: false };
    expect(readJobLint(raw)).toEqual({ kind: "unreadable", raw });
  });

  it("reads the JOB's fractional `untieredCount` as unreadable", () => {
    const raw = { verdict: "proceed", findingCount: 2, blocked: false, untieredCount: 1.5 };
    expect(readJobLint(raw)).toEqual({ kind: "unreadable", raw });
  });

  it("reads a fractional JOB bucket as unreadable", () => {
    const raw = { verdict: "proceed", findingCount: 1, blocked: false, findingsByThreat: { HIGH: 0.5 } };
    expect(readJobLint(raw)).toEqual({ kind: "unreadable", raw });
  });

  it("reads a DIMENSION's fractional `findingCount` as unreadable", () => {
    const raw = {
      verdict: "proceed",
      findingsByThreat: {},
      findingCount: 1,
      blocked: false,
      byDimension: { wiki: { findingCount: 1.5, blocked: false } },
    };
    expect(readDimensionLint(raw)).toEqual({ kind: "unreadable", raw });
  });

  it("reads a DIMENSION's fractional `untieredCount` as unreadable", () => {
    const raw = {
      verdict: "proceed",
      findingsByThreat: {},
      findingCount: 2,
      blocked: false,
      byDimension: { wiki: { findingCount: 2, blocked: false, untieredCount: 1.5 } },
    };
    expect(readDimensionLint(raw)).toEqual({ kind: "unreadable", raw });
  });

  it("reads a fractional DIMENSION bucket as unreadable", () => {
    const raw = {
      verdict: "proceed",
      findingsByThreat: {},
      findingCount: 1,
      blocked: false,
      byDimension: { wiki: { findingCount: 1, blocked: false, findingsByThreat: { HIGH: 0.5 } } },
    };
    expect(readDimensionLint(raw)).toEqual({ kind: "unreadable", raw });
  });

  it("reads a fractional `unstampedCount` as unreadable", () => {
    const raw = {
      verdict: "proceed",
      findingsByThreat: {},
      findingCount: 0,
      blocked: false,
      byDimension: {},
      unstampedCount: 0.5,
    };
    expect(readDimensionLint(raw)).toEqual({ kind: "unreadable", raw });
  });

  it("still reads INTEGER counts as the measurements they are", () => {
    // The boundary the rule keeps: zero and a plain integer are counts, and they survive.
    const job = { verdict: "proceed", findingCount: 2, blocked: false, untieredCount: 0 };
    expect(readJobLint(job).kind).toBe("reported");
    expect(
      readDimensionLint({
        verdict: "proceed",
        findingsByThreat: {},
        findingCount: 2,
        blocked: false,
        byDimension: { wiki: { findingCount: 2, blocked: false, findingsByThreat: { HIGH: 2 } } },
        unstampedCount: 0,
      }).kind,
    ).toBe("measured");
  });
});

describe("readDimensionLint: a dimension's MEASUREMENT is complete, a floor, or unknown", () => {
  /**
   * `unknown` IS THE ABSENT FIELD, and it is the state an old job arrives in. Nothing here may
   * upgrade it: a default of `complete` would turn "nobody told me how this was measured" into
   * "it measured everything", and `not-measured` is the opposite fact - the run was CUT.
   *
   * THE WIRE SHAPE IS AN OBJECT, and that is the lesson of this block: `measurement` is `{status}`
   * plus, for the cut state, a `reason` and an optional `detail`. It is NOT the string this reader
   * used to expect, and it never was - the string encoding was OURS, and every test below that
   * pinned it was pinning an invention. So these fixtures use the producer's published shape, and a
   * bare string is one of the CONTRADICTIONS.
   */
  const withMeasurement = (entry: Record<string, unknown>) => ({
    verdict: "proceed",
    findingsByThreat: { HIGH: 2 },
    findingCount: 2,
    blocked: false,
    byDimension: { wiki: { findingCount: 2, findingsByThreat: { HIGH: 2 }, blocked: false }, ...entry },
  });

  it("adds NO `measurement` key at all when the payload does not carry one", () => {
    // Not `measurement: undefined`: the key is absent, so the renderer's unknown branch is reached
    // by the payload's own silence and by nothing else.
    const reading = readDimensionLint(withMeasurement({}));
    expect(reading.kind).toBe("measured");
    const wiki = reading.kind === "measured" ? reading.dimensions[0] : undefined;
    expect(wiki).toEqual({
      name: "wiki",
      blocked: false,
      box: { kind: "found-findings", findingCount: 2, findingsByThreat: { HIGH: 2 } },
    });
    // `toEqual` above already proves the shape; this states the thing it is proving.
    expect(wiki !== undefined && "measurement" in wiki).toBe(false);
  });

  it("reads the payload the producer actually sends: wiki cut with 889, kg complete with 200", () => {
    /*
      THE REGRESSION THAT WOULD HAVE CAUGHT THE P0. These are the wire's real values - the wiki lint
      cut by timeout, 889 findings and a free-text detail; the kg lint complete, 200 findings - and
      the reader used to answer `unreadable` for exactly this payload, because it looked for a
      string where the producer sends a record. A shape rejection is not an integrity finding: the
      entry was dropped, the breakdown was declared unreadable, and the counts never reached a box.
    */
    const reading = readDimensionLint({
      verdict: "proceed",
      findingCount: 1089,
      findingsByThreat: { HIGH: 1089 },
      blocked: false,
      byDimension: {
        wiki: {
          findingCount: 889,
          findingsByThreat: { HIGH: 889 },
          blocked: false,
          measurement: {
            status: "not-measured",
            reason: "lint-timeout",
            detail: "corpus sweep stopped after 60000 ms",
          },
        },
        kg: {
          findingCount: 200,
          findingsByThreat: { HIGH: 200 },
          blocked: false,
          measurement: { status: "complete" },
        },
      },
    });

    expect(reading.kind).toBe("measured");
    const dimensions = reading.kind === "measured" ? reading.dimensions : [];
    expect(dimensions.map((entry) => [entry.name, entry.measurement])).toEqual([
      [
        "wiki",
        {
          kind: "not-measured",
          reason: "lint-timeout",
          detail: "corpus sweep stopped after 60000 ms",
        },
      ],
      ["kg", { kind: "complete" }],
    ]);
    // The counts themselves are untouched: the measurement qualifies them, it never re-counts.
    expect(dimensions.map((entry) => entry.box)).toEqual([
      { kind: "found-findings", findingCount: 889, findingsByThreat: { HIGH: 889 } },
      { kind: "found-findings", findingCount: 200, findingsByThreat: { HIGH: 200 } },
    ]);
  });

  it("reads `complete` as a measurement of values", () => {
    const reading = readDimensionLint(
      withMeasurement({ wiki: { findingCount: 2, blocked: false, measurement: { status: "complete" } } }),
    );
    const wiki = reading.kind === "measured" ? reading.dimensions[0] : undefined;
    expect(wiki?.measurement).toEqual({ kind: "complete" });
  });

  it("reads `not-run` as its OWN state, neither a floor nor a value", () => {
    const reading = readDimensionLint(
      withMeasurement({ wiki: { findingCount: 2, blocked: false, measurement: { status: "not-run" } } }),
    );
    const wiki = reading.kind === "measured" ? reading.dimensions[0] : undefined;
    expect(wiki?.measurement).toEqual({ kind: "not-run" });
  });

  it("reads `not-measured` with its reason as a FLOOR, reason and all", () => {
    for (const reason of ["lint-failed", "lint-timeout"] as const) {
      const reading = readDimensionLint(
        withMeasurement({
          wiki: { findingCount: 2, blocked: false, measurement: { status: "not-measured", reason } },
        }),
      );
      const wiki = reading.kind === "measured" ? reading.dimensions[0] : undefined;
      expect(wiki?.measurement).toEqual({ kind: "not-measured", reason });
    }
  });

  it("carries the optional `detail` verbatim, because it is a wire value nobody here draws", () => {
    /*
      CARRIED, NOT DRAWN. `detail` is free text the producer attached to its reason, so it travels
      with the reading and is never rendered as its own token: a free-text wire value has no reviewed
      wording, and printing it would put unreviewed prose in the panel. This is the CARRIED half, so
      an edit that trims or drops it fails here.
    */
    const reading = readDimensionLint(
      withMeasurement({
        wiki: {
          findingCount: 2,
          blocked: false,
          measurement: {
            status: "not-measured",
            reason: "lint-timeout",
            detail: "timed out after 60s, 3 rules left",
          },
        },
      }),
    );
    const wiki = reading.kind === "measured" ? reading.dimensions[0] : undefined;
    expect(wiki?.measurement).toEqual({
      kind: "not-measured",
      reason: "lint-timeout",
      detail: "timed out after 60s, 3 rules left",
    });
  });

  it("keeps a floor whose reason this build does not know, instead of deleting the reason", () => {
    const reading = readDimensionLint(
      withMeasurement({
        wiki: { findingCount: 2, blocked: false, measurement: { status: "not-measured", reason: "lint-cancelled" } },
      }),
    );
    const wiki = reading.kind === "measured" ? reading.dimensions[0] : undefined;
    expect(wiki?.measurement).toEqual({ kind: "not-measured", reason: "lint-cancelled" });
  });

  it("keeps a floor that states no reason as a floor, never as unknown", () => {
    const reading = readDimensionLint(
      withMeasurement({ wiki: { findingCount: 2, blocked: false, measurement: { status: "not-measured" } } }),
    );
    const wiki = reading.kind === "measured" ? reading.dimensions[0] : undefined;
    expect(wiki?.measurement).toEqual({ kind: "not-measured", reason: undefined });
  });

  it("carries the measurement on a NOT-RUN entry too, because both paths must state it", () => {
    const reading = readDimensionLint(
      withMeasurement({
        wiki: {
          findingCount: 0,
          blocked: false,
          skippedReason: "declined",
          measurement: { status: "not-measured", reason: "lint-failed" },
        },
      }),
    );
    const wiki = reading.kind === "measured" ? reading.dimensions[0] : undefined;
    expect(wiki?.box).toEqual({ kind: "not-run", reason: "declined" });
    expect(wiki?.measurement).toEqual({ kind: "not-measured", reason: "lint-failed" });
  });

  const CONTRADICTIONS: Array<[string, Record<string, unknown>]> = [
    // The encoding this build invented, and deleted: one field, one owner, no second accepted arm.
    ["the retired STRING encoding", { measurement: "complete" }],
    ["a `status` this build does not know", { measurement: { status: "partial" } }],
    ["`complete` beside a reason for being cut", { measurement: { status: "complete", reason: "lint-timeout" } }],
    ["`not-run` beside a reason for being cut", { measurement: { status: "not-run", reason: "lint-failed" } }],
    ["a measurement with no `status`", { measurement: { reason: "lint-failed" } }],
    ["a measurement that is an array", { measurement: [] }],
    ["a blank reason", { measurement: { status: "not-measured", reason: "  " } }],
    ["a non-string reason", { measurement: { status: "not-measured", reason: 7 } }],
    ["a non-string detail", { measurement: { status: "not-measured", reason: "lint-failed", detail: 7 } }],
  ];

  for (const [label, entry] of CONTRADICTIONS) {
    it(`reads ${label} as unreadable instead of choosing a reading`, () => {
      const raw = withMeasurement({ wiki: { findingCount: 2, blocked: false, ...entry } });
      expect(readDimensionLint(raw)).toEqual({ kind: "unreadable", raw });
    });
  }
});

describe("readLintRuns: 0 to 3 invocations of ONE lint, and each reports what it ran", () => {
  /** One run exactly as the producer publishes it. */
  const run = (overrides: Record<string, unknown> = {}) => ({
    dimension: "kg",
    scope: "page-local",
    rulesRun: 7,
    startedAt: "2026-01-01T00:00:01.000Z",
    endedAt: "2026-01-01T00:00:02.500Z",
    durationMs: 1500,
    findings: 2,
    outcome: "completed",
    ...overrides,
  });

  const withRuns = (lintRuns: unknown) => ({
    verdict: "proceed",
    findingsByThreat: {},
    findingCount: 0,
    blocked: false,
    ...(lintRuns === undefined ? {} : { lintRuns }),
  });

  it("is ABSENT when the payload has no lint, or a lint with no run records", () => {
    // A job whose lint never ran has nothing to say here, and saying "zero runs" would be a claim.
    expect(readLintRuns(undefined)).toEqual({ kind: "absent" });
    expect(readLintRuns(withRuns(undefined))).toEqual({ kind: "absent" });
  });

  it("reads an empty list as zero runs, which draws nothing and claims nothing", () => {
    expect(readLintRuns(withRuns([]))).toEqual({ kind: "runs", runs: [] });
  });

  it("reads a record verbatim: dimension, scope, rules, times, findings and outcome", () => {
    expect(readLintRuns(withRuns([run()]))).toEqual({ kind: "runs", runs: [run()] });
  });

  it("keeps an end stamp and a duration when published, and invents neither when absent", () => {
    // A FAILED run may never have closed its window: requiring an end would turn a visible failure
    // into an unreadable record, and the reason is the point of the record.
    const failed = run({ outcome: "failed", reason: "provider refused the batch", endedAt: undefined, durationMs: undefined });
    const reading = readLintRuns(withRuns([failed]));
    expect(reading.kind).toBe("runs");
    const first = reading.kind === "runs" ? reading.runs[0] : undefined;
    expect(first).toEqual({
      dimension: "kg",
      scope: "page-local",
      outcome: "failed",
      rulesRun: 7,
      startedAt: "2026-01-01T00:00:01.000Z",
      findings: 2,
      reason: "provider refused the batch",
    });
    expect(first !== undefined && "endedAt" in first).toBe(false);
    expect(first !== undefined && "durationMs" in first).toBe(false);
  });

  it("keeps a scope and an outcome this build cannot translate, instead of dropping the run", () => {
    // The vocabulary rule: an unknown token is rendered AS ITSELF. Deleting the record would erase
    // an invocation that really happened, and no other line on this surface would report it.
    const reading = readLintRuns(
      withRuns([run({ scope: "stack-wide", outcome: "aborted" })]),
    );
    const first = reading.kind === "runs" ? reading.runs[0] : undefined;
    expect(first?.scope).toBe("stack-wide");
    expect(first?.outcome).toBe("aborted");
  });

  it("carries NO verdict and NO blocking flag, whatever the payload says", () => {
    // A run reports what ran; the JOB decides what it means. A payload that smuggles a verdict into
    // a run cannot make this build publish a second opinion.
    const reading = readLintRuns(
      withRuns([run({ verdict: "dismiss", blocked: true })]),
    );
    const first = reading.kind === "runs" ? reading.runs[0] : undefined;
    expect(first).toBeDefined();
    expect(first !== undefined && "verdict" in first).toBe(false);
    expect(first !== undefined && "blocked" in first).toBe(false);
  });

  const GARBAGE: Array<[string, unknown]> = [
    ["a `lintRuns` that is not an array", withRuns({ one: run() })],
    ["a run that is not an object", withRuns([42])],
    ["a run with a blank dimension", withRuns([run({ dimension: "  " })])],
    ["a run with no scope", withRuns([run({ scope: undefined })])],
    ["a run with no outcome", withRuns([run({ outcome: undefined })])],
    ["a run whose `rulesRun` is a string", withRuns([run({ rulesRun: "7" })])],
    ["a run with a negative `findings`", withRuns([run({ findings: -1 })])],
    ["a run with an infinite `durationMs`", withRuns([run({ durationMs: Number.POSITIVE_INFINITY })])],
    ["a run with a blank start", withRuns([run({ startedAt: "" })])],
    ["a run with a non-string end", withRuns([run({ endedAt: 12 })])],
    ["a run with a blank reason", withRuns([run({ outcome: "failed", reason: " " })])],
    ["one good run and one broken one", withRuns([run(), run({ rulesRun: null })])],
  ];

  for (const [label, raw] of GARBAGE) {
    it(`reads ${label} as an unreadable LIST, never as fewer runs`, () => {
      // One broken entry spoils the list: the rest would be a subset presented as the payload's.
      expect(readLintRuns(raw)).toEqual({ kind: "unreadable", raw });
    });
  }
});

describe("lintReconciliation: the client enforces the arithmetic instead of trusting it", () => {
  const jobLint = (overrides: Partial<JobLintState> = {}) =>
    job({
      lint: {
        verdict: "proceed",
        findingsByThreat: {},
        findingCount: 0,
        blocked: false,
        ...overrides,
      },
    });

  const dimension = (
    findingCount: number,
    findingsByThreat: Record<string, number> = {},
    untieredCount?: number,
  ) => ({
    findingCount,
    findingsByThreat,
    blocked: false,
    ...(untieredCount === undefined ? {} : { untieredCount }),
  });

  it("reports ok when the build carries no per-dimension lint to check", () => {
    expect(lintReconciliation(jobLint({ findingCount: 4, findingsByThreat: { HIGH: 4 } }))).toEqual({
      kind: "ok",
    });
  });

  it("reports ok when the dimensions add up to the job total", () => {
    // `unstampedCount: 0` is DECLARED, and it is TRUE of this fixture rather than chosen to pass:
    // the wiki's 3 is the whole job total and the KG contributes 0, so every finding is attributed
    // to a dimension and there is nothing unattributed for the producer to count. The subject is the
    // CLOSURE of the total leg, and a closing sum with an ABSENT addend is its own `incomplete` (the
    // case below pins that), because the identity is what this leg TESTS instead of a premise.
    expect(
      lintReconciliation(
        jobLint({
          findingCount: 3,
          findingsByThreat: { HIGH: 2, LOW: 1 },
          untieredCount: 0,
          unstampedCount: 0,
          byDimension: {
            wiki: dimension(3, { HIGH: 2, LOW: 1 }, 0),
            kg: dimension(0),
          },
        }),
      ),
    ).toEqual({ kind: "ok" });
  });

  it("reports the two numbers when the total does not close", () => {
    // `unstampedCount: 0` is DECLARED, and it is what makes this sum computable at all: an absent
    // one is its own `incomplete` (see the pair below), because five unattributed findings would
    // explain the gap this case is about. The subject here is the total leg, not the absence.
    expect(
      lintReconciliation(
        jobLint({
          findingCount: 8,
          findingsByThreat: { HIGH: 8 },
          unstampedCount: 0,
          byDimension: { wiki: dimension(3, { HIGH: 3 }), kg: dimension(0) },
        }),
      ),
    ).toEqual({ kind: "mismatch", component: "findings", computed: 3, reported: 8 });
  });

  it("counts the unstamped findings in the total leg, and still requires it to close", () => {
    // 2 attributed + 3 unattributed = 5, which is what the job reports: the total leg stays `=`.
    expect(
      lintReconciliation(
        jobLint({
          findingCount: 5,
          findingsByThreat: { HIGH: 5 },
          unstampedCount: 3,
          byDimension: { wiki: dimension(2, { HIGH: 2 }), kg: dimension(0) },
        }),
      ),
    ).toEqual({ kind: "ok" });

    // The attributions are off by one, and no amount of "unstamped" explains the gap.
    expect(
      lintReconciliation(
        jobLint({
          findingCount: 9,
          findingsByThreat: { HIGH: 9 },
          unstampedCount: 3,
          byDimension: { wiki: dimension(2, { HIGH: 2 }), kg: dimension(0) },
        }),
      ),
    ).toEqual({ kind: "mismatch", component: "findings", computed: 5, reported: 9 });
  });

  it("requires a bucket leg to close EXACTLY when nothing is reported as unattributed", () => {
    // The total closes (5 = 5) while the HIGH bucket does not (2 of 5): nothing in the payload
    // says where the other three went, so the bucket leg is a contradiction, not a remainder.
    // `unstampedCount: 0` is DECLARED so the leg is computable: an absent addend would answer
    // `incomplete` for the bucket sums too, and this case is about the exact comparison itself.
    expect(
      lintReconciliation(
        jobLint({
          findingCount: 5,
          findingsByThreat: { HIGH: 5 },
          unstampedCount: 0,
          byDimension: { wiki: dimension(5, { HIGH: 2 }), kg: dimension(0) },
        }),
      ),
    ).toEqual({ kind: "mismatch", component: "HIGH", computed: 2, reported: 5 });
  });

  it("requires a bucket leg to close EXACTLY when the payload declares ZERO unattributed findings", () => {
    // `unstampedCount: 0` is a DECLARED zero: it says there is nothing unattributed, so it cannot
    // be the field that excuses a two-finding gap in HIGH. Presence is not the rule; the value is.
    expect(
      lintReconciliation(
        jobLint({
          findingCount: 5,
          findingsByThreat: { HIGH: 5 },
          unstampedCount: 0,
          byDimension: { wiki: dimension(5, { HIGH: 2 }), kg: dimension(0) },
        }),
      ),
    ).toEqual({ kind: "mismatch", component: "HIGH", computed: 2, reported: 5 });
  });

  it("reports ok when a declared zero and the buckets agree", () => {
    expect(
      lintReconciliation(
        jobLint({
          findingCount: 3,
          findingsByThreat: { HIGH: 2, LOW: 1 },
          unstampedCount: 0,
          untieredCount: 0,
          byDimension: {
            wiki: dimension(3, { HIGH: 2, LOW: 1 }, 0),
            kg: dimension(0),
          },
        }),
      ),
    ).toEqual({ kind: "ok" });
  });

  it("requires EXACT buckets once the payload declares its unattributed findings", () => {
    expect(
      lintReconciliation(
        jobLint({
          findingCount: 3,
          findingsByThreat: { HIGH: 2, LOW: 1 },
          untieredCount: 0,
          unstampedCount: 0,
          byDimension: {
            wiki: dimension(3, { HIGH: 2, LOW: 1 }, 0),
            kg: dimension(0),
          },
        }),
      ),
    ).toEqual({ kind: "ok" });

    expect(
      lintReconciliation(
        jobLint({
          findingCount: 3,
          findingsByThreat: { HIGH: 3, LOW: 0 },
          unstampedCount: 0,
          byDimension: { wiki: dimension(3, { HIGH: 2, LOW: 1 }), kg: dimension(0) },
        }),
      ),
    ).toEqual({ kind: "mismatch", component: "HIGH", computed: 2, reported: 3 });
  });

  it("never lets unattributed findings relax a bucket leg, in either direction", () => {
    // A positive `unstampedCount` makes the bucket legs NOT COMPARABLE: those findings may carry
    // any tier and the wire ships no per-tier breakdown for them. So a bucket sum BELOW the job's
    // is not a contradiction this build can prove, and one ABOVE it is not a divergence it can
    // prove either: both abstain (`ok`, the only answer that claims no mismatch was FOUND) with
    // the total leg still authoritative and exactly equal in both cases.
    expect(
      lintReconciliation(
        jobLint({
          findingCount: 5,
          findingsByThreat: { HIGH: 5 },
          unstampedCount: 2,
          byDimension: { wiki: dimension(3, { HIGH: 3 }), kg: dimension(0) },
        }),
      ),
    ).toEqual({ kind: "ok" });

    expect(
      lintReconciliation(
        jobLint({
          findingCount: 5,
          findingsByThreat: { HIGH: 4 },
          unstampedCount: 2,
          byDimension: { wiki: dimension(3, { HIGH: 6 }), kg: dimension(0) },
        }),
      ),
    ).toEqual({ kind: "ok" });
  });

  it("still requires the total leg to close EXACTLY when unattributed findings are reported", () => {
    // Abstaining on the buckets buys no slack on the sum: 3 attributed + 2 unattributed is 5,
    // and a job that reports 9 is contradicting its own numbers.
    expect(
      lintReconciliation(
        jobLint({
          findingCount: 9,
          findingsByThreat: { HIGH: 9 },
          unstampedCount: 2,
          byDimension: { wiki: dimension(3, { HIGH: 3 }), kg: dimension(0) },
        }),
      ),
    ).toEqual({ kind: "mismatch", component: "findings", computed: 5, reported: 9 });
  });

  it("checks a bucket the job never published against a zero, without inventing the bucket", () => {
    // The job reports no HIGH bucket at all, and a dimension reports 2 of them. Reading the
    // missing bucket as "nothing to check" would let the contradiction through.
    expect(
      lintReconciliation(
        jobLint({
          findingCount: 2,
          byDimension: { wiki: dimension(2, { HIGH: 2 }), kg: dimension(0) },
        }),
      ),
    ).toEqual({ kind: "mismatch", component: "HIGH", computed: 2, reported: 0 });
  });

  it("checks an empty `byDimension` against the job total instead of exempting it", () => {
    // `{}` says nothing was measured, and a job that still reports 5 findings contradicts it: the
    // same rule applies, with nothing to sum.
    expect(
      lintReconciliation(jobLint({ findingCount: 5, findingsByThreat: { HIGH: 5 }, byDimension: {} })),
    ).toEqual({ kind: "mismatch", component: "findings", computed: 0, reported: 5 });
  });

  it("checks the JOB's own sum from the wire's `untieredCount`, never by adding up the dimensions", () => {
    // THE DISCRIMINATING CASE. The wire reports 5 untiered findings at the job level while its
    // dimensions report 0 and 2. A client that recomposed the aggregate from them would add
    // 6 + 2 + 2 = 10 and answer `ok`; the producer's own numbers say 6 + 2 + 5 = 13 against a
    // total of 10, which is a contradiction the payload states itself.
    expect(
      lintReconciliation(
        jobLint({
          findingCount: 10,
          findingsByThreat: { HIGH: 6, LOW: 2 },
          untieredCount: 5,
          byDimension: { wiki: dimension(8, { HIGH: 6, LOW: 2 }, 0), kg: dimension(2, {}, 2) },
        }),
      ),
    ).toEqual({ kind: "mismatch", component: "findings", computed: 13, reported: 10 });
  });

  it("reports ok when the job's own sum closes, and a mismatch when it is off by one", () => {
    // `unstampedCount: 0` is DECLARED in both payloads: the dimensions sum to the job's 10, so no
    // finding is unattributed and the zero is what the construction means. The subject here is the
    // JOB's own `untieredCount`, and an absent `unstampedCount` would answer `incomplete` before
    // that leg could be read.
    const withUntiered = (untieredCount: number) =>
      lintReconciliation(
        jobLint({
          findingCount: 10,
          findingsByThreat: { HIGH: 6, LOW: 2 },
          untieredCount,
          unstampedCount: 0,
          byDimension: { wiki: dimension(8, { HIGH: 6, LOW: 2 }, 0), kg: dimension(2, {}, 2) },
        }),
      );

    expect(withUntiered(2)).toEqual({ kind: "ok" });
    expect(withUntiered(3)).toEqual({
      kind: "mismatch",
      component: "findings",
      computed: 11,
      reported: 10,
    });
  });

  it("answers `incomplete` when the JOB's `untieredCount` is absent, never recomposing it", () => {
    // Every other leg closes: 8 + 2 = 10, HIGH 6 = 6, LOW 2 = 2, and each dimension's own sum is
    // complete. What is missing is the JOB's untiered count, and the dimensions' 0 + 2 is not a
    // substitute: a client that added them up would answer `ok` about a check the payload never
    // made possible.
    // `unstampedCount: 0` is DECLARED so the total leg is COMPUTABLE: the dimensions sum to the
    // job's 10, so nothing is unattributed and the zero is true of the fixture. Its absence would
    // answer `incomplete` naming `unstampedCount` too, and this case is about `untieredCount` alone.
    expect(
      lintReconciliation(
        jobLint({
          findingCount: 10,
          findingsByThreat: { HIGH: 6, LOW: 2 },
          unstampedCount: 0,
          byDimension: { wiki: dimension(8, { HIGH: 6, LOW: 2 }, 0), kg: dimension(2, {}, 2) },
        }),
      ),
    ).toEqual({ kind: "incomplete", missing: [{ scope: "job", field: "untieredCount" }] });
  });

  it("reports a mismatch when the JOB's buckets already EXCEED its count and `untieredCount` is absent", () => {
    // The opposite direction from the case above, and it is PROVABLE without the missing datum:
    // `untieredCount >= 0`, so `buckets + untieredCount >= buckets`, and the identity
    // `buckets + untieredCount === findingCount` therefore requires `buckets <= findingCount`.
    // HIGH 3 + LOW 2 = 5 against a job total of 3 contradicts itself whatever the absent value is.
    expect(
      lintReconciliation(
        jobLint({
          findingCount: 3,
          findingsByThreat: { HIGH: 3, LOW: 2 },
          byDimension: { wiki: dimension(3, { HIGH: 3, LOW: 2 }), kg: dimension(0) },
        }),
      ),
    ).toEqual({ kind: "mismatch", component: "findings", computed: 5, reported: 3 });
  });

  it("reports a mismatch when a DIMENSION's buckets exceed its own count and its `untieredCount` is absent", () => {
    // The per-dimension analogue of the rule above: 7 tiered findings under a dimension that
    // reports 5 cannot be repaired by an untiered addend, because that addend cannot be negative.
    // The total leg closes (5 = 5) and the job's own buckets do not over-count (5 = 5), so the
    // failing leg is the dimension's and `scope` names it.
    expect(
      lintReconciliation(
        jobLint({
          findingCount: 5,
          findingsByThreat: { HIGH: 5 },
          byDimension: { wiki: dimension(5, { HIGH: 5, LOW: 2 }), kg: dimension(0) },
        }),
      ),
    ).toEqual({ kind: "mismatch", component: "findings", scope: "wiki", computed: 7, reported: 5 });
  });

  it("checks a dimension's own sum when it publishes `untieredCount`, present zero included", () => {
    // HIGH 1 + untiered 2 = 3. `unstampedCount: 0` is DECLARED in both payloads: the dimensions
    // account for the job's total in each one, so nothing is unattributed and the zero is true of
    // the construction. The subject is the DIMENSION's `untieredCount`, and an absent job-level
    // addend would answer `incomplete` before that leg could be read.
    expect(
      lintReconciliation(
        jobLint({
          findingCount: 3,
          findingsByThreat: { HIGH: 1 },
          untieredCount: 2,
          unstampedCount: 0,
          byDimension: { wiki: dimension(3, { HIGH: 1 }, 2), kg: dimension(0) },
        }),
      ),
    ).toEqual({ kind: "ok" });

    // `untieredCount: 0` is a MEASUREMENT: it makes the dimension checkable, and it closes.
    expect(
      lintReconciliation(
        jobLint({
          findingCount: 3,
          findingsByThreat: { HIGH: 3 },
          untieredCount: 0,
          unstampedCount: 0,
          byDimension: { wiki: dimension(3, { HIGH: 3 }, 0), kg: dimension(0) },
        }),
      ),
    ).toEqual({ kind: "ok" });
  });

  it("reports a mismatch when a dimension's buckets already fill its count and it still reports untiered findings", () => {
    // HIGH 2 + LOW 1 = 3 = the dimension's own findingCount, PLUS 2 untiered = 5. The buckets
    // already account for every finding, so the two extra contradict the dimension itself.
    expect(
      lintReconciliation(
        jobLint({
          findingCount: 3,
          findingsByThreat: { HIGH: 2, LOW: 1 },
          untieredCount: 0,
          byDimension: { wiki: dimension(3, { HIGH: 2, LOW: 1 }, 2), kg: dimension(0) },
        }),
      ),
    ).toEqual({ kind: "mismatch", component: "findings", scope: "wiki", computed: 5, reported: 3 });
  });

  it("answers `incomplete` when a dimension's buckets do not add up and its `untieredCount` is absent", () => {
    // 2 of the dimension's 3 findings are tiered and the third could be untiered: NOT a mismatch,
    // because an absent addend is exactly what untiered findings would be. And NOT `ok`, because
    // nothing about that dimension was checked.
    // `unstampedCount: 0` is DECLARED: the dimensions sum to the job's 3, so nothing is unattributed
    // and the zero is true of the fixture. Its absence would add a `job`/`unstampedCount` row, and
    // the missing datum under test here is the dimension's.
    expect(
      lintReconciliation(
        jobLint({
          findingCount: 3,
          findingsByThreat: { HIGH: 2 },
          untieredCount: 1,
          unstampedCount: 0,
          byDimension: { wiki: dimension(3, { HIGH: 2 }), kg: dimension(0) },
        }),
      ),
    ).toEqual({ kind: "incomplete", missing: [{ scope: "wiki", field: "untieredCount" }] });
  });

  /*
    THE ADDEND THAT WAS NEVER PUBLISHED.

    `unstampedCount` is the unattributed half of the total leg and the wire made it OPTIONAL, so it
    arrives ABSENT often. The client used to substitute `0` for it and then RENDER the result: the
    panel said "las dimensiones suman 3" about a payload that never said what the unattributed count
    was. An absent addend licenses neither a mismatch nor `ok` in the direction it hides, and a
    PRESENT `0` is a measurement that leaves the arithmetic exactly as it was. That asymmetry is the
    whole rule: absent is unknown, zero is measured.

    AND IT HOLDS AT `A === T` TOO. The comfortable reading - "the dimensions already add up, so the
    unattributed count must be zero" - is the circular one: `A + U = T` is the identity this leg
    CHECKS, so `U` cannot be derived from it and then reported as verified. The cases below pin the
    equality, the over-count that absence still cannot hide, and the declared zero side by side.
  */
  const threeOfEight = (unstampedCount?: number) =>
    jobLint({
      findingCount: 8,
      findingsByThreat: { HIGH: 8 },
      unstampedCount: unstampedCount as number,
      byDimension: { wiki: dimension(3, { HIGH: 3 }, 0), kg: dimension(0) },
    });

  it("answers `incomplete`, never a substituted sum, when the addend is ABSENT", () => {
    // 3 attributed against 8 reported: the five missing findings could be the unattributed ones, so
    // the sum this leg would render is not computable. The field that is missing is NAMED.
    const answer = lintReconciliation(threeOfEight());
    expect(answer.kind).toBe("incomplete");
    expect(answer.kind === "incomplete" ? answer.missing : []).toContainEqual({
      scope: "job",
      field: "unstampedCount",
    });
  });

  it("proceeds exactly as today when that same addend is a PRESENT zero", () => {
    // The asymmetry in one assertion: the payload is identical except that the producer PUBLISHED
    // the zero, and a published zero is a measurement - the sum is computable, both numbers are
    // stated, and nothing about the arithmetic changed.
    expect(lintReconciliation(threeOfEight(0))).toEqual({
      kind: "mismatch",
      component: "findings",
      computed: 3,
      reported: 8,
    });
  });

  it("answers `incomplete` even when the dimensions ALREADY add up, because the identity is what this leg TESTS", () => {
    /*
      THE CIRCULARITY, PINNED, and it is the whole reason this case exists.

      `A === T` does NOT make `U` measured. The identity `A + U = T` is the thing the total leg is
      CHECKING, so reading `U = 0` out of it and then reporting the equality as verified assumes the
      conclusion - and, worse, it always assumes the comfortable one: with `A = T = 8`, `U = 1` would
      be a mismatch, so `ok` there is an assumption dressed as a measurement. An absent addend is
      not computable in EITHER direction; only an over-count stays provable.
    */
    const eightOfEight = lintReconciliation(
      jobLint({
        findingCount: 8,
        findingsByThreat: { HIGH: 8 },
        untieredCount: 0,
        byDimension: { wiki: dimension(8, { HIGH: 8 }, 0), kg: dimension(0) },
      }),
    );
    expect(eightOfEight.kind).toBe("incomplete");
    expect(eightOfEight.kind === "incomplete" ? eightOfEight.missing : []).toContainEqual({
      scope: "job",
      field: "unstampedCount",
    });

    // The identical payload with the datum DECLARED closes, and that is the asymmetry: absent is
    // unknown, zero is measured. The wiki's 8 is the whole job total, so nothing is unattributed
    // and the declared zero is TRUE of the fixture rather than a substitution.
    expect(
      lintReconciliation(
        jobLint({
          findingCount: 8,
          findingsByThreat: { HIGH: 8 },
          untieredCount: 0,
          unstampedCount: 0,
          byDimension: { wiki: dimension(8, { HIGH: 8 }, 0), kg: dimension(0) },
        }),
      ),
    ).toEqual({ kind: "ok" });
  });

  it("keeps the provable OVER-count a mismatch while that same addend is absent", () => {
    // The one direction absence does not hide: `unstampedCount >= 0`, so the sum of the dimensions
    // is a LOWER bound of `A + U`. Nine attributed against a job total of 8 cannot be repaired by
    // any non-negative unattributed count, whatever the payload left out.
    expect(
      lintReconciliation(
        jobLint({
          findingCount: 8,
          findingsByThreat: { HIGH: 8 },
          byDimension: { wiki: dimension(9, { HIGH: 8 }), kg: dimension(0) },
        }),
      ),
    ).toEqual({ kind: "mismatch", component: "findings", computed: 9, reported: 8 });
  });

  it("never states a bucket SUM as a mismatch when the unattributed addend is absent", () => {
    // The same payload's bucket leg: with the addend absent, "los recuentos de HIGH suman 3" is a
    // claim the payload never made, so the over/under asymmetry decides it - under is not
    // computable, over is provable.
    expect(lintReconciliation(threeOfEight()).kind).toBe("incomplete");

    // OVER is still provable: the job publishes no HIGH bucket at all, and a dimension reports two.
    // That addend can only ADD to the job's buckets, so nothing it could hold explains a larger sum.
    expect(
      lintReconciliation(
        jobLint({
          findingCount: 2,
          findingsByThreat: { MEDIUM: 2 },
          byDimension: { wiki: dimension(2, { HIGH: 2 }, 0), kg: dimension(0) },
        }),
      ),
    ).toEqual({ kind: "mismatch", component: "HIGH", computed: 2, reported: 0 });
  });

  it("answers `incomplete` when a dimension published no `findingsByThreat` at all", () => {
    // The dimension reports its count and no breakdown: summing its absent member as zero would
    // render "los recuentos de HIGH suman 0" - a zero nobody published, beside a job that says 2.
    // The wire type forbids the shape and a payload can still send it, so the cast lives here.
    const byDimension = {
      wiki: { findingCount: 2, blocked: false },
      kg: dimension(0),
    } as unknown as NonNullable<JobLintState["byDimension"]>;

    const answer = lintReconciliation(
      jobLint({
        findingCount: 2,
        findingsByThreat: { HIGH: 2 },
        unstampedCount: 0,
        untieredCount: 0,
        byDimension,
      }),
    );
    expect(answer.kind).toBe("incomplete");
    expect(answer.kind === "incomplete" ? answer.missing : []).toContainEqual({
      scope: "wiki",
      field: "findingsByThreat",
    });
  });

  it("reports ok when there is no readable lint to compute against", () => {
    // This function answers "do the numbers close", and an unreadable payload has no numbers it
    // can trust. `unreadable` is the guard's answer, not a mismatch invented here.
    expect(lintReconciliation({ lint: castLint({ verdict: "nope" }) })).toEqual({ kind: "ok" });
    expect(lintReconciliation({})).toEqual({ kind: "ok" });
  });
});

// ---------------------------------------------------------------------------
// The contradictions member of a dimension entry, and why STATUS decides
// ---------------------------------------------------------------------------

/**
 * WHAT THESE ASSERTIONS ARE FOR
 *
 * `byDimension[k].contradictions` ships FOUR states that a naive reader collapses into two, and the
 * collapse is a lie in the one direction that matters: an arm with no `status` carries the SAME
 * EMPTY LISTS as an arm that judged and found nothing, so a reader that branches on emptiness
 * reports "verified clear" for a record that was never judged. These are the producer's REAL bytes,
 * kept as JSON text so the escaped quotes in a message stay exactly as they travel.
 */
describe("readDimensionContradictions: the STATUS decides, never the emptiness", () => {
  /** (a) A judged run that found nothing. `status` is the ONLY thing that makes this a clear answer. */
  const EVALUATED_CLEAR =
    '{"status":"evaluated","questions":[],"reported":[],"omittedCount":0}';

  /**
   * (b) One question and one reported finding for the same contradiction. The message quotes BOTH
   * assertions verbatim, escaped in the wire bytes, and the reader never parses it.
   */
  const ONE_OF_EACH =
    '{"status":"evaluated","questions":[{"rule":"contradicts-command","subject":"install",' +
    '"message":"\\"run npm ci\\" contradicts \\"run npm install\\"","threat":"HIGH",' +
    '"findingId":"c-1","token":"tok-9"}],"reported":[{"rule":"contradicts-command",' +
    '"subject":"install","message":"\\"run npm ci\\" contradicts \\"run npm install\\"",' +
    '"threat":"MEDIUM"}],"omittedCount":0}';

  /** (c) Nothing was judged, and the cause is a class of its own. The lists are empty and mean nothing. */
  const FAILED_CREDENTIALS =
    '{"status":"failed","reason":"credentials: the provider refused the credential",' +
    '"questions":[],"reported":[],"omittedCount":0}';

  /**
   * (d) The DURABILITY ARM: a record written before `status` existed. Byte-identical to (a) apart
   * from the missing key - which is exactly why the status decides and emptiness cannot.
   */
  const DURABLE_NO_STATUS = '{"questions":[],"reported":[],"omittedCount":0}';

  const parse = (text: string): unknown => JSON.parse(text) as unknown;

  it("(a) reads the published clear arm as EVALUATED, an answer that was made", () => {
    expect(readDimensionContradictions(parse(EVALUATED_CLEAR))).toEqual({
      kind: "evaluated",
      questions: [],
      reported: [],
      omittedCount: 0,
    });
  });

  it("(b) reads the one-of-each example through, keeping the message verbatim and the question's identity", () => {
    const reading = readDimensionContradictions(parse(ONE_OF_EACH));
    expect(reading.kind).toBe("evaluated");
    const questions = reading.kind === "evaluated" ? reading.questions : [];
    const reported = reading.kind === "evaluated" ? reading.reported : [];

    // The message is a wire value: both assertions, quotes and all, and nothing reformatted here.
    expect(questions.map((entry) => entry.message)).toEqual([
      '"run npm ci" contradicts "run npm install"',
    ]);
    // A question carries the finding it belongs to, plus the answer token while it is unanswered.
    expect(questions.map((entry) => [entry.findingId, entry.token, entry.threat])).toEqual([
      ["c-1", "tok-9", "HIGH"],
    ]);
    // A reported finding is the same shape WITHOUT those two fields, and it is not a question.
    expect(reported.map((entry) => [entry.subject, entry.threat])).toEqual([["install", "MEDIUM"]]);
    expect(reported !== undefined && "findingId" in (reported[0] ?? {})).toBe(false);
  });

  it("(c) reads the failed arm with its reason verbatim, because nothing was judged", () => {
    expect(readDimensionContradictions(parse(FAILED_CREDENTIALS))).toEqual({
      kind: "failed",
      reason: "credentials: the provider refused the credential",
      questions: [],
      reported: [],
      omittedCount: 0,
    });
  });

  it("(d) reads the durability arm as UNKNOWN, and NOT as a verified clear, while still carrying its lists", () => {
    // The mutation that matters: delete the status branch and this reads `evaluated`/clear, turning
    // the empty lists of an unjudged record into a clean bill of health. The LISTS are the payload's
    // and are carried; the VERDICT is what degrades.
    const reading = readDimensionContradictions(parse(DURABLE_NO_STATUS));
    expect(reading).toEqual({
      kind: "unevaluated",
      questions: [],
      reported: [],
      omittedCount: 0,
    });
    expect(reading.kind).not.toBe("evaluated");
  });

  it("(d) carries a NON-EMPTY published list under UNKNOWN: the data is shown, the verdict is not claimed", () => {
    // The wire puts the same three keys on every arm, so an old record can carry real findings. Hiding
    // them would be a second silence on top of the unknown verdict; declaring them verified would be a
    // clearance nobody made.
    const reading = readDimensionContradictions({
      questions: [],
      reported: [
        { rule: "kg.semantic-contradiction", subject: "install", message: '"a" contradicts "b"', threat: "MEDIUM" },
      ],
      omittedCount: 7,
    });
    expect(reading.kind).toBe("unevaluated");
    const reported = reading.kind === "unevaluated" ? reading.reported : [];
    expect(reported.map((entry) => [entry.subject, entry.threat, entry.message])).toEqual([
      ["install", "MEDIUM", '"a" contradicts "b"'],
    ]);
    expect(reading.kind === "unevaluated" ? reading.omittedCount : -1).toBe(7);
  });

  it("(a) and (d) are told apart by `status` alone, since their lists are identical", () => {
    const evaluated = parse(EVALUATED_CLEAR) as Record<string, unknown>;
    const durable = parse(DURABLE_NO_STATUS) as Record<string, unknown>;
    expect(durable.questions).toEqual(evaluated.questions);
    expect(durable.reported).toEqual(evaluated.reported);
    expect(durable.omittedCount).toEqual(evaluated.omittedCount);

    const madeAnswer = readDimensionContradictions(evaluated);
    const noAnswer = readDimensionContradictions(durable);
    expect(madeAnswer.kind).toBe("evaluated");
    expect(noAnswer.kind).toBe("unevaluated");
    // Same lists on both arms: the difference is the verdict and NOTHING else.
    expect(noAnswer).not.toEqual(madeAnswer);
    const madeLists =
      madeAnswer.kind === "evaluated"
        ? [madeAnswer.questions, madeAnswer.reported, madeAnswer.omittedCount]
        : "not evaluated";
    const unknownLists =
      noAnswer.kind === "unevaluated"
        ? [noAnswer.questions, noAnswer.reported, noAnswer.omittedCount]
        : "not unevaluated";
    expect(unknownLists).toEqual(madeLists);
  });

  it("reads an ABSENT member as absent with no error, because the member itself is optional", () => {
    expect(readDimensionContradictions(undefined)).toEqual({ kind: "absent" });
  });

  it("keeps `reported` at what shipped and `omittedCount` as what was DECLARED", () => {
    // The cap counts `reported` only: two entries shipped, forty declared left out, one question
    // that was never capped and never dropped.
    const reading = readDimensionContradictions({
      status: "evaluated",
      questions: [
        {
          rule: "contradicts-command",
          subject: "install",
          message: '"a" contradicts "b"',
          threat: "HIGH",
          findingId: "c-1",
        },
      ],
      reported: [
        { rule: "contradicts-command", subject: "install", message: '"a" contradicts "b"', threat: "MEDIUM" },
        { rule: "contradicts-command", subject: "uninstall", message: '"c" contradicts "d"', threat: "LOW" },
      ],
      omittedCount: 40,
    });
    expect(reading.kind).toBe("evaluated");
    const reported = reading.kind === "evaluated" ? reading.reported : [];
    const questions = reading.kind === "evaluated" ? reading.questions : [];
    expect(reported.length).toBe(2);
    expect(questions.length).toBe(1);
    expect(reading.kind === "evaluated" ? reading.omittedCount : -1).toBe(40);
  });

  /*
    TWO CAPS, TWO NUMBERS. `omittedCount` counts the `reported` page; `omittedQuestions` counts how
    many MEDIUM questions the producer's questions cap withheld. They are different members about
    different lists, so this reader carries both and compares neither to the other's length.
  */
  const CAPPED_QUESTIONS = {
    status: "evaluated",
    questions: [
      { rule: "contradicts-command", subject: "install", message: '"a" contradicts "b"', threat: "HIGH", findingId: "c-1" },
      { rule: "contradicts-command", subject: "install", message: '"c" contradicts "d"', threat: "MEDIUM", findingId: "c-2" },
      { rule: "contradicts-command", subject: "install", message: '"e" contradicts "f"', threat: "MEDIUM", findingId: "c-3" },
    ],
    reported: [],
    omittedCount: 0,
    omittedQuestions: 40,
  } as const;

  it("carries `omittedQuestions` as the DECLARED cap on the questions list, separate from `omittedCount`", () => {
    const reading = readDimensionContradictions(CAPPED_QUESTIONS);
    expect(reading.kind).toBe("evaluated");
    // Three questions shipped, forty declared withheld, and the reported page omitted nothing.
    expect(reading.kind === "evaluated" ? reading.questions.length : -1).toBe(3);
    expect(reading.kind === "evaluated" ? reading.omittedQuestions : -1).toBe(40);
    expect(reading.kind === "evaluated" ? reading.omittedCount : -1).toBe(0);
  });

  it("reads `omittedQuestions: 0` as a MEASURED nothing, not as an unknown", () => {
    const reading = readDimensionContradictions({
      ...CAPPED_QUESTIONS,
      omittedQuestions: 0,
    });
    expect(reading.kind === "evaluated" ? reading.omittedQuestions : -1).toBe(0);
  });

  it("keeps an ABSENT `omittedQuestions` as undefined, because unknown is never a zero", () => {
    const { omittedQuestions: _dropped, ...withoutCap } = CAPPED_QUESTIONS;
    const reading = readDimensionContradictions(withoutCap);
    expect(reading.kind).toBe("evaluated");
    const carried = reading.kind === "evaluated" ? reading.omittedQuestions : -1;
    expect(carried).toBeUndefined();
    expect(carried).not.toBe(0);
  });

  const UNREADABLE_QUESTION_COUNTS: Array<[string, number]> = [
    ["a negative `omittedQuestions`", -1],
    ["a fractional `omittedQuestions`", 1.5],
  ];

  for (const [label, omittedQuestions] of UNREADABLE_QUESTION_COUNTS) {
    it(`reads ${label} as unreadable, with the raw value attached`, () => {
      const raw = { ...CAPPED_QUESTIONS, omittedQuestions };
      expect(readDimensionContradictions(raw)).toEqual({ kind: "unreadable", raw });
    });
  }

  it("carries the reading on the dimension entry, so a renderer can tell the four states apart", () => {
    const entry = { findingCount: 0, findingsByThreat: {}, blocked: false };
    const reading = readDimensionLint({
      verdict: "proceed",
      findingsByThreat: {},
      findingCount: 0,
      blocked: false,
      byDimension: {
        wiki: { ...entry, contradictions: parse(EVALUATED_CLEAR) },
        kg: { ...entry, contradictions: parse(DURABLE_NO_STATUS) },
      },
    });
    const dimensions = reading.kind === "measured" ? reading.dimensions : [];
    expect(dimensions.map((dimension) => dimension.contradictions?.kind)).toEqual([
      "evaluated",
      "unevaluated",
    ]);

    // Member ABSENT is the fourth state, and it is not written as `undefined`: the key is gone.
    const bare = readDimensionLint({
      verdict: "proceed",
      findingsByThreat: {},
      findingCount: 0,
      blocked: false,
      byDimension: { wiki: entry, kg: entry },
    });
    const wiki = bare.kind === "measured" ? bare.dimensions[0] : undefined;
    expect(wiki !== undefined && "contradictions" in wiki).toBe(false);
  });

  it("leaves the reconciliation at `ok` when the counts close BESIDE the contradictions", () => {
    // Contradictions travel beside the counts by design: they are not findings, so they add no
    // addend and remove none.
    // The dimension entries carry `untieredCount`, a real wire field `DimensionLintState` does not
    // declare here, so the literal goes through the same cast every untyped payload uses.
    const lint = castLint({
      verdict: "review",
      findingsByThreat: { HIGH: 2, MEDIUM: 1 },
      findingCount: 3,
      untieredCount: 0,
      // `unstampedCount: 0` is DECLARED for the same reason: the two dimensions sum to the job's 3,
      // so nothing is unattributed. The subject is the counts closing BESIDE the contradictions, and
      // an absent job-level addend would answer `incomplete` and never reach that `ok`.
      unstampedCount: 0,
      blocked: true,
      byDimension: {
        wiki: {
          findingCount: 2,
          findingsByThreat: { HIGH: 2 },
          blocked: true,
          untieredCount: 0,
          contradictions: parse(ONE_OF_EACH),
        },
        kg: {
          findingCount: 1,
          findingsByThreat: { MEDIUM: 1 },
          blocked: true,
          untieredCount: 0,
          contradictions: parse(FAILED_CREDENTIALS),
        },
      },
    });
    expect(lintReconciliation({ lint })).toEqual({ kind: "ok" });
  });

  const UNREADABLE: Array<[string, unknown]> = [
    [
      "a `reason` beside `evaluated`, because an evaluated run has nothing to explain",
      { status: "evaluated", reason: "timeout", questions: [], reported: [], omittedCount: 0 },
    ],
    [
      "a `failed` arm with no `reason`, because the cause is the whole record",
      { status: "failed", questions: [], reported: [], omittedCount: 0 },
    ],
    [
      "a `reason` beside NO status, which is a contradiction of the same kind",
      { reason: "timeout", questions: [], reported: [], omittedCount: 0 },
    ],
    ["a negative `omittedCount`", { status: "evaluated", questions: [], reported: [], omittedCount: -1 }],
    [
      "a question with no `findingId`",
      {
        status: "evaluated",
        questions: [
          { rule: "r", subject: "s", message: "m", threat: "HIGH" },
        ],
        reported: [],
        omittedCount: 0,
      },
    ],
    [
      "a finding whose `subject` is not a string",
      {
        status: "evaluated",
        questions: [],
        reported: [{ rule: "r", subject: 42, message: "m", threat: "HIGH" }],
        omittedCount: 0,
      },
    ],
    [
      "a `threat` this build does not name",
      {
        status: "evaluated",
        questions: [],
        reported: [{ rule: "r", subject: "s", message: "m", threat: "CRITICAL" }],
        omittedCount: 0,
      },
    ],
  ];

  for (const [label, raw] of UNREADABLE) {
    it(`reads ${label} as unreadable, with the raw value attached`, () => {
      expect(readDimensionContradictions(raw)).toEqual({ kind: "unreadable", raw });
    });
  }
});

describe("readFindingsPages: absent, empty and unreadable are three facts", () => {
  const withPages = (findingsByDimension: unknown) => ({
    verdict: "proceed",
    findingsByThreat: {},
    findingCount: 0,
    blocked: false,
    ...(findingsByDimension === undefined ? {} : { findingsByDimension }),
  });

  it("reads a payload with NO `findingsByDimension` as ABSENT, never as an empty map", () => {
    // The whole member missing is the producer not publishing the pages at all: not `[]`, not `{}`,
    // and not a map of dimensions that happen to have no findings.
    expect(readFindingsPages(withPages(undefined))).toEqual({ kind: "absent" });
  });

  it("reads a missing lint as absent, and a lint this build cannot read as absent too", () => {
    // A job with no `lint` key has no pages either: absence is the producer saying nothing, which is
    // not the same claim as a garbage lint - that one is `readJobLint`'s to declare.
    expect(readFindingsPages(undefined)).toEqual({ kind: "absent" });
  });

  it("reads `{}` as a PRESENT, EMPTY map - the fact the absent member is not", () => {
    expect(readFindingsPages(withPages({}))).toEqual({ kind: "pages", pages: {} });
  });

  it("reads a value that is not a map as unreadable, with the raw payload attached", () => {
    const notAMap = withPages("no-map");
    expect(readFindingsPages(notAMap)).toEqual({ kind: "unreadable", raw: notAMap });

    const anArray = withPages([{ findings: [], truncated: false, omittedCount: 0 }]);
    expect(readFindingsPages(anArray)).toEqual({ kind: "unreadable", raw: anArray });
  });

  it("reads an entry that is not a page object as unreadable", () => {
    const payload = withPages({ kg: 12 });
    expect(readFindingsPages(payload)).toEqual({ kind: "unreadable", raw: payload });

    const nullEntry = withPages({ kg: null });
    expect(readFindingsPages(nullEntry)).toEqual({ kind: "unreadable", raw: nullEntry });
  });

  it("reads a dimension this build cannot name as unreadable, exactly as `readDimensionLint` does", () => {
    const payload = withPages({ nope: { findings: [], truncated: false, omittedCount: 0 } });
    expect(readFindingsPages(payload)).toEqual({ kind: "unreadable", raw: payload });
  });

  it("maps ONLY the dimensions the map declares, and keeps their keys", () => {
    const kg = { findings: [], truncated: false, omittedCount: 3 };
    const reading = readFindingsPages(withPages({ kg }));

    expect(reading).toEqual({ kind: "pages", pages: { kg } });
    // A dimension the map does not list is not invented here: it simply carries no entry.
    expect(reading.kind === "pages" ? Object.keys(reading.pages) : []).toEqual(["kg"]);
  });

  it("keeps the page UNREAD as bytes, so the drawer's own guards still decide on it", () => {
    // `pages` carries the page as the payload sent it: this reader decides WHICH dimensions published
    // one, and `readPage` inside `DimensionFindings` decides whether that page can be drawn.
    const page = { findings: [], truncated: true, omittedCount: 0 };
    expect(readFindingsPages(withPages({ wiki: page }))).toEqual({
      kind: "pages",
      pages: { wiki: page },
    });
  });
});
