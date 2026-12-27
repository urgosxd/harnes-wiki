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
 *  - R2's body is `{status}` and NOTHING else for the six statuses the contract published —
 *    a stray key is a rejected request — and `{status, reason, actor, refutedBy?}` only for the
 *    PROVISIONAL `refuted` status, with `refutedBy` present only when the caller supplied it;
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
 * `refuted` is the PROVISIONAL seventh resolve status (S2): the body grows three optional keys
 * `{status, reason?, actor?, refutedBy?}` while the six statuses the contract already published
 * must keep sending exactly `{status}` — an added key there is a rejected request. `refutedBy` is
 * a SUBSET of the finding's affected relationships, so it is absent for a single affected edge
 * (the backend defaults to that one) and required for two or more: sending it when the caller did
 * not name it would retire edges nobody chose.
 *
 * The refusals for this route are 409 and 422 envelopes, and a 422 can carry a plain string
 * `detail` (a domain refusal, not Fastify's field array): the contradiction routes surface both
 * without widening the shared mapper the entity-override routes rely on.
 */
describe("refuted resolve: the provisional seventh status (S2)", () => {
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

  const REASON = "las dos afirmaciones se retiraron";
  const ACTOR = "ana";
  const REFUTED_200 = {
    outcome: "resolved",
    findingId: "f/1",
    status: "refuted",
    reason: REASON,
    resolvedAt: "2026-01-02T00:00:00.000Z",
    message: "finding f/1 refuted",
    refutedRelationshipIds: ["rel-1"],
  };

  it("posts {status, reason, actor} with NO refutedBy for a single affected edge", async () => {
    const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => reply(200, REFUTED_200));
    const api = client(fetchMock as unknown as typeof fetch);

    await expect(
      api.resolveContradiction("stack 1", "f/1", { status: "refuted", reason: REASON, actor: ACTOR }),
    ).resolves.toMatchObject({ status: "refuted", refutedRelationshipIds: ["rel-1"] });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("/api/stacks/stack%201/contradictions/f%2F1/resolve");
    expect(init.method).toBe("POST");
    const body = JSON.parse(init.body as string) as Record<string, unknown>;
    expect(body).toEqual({ status: "refuted", reason: REASON, actor: ACTOR });
    expect(Object.keys(body)).toEqual(["status", "reason", "actor"]);
  });

  it("posts {status, reason, actor, refutedBy} in that key order for two or more affected edges", async () => {
    const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) =>
      reply(200, { ...REFUTED_200, refutedRelationshipIds: ["rel-1", "rel-2"] }),
    );
    const api = client(fetchMock as unknown as typeof fetch);

    await expect(
      api.resolveContradiction("stack-1", "f-1", {
        status: "refuted",
        reason: REASON,
        actor: ACTOR,
        refutedBy: ["rel-1", "rel-2"],
      }),
    ).resolves.toMatchObject({ refutedRelationshipIds: ["rel-1", "rel-2"] });

    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("/api/stacks/stack-1/contradictions/f-1/resolve");
    const body = JSON.parse(init.body as string) as Record<string, unknown>;
    expect(body).toEqual({
      status: "refuted",
      reason: REASON,
      actor: ACTOR,
      refutedBy: ["rel-1", "rel-2"],
    });
    expect(Object.keys(body)).toEqual(["status", "reason", "actor", "refutedBy"]);
  });

  it("still sends exactly {status} for each of the six statuses the contract published", async () => {
    const SIX = [
      "keep_both",
      "mark_disputed",
      "supersede",
      "reject_claim",
      "request_more_evidence",
      "human_review",
    ] as const;
    for (const status of SIX) {
      const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) =>
        reply(200, { outcome: "resolved", findingId: "f-1", status, message: "ok" }),
      );
      const api = client(fetchMock as unknown as typeof fetch);

      await api.resolveContradiction("stack-1", "f-1", status);

      const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
      expect(url).toBe("/api/stacks/stack-1/contradictions/f-1/resolve");
      const body = JSON.parse(init.body as string) as Record<string, unknown>;
      expect(body).toEqual({ status });
      expect(Object.keys(body)).toEqual(["status"]);
    }
  });

  it("surfaces a 422 detail string verbatim on a refuted resolve", async () => {
    const said = "refutedBy must be a subset of the finding's affected relationships";
    const fetchMock = vi.fn(async () => reply(422, { detail: said }));
    const api = client(fetchMock as unknown as typeof fetch);

    const error = await caught(
      api.resolveContradiction("stack-1", "f-1", {
        status: "refuted",
        reason: REASON,
        actor: ACTOR,
        refutedBy: ["rel-9"],
      }),
    );
    expect(error.status).toBe(422);
    expect(error.message).toBe(said);
    expect(error.code).toBeUndefined();
  });

  it("surfaces a 409 detail string verbatim on a refuted resolve", async () => {
    const said = "finding 'f-1' is already resolved";
    const fetchMock = vi.fn(async () => reply(409, { detail: said }));
    const api = client(fetchMock as unknown as typeof fetch);

    const error = await caught(
      api.resolveContradiction("stack-1", "f-1", { status: "refuted", reason: REASON, actor: ACTOR }),
    );
    expect(error.status).toBe(409);
    expect(error.message).toBe(said);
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

/**
 * WHY THESE ASSERTIONS
 *
 * The entity-override surface (S6) rides the same transport as the contradiction actions, and
 * each call has a fact that can break silently:
 *
 *  - `listRelationships` sends `include_retired` ONLY when the caller named it, and always as
 *    the lowercase literal `true`/`false` the backend validates;
 *  - `listStackDocuments` (named so it does not shadow the existing `listDocuments`) is a bare
 *    GET of the Stack's documents with no query and no body;
 *  - retire sends ONLY `{reason, actor}` and both supersede calls send ONLY
 *    `{supersededBy, reason, actor}` — a stray key is a rejected request;
 *  - every id travels as ONE percent-encoded path segment;
 *  - every response goes through the tolerant readers of `relationships.ts`, so a garbage 200
 *    answers an empty list rather than a throw;
 *  - the detail-aware mapper is now shared: 404/409 `{detail}` and 422 `{detail:[...]}` surface
 *    the backend's sentence, and every other envelope still falls through to `errorFrom`.
 */
describe("entity override actions (S6)", () => {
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

  const RELATIONSHIP = {
    relationshipId: "rel1",
    fromEntityId: "e1",
    toEntityId: "e2",
    fromLabel: null,
    toLabel: null,
    type: "depends_on",
    polarity: "positive",
    modality: "asserted",
    retiredAt: null,
    supersededBy: null,
  };

  const DOCUMENT = {
    id: "doc1",
    stack_id: "s1",
    filename: "informe.md",
    size_bytes: 10,
    content_type: "text/markdown",
    source_hash: "h1",
    truncated: false,
    original_length: 10,
    ingested_at: "2026-01-01T00:00:00.000Z",
    audit: {},
  };

  it("listRelationships omits include_retired when no second argument is given", async () => {
    const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) =>
      reply(200, { relationships: [RELATIONSHIP] }),
    );
    const api = client(fetchMock as unknown as typeof fetch);

    await expect(api.listRelationships("stack 1")).resolves.toEqual([RELATIONSHIP]);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("/api/stacks/stack%201/relationships");
    expect(url.includes("?")).toBe(false);
    expect(init.method).toBe("GET");
    expect(init.body).toBeUndefined();
    expect((init.headers as Record<string, string>)["content-type"]).toBeUndefined();
  });

  it("listRelationships sends include_retired=true and =false as lowercase literals", async () => {
    const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) =>
      reply(200, { relationships: [] }),
    );
    const api = client(fetchMock as unknown as typeof fetch);

    await api.listRelationships("stack-1", true);
    await api.listRelationships("stack-1", false);

    expect(fetchMock).toHaveBeenCalledTimes(2);
    const [trueUrl, trueInit] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(trueUrl).toBe("/api/stacks/stack-1/relationships?include_retired=true");
    expect(trueInit.method).toBe("GET");
    expect(trueInit.body).toBeUndefined();
    const [falseUrl] = fetchMock.mock.calls[1] as [string, RequestInit];
    expect(falseUrl).toBe("/api/stacks/stack-1/relationships?include_retired=false");
  });

  it("listStackDocuments reads GET /stacks/:stackId/documents with the segment encoded", async () => {
    const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) =>
      reply(200, [DOCUMENT]),
    );
    const api = client(fetchMock as unknown as typeof fetch);

    await expect(api.listStackDocuments("stack/with space")).resolves.toEqual([DOCUMENT]);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("/api/stacks/stack%2Fwith%20space/documents");
    expect(url.includes("?")).toBe(false);
    expect(init.method).toBe("GET");
    expect(init.body).toBeUndefined();
    expect((init.headers as Record<string, string>)["content-type"]).toBeUndefined();
  });

  it("listRelationships parses through the tolerant reader instead of indexing wire keys", async () => {
    const fetchMock = vi.fn(async () =>
      reply(200, {
        relationships: [{ ...RELATIONSHIP, type: "teleports_to", extraKey: "ignored" }],
      }),
    );
    const api = client(fetchMock as unknown as typeof fetch);

    const rows = await api.listRelationships("stack-1");
    // The unknown token is preserved verbatim (an opaque field, not a closed enum), while a key
    // the contract does not carry is dropped by the reader: proof the body went through it.
    expect(rows).toEqual([{ ...RELATIONSHIP, type: "teleports_to" }]);
    expect("extraKey" in (rows[0] ?? {})).toBe(false);
  });

  it("retireRelationship posts ONLY {reason, actor} to the encoded relationship path", async () => {
    const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) =>
      reply(200, {
        outcome: "retired",
        relationshipId: "rel/en 1",
        from: "a",
        to: "b",
        type: "depends_on",
        polarity: "positive",
        modality: "asserted",
        retiredAt: "2026-01-02T00:00:00.000Z",
        message: "relationship rel/en 1 retired",
      }),
    );
    const api = client(fetchMock as unknown as typeof fetch);

    await expect(
      api.retireRelationship("stack-1", "rel/en 1", { reason: "stale", actor: "ana" }),
    ).resolves.toMatchObject({ outcome: "retired", relationshipId: "rel/en 1" });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("/api/stacks/stack-1/relationships/rel%2Fen%201/retire");
    expect(init.method).toBe("POST");
    expect((init.headers as Record<string, string>)["content-type"]).toBe("application/json");
    const body = JSON.parse(init.body as string) as Record<string, unknown>;
    expect(body).toEqual({ reason: "stale", actor: "ana" });
    expect(Object.keys(body).sort()).toEqual(["actor", "reason"]);
  });

  it("supersedeRelationship posts ONLY {supersededBy, reason, actor} to the encoded path", async () => {
    const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) =>
      reply(200, {
        outcome: "superseded",
        relationshipId: "rel/en 1",
        supersededBy: "rel2",
        supersededAt: "2026-01-02T00:00:00.000Z",
        message: "relationship rel/en 1 superseded",
      }),
    );
    const api = client(fetchMock as unknown as typeof fetch);

    await expect(
      api.supersedeRelationship("stack 1", "rel/en 1", {
        supersededBy: "rel2",
        reason: "replaced",
        actor: "ana",
      }),
    ).resolves.toMatchObject({ outcome: "superseded", supersededBy: "rel2" });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("/api/stacks/stack%201/relationships/rel%2Fen%201/supersede");
    expect(init.method).toBe("POST");
    expect((init.headers as Record<string, string>)["content-type"]).toBe("application/json");
    const body = JSON.parse(init.body as string) as Record<string, unknown>;
    expect(body).toEqual({ supersededBy: "rel2", reason: "replaced", actor: "ana" });
    expect(Object.keys(body).sort()).toEqual(["actor", "reason", "supersededBy"]);
  });

  it("supersedeDocument posts ONLY {supersededBy, reason, actor} to the encoded document path", async () => {
    const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) =>
      reply(200, {
        outcome: "superseded",
        documentId: "doc/word space",
        supersededBy: "doc2",
        supersededAt: "2026-01-02T00:00:00.000Z",
        message: "document doc/word space superseded",
      }),
    );
    const api = client(fetchMock as unknown as typeof fetch);

    await expect(
      api.supersedeDocument("stack 1", "doc/word space", {
        supersededBy: "doc2",
        reason: "replaced",
        actor: "ana",
      }),
    ).resolves.toMatchObject({ outcome: "superseded", documentId: "doc/word space" });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("/api/stacks/stack%201/documents/doc%2Fword%20space/supersede");
    expect(init.method).toBe("POST");
    expect((init.headers as Record<string, string>)["content-type"]).toBe("application/json");
    const body = JSON.parse(init.body as string) as Record<string, unknown>;
    expect(body).toEqual({ supersededBy: "doc2", reason: "replaced", actor: "ana" });
    expect(Object.keys(body).sort()).toEqual(["actor", "reason", "supersededBy"]);
  });

  it("surfaces a 409 detail sentence verbatim on retireRelationship", async () => {
    const fetchMock = vi.fn(async () =>
      reply(409, { detail: "relationship 'rel1' is already retired" }),
    );
    const api = client(fetchMock as unknown as typeof fetch);

    const error = await caught(
      api.retireRelationship("stack-1", "rel1", { reason: "stale", actor: "ana" }),
    );
    expect(error.status).toBe(409);
    expect(error.message).toBe("relationship 'rel1' is already retired");
    expect(error.code).toBeUndefined();
  });

  it("surfaces a 404 detail sentence verbatim on listRelationships", async () => {
    const fetchMock = vi.fn(async () => reply(404, { detail: "Stack 'stack-1' not found" }));
    const api = client(fetchMock as unknown as typeof fetch);

    const error = await caught(api.listRelationships("stack-1"));
    expect(error.status).toBe(404);
    expect(error.message).toBe("Stack 'stack-1' not found");
    expect(error.code).toBeUndefined();
  });

  it("surfaces the first 422 detail entry's msg when listRelationships is refused", async () => {
    const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) =>
      reply(422, {
        detail: [
          {
            type: "bool_parsing",
            loc: ["query", "include_retired"],
            msg: "Input should be a valid boolean, unable to interpret input",
            input: "maybe",
          },
        ],
      }),
    );
    const api = client(fetchMock as unknown as typeof fetch);

    const error = await caught(api.listRelationships("stack-1", true));
    expect(error.status).toBe(422);
    expect(error.message).toBe("Input should be a valid boolean, unable to interpret input");
    expect(error.code).toBeUndefined();
    // The request the refusal answers is still the contract's: one GET, no body.
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("/api/stacks/stack-1/relationships?include_retired=true");
    expect(init.method).toBe("GET");
  });

  it("surfaces the first 422 detail entry's msg on supersedeRelationship", async () => {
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
            type: "missing",
            loc: ["body", "actor"],
            msg: "Field required",
          },
        ],
      }),
    );
    const api = client(fetchMock as unknown as typeof fetch);

    const error = await caught(
      api.supersedeRelationship("stack-1", "rel1", {
        supersededBy: "rel2",
        reason: "   ",
        actor: "ana",
      }),
    );
    expect(error.status).toBe(422);
    expect(error.message).toBe("Value error, reason must not be blank");
  });

  it("a generic 500 error envelope still maps through errorFrom", async () => {
    const fetchMock = vi.fn(async () =>
      reply(500, { error: "ingest_service_error", message: "the wiki refused the call" }),
    );
    const api = client(fetchMock as unknown as typeof fetch);

    const error = await caught(
      api.supersedeDocument("stack-1", "doc1", {
        supersededBy: "doc2",
        reason: "replaced",
        actor: "ana",
      }),
    );
    expect(error.status).toBe(500);
    expect(error.code).toBe("ingest_service_error");
    expect(error.message).toBe("the wiki refused the call");
  });

  it("a garbage 200 on the listings answers an empty list instead of throwing", async () => {
    const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => reply(200, { nope: 1 }));
    const api = client(fetchMock as unknown as typeof fetch);

    await expect(api.listRelationships("stack-1")).resolves.toEqual([]);
    await expect(api.listStackDocuments("stack-1")).resolves.toEqual([]);
  });
});

