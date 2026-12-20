import { describe, it, expect, vi } from "vitest";
import { ApiClient, ApiError, newIdempotencyKey, titleFromMessage } from "./api.ts";

function sseResponse(chunks: string[]): Response {
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
      controller.close();
    },
  });
  return new Response(stream, {
    status: 200,
    headers: { "content-type": "text/event-stream" },
  });
}

function client(fetchImpl: typeof fetch) {
  return new ApiClient({
    baseUrl: "/api",
    headers: () => ({ "x-dev-token": "t", "x-user-id": "u" }),
    fetchImpl,
  });
}

describe("runTurn", () => {
  it("yields frames as they arrive", async () => {
    const fetchMock = vi.fn(async () =>
      sseResponse([
        'data: {"type":"run_started","runId":"r1"}\n\n',
        'data: {"type":"text_delta","delta":"He"}\n\n',
        'data: {"type":"text_delta","delta":"llo"}\n\n',
        'data: {"type":"run_finished","outcome":"ok"}\n\n',
      ]),
    );

    const frames = [];
    for await (const frame of client(fetchMock as unknown as typeof fetch).runTurn({
      conversationId: "c1",
      message: "hi",
      idempotencyKey: "key-1",
    })) {
      frames.push(frame);
    }

    expect(frames).toEqual([
      { type: "run_started", runId: "r1" },
      { type: "text_delta", delta: "He" },
      { type: "text_delta", delta: "llo" },
      { type: "run_finished", outcome: "ok" },
    ]);
  });

  it("sends the idempotency key as a header", async () => {
    const fetchMock = vi.fn(async () => sseResponse([]));
    for await (const _frame of client(fetchMock as unknown as typeof fetch).runTurn({
      conversationId: "c1",
      message: "hi",
      idempotencyKey: "my-key",
    })) {
      // drain
    }

    const [, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect((init.headers as Record<string, string>)["idempotency-key"]).toBe("my-key");
    expect(JSON.parse(init.body as string)).toEqual({ message: "hi" });
  });

  it("survives a frame split across chunks", async () => {
    const fetchMock = vi.fn(async () =>
      sseResponse(['data: {"type":"text_del', 'ta","delta":"split"}\n\n']),
    );

    const frames = [];
    for await (const frame of client(fetchMock as unknown as typeof fetch).runTurn({
      conversationId: "c1",
      message: "hi",
      idempotencyKey: "k",
    })) {
      frames.push(frame);
    }

    expect(frames).toEqual([{ type: "text_delta", delta: "split" }]);
  });

  it("skips frames it does not understand instead of throwing", async () => {
    const fetchMock = vi.fn(async () =>
      sseResponse([
        'data: {"type":"text_delta","delta":"a"}\n\n',
        'data: {"type":"future_frame","payload":1}\n\n',
        'data: {"type":"text_delta","delta":"b"}\n\n',
      ]),
    );

    const frames = [];
    for await (const frame of client(fetchMock as unknown as typeof fetch).runTurn({
      conversationId: "c1",
      message: "hi",
      idempotencyKey: "k",
    })) {
      frames.push(frame);
    }

    expect(frames).toHaveLength(2);
  });

  it("raises a typed error for a 409 turn-in-progress", async () => {
    const fetchMock = vi.fn(async () =>
      new Response(JSON.stringify({ error: "turn_in_progress", message: "busy" }), {
        status: 409,
        headers: { "content-type": "application/json" },
      }),
    );

    const iterate = async () => {
      for await (const _frame of client(fetchMock as unknown as typeof fetch).runTurn({
        conversationId: "c1",
        message: "hi",
        idempotencyKey: "k",
      })) {
        // drain
      }
    };

    await expect(iterate()).rejects.toBeInstanceOf(ApiError);
    await expect(iterate()).rejects.toMatchObject({ status: 409, code: "turn_in_progress" });
  });

  it("a duplicate_turn replay is an error carrying its code, not an empty answer", async () => {
    const fetchMock = vi.fn(async () =>
      new Response(JSON.stringify({ error: "duplicate_turn", runId: "r1", message: "already used" }), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    );

    // A replay answers 200 with JSON, not a stream. Silently ending would look to
    // the user like a turn that produced nothing; it must surface as a replay.
    const iterate = async () => {
      for await (const _frame of client(fetchMock as unknown as typeof fetch).runTurn({
        conversationId: "c1",
        message: "hi",
        idempotencyKey: "k",
      })) {
        // drain
      }
    };

    await expect(iterate()).rejects.toMatchObject({ code: "duplicate_turn" });
  });
});

describe("idempotency key", () => {
  it("is unique per call", () => {
    const keys = new Set(Array.from({ length: 100 }, () => newIdempotencyKey()));
    expect(keys.size).toBe(100);
  });
});

describe("titleFromMessage", () => {
  it("collapses whitespace", () => {
    expect(titleFromMessage("  hello   world \n")).toBe("hello world");
  });

  it("keeps a short message intact", () => {
    expect(titleFromMessage("hi")).toBe("hi");
  });

  it("truncates at a word boundary", () => {
    const title = titleFromMessage("a".repeat(10) + " " + "b".repeat(100), 30);
    expect(title.length).toBeLessThanOrEqual(31);
    expect(title.endsWith("…")).toBe(true);
  });
});

/**
 * Ingest errors carry the SERVICE's own message.
 *
 * The ingest service answers `{error: {code, message}}` and our server forwards that
 * envelope unchanged, so "'not-a-stack' is not a Stack id." is available at the
 * client. Reporting only `request failed with 400` would name the status and nothing
 * the user can act on — the whole point of forwarding the envelope.
 *
 * The narrowing is deliberate: this formatter belongs to the ingest calls only. Every
 * other route keeps `errorFrom`'s copy byte-identical, which is why the fallback here
 * IS `errorFrom` rather than a second implementation of it.
 */
describe("ingest errors", () => {
  const reply = (status: number, body: unknown) =>
    new Response(JSON.stringify(body), {
      status,
      headers: { "content-type": "application/json" },
    });

  it("surfaces the service's message and code from the forwarded envelope", async () => {
    const fetchMock = vi.fn(async () =>
      reply(400, {
        error: { code: "invalid_stack_id", message: "'not-a-stack' is not a Stack id." },
      }),
    );
    const api = client(fetchMock as unknown as typeof fetch);

    await expect(
      api.startIngest("https://example.com/a", { compile: true, stackId: "not-a-stack" }),
    ).rejects.toMatchObject({
      status: 400,
      code: "invalid_stack_id",
      message: "'not-a-stack' is not a Stack id.",
    });
  });

  it("reads the envelope on a read route too, not only on create", async () => {
    const fetchMock = vi.fn(async () =>
      reply(404, { error: { code: "stack_not_found", message: "no Stack 'x' exists." } }),
    );
    const api = client(fetchMock as unknown as typeof fetch);

    await expect(api.listIngestJobs("x")).rejects.toMatchObject({
      status: 404,
      message: "no Stack 'x' exists.",
    });
  });

  it("leaves a body that is not that envelope to the shared formatter", async () => {
    // Chat routes answer `{error: "code", message: "..."}`. Delegating keeps their
    // copy unchanged by construction rather than by inspection.
    const fetchMock = vi.fn(async () => reply(400, { error: "invalid_message", message: "message is required" }));
    const api = client(fetchMock as unknown as typeof fetch);

    await expect(api.startIngest("", { stackId: "s" })).rejects.toMatchObject({
      status: 400,
      code: "invalid_message",
      message: "message is required",
    });
  });

  it("keeps the status-only message when the body carries none", async () => {
    const fetchMock = vi.fn(async () => reply(400, { error: "bad_request" }));
    const api = client(fetchMock as unknown as typeof fetch);

    await expect(api.startIngest("https://example.com/a", { stackId: "s" })).rejects.toMatchObject({
      status: 400,
      code: "bad_request",
      message: "request failed with 400",
    });
  });
});

/**
 * WHY THESE ASSERTIONS
 *
 * The Stack list is the only thing that lets the ingest surface offer a choice
 * instead of accepting whatever the link named. Two properties matter beyond the
 * happy path: it must be a plain `GET /stacks` through the shared transport (so base
 * URL, headers and error mapping behave like every other read), and a body without a
 * `stackIds` array must read as "no choices" rather than throw — an optional field is
 * a shape the server is allowed to omit, and a panel with an empty select is better
 * than a view that dies on a 200 it did not expect.
 */
describe("listStackIds", () => {
  const reply = (body: unknown) =>
    new Response(JSON.stringify(body), {
      status: 200,
      headers: { "content-type": "application/json" },
    });

  it("reads GET /stacks and returns the ids", async () => {
    const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) =>
      reply({ stackIds: ["a", "b"] }),
    );
    const api = client(fetchMock as unknown as typeof fetch);

    await expect(api.listStackIds()).resolves.toEqual(["a", "b"]);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("/api/stacks");
    expect(init.method).toBe("GET");
    expect(init.body).toBeUndefined();
    expect((init.headers as Record<string, string>)["x-dev-token"]).toBe("t");
    expect((init.headers as Record<string, string>)["x-user-id"]).toBe("u");
  });

  it("returns an empty list for a body without the field", async () => {
    const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => reply({}));
    const api = client(fetchMock as unknown as typeof fetch);

    await expect(api.listStackIds()).resolves.toEqual([]);
  });

  it("returns an empty list when the field is not an array", async () => {
    const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) =>
      reply({ stackIds: "a" }),
    );
    const api = client(fetchMock as unknown as typeof fetch);

    await expect(api.listStackIds()).resolves.toEqual([]);
  });
});

/**
 * WHY THESE ASSERTIONS
 *
 * The two operator controls are a DELETE and a POST/retry, and both travel to a
 * tenant: `stackId` goes in the QUERY, exactly like the reads next door, because the
 * service scopes by Stack and a body would be a second place to get it wrong. The
 * three facts that can break silently are therefore: the method, the path, and the
 * presence or absence of `?stackId=` — a default here would send the request into
 * whichever tenant the endpoint is bound to.
 *
 * The refusal is the other half. A `409` from these routes is the host's ANSWER, not a
 * transport failure (`job_still_working`, `job_changed`), so it has to arrive with the
 * service's own code and words, the way every other ingest call reports errors — not
 * as `request failed with 409`.
 */
/**
 * A reply for these two controls, in the same envelope shape the service uses.
 *
 * Defined here rather than reused from the block above: that helper belongs to the
 * `ingest errors` describe and is scoped to it.
 */
function jsonReply(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

describe("deleteIngestJob", () => {
  it("issues DELETE /ingest/jobs/:id with the Stack in the query", async () => {
    const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) =>
      new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    );
    const api = client(fetchMock as unknown as typeof fetch);

    await api.deleteIngestJob("ing_1", "A");

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("/api/ingest/jobs/ing_1?stackId=A");
    expect(init.method).toBe("DELETE");
    expect(init.body).toBeUndefined();
    expect((init.headers as Record<string, string>)["x-user-id"]).toBe("u");
  });

  it("sends no query at all when no Stack is given", async () => {
    const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) =>
      new Response(null, { status: 204 }),
    );
    const api = client(fetchMock as unknown as typeof fetch);

    await api.deleteIngestJob("ing_1");

    const [url] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("/api/ingest/jobs/ing_1");
    // A blank Stack is not a Stack called "": it is no Stack.
    await api.deleteIngestJob("ing_1", "   ");
    expect((fetchMock.mock.calls[1] as [string, RequestInit])[0]).toBe("/api/ingest/jobs/ing_1");
  });

  it("survives a 204, which carries no body", async () => {
    // The server forwards the upstream 204 and sends no content-length. Reading a body
    // here would turn a SUCCESS into a parse error, which is why this path never parses.
    const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) =>
      new Response(null, { status: 204 }),
    );
    const api = client(fetchMock as unknown as typeof fetch);

    await expect(api.deleteIngestJob("ing_1", "A")).resolves.toBeUndefined();
  });

  it("also resolves on a 200 and a 202 that do carry a body", async () => {
    for (const status of [200, 202]) {
      const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) =>
        jsonReply(status, { deleted: "ing_1" }),
      );
      const api = client(fetchMock as unknown as typeof fetch);
      await expect(api.deleteIngestJob("ing_1", "A")).resolves.toBeUndefined();
    }
  });

  it("maps a 409 to the service's own code and message", async () => {
    const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) =>
      jsonReply(409, {
        error: { code: "job_still_working", message: "job ing_1 is still working; it was not deleted." },
      }),
    );
    const api = client(fetchMock as unknown as typeof fetch);

    await expect(api.deleteIngestJob("ing_1", "A")).rejects.toMatchObject({
      status: 409,
      code: "job_still_working",
      message: "job ing_1 is still working; it was not deleted.",
    });
  });
});