/**
 * WHY THESE ASSERTIONS
 *
 * `updateDocumentSource` is the one call whose body is a FILE, and the shared `json()` helper only
 * treats a `Blob` as raw — a `FormData` would be stringified to `{}` and the upload would arrive
 * empty. So the facts that can break silently are:
 *
 *  - the request is a `PUT` to `/stacks/:stackId/documents/:documentId` with BOTH ids percent-encoded
 *    into their own path segment (never a query string);
 *  - the body is a real `FormData` holding exactly ONE field named `file` with the sent File
 *    (name and bytes) — no `reason`, no `actor`;
 *  - NO `content-type` header is set by hand: the runtime must add the multipart boundary itself;
 *  - the 200 body is read through the tolerant reader in `relationships.ts`, so an absent or
 *    mis-typed `retiredEdges` answers `[]` and a garbage 200 answers a renderable result instead
 *    of throwing over one unreadable row;
 *  - every refusal (S1.2) reaches the caller with the backend's own `code`, `detail` and, when the
 *    envelope carries it, `existingDocumentId` — the UI maps codes to copy at T4, so dropping the
 *    code here would leave it guessing from the status alone;
 *  - and none of that touches `detailErrorFrom`: the five contradiction calls and the entity
 *    override calls keep their byte-identical mapping (`code === undefined`).
 */