describe("retryIngestJob", () => {
  it("issues POST /ingest/jobs/:id/retry with the Stack in the query", async () => {
    const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) =>
      jsonReply(202, { jobId: "ing_2" }),
    );
    const api = client(fetchMock as unknown as typeof fetch);

    await expect(api.retryIngestJob("ing_1", "A")).resolves.toBe("ing_2");

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("/api/ingest/jobs/ing_1/retry?stackId=A");
    expect(init.method).toBe("POST");
    expect((init.headers as Record<string, string>)["x-user-id"]).toBe("u");
  });

  it("sends no query at all when no Stack is given", async () => {
    const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) =>
      jsonReply(202, { jobId: "ing_2" }),
    );
    const api = client(fetchMock as unknown as typeof fetch);

    await api.retryIngestJob("ing_1");

    const [url] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("/api/ingest/jobs/ing_1/retry");
  });

  it("reads the new id from `id` when that is the field the body uses", async () => {
    // The contract allows either field; guessing one of them would leave the caller
    // following a job that does not exist.
    const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) =>
      jsonReply(202, { id: "ing_3" }),
    );
    const api = client(fetchMock as unknown as typeof fetch);

    await expect(api.retryIngestJob("ing_1", "A")).resolves.toBe("ing_3");
  });

  it("treats a BLANK `jobId` as absent and reads `id` instead", async () => {
    // The same rule the server implements (`newJobId`): strings only, blank is absent.
    // Both halves have to read one body identically, or the panel follows a job the
    // server never minted.
    const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) =>
      jsonReply(202, { jobId: "   ", id: "ing_x" }),
    );
    const api = client(fetchMock as unknown as typeof fetch);

    await expect(api.retryIngestJob("ing_1", "A")).resolves.toBe("ing_x");
  });

  it("treats a non-string `jobId` as absent too", async () => {
    const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) =>
      jsonReply(202, { jobId: 7, id: "ing_y" }),
    );
    const api = client(fetchMock as unknown as typeof fetch);

    await expect(api.retryIngestJob("ing_1", "A")).resolves.toBe("ing_y");
  });

  it("answers null when the body names no new job", async () => {
    const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => jsonReply(200, { ok: true }));
    const api = client(fetchMock as unknown as typeof fetch);

    await expect(api.retryIngestJob("ing_1", "A")).resolves.toBeNull();
  });

  it("maps a 409 to the service's own code and message", async () => {
    const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) =>
      jsonReply(409, {
        error: { code: "job_changed", message: "job ing_1 changed since it was read." },
      }),
    );
    const api = client(fetchMock as unknown as typeof fetch);

    await expect(api.retryIngestJob("ing_1", "A")).rejects.toMatchObject({
      status: 409,
      code: "job_changed",
      message: "job ing_1 changed since it was read.",
    });
  });
});

/**
 * WHY THESE ASSERTIONS
 *
 * `pollIngestJob` is the seam between the hook and the poll loop, and it rebuilds the
 * loop's options one field at a time. A field it does not forward is a fact the hook
 * cannot see: that is why the "reconnecting" notice (S2 of
 * `odd/tasks/ingest-follow-resilience.md`) needs `onTransient` to travel through here, and
 * why the forwarding is proven in both directions instead of only the new one.
 *
 *  - forward it, and the loop calls it on every transient failure WHILE it keeps polling;
 *  - omit it, and nothing else about the seam changes: the same snapshots arrive, the same
 *    outcome comes back, and `404`/`503` still end the follow with their own reasons.
 *
 * The last pair is the reason the omission case is not decoration: a shared seam whose old
 * path is untested is how the old behaviour silently changes.
 */
describe("pollIngestJob: the loop's options reach the loop", () => {
  const running = {
    id: "ing_1",
    source: "https://example.com/a",
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:01.000Z",
    ingest: { status: "running", stage: "committing", attempts: [] },
    compile: { status: "queued", progress: null },
  };
  const settled = {
    ...running,
    updatedAt: "2026-01-01T00:00:02.000Z",
    ingest: { status: "succeeded", stage: "committing", attempts: [] },
    compile: { status: "succeeded", progress: null },
  };

  function reply(body: unknown, status = 200): Response {
    return new Response(JSON.stringify(body), {
      status,
      headers: { "content-type": "application/json" },
    });
  }

  /** A transport that blips on the second read and settles on the third. */
  function blippingTransport(extra: (call: number) => Response | undefined = () => undefined) {
    let calls = 0;
    return vi.fn(async (_url: string, _init?: RequestInit) => {
      calls += 1;
      const custom = extra(calls);
      if (custom) return custom;
      if (calls === 1) return reply(running);
      if (calls === 2) throw new TypeError("Failed to fetch");
      return reply(settled);
    });
  }

  it("forwards `onTransient`, and the loop keeps going after the failure it reports", async () => {
    const fetchMock = blippingTransport();
    const api = client(fetchMock as unknown as typeof fetch);
    const failures: { message: string; status?: number }[] = [];
    const snapshots: string[] = [];

    const outcome = await api.pollIngestJob("ing_1", {
      onUpdate: (job) => snapshots.push(job.updatedAt),
      onTransient: (failure) => failures.push(failure),
    });

    // The callback reached the LOOP, not a wrapper: it carries the loop's own failure
    // shape, and the read that failed did not end the follow.
    expect(failures).toEqual([{ message: "Failed to fetch" }]);
    expect(snapshots).toEqual([running.updatedAt, settled.updatedAt]);
    expect(outcome).toMatchObject({ reason: "settled" });
  });

  it("changes nothing observable when `onTransient` is omitted", async () => {
    const fetchMock = blippingTransport();
    const api = client(fetchMock as unknown as typeof fetch);
    const snapshots: string[] = [];

    const outcome = await api.pollIngestJob("ing_1", {
      onUpdate: (job) => snapshots.push(job.updatedAt),
    });

    // Same reads, same snapshots, same outcome as the test above: the field is additive,
    // and the loop's behaviour does not depend on whether anyone is listening.
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(snapshots).toEqual([running.updatedAt, settled.updatedAt]);
    expect(outcome).toMatchObject({ reason: "settled" });
  });

  it("still ends as `unavailable` on a 503 through this seam (S4)", async () => {
    const fetchMock = blippingTransport((call) =>
      call === 2 ? reply({ error: { code: "jobs_unavailable" } }, 503) : undefined,
    );
    const api = client(fetchMock as unknown as typeof fetch);

    await expect(
      api.pollIngestJob("ing_1", { onUpdate: () => {} }),
    ).resolves.toMatchObject({ reason: "unavailable" });
  });

  it("still ends as `unknown` when a 404 arrives after a snapshot (S4)", async () => {
    const fetchMock = blippingTransport((call) =>
      call === 2 ? reply({ error: { code: "job_not_found" } }, 404) : undefined,
    );
    const api = client(fetchMock as unknown as typeof fetch);

    await expect(
      api.pollIngestJob("ing_1", { onUpdate: () => {} }),
    ).resolves.toMatchObject({ reason: "unknown" });
  });
});