describe("document source update (S5)", () => {
  const reply = (status: number, body: unknown): Response =>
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

  /**
   * A `File` the transport's `FormData` accepts.
   *
   * This jsdom environment mixes realms: the global `FormData` is Node's while the global `File`
   * is jsdom's, and jsdom's `File` is not a Blob Node's `FormData` accepts — appending it yields
   * the string "[object File]" and the bytes are lost. Node's own `File` is the realm the
   * transport's FormData lives in (the relation a browser gives us natively), so the file is built
   * by round-tripping one part through a FormData; then the stub body can be asserted for the
   * file's name, type and bytes.
   */
  async function shapeFile(): Promise<File> {
    const seed = new FormData();
    const blank = await new Response("# informe\n\ncontenido", {
      headers: { "content-type": "text/markdown" },
    }).blob();
    seed.append("file", blank, "informe.md");
    return seed.get("file") as unknown as File;
  }

  /** One refusal for this call: the stub answers `status`/`body` and the error is returned. */
  async function refused(status: number, body: unknown): Promise<ApiError> {
    const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => reply(status, body));
    const api = client(fetchMock as unknown as typeof fetch);
    return caught(api.updateDocumentSource("stack-1", "doc-1", await shapeFile()));
  }

  it("PUTs one multipart field `file` to the encoded stack/document path and sets no content-type", async () => {
    const seen: Array<[string, RequestInit]> = [];
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      seen.push([url, init ?? {}]);
      return reply(200, { documentId: "doc/1 2", sourceHash: "h1", chunks: 3, retiredEdges: [] });
    });
    const api = client(fetchMock as unknown as typeof fetch);
    const file = await shapeFile();

    await api.updateDocumentSource("stack/with space", "doc/1 2", file);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = seen[0] as [string, RequestInit];
    expect(url).toBe("/api/stacks/stack%2Fwith%20space/documents/doc%2F1%202");
    expect(url.includes("?")).toBe(false);
    expect(init.method).toBe("PUT");

    // The body is a FormData, not `{}`: the file must travel as multipart bytes.
    const body = init.body as FormData;
    expect(body).toBeInstanceOf(FormData);
    // Exactly ONE field, named `file`: no `reason`, no `actor` (the act sets them server-side).
    expect([...body.keys()]).toEqual(["file"]);
    // The field holds the SENT File itself, not the string "[object File]": the transport does
    // not stringify the body, it hands the FormData to fetch untouched.
    const sent = body.get("file") as File;
    expect(sent).toBe(file);
    expect(sent.name).toBe("informe.md");
    expect(sent.type).toBe("text/markdown");
    expect(await sent.text()).toBe("# informe\n\ncontenido");

    // `content-type` is left to the runtime, which adds the multipart boundary itself.
    const headers = init.headers as Record<string, string>;
    expect(Object.keys(headers).map((key) => key.toLowerCase())).not.toContain("content-type");
    expect(headers["x-user-id"]).toBe("u");
  });

  it("resolves a 200 into the typed result, with `retiredEdges: []` when nothing was retired", async () => {
    const fetchMock = vi.fn(async () =>
      reply(200, { documentId: "doc-1", sourceHash: "a".repeat(64), chunks: 4, retiredEdges: [] }),
    );
    const api = client(fetchMock as unknown as typeof fetch);

    await expect(api.updateDocumentSource("stack-1", "doc-1", await shapeFile())).resolves.toEqual({
      documentId: "doc-1",
      sourceHash: "a".repeat(64),
      chunks: 4,
      retiredEdges: [],
    });
  });

  it("keeps every retired edge verbatim, with null and non-null polarity/modality", async () => {
    const edges = [
      { from: "e1", to: "e2", type: "depends_on", polarity: "positive", modality: "asserted" },
      { from: "e2", to: "e3", type: "mentions", polarity: null, modality: null },
      { from: "e3", to: "e4", type: "teleports_to", polarity: "negative", modality: null },
    ];
    const fetchMock = vi.fn(async () =>
      reply(200, { documentId: "doc-1", sourceHash: "h1", chunks: 2, retiredEdges: edges }),
    );
    const api = client(fetchMock as unknown as typeof fetch);

    await expect(api.updateDocumentSource("stack-1", "doc-1", await shapeFile())).resolves.toEqual({
      documentId: "doc-1",
      sourceHash: "h1",
      chunks: 2,
      retiredEdges: edges,
    });
  });

  it("reads `retiredEdges` as [] when the key is absent or not an array", async () => {
    const cases: unknown[] = [
      { documentId: "doc-1", sourceHash: "h1", chunks: 1 },
      { documentId: "doc-1", sourceHash: "h1", chunks: 1, retiredEdges: "nope" },
      { documentId: "doc-1", sourceHash: "h1", chunks: 1, retiredEdges: null },
    ];
    for (const body of cases) {
      const fetchMock = vi.fn(async () => reply(200, body));
      const api = client(fetchMock as unknown as typeof fetch);
      await expect(api.updateDocumentSource("stack-1", "doc-1", await shapeFile())).resolves.toEqual({
        documentId: "doc-1",
        sourceHash: "h1",
        chunks: 1,
        retiredEdges: [],
      });
    }
  });

  it("goes through the tolerant reader: extra keys dropped, unreadable edges skipped, absent polarity/modality as null", async () => {
    const fetchMock = vi.fn(async () =>
      reply(200, {
        documentId: "doc-1",
        sourceHash: "h1",
        chunks: 1,
        extraTopLevel: "ignored",
        retiredEdges: [
          {
            from: "e1",
            to: "e2",
            type: "depends_on",
            polarity: null,
            modality: "asserted",
            extraEdge: 1,
          },
          // No `from`: this row cannot be rendered as an edge and is skipped.
          { to: "e3", type: "mentions", polarity: "positive", modality: "asserted" },
          // A round trip through the wire with the nullable keys omitted entirely.
          { from: "e3", to: "e4", type: "mentions" },
          "not-an-object",
        ],
      }),
    );
    const api = client(fetchMock as unknown as typeof fetch);

    await expect(api.updateDocumentSource("stack-1", "doc-1", await shapeFile())).resolves.toEqual({
      documentId: "doc-1",
      sourceHash: "h1",
      chunks: 1,
      retiredEdges: [
        { from: "e1", to: "e2", type: "depends_on", polarity: null, modality: "asserted" },
        { from: "e3", to: "e4", type: "mentions", polarity: null, modality: null },
      ],
    });
  });

  it("a 200 body this build cannot read still answers a renderable result instead of throwing", async () => {
    const fetchMock = vi.fn(async () => reply(200, { nope: 1 }));
    const api = client(fetchMock as unknown as typeof fetch);

    await expect(api.updateDocumentSource("stack-1", "doc-1", await shapeFile())).resolves.toEqual({
      documentId: "",
      sourceHash: "",
      chunks: 0,
      retiredEdges: [],
    });
  });

  it("401 reports the rejected credential and reads the envelope's code and detail", async () => {
    const onUnauthorized = vi.fn();
    const fetchMock = vi.fn(async () =>
      reply(401, { detail: "authentication required", code: "unauthorized" }),
    );
    const api = new ApiClient({
      baseUrl: "/api",
      headers: () => ({ "x-user-id": "u" }),
      fetchImpl: fetchMock as unknown as typeof fetch,
      onUnauthorized,
    });

    const error = await caught(api.updateDocumentSource("stack-1", "doc-1", await shapeFile()));
    expect(error).toMatchObject({
      status: 401,
      code: "unauthorized",
      message: "authentication required",
    });
    expect(onUnauthorized).toHaveBeenCalledTimes(1);
  });

  it("404 stack_not_found surfaces the envelope's code and detail", async () => {
    const error = await refused(404, {
      detail: "Stack 'stack-1' not found",
      code: "stack_not_found",
    });
    expect(error).toMatchObject({
      status: 404,
      code: "stack_not_found",
      message: "Stack 'stack-1' not found",
    });
    expect(error.existingDocumentId).toBeUndefined();
  });

  it("404 document_not_found surfaces the envelope's code and detail", async () => {
    const error = await refused(404, {
      detail: "document 'doc-1' not found in Stack 'stack-1'",
      code: "document_not_found",
    });
    expect(error).toMatchObject({
      status: 404,
      code: "document_not_found",
      message: "document 'doc-1' not found in Stack 'stack-1'",
    });
  });

  it("409 already_superseded surfaces the envelope's code and detail", async () => {
    const error = await refused(409, {
      detail: "document 'doc-1' is already superseded",
      code: "already_superseded",
    });
    expect(error).toMatchObject({
      status: 409,
      code: "already_superseded",
      message: "document 'doc-1' is already superseded",
    });
    expect(error.existingDocumentId).toBeUndefined();
  });

  it("409 extension_mismatch surfaces the envelope's code and detail", async () => {
    const error = await refused(409, {
      detail: "the file extension '.txt' does not match the document's '.md'",
      code: "extension_mismatch",
    });
    expect(error).toMatchObject({
      status: 409,
      code: "extension_mismatch",
      message: "the file extension '.txt' does not match the document's '.md'",
    });
  });

  it("409 hash_conflict carries the code, the detail and existingDocumentId", async () => {
    const error = await refused(409, {
      detail: "these bytes already source document 'doc-2'",
      code: "hash_conflict",
      existingDocumentId: "doc-2",
    });
    expect(error).toMatchObject({
      status: 409,
      code: "hash_conflict",
      message: "these bytes already source document 'doc-2'",
    });
    expect(error.existingDocumentId).toBe("doc-2");
  });

  it("400 invalid_file surfaces the envelope's code and detail", async () => {
    const error = await refused(400, {
      detail: "the multipart form body was malformed",
      code: "invalid_file",
    });
    expect(error).toMatchObject({
      status: 400,
      code: "invalid_file",
      message: "the multipart form body was malformed",
    });
  });

  it("422 invalid_file surfaces the envelope's code and detail", async () => {
    const error = await refused(422, {
      detail: "the request carries no `file` part",
      code: "invalid_file",
    });
    expect(error).toMatchObject({
      status: 422,
      code: "invalid_file",
      message: "the request carries no `file` part",
    });
  });

  it("422 pydantic array keeps the first entry's msg (malformed path UUIDs)", async () => {
    const error = await refused(422, {
      detail: [
        {
          type: "uuid_parsing",
          loc: ["path", "documentId"],
          msg: "Input should be a valid UUID, invalid character: found 'd'",
          input: "doc-1",
        },
        {
          type: "uuid_parsing",
          loc: ["path", "stackId"],
          msg: "Input should be a valid UUID",
          input: "stack-1",
        },
      ],
    });
    expect(error).toMatchObject({
      status: 422,
      code: undefined,
      message: "Input should be a valid UUID, invalid character: found 'd'",
    });
  });

  it("422 pydantic array does not lose a code the envelope also carries", async () => {
    const error = await refused(422, {
      detail: [
        {
          type: "uuid_parsing",
          loc: ["path", "documentId"],
          msg: "Input should be a valid UUID",
          input: "doc-1",
        },
      ],
      code: "invalid_file",
    });
    expect(error).toMatchObject({
      status: 422,
      code: "invalid_file",
      message: "Input should be a valid UUID",
    });
  });

  it("413 payload_too_large surfaces the envelope's code and detail", async () => {
    const error = await refused(413, {
      detail: "file exceeds the 5242880-byte ceiling",
      code: "payload_too_large",
    });
    expect(error).toMatchObject({
      status: 413,
      code: "payload_too_large",
      message: "file exceeds the 5242880-byte ceiling",
    });
  });

  it("502 ingest_service_error surfaces the envelope's code and detail", async () => {
    const error = await refused(502, {
      detail: "the ingest service answered 500",
      code: "ingest_service_error",
    });
    expect(error).toMatchObject({
      status: 502,
      code: "ingest_service_error",
      message: "the ingest service answered 500",
    });
  });

  it("a `{error, message}` body (the server's own local errors) still yields its code and message", async () => {
    const error = await refused(502, {
      error: "ingest_service_error",
      message: "the ingest service answered 500",
    });
    expect(error).toMatchObject({
      status: 502,
      code: "ingest_service_error",
      message: "the ingest service answered 500",
    });
  });

  it("reads the ingest envelope `{error: {code, message}}` too, instead of dropping its sentence", async () => {
    const error = await refused(400, {
      error: { code: "invalid_file", message: "the form field `file` is required" },
    });
    expect(error).toMatchObject({
      status: 400,
      code: "invalid_file",
      message: "the form field `file` is required",
    });
  });

  it("falls back to the status's own documented code when the envelope carries none", async () => {
    const cases: Array<[number, unknown, string, string]> = [
      [413, { detail: "file exceeds the configured ceiling" }, "payload_too_large", "file exceeds the configured ceiling"],
      [400, { detail: "the multipart form was malformed" }, "invalid_file", "the multipart form was malformed"],
      [502, { detail: "the ingest service failed" }, "ingest_service_error", "the ingest service failed"],
    ];
    for (const [status, body, expectedCode, expectedMessage] of cases) {
      const error = await refused(status, body);
      expect(error).toMatchObject({
        status,
        code: expectedCode,
        message: expectedMessage,
      });
    }
  });

  it("keeps the status-only message when the body carries no readable detail or message", async () => {
    const fetchMock = vi.fn(async () => new Response("not json", { status: 502 }));
    const api = client(fetchMock as unknown as typeof fetch);

    const error = await caught(api.updateDocumentSource("stack-1", "doc-1", await shapeFile()));
    expect(error).toMatchObject({
      status: 502,
      code: "ingest_service_error",
      message: "request failed with 502",
    });
  });

  it("leaves detailErrorFrom byte-identical: it still drops `code` and `existingDocumentId`", async () => {
    const fetchMock = vi.fn(async () =>
      reply(409, {
        detail: "relationship 'rel1' is already retired",
        code: "already_superseded",
        existingDocumentId: "doc-2",
      }),
    );
    const api = client(fetchMock as unknown as typeof fetch);

    const error = await caught(api.listRelationships("stack-1"));
    expect(error.status).toBe(409);
    expect(error.message).toBe("relationship 'rel1' is already retired");
    expect(error.code).toBeUndefined();
    expect(error.existingDocumentId).toBeUndefined();
  });
});