/**
 * WHY THESE ASSERTIONS
 *
 * The five contradiction calls are the whole surface of this data layer, and each one has a
 * fact that can break silently:
 *
 *  - the PATH carries `stackId`, `findingId` and the block `token`, and every segment is
 *    percent-encoded so an id with a slash or a space cannot address another route;
 *  - R2's body is `{status}` and NOTHING else — the contract asks for no reason and no actor,
 *    and a stray key is a rejected request;
 *  - R3 sends NO body at all, not even `{}`;
 *  - R4 defaults to `status=open`, because a listing with no filter would otherwise leave the
 *    quarantine surface with nothing to show;
 *  - R5 sends exactly the three required fields `{resolution, reason, actor}`.
 */
describe("contradiction actions (R1-R5)", () => {
  const reply = (status: number, body: unknown) =>
    new Response(JSON.stringify(body), {
      status,
      headers: { "content-type": "application/json" },
    });

  const FINDING = {
    stackId: "stack-1",
    findingId: "f-1",
    rule: "contradicts-command",
    threat: "MEDIUM",
    tier: "tier-1",
    class: "entity",
    subject: "install",
    message: '"a" contradicts "b"',
    confidence: 0.9,
    classification: "direct",
    severityBand: "medium",
    explanation: "both cannot hold",
    evidenceFingerprint: "fp-1",
    status: "reported",
    resolvedAt: null,
    runs: 2,
    firstSeenAt: "2026-01-01T00:00:00.000Z",
    lastSeenAt: "2026-01-02T00:00:00.000Z",
  };

  it("listContradictions reads GET /stacks/:stackId/contradictions with the segment encoded", async () => {
    const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => reply(200, [FINDING]));
    const api = client(fetchMock as unknown as typeof fetch);

    await expect(api.listContradictions("stack/with space")).resolves.toEqual([FINDING]);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("/api/stacks/stack%2Fwith%20space/contradictions");
    expect(init.method).toBe("GET");
    expect(init.body).toBeUndefined();
  });

  it("resolveContradiction posts ONLY {status} to the encoded finding path", async () => {
    const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) =>
      reply(200, {
        outcome: "resolved",
        findingId: "f/1",
        status: "mark_disputed",
        reason: "both claims stay visible",
        resolvedAt: "2026-01-02T00:00:00.000Z",
        message: "finding f/1 marked disputed",
      }),
    );
    const api = client(fetchMock as unknown as typeof fetch);

    await expect(api.resolveContradiction("stack 1", "f/1", "mark_disputed")).resolves.toMatchObject({
      outcome: "resolved",
      status: "mark_disputed",
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("/api/stacks/stack%201/contradictions/f%2F1/resolve");
    expect(init.method).toBe("POST");
    const body = JSON.parse(init.body as string) as Record<string, unknown>;
    expect(body).toEqual({ status: "mark_disputed" });
    expect(Object.keys(body)).toEqual(["status"]);
  });

  it("acceptFinding posts to /findings/:id/accept with NO body at all", async () => {
    const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) =>
      reply(200, {
        outcome: "accepted",
        findingId: "f 1",
        rule: "contradicts-command",
        reason: "the lower-threat claim was kept",
        findingCount: 3,
        acceptedCount: 1,
        message: "accepted 1 of 3",
      }),
    );
    const api = client(fetchMock as unknown as typeof fetch);

    await expect(api.acceptFinding("stack-1", "f 1")).resolves.toMatchObject({
      outcome: "accepted",
      acceptedCount: 1,
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("/api/stacks/stack-1/findings/f%201/accept");
    expect(init.method).toBe("POST");
    // `{}` is a body; the contract asks for none. The transport must send nothing.
    expect(init.body).toBeUndefined();
    expect((init.headers as Record<string, string>)["content-type"]).toBeUndefined();
  });

  it("listContradictionBlocks defaults to status=open and honours the chosen status", async () => {
    const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => reply(200, []));
    const api = client(fetchMock as unknown as typeof fetch);

    await api.listContradictionBlocks("stack-1");
    await api.listContradictionBlocks("stack-1", "justified");

    expect(fetchMock).toHaveBeenCalledTimes(2);
    const [defaultUrl, defaultInit] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(defaultUrl).toBe("/api/stacks/stack-1/contradiction-blocks?status=open");
    expect(defaultInit.method).toBe("GET");
    expect(defaultInit.body).toBeUndefined();
    const [chosenUrl] = fetchMock.mock.calls[1] as [string, RequestInit];
    expect(chosenUrl).toBe("/api/stacks/stack-1/contradiction-blocks?status=justified");
  });

  it("resolveContradictionBlock posts exactly {resolution, reason, actor} to the encoded token path", async () => {
    const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) =>
      reply(200, {
        outcome: "resolved",
        token: "tok/en 1",
        findingId: "f-1",
        status: "justified",
        reason: "checked by hand",
        note: null,
        resolvedAt: "2026-01-02T00:00:00.000Z",
        message: "block tok/en 1 justified",
      }),
    );
    const api = client(fetchMock as unknown as typeof fetch);

    await expect(
      api.resolveContradictionBlock("stack-1", "tok/en 1", {
        resolution: "justified",
        reason: "checked by hand",
        actor: "ana",
      }),
    ).resolves.toMatchObject({ token: "tok/en 1", status: "justified" });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("/api/stacks/stack-1/contradiction-blocks/tok%2Fen%201/resolve");
    expect(init.method).toBe("POST");
    const body = JSON.parse(init.body as string) as Record<string, unknown>;
    expect(body).toEqual({ resolution: "justified", reason: "checked by hand", actor: "ana" });
    expect(Object.keys(body).sort()).toEqual(["actor", "reason", "resolution"]);
  });
});

/**
 * WHY THESE ASSERTIONS
 *
 * The backend on the other side of these routes answers `{detail: "<msg>"}` on 404/409 and
 * `{detail: [{type, loc, msg, input}]}` on 422 — FastAPI's envelope, not the `{error: {code,
 * message}}` one the rest of this client reads. Without a detail-aware mapper a 409 "finding is
 * already resolved" reaches the screen as `request failed with 409`, which tells a person
 * nothing about what happened.
 *
 * The narrowing is the other half of the rule: the mapper belongs to the five contradiction
 * calls ONLY. Every other route keeps `errorFrom`'s copy byte-identical, so a 404 `{detail}`
 * on a sibling call is asserted to still take the old path.
 */
describe("contradiction errors carry the backend's detail (S17)", () => {
  const reply = (status: number, body: unknown) =>
    new Response(JSON.stringify(body), {
      status,
      headers: { "content-type": "application/json" },
    });

  async function caught(promise: Promise<unknown>): Promise<ApiError> {
    try {
      await promise;
    } catch (error) {
      if (error instanceof ApiError) return error;
      throw error;
    }
    throw new Error("expected the call to reject");
  }

  it("surfaces a 404 detail string verbatim on listContradictions", async () => {
    const fetchMock = vi.fn(async () =>
      reply(404, { detail: "Stack 'stack-1' not found" }),
    );
    const api = client(fetchMock as unknown as typeof fetch);

    const error = await caught(api.listContradictions("stack-1"));
    expect(error.status).toBe(404);
    expect(error.message).toBe("Stack 'stack-1' not found");
    expect(error.code).toBeUndefined();
  });

  it("surfaces a 409 detail string verbatim on resolveContradiction", async () => {
    const fetchMock = vi.fn(async () =>
      reply(409, { detail: "finding 'f-1' is already resolved" }),
    );
    const api = client(fetchMock as unknown as typeof fetch);

    const error = await caught(api.resolveContradiction("stack-1", "f-1", "keep_both"));
    expect(error.status).toBe(409);
    expect(error.message).toBe("finding 'f-1' is already resolved");
    expect(error.code).toBeUndefined();
  });

  it("surfaces the first 422 detail entry's msg", async () => {
    const fetchMock = vi.fn(async () =>
      reply(422, {
        detail: [
          {
            type: "value_error",
            loc: ["body", "reason"],
            msg: "Value error, reason must not be blank",
            input: "",
          },
          {
            type: "literal_error",
            loc: ["body", "resolution"],
            msg: "Input should be 'justified' or 'rejected'",
            input: "maybe",
          },
        ],
      }),
    );
    const api = client(fetchMock as unknown as typeof fetch);

    const error = await caught(
      api.resolveContradictionBlock("stack-1", "tok-1", {
        resolution: "justified",
        reason: "   ",
        actor: "ana",
      }),
    );
    expect(error.status).toBe(422);
    expect(error.message).toBe("Value error, reason must not be blank");
  });

  it("surfaces a 422 literal_error msg on resolveContradiction", async () => {
    const fetchMock = vi.fn(async () =>
      reply(422, {
        detail: [
          {
            type: "literal_error",
            loc: ["body", "status"],
            msg: "Input should be 'keep_both', 'mark_disputed', 'supersede', 'reject_claim', 'request_more_evidence' or 'human_review'",
            input: "nope",
          },
        ],
      }),
    );
    const api = client(fetchMock as unknown as typeof fetch);

    const error = await caught(api.resolveContradiction("stack-1", "f-1", "keep_both"));
    expect(error.status).toBe(422);
    expect(error.message).toBe(
      "Input should be 'keep_both', 'mark_disputed', 'supersede', 'reject_claim', 'request_more_evidence' or 'human_review'",
    );
  });

  it("surfaces a 404 detail string on acceptFinding too", async () => {
    const fetchMock = vi.fn(async () => reply(404, { detail: "block 'tok-1' not found" }));
    const api = client(fetchMock as unknown as typeof fetch);

    const error = await caught(api.acceptFinding("stack-1", "f-1"));
    expect(error.status).toBe(404);
    expect(error.message).toBe("block 'tok-1' not found");
  });

  it("falls back to the shared formatter for the chat-style error envelope", async () => {
    const fetchMock = vi.fn(async () =>
      reply(404, { error: "not_found", message: "from the error envelope" }),
    );
    const api = client(fetchMock as unknown as typeof fetch);

    const error = await caught(api.listContradictions("stack-1"));
    expect(error.status).toBe(404);
    expect(error.code).toBe("not_found");
    expect(error.message).toBe("from the error envelope");
  });

  it("falls back when detail is blank, empty or not the expected shape", async () => {
    const cases: Array<[number, unknown, string]> = [
      [409, { detail: "   " }, "request failed with 409"],
      [422, { detail: [] }, "request failed with 422"],
      [404, { detail: 7 }, "request failed with 404"],
      [409, { error: { code: "job_changed", message: "from ingest envelope" } }, "request failed with 409"],
    ];
    for (const [status, body, expected] of cases) {
      const fetchMock = vi.fn(async () => reply(status, body));
      const api = client(fetchMock as unknown as typeof fetch);
      const error = await caught(api.listContradictions("stack-1"));
      expect(error.status).toBe(status);
      expect(error.message).toBe(expected);
    }
  });

  it("keeps the status-only message when the body is not JSON", async () => {
    const fetchMock = vi.fn(async () => new Response("not json", { status: 404 }));
    const api = client(fetchMock as unknown as typeof fetch);

    const error = await caught(api.listContradictions("stack-1"));
    expect(error.status).toBe(404);
    expect(error.message).toBe("request failed with 404");
  });

  it("leaves every other route on the shared mapper: a 404 detail string stays generic", async () => {
    // The detail-aware mapping belongs to the contradiction calls only. A sibling read that
    // receives the same FastAPI body keeps the copy it always had.
    const fetchMock = vi.fn(async () => reply(404, { detail: "Stack 'x' not found" }));
    const api = client(fetchMock as unknown as typeof fetch);

    const error = await caught(api.listStackIds());
    expect(error.status).toBe(404);
    expect(error.message).toBe("request failed with 404");
  });
});