/**
 * WHY THESE ASSERTIONS
 *
 * S12 appends two fields to the SAME 200 body — `wikiSource: "updated"|"not_linked"|"unchanged"`
 * and `wikiSourceUpdated: boolean` — on every 200 (real replacement and same-hash no-op alike).
 * S13 makes the reader TOLERANT of them: the tri-state is read with the closed vocabulary (an
 * unknown token is dropped, never coerced), the boolean with the boolean helper (a non-boolean is
 * dropped), and when the string is absent but the boolean is present the reader derives the
 * tri-state once (true -> "updated", false -> "not_linked"). When BOTH are absent neither key is
 * invented: the surface then shows the neutral unknown copy instead of a made-up state.
 */
describe("document source update: the appended wiki-source fields (S12/S13)", () => {
  /** The three tokens S12 names, copied from the spec rather than read from the reader's union. */
  const WIKI_SOURCE_TOKENS = ["updated", "not_linked", "unchanged"] as const;

  const reply = (status: number, body: unknown): Response =>
    new Response(JSON.stringify(body), {
      status,
      headers: { "content-type": "application/json" },
    });

  /** A `File` in the transport's own `FormData` realm (see the S5 describe above). */
  async function shapeFile(): Promise<File> {
    const seed = new FormData();
    const blank = await new Response("# informe\n\ncontenido", {
      headers: { "content-type": "text/markdown" },
    }).blob();
    seed.append("file", blank, "informe.md");
    return seed.get("file") as unknown as File;
  }

  /** One 200 body with the two appended fields as the wire publishes them. */
  async function read200(body: unknown) {
    const fetchMock = vi.fn(async () => reply(200, body));
    const api = client(fetchMock as unknown as typeof fetch);
    return api.updateDocumentSource("stack-1", "doc-1", await shapeFile());
  }

  it("reads each of the three tokens S12 names through updateDocumentSource", async () => {
    for (const token of WIKI_SOURCE_TOKENS) {
      const result = await read200({
        documentId: "doc-1",
        sourceHash: "h1",
        chunks: 1,
        retiredEdges: [],
        wikiSourceUpdated: token === "updated",
        wikiSource: token,
      });
      expect(result.wikiSource).toBe(token);
      expect(result.wikiSourceUpdated).toBe(token === "updated");
    }
  });

  it("keeps the tri-state string authoritative when both appended fields are present", async () => {
    const result = await read200({
      documentId: "doc-1",
      sourceHash: "h1",
      chunks: 1,
      retiredEdges: [],
      wikiSourceUpdated: true,
      wikiSource: "not_linked",
    });
    expect(result.wikiSource).toBe("not_linked");
    expect(result.wikiSourceUpdated).toBe(true);
  });

  it("derives the tri-state from wikiSourceUpdated when wikiSource is absent", async () => {
    const cases: Array<[boolean, "updated" | "not_linked"]> = [
      [true, "updated"],
      [false, "not_linked"],
    ];
    for (const [flag, expected] of cases) {
      const result = await read200({
        documentId: "doc-1",
        sourceHash: "h1",
        chunks: 1,
        retiredEdges: [],
        wikiSourceUpdated: flag,
      });
      expect(result.wikiSource).toBe(expected);
      expect(result.wikiSourceUpdated).toBe(flag);
    }
  });

  it("invents neither appended key when both fields are absent", async () => {
    const result = await read200({
      documentId: "doc-1",
      sourceHash: "h1",
      chunks: 1,
      retiredEdges: [],
    });
    expect("wikiSource" in result).toBe(false);
    expect("wikiSourceUpdated" in result).toBe(false);
    expect(Object.keys(result)).toEqual(["documentId", "sourceHash", "chunks", "retiredEdges"]);
  });

  it("drops an unknown wikiSource token instead of coercing it", async () => {
    // Both appended fields unreadable: nothing is invented and neither key is written.
    const bothUnreadable = await read200({
      documentId: "doc-1",
      sourceHash: "h1",
      chunks: 1,
      retiredEdges: [],
      wikiSource: "pending",
      wikiSourceUpdated: "yes",
    });
    expect("wikiSource" in bothUnreadable).toBe(false);
    expect("wikiSourceUpdated" in bothUnreadable).toBe(false);

    // The token is dropped, so the readable boolean is what the derivation uses.
    const tokenDropped = await read200({
      documentId: "doc-1",
      sourceHash: "h1",
      chunks: 1,
      retiredEdges: [],
      wikiSource: "pending",
      wikiSourceUpdated: false,
    });
    expect(tokenDropped.wikiSource).toBe("not_linked");
    expect(tokenDropped.wikiSourceUpdated).toBe(false);
  });

  it("reads the same-hash no-op 200 as unchanged with no retired edges", async () => {
    await expect(
      read200({
        documentId: "doc-1",
        sourceHash: "f".repeat(64),
        chunks: 4,
        retiredEdges: [],
        wikiSourceUpdated: false,
        wikiSource: "unchanged",
      }),
    ).resolves.toEqual({
      documentId: "doc-1",
      sourceHash: "f".repeat(64),
      chunks: 4,
      retiredEdges: [],
      wikiSource: "unchanged",
      wikiSourceUpdated: false,
    });
  });
});

/**
 * WHY THESE ASSERTIONS
 *
 * «Recompilar» calls OUR BFF's stack compile route — `POST /stacks/:stackId/compile` — instead
 * of creating an ingest job (update-source-in-doc-row S12/S14). The facts that can break
 * silently are all on the wire:
 *
 *  - the Stack travels in the path as ONE percent-encoded segment, never as `x-stack-id`;
 *  - NO body at all (not even `{}`) and no `content-type`;
 *  - the assumed 200 `{...CompileResult, dimensions}` is read tolerantly, publishing
 *    `dimensions.source` when present and never inventing a field the payload omitted;
 *  - a `409 busy` envelope reaches the caller with status 409, code `busy` and the message
 *    verbatim, while 404, 422, 503 and 502 keep the decoding the source update already uses.
 */
describe("stack compile (update-source-in-doc-row S12/S14)", () => {
  const reply = (status: number, body: unknown): Response =>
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

  it("POSTs /stacks/<encoded stackId>/compile with NO body, no content-type and no x-stack-id", async () => {
    const seen: Array<[string, RequestInit]> = [];
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      seen.push([url, init ?? {}]);
      return reply(200, {
        compiled: true,
        status: "done",
        dimensions: { source: { status: "done", chunks: 7 } },
      });
    });
    const api = client(fetchMock as unknown as typeof fetch);

    await api.compileStack("stack/1 2");

    expect(seen).toHaveLength(1);
    const [url, init] = seen[0]!;
    expect(url).toBe("/api/stacks/stack%2F1%202/compile");
    expect(init.method).toBe("POST");
    expect(init.body).toBeUndefined();
    const headers = (init.headers ?? {}) as Record<string, string>;
    expect(headers["content-type"]).toBeUndefined();
    expect(headers["x-stack-id"]).toBeUndefined();
  });

  it("reads the 200 {...CompileResult, dimensions} answer, publishing dimensions.source when present", async () => {
    const fetchMock = vi.fn(async () =>
      reply(200, {
        compiled: true,
        status: "done",
        dimensions: { source: { status: "done", chunks: 7, requests: 2 } },
      }),
    );
    const api = client(fetchMock as unknown as typeof fetch);

    await expect(api.compileStack("s1")).resolves.toEqual({
      compiled: true,
      status: "done",
      source: { status: "done", chunks: 7, requests: 2 },
    });
  });

  it("tolerates a 200 that omits compiled, status and dimensions — never inventing fields", async () => {
    const fetchMock = vi.fn(async () => reply(200, {}));
    const api = client(fetchMock as unknown as typeof fetch);

    await expect(api.compileStack("s1")).resolves.toEqual({});
  });

  it("decodes 409 busy with status 409, code 'busy' and the message verbatim", async () => {
    const fetchMock = vi.fn(async () =>
      reply(409, { error: { code: "busy", message: "another compile is in progress" } }),
    );
    const api = client(fetchMock as unknown as typeof fetch);

    const error = await caught(api.compileStack("s1"));
    expect(error).toMatchObject({
      status: 409,
      code: "busy",
      message: "another compile is in progress",
    });
  });

  it("keeps the existing decoding for 404, 422, 503 and 502", async () => {
    const cases: Array<{
      status: number;
      body: unknown;
      code: string | undefined;
      message: string;
    }> = [
      {
        status: 404,
        body: { detail: "Stack 's1' not found", code: "stack_not_found" },
        code: "stack_not_found",
        message: "Stack 's1' not found",
      },
      {
        status: 422,
        body: { detail: [{ type: "string_type", loc: ["query", "stackId"], msg: "bad" }] },
        code: undefined,
        message: "bad",
      },
      {
        status: 503,
        body: { detail: "the compile service is restarting" },
        code: undefined,
        message: "the compile service is restarting",
      },
      {
        status: 502,
        body: { error: "ingest_service_error", message: "the ingest service answered 500" },
        code: "ingest_service_error",
        message: "the ingest service answered 500",
      },
    ];
    for (const entry of cases) {
      const fetchMock = vi.fn(async () => reply(entry.status, entry.body));
      const api = client(fetchMock as unknown as typeof fetch);
      const error = await caught(api.compileStack("s1"));
      expect(error.status).toBe(entry.status);
      expect(error.code).toBe(entry.code);
      expect(error.message).toBe(entry.message);
    }
  });
});

describe("probe T3: compileStack carries only the client's own headers (S12/S13/S14)", () => {
  it("sends no content-type, no x-stack-id and no x-api-key on the body-less compile", async () => {
    const seen: Array<[string, RequestInit]> = [];
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      seen.push([url, init ?? {}]);
      return new Response(JSON.stringify({ compiled: true }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    });
    const api = new ApiClient({
      headers: () => ({ authorization: "Bearer t" }),
      fetchImpl: fetchMock as unknown as typeof fetch,
    });
    await api.compileStack("A");
    const [url, init] = seen[0]!;
    expect(url).toBe("/api/stacks/A/compile");
    expect(init.body).toBeUndefined();
    expect(init.headers).toEqual({ authorization: "Bearer t" });
  });

  it("resolves {} when compiled, status and dimensions.source carry no readable field (S14)", async () => {
    const seen: Array<[string, RequestInit]> = [];
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      seen.push([url, init ?? {}]);
      return new Response(
        JSON.stringify({
          compiled: "true",
          status: "  ",
          dimensions: { source: { status: "", chunks: null, requests: "2" } },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    });
    const api = new ApiClient({
      headers: () => ({}),
      fetchImpl: fetchMock as unknown as typeof fetch,
    });

    await expect(api.compileStack("A")).resolves.toEqual({});
  });

  it("percent-encodes the stack id into one path segment (S14)", async () => {
    const seen: Array<[string, RequestInit]> = [];
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      seen.push([url, init ?? {}]);
      return new Response(JSON.stringify({ compiled: true }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    });
    const api = new ApiClient({
      headers: () => ({}),
      fetchImpl: fetchMock as unknown as typeof fetch,
    });

    await api.compileStack("stack/1 2");

    expect(seen[0]![0]).toBe("/api/stacks/stack%2F1%202/compile");
  });
});

/**
 * WHY THESE ASSERTIONS
 *
 * «Recompilar todo» must report what the compiles ACTUALLY did (recompile-todo-honest-status
 * S1/S2). The two 200 bodies that arrive on the wire are:
 *
 *  - `POST /stacks/:stackId/compile-kg`: `{stackId, documents[], totals}`, where a skipped
 *    document may carry `reason` (e.g. "no_chunks") and a failed one `error`;
 *  - `POST /stacks/:stackId/compile`: `{...CompileResult, dimensions}` with `compiled`, `skipped`,
 *    `deleted`, `concepts`, `pages`, `errors[]` and the optional `busy` and `removedPages`.
 *
 * Both are read TOLERANTLY: a key is written only when the payload carried a readable value, an
 * absent or unparseable body answers what could be read (here: nothing), and no 0/false/"" is ever
 * fabricated. The legacy reads the wiki compile already had (`compiled` boolean, `status`,
 * `dimensions.source`) stay exactly as they were.
 */
describe("compile-kg and wiki compile 200 bodies are read tolerantly (S1/S2)", () => {
  const reply = (status: number, body: unknown): Response =>
    new Response(JSON.stringify(body), {
      status,
      headers: { "content-type": "application/json" },
    });

  it("POSTs /stacks/<encoded stackId>/compile-kg with NO body, no content-type and no x-stack-id", async () => {
    const seen: Array<[string, RequestInit]> = [];
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      seen.push([url, init ?? {}]);
      return reply(200, { stackId: "A" });
    });
    const api = client(fetchMock as unknown as typeof fetch);

    await api.compileStackKg("stack/1 2");

    expect(seen).toHaveLength(1);
    const [url, init] = seen[0]!;
    expect(url).toBe("/api/stacks/stack%2F1%202/compile-kg");
    expect(init.method).toBe("POST");
    expect(init.body).toBeUndefined();
    const headers = (init.headers ?? {}) as Record<string, string>;
    expect(headers["content-type"]).toBeUndefined();
    expect(headers["x-stack-id"]).toBeUndefined();
  });

  it("reads the real compile-kg body: stackId, documents (reason, error, counts) and totals", async () => {
    const fetchMock = vi.fn(async () =>
      reply(200, {
        stackId: "A",
        documents: [
          {
            documentId: "d1",
            filename: "a.md",
            status: "compiled",
            findingsCreated: 2,
            edgesRetired: 1,
            concepts: 3,
            durationMs: 12,
          },
          { documentId: "d2", filename: "b.md", status: "skipped", reason: "no_chunks", durationMs: 0 },
          { documentId: "d3", status: "failed", error: "provider exploded" },
        ],
        totals: {
          documents: 3,
          compiled: 1,
          skipped: 1,
          failed: 1,
          findingsCreated: 2,
          durationMs: 30,
        },
      }),
    );
    const api = client(fetchMock as unknown as typeof fetch);

    await expect(api.compileStackKg("A")).resolves.toEqual({
      stackId: "A",
      documents: [
        {
          documentId: "d1",
          filename: "a.md",
          status: "compiled",
          findingsCreated: 2,
          edgesRetired: 1,
          concepts: 3,
          durationMs: 12,
        },
        {
          documentId: "d2",
          filename: "b.md",
          status: "skipped",
          reason: "no_chunks",
          durationMs: 0,
        },
        { documentId: "d3", status: "failed", error: "provider exploded" },
      ],
      totals: {
        documents: 3,
        compiled: 1,
        skipped: 1,
        failed: 1,
        findingsCreated: 2,
        durationMs: 30,
      },
    });
  });

  it("resolves {} for a compile-kg 200 whose body is absent or not JSON, and never throws", async () => {
    const absent = new Response("", { status: 200 });
    const html = new Response("<html>gateway</html>", {
      status: 200,
      headers: { "content-type": "text/html" },
    });
    for (const response of [absent, html]) {
      const fetchMock = vi.fn(async () => response.clone());
      const api = client(fetchMock as unknown as typeof fetch);
      await expect(api.compileStackKg("A")).resolves.toEqual({});
    }
  });

  it("drops only the unreadable compile-kg fields: unknown status token, blank reason, numeric strings, non-object entries", async () => {
    const fetchMock = vi.fn(async () =>
      reply(200, {
        stackId: "   ",
        documents: [
          "not-an-object",
          { status: "exploded" },
          { documentId: "d1", status: "skipped", reason: "   ", durationMs: "5" },
          { status: "failed", error: "" },
        ],
        totals: { documents: "3", compiled: null, skipped: false, durationMs: "9" },
      }),
    );
    const api = client(fetchMock as unknown as typeof fetch);

    await expect(api.compileStackKg("A")).resolves.toEqual({
      documents: [
        { documentId: "d1", status: "skipped" },
        { status: "failed" },
      ],
    });
  });

  it("decodes a compile-kg 409 busy with status 409, code 'busy' and the message verbatim", async () => {
    const fetchMock = vi.fn(async () =>
      reply(409, { error: { code: "busy", message: "another compile is in progress" } }),
    );
    const api = client(fetchMock as unknown as typeof fetch);

    await expect(api.compileStackKg("A")).rejects.toMatchObject({
      status: 409,
      code: "busy",
      message: "another compile is in progress",
    });
  });

  it("reads the real wiki CompileResult counts, errors, busy and removedPages beside the legacy fields", async () => {
    const fetchMock = vi.fn(async () =>
      reply(200, {
        compiled: 0,
        skipped: 1,
        deleted: 0,
        concepts: 5,
        pages: 2,
        errors: ["page A failed", "   ", 7],
        busy: false,
        removedPages: ["old-page", ""],
        dimensions: [{ wiki: { status: "done" }, kg: { status: "done" } }],
      }),
    );
    const api = client(fetchMock as unknown as typeof fetch);

    await expect(api.compileStack("A")).resolves.toEqual({
      compiled: 0,
      skipped: 1,
      deleted: 0,
      concepts: 5,
      pages: 2,
      errors: ["page A failed"],
      busy: false,
      removedPages: ["old-page"],
    });
  });

  it("tolerates the legacy wiki shape beside the real one: a boolean compiled stays a boolean and dimensions.source still reads", async () => {
    const fetchMock = vi.fn(async () =>
      reply(200, {
        compiled: true,
        skipped: "2",
        deleted: "0",
        errors: "boom",
        busy: "true",
        removedPages: { 0: "page" },
        dimensions: { source: { status: "done", chunks: 4 } },
      }),
    );
    const api = client(fetchMock as unknown as typeof fetch);

    await expect(api.compileStack("A")).resolves.toEqual({
      compiled: true,
      source: { status: "done", chunks: 4 },
    });
  });

  it("compileStackKg keeps the documents[] array when totals is unreadable and drops status tokens outside the allow-list", async () => {
    const fetchMock = vi.fn(async () =>
      reply(200, {
        stackId: "A",
        // No `totals` at all: the reader publishes none, and the documents are still readable.
        documents: [
          { documentId: "d1", filename: "a.md", status: "compiled" },
          { documentId: "d2", filename: "b.md", status: "skipped", reason: "no_chunks" },
          { documentId: "d3", filename: "c.md", status: "exploded" },
          { documentId: "d4", filename: "d.md" },
        ],
      }),
    );
    const api = client(fetchMock as unknown as typeof fetch);

    await expect(api.compileStackKg("A")).resolves.toEqual({
      stackId: "A",
      documents: [
        { documentId: "d1", filename: "a.md", status: "compiled" },
        { documentId: "d2", filename: "b.md", status: "skipped", reason: "no_chunks" },
        { documentId: "d3", filename: "c.md" },
        { documentId: "d4", filename: "d.md" },
      ],
    });
    // The entry whose status was outside the closed vocabulary keeps its identity and loses the
    // token; the reader invents no status for the one that carried none.
    const parsed = await api.compileStackKg("A");
    expect(parsed.documents?.map((document) => document.status)).toEqual([
      "compiled",
      "skipped",
      undefined,
      undefined,
    ]);
  });

  it("compileStackKg with no totals and no readable status yields no counts at all — the step reads it as unknown", async () => {
    const fetchMock = vi.fn(async () =>
      reply(200, {
        stackId: "A",
        documents: [
          { documentId: "d1", filename: "a.md" },
          { documentId: "d2", filename: "b.md", status: 7 },
        ],
      }),
    );
    const api = client(fetchMock as unknown as typeof fetch);

    // No `totals` key and not one readable status: nothing here publishes a count, so nothing is
    // fabricated for the consumer to print.
    await expect(api.compileStackKg("A")).resolves.toEqual({
      stackId: "A",
      documents: [{ documentId: "d1", filename: "a.md" }, { documentId: "d2", filename: "b.md" }],
    });
  });
});
