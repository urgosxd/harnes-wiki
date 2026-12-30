import { SseParser, parseChatFrame, type ChatFrame } from "./sse.ts";
import {
  pollJob,
  type IngestJob,
  type IngestJobAccepted,
  type OntologyContract,
  type PollOutcome,
  type PollTransientFailure,
} from "./ingest.ts";
import {
  readContradictionBlockResolveResult,
  readContradictionBlocks,
  readContradictionFindings,
  readContradictionResolveResult,
  readFindingAcceptResult,
  type ContradictionBlock,
  type ContradictionBlockResolution,
  type ContradictionBlockResolveResult,
  type ContradictionBlockStatus,
  type ContradictionFinding,
  type ContradictionResolveInput,
  type ContradictionResolveResult,
  type ContradictionResolveStatus,
  type FindingAcceptResult,
} from "./contradictions.ts";
import {
  readDocumentSourceUpdateResult,
  readDocumentSupersedeResult,
  readRelationshipRetireResult,
  readRelationshipSupersedeResult,
  readStackDocuments,
  readStackRelationships,
  type DocumentSourceUpdateResult,
  type DocumentSupersedeResult,
  type RelationshipRetireResult,
  type RelationshipSupersedeResult,
  type RetiredEdge,
  type SourceDocument,
  type StackRelationship,
} from "./relationships.ts";
import {
  readCompileJob,
  readCompileJobAccepted,
  readCompileJobs,
  type CompileJob,
  type CompileJobAccepted,
} from "./compile-job.ts";

// The two 200 shapes the document source update call answers (`documentId`, `sourceHash`, `chunks`,
// `retiredEdges` and its edge rows) live in `relationships.ts` with the other tolerant readers;
// they are re-exported here so this module's surface carries the shape it resolves with.
export type { DocumentSourceUpdateResult, RetiredEdge };

/**
 * A document this user uploaded.
 *
 * Deliberately no `url` and no `secret`: the listing must never hand out the
 * capability, and the bytes are reached by the ingest service, not by the browser.
 */
export interface UploadedDocument {
  id: string;
  filename: string;
  bytes: number;
  contentType: string;
  createdAt: string;
}

/**
 * What the server knows about ONE document's ingest in ONE Stack.
 *
 * `current` is OPTIONAL on purpose: when the wiki cannot be read the server answers
 * `known: false` and omits the key entirely, because "I could not look" is not "it is
 * not there". A required `boolean` would force this surface to invent the negative
 * answer, and inventing it is a claim about the user's data that nothing verified.
 */
export interface DocumentIngestState {
  jobId: string;
  requestedAt: string;
  /** When the wiki accepted these bytes, or `null` when no matching source was seen. */
  ingestedAt: string | null;
  /** Whether the wiki still holds these bytes in this Stack. ABSENT when `known` is false. */
  current?: boolean;
  /** Whether the wiki listing could be read at all. */
  known: boolean;
}

/**
 * What `POST /lint/corpus` answers: the corpus lint, STAMPED.
 *
 * `summary` is typed `unknown` on purpose. It is the ingest service's body forwarded
 * verbatim, and this build does not own its shape: the service may add a field (it already
 * carries `health`, which nothing here has verified) and it may leave one out. A typed
 * interface here would turn every one of those into a lie typed into the client, so the ONE
 * reader that draws this (`components/corpus-lint-panel.tsx`) decides for itself what it can
 * vouch for and declares everything else unreadable.
 *
 * `ranAt` is when the run FINISHED, stamped by our own server after the service answered. A
 * failed run carries no stamp at all, because a date beside a refusal would read as "a lint ran
 * and this is what it found".
 */
export interface CorpusLintReport {
  ranAt: string;
  summary: unknown;
}

/**
 * One row of `GET /documents`: the stored document plus its ingest state.
 *
 * Kept apart from {@link UploadedDocument} because the upload answer (`POST /documents`)
 * carries neither field, and a type that claimed otherwise would make every upload look
 * like it had already been checked against the wiki.
 */
export interface ListedDocument extends UploadedDocument {
  /** `null` for a row stored before the hash was recorded: no content identity. */
  contentHash: string | null;
  /** `null` when no Stack was named, or when we never asked the wiki for these bytes. */
  ingest: DocumentIngestState | null;
}

export interface Identity {
  id: string;
  displayName: string;
}

export interface Conversation {
  id: string;
  title: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface Message {
  id: string;
  role: "user" | "assistant";
  text: string;
}

export interface ConversationDetail extends Conversation {
  messages: Message[];
}

/**
 * `dimensions.source`, the report the stack compile publishes for the source dimension.
 *
 * Every field is OPTIONAL: this build reads only what the payload publishes and leaves an
 * omitted field out instead of inventing it.
 */
export interface StackCompileSource {
  status?: string;
  chunks?: number;
  requests?: number;
}

/**
 * What `POST /stacks/:stackId/compile` answers: the assumed 200 `{...CompileResult, dimensions}`.
 *
 * Tolerant by design: every field is published only when the payload carried a READABLE value,
 * and nothing is invented. Two shapes live here on purpose (recompile-todo-honest-status S2):
 *
 *  - the LEGACY reads this surface has always had — `compiled` as a boolean, `status`, and
 *    `dimensions.source` (its `status`, `chunks` and `requests`);
 *  - the REAL `CompileResult` the stack compile publishes — the numeric `compiled`, `skipped` and
 *    `deleted` counts, `concepts`, `pages`, `errors[]`, `busy` and `removedPages[]`.
 *
 * `compiled` therefore accepts a boolean OR a finite number: the legacy producer sent a boolean,
 * the real one sends the count, and a caller that has to print a number checks the type rather
 * than coercing one into the other. `dimensions` is tolerated both as the array `[{wiki, kg}]` the
 * real compile sends and as the legacy `{source}` object: the array carries no `source`, so none is
 * fabricated for it.
 *
 * The compile is synchronous and mints no job, so there is no job id and nothing to follow here.
 */
export interface StackCompileResult {
  compiled?: boolean | number;
  status?: string;
  source?: StackCompileSource;
  skipped?: number;
  deleted?: number;
  concepts?: number;
  pages?: number;
  errors?: readonly string[];
  busy?: boolean;
  removedPages?: readonly string[];
}

/**
 * The CLOSED vocabulary a stack-wide KG compile reports per document (recompile-todo-honest-status
 * S1). An allow-list on purpose: a status token nobody defined is dropped, never guessed at.
 */
export type StackCompileKgDocumentStatus = "compiled" | "skipped" | "failed";

/** One entry of `POST /stacks/:stackId/compile-kg`'s `documents[]`, as far as it was readable. */
export interface StackCompileKgDocument {
  documentId?: string;
  filename?: string;
  status?: StackCompileKgDocumentStatus;
  /** The payload's own reason a document was skipped, e.g. `"no_chunks"`, quoted verbatim. */
  reason?: string;
  findingsCreated?: number;
  edgesRetired?: number;
  concepts?: number;
  durationMs?: number;
  error?: string;
}

/** The totals block of the stack-wide KG compile's 200, its counts kept only when readable. */
export interface StackCompileKgTotals {
  documents?: number;
  compiled?: number;
  skipped?: number;
  failed?: number;
  findingsCreated?: number;
  durationMs?: number;
}

/**
 * What `POST /stacks/:stackId/compile-kg` answers on 200 (recompile-todo-honest-status S1).
 *
 * Tolerant by design, like `StackCompileResult`: a key is written only when the payload published a
 * readable value, an absent or unparseable body answers an empty object, and every number comes
 * from a finite number rather than from a numeric string or an invented zero. A caller that cannot
 * find `totals` or `documents` here knows the outcome is UNKNOWN — that is the honest reading, not
 * an empty stack.
 */
export interface StackCompileKgResult {
  stackId?: string;
  documents?: readonly StackCompileKgDocument[];
  totals?: StackCompileKgTotals;
}

export class ApiError extends Error {
  readonly status: number;
  readonly code: string | undefined;
  /**
   * The conflicting document the backend named on a `409 hash_conflict`, when its envelope
   * carried one. Additive and OPTIONAL: every other error leaves it `undefined`, and the
   * constructor's existing three-argument call sites are unchanged.
   */
  readonly existingDocumentId: string | undefined;

  constructor(
    status: number,
    code: string | undefined,
    message: string,
    existingDocumentId?: string,
  ) {
    super(message);
    this.status = status;
    this.code = code;
    this.existingDocumentId = existingDocumentId;
  }
}

/**
 * The compile mode this surface passes through to the engine contract: `changed` (incremental)
 * or `all` (forced full recompilation). It is a wire value, not a UI choice, and the optional
 * parameter that carries it stays OPTIONAL everywhere: an absent mode adds no query key at all,
 * so the service's own default applies and every pre-existing URL stays byte-identical.
 */
export type CompileMode = "changed" | "all";

export interface ApiClientOptions {
  baseUrl?: string;
  /** Returns the auth headers for a request. Kept as a function so a rotated
   *  token is picked up without rebuilding the client. */
  headers: () => Record<string, string>;
  fetchImpl?: typeof fetch;
  /** Called once when the server answers 401, i.e. the session is gone (expired, or
   *  signed out elsewhere), so the UI can show the sign-in form instead of an empty
   *  screen. */
  onUnauthorized?: () => void;
}

export class ApiClient {
  private readonly baseUrl: string;
  private readonly headers: () => Record<string, string>;
  private readonly doFetch: typeof fetch;
  private readonly onUnauthorized: (() => void) | undefined;
  private unauthorizedReported = false;

  constructor(options: ApiClientOptions) {
    this.baseUrl = options.baseUrl ?? "/api";
    this.headers = options.headers;
    this.doFetch = options.fetchImpl ?? fetch.bind(globalThis);
    this.onUnauthorized = options.onUnauthorized;
  }

  /** Announce a rejected credential once; repeated 401s must not re-prompt. */
  private reportUnauthorized(): void {
    if (this.unauthorizedReported) return;
    this.unauthorizedReported = true;
    this.onUnauthorized?.();
  }

  /** Who the session belongs to, or a 401 when there is no session. */
  async me(): Promise<Identity> {
    return this.json<Identity>("GET", "/me");
  }

  /**
   * One sign-in attempt.
   *
   * Success carries the account the server named. The session itself arrives as an
   * `HttpOnly` cookie: the browser stores it and replays it on every later request, so
   * this client never sees the token and has nowhere to keep one.
   *
   * A refusal THROWS `ApiError` with the server's own status, so the caller can tell a
   * wrong password (401) from a throttle (429) from a rejected request body (400)
   * instead of treating all three as "no".
   */
  async login(user: string, password: string): Promise<Identity> {
    const body = await this.json<{ user?: Identity }>("POST", "/login", { user, password });
    const identity = body?.user;
    // A 200 that names no account is not a sign-in: reporting it as one would hand the
    // caller an identity nobody authenticated.
    if (!identity || typeof identity.id !== "string" || identity.id === "") {
      throw new ApiError(200, "malformed_response", "the server did not name the account");
    }
    return identity;
  }

  /**
   * End the session.
   *
   * The server answers `204` and clears the cookie. Anything else is a failed sign-out
   * and is reported as one: a screen that says "signed out" while the cookie is still
   * valid is worse than the error it is hiding.
   */
  async logout(): Promise<void> {
    const response = await this.request("POST", "/logout");
    if (response.status !== 204) {
      throw new ApiError(response.status, undefined, `sign-out answered ${response.status}`);
    }
  }

  async listConversations(): Promise<Conversation[]> {
    const body = await this.json<{ conversations: Conversation[] }>("GET", "/conversations");
    return body.conversations;
  }

  async createConversation(title?: string): Promise<Conversation> {
    return this.json<Conversation>("POST", "/conversations", title ? { title } : {});
  }

  async getConversation(id: string): Promise<ConversationDetail> {
    return this.json<ConversationDetail>("GET", `/conversations/${encodeURIComponent(id)}`);
  }

  async renameConversation(id: string, title: string): Promise<Conversation> {
    return this.json<Conversation>("PATCH", `/conversations/${encodeURIComponent(id)}`, { title });
  }

  async deleteConversation(id: string): Promise<void> {
    await this.request("DELETE", `/conversations/${encodeURIComponent(id)}`);
  }

  /**
   * Run a turn and iterate its frames.
   *
   * The idempotency key is what makes a reconnect safe: sending the same turn
   * again with the same key returns the original run instead of starting a second
   * one, so a dropped connection cannot duplicate a message. The caller must
   * treat a `duplicate_turn` error as "already sent", not as "retry now".
   */
  async *runTurn(input: {
    conversationId: string;
    message: string;
    idempotencyKey: string;
    signal?: AbortSignal;
  }): AsyncGenerator<ChatFrame, void, void> {
    const response = await this.doFetch(
      `${this.baseUrl}/conversations/${encodeURIComponent(input.conversationId)}/turns`,
      {
        method: "POST",
        headers: {
          ...this.headers(),
          "content-type": "application/json",
          "idempotency-key": input.idempotencyKey,
        },
        body: JSON.stringify({ message: input.message }),
        ...(input.signal ? { signal: input.signal } : {}),
      },
    );

    if (!response.ok) {
      throw await this.errorFrom(response);
    }

    // A replay answers 200 with JSON (`duplicate_turn`) instead of a stream. Reading
    // that as SSE would find no frames and look like an empty answer, so the
    // content type decides: only an event-stream body is iterated.
    const contentType = response.headers.get("content-type") ?? "";
    if (!contentType.includes("text/event-stream")) {
      const body = (await response.json().catch(() => ({}))) as {
        error?: string;
        runId?: string;
        message?: string;
      };
      throw new ApiError(
        response.status,
        body.error ?? "not_a_stream",
        body.message ?? "the server did not start a new turn",
      );
    }

    if (!response.body) {
      throw new ApiError(response.status, undefined, "the server sent no stream");
    }

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    const parser = new SseParser();

    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        for (const frame of parser.push(decoder.decode(value, { stream: true }))) {
          const parsed = parseChatFrame(frame.data);
          // A frame this client does not understand is skipped, not fatal.
          if (parsed) yield parsed;
        }
      }
    } finally {
      // Releasing the reader on an aborted turn is what actually stops the stream.
      reader.releaseLock();
    }
  }

  // -------------------------------------------------------------------------
  // Ingest jobs
  // -------------------------------------------------------------------------

  /**
   * Start an async ingest and return the job identity.
   *
   * The server forces `async: true`, so this can never turn into a request that
   * blocks for minutes. `compile: false` verifies the source without compiling.
   */
  async startIngest(
    source: string,
    options: {
      compile?: boolean;
      stackId?: string | undefined;
      ontologyContract?: OntologyContract | undefined;
    } = {},
  ): Promise<IngestJobAccepted> {
    return this.json<IngestJobAccepted>(
      "POST",
      "/ingest/jobs",
      {
        source,
        compile: options.compile !== false,
        // The Stack the job belongs to, always the one the link named. Omitted only
        // when a caller has none, which the routes still tolerate for other clients.
        ...(options.stackId ? { stackId: options.stackId } : {}),
        // The contract the caller CHOSE. Absent means absent: the service's own default
        // applies, so no key is sent at all (never null, never "persist").
        ...(options.ontologyContract ? { ontologyContract: options.ontologyContract } : {}),
      },
      undefined,
      (response) => this.ingestErrorFrom(response),
    );
  }

  // -------------------------------------------------------------------------
  // Documents
  // -------------------------------------------------------------------------

  /**
   * Upload one document and keep its identity.
   *
   * The filename travels as a query parameter, not in a header, because the ingest
   * service routes by FILE EXTENSION: the name decides whether the bytes are parsed
   * as a PDF, an image or a web page. A header would not survive into the URL the
   * service fetches.
   *
   * The body is the raw file. `content-type` is the file's own, so the stored
   * document carries the type it actually had.
   */
  async uploadDocument(file: File): Promise<UploadedDocument> {
    return this.json<UploadedDocument>(
      "POST",
      `/documents?filename=${encodeURIComponent(file.name)}`,
      file,
      { "content-type": file.type || "application/octet-stream" },
    );
  }

  /**
   * One user's documents, newest first, each with what the server knows about its ingest.
   *
   * The state travels WITH the listing rather than as a second call per row: the wiki is
   * read once per Stack on the server, so asking here would multiply that read by the
   * number of documents.
   */
  async listDocuments(): Promise<ListedDocument[]> {
    const body = await this.json<{ documents?: ListedDocument[] }>("GET", "/documents");
    return body.documents ?? [];
  }

  // -------------------------------------------------------------------------
  // Stacks
  // -------------------------------------------------------------------------

  /**
   * The Stack ids this host knows about.
   *
   * Read-only and deliberately unscoped: it exists so the ingest surface can OFFER a
   * choice, which means it cannot itself depend on already knowing one. It goes
   * through `json` like every other read, so base URL, headers and a rejected
   * credential behave identically.
   *
   * A body without a `stackIds` array answers `[]` instead of throwing. An optional
   * field is a shape the server is allowed to omit, and "no choices" is a fact the
   * select can render; failing here would take down the whole panel over a 200 it did
   * not expect.
   *
   * It keeps the shared error copy rather than `ingestErrorFrom`: this is one of our
   * own listing routes, like `/documents`, not a call whose answer is forwarded from
   * the ingest service's envelope.
   */
  async listStackIds(): Promise<string[]> {
    const body = await this.json<{ stackIds?: unknown }>("GET", "/stacks");
    return Array.isArray(body?.stackIds) ? (body.stackIds as string[]) : [];
  }

  async deleteDocument(id: string): Promise<void> {
    await this.request("DELETE", `/documents/${encodeURIComponent(id)}`);
  }

  /**
   * Ask the server to retract one document from the wiki: the wiki deletes the compiled
   * source and recompiles the Stack without it.
   *
   * The Stack travels as `x-stack-id`, the header every other document call on this
   * family is scoped by (`GET /documents`, `DELETE /documents/:id`): a retraction is one
   * Stack's business — the source being deleted is compiled in that Stack — so a query
   * parameter would be a second spelling of a fact that already has one.
   *
   * The acceptance carries the id of the deletion-and-recompile as ONE job upstream, and
   * that id is what a caller follows to see the recompile finish.
   *
   * A refusal is NOT softened here: `409 document_ingested`, `409 document_not_ingested`,
   * `409 busy` and `503 source_retraction_unavailable` arrive as `ApiError` with our
   * server's code and sentence, because the sentence is the part that says what would
   * work (or which variable an operator has to set).
   *
   * `null` when the body names no job id: reporting an ACCEPTED retraction as a failure
   * because its envelope was unreadable would be worse than not following it.
   */
  async retractDocument(documentId: string, stackId: string): Promise<string | null> {
    const body = await this.json<unknown>(
      "POST",
      `/documents/${encodeURIComponent(documentId)}/retract`,
      undefined,
      { "x-stack-id": stackId.trim() },
    );
    return newJobIdFrom(body);
  }

  /** Start an ingest for an uploaded document, by reference rather than by path. */
  async startIngestForDocument(
    documentId: string,
    options: {
      compile?: boolean;
      stackId?: string | undefined;
      ontologyContract?: OntologyContract | undefined;
    } = {},
  ): Promise<IngestJobAccepted> {
    return this.json<IngestJobAccepted>(
      "POST",
      "/ingest/jobs",
      {
        documentId,
        compile: options.compile !== false,
        ...(options.stackId ? { stackId: options.stackId } : {}),
        // Same rule as `startIngest`: only a chosen contract becomes a body key.
        ...(options.ontologyContract ? { ontologyContract: options.ontologyContract } : {}),
      },
      undefined,
      (response) => this.ingestErrorFrom(response),
    );
  }

  // -------------------------------------------------------------------------
  // Corpus lint
  // -------------------------------------------------------------------------

  /**
   * Run the corpus-wide lint and read the answer.
   *
   * `POST`, not `GET`: the call RUNS the lint, so it is not cacheable and not repeatable for
   * free. Nothing here caches, memoises or dedupes either — every call gets a fresh `ranAt`
   * from the server, and a stored result served as current is exactly the lie this surface
   * exists to prevent.
   *
   * The Stack travels as `x-stack-id`, the header every document and ingest call on this
   * family is scoped by: the corpus belongs to one tenant, and a corpus nobody named is the
   * one thing this must never lint by accident. When nothing resolved, no header is sent and
   * the server decides — it tolerates that, because other clients exist.
   *
   * The refusal is NOT softened: a `503` (no ingest service configured) or a `4xx` reaches the
   * caller as `ApiError` with our server's own code and sentence, which is the part an
   * operator can act on.
   */
  async lintCorpus(stackId?: string | undefined): Promise<CorpusLintReport> {
    const trimmed = stackId?.trim();
    return this.json<CorpusLintReport>(
      "POST",
      "/lint/corpus",
      undefined,
      trimmed ? { "x-stack-id": trimmed } : {},
    );
  }

  async listIngestJobs(stackId?: string): Promise<IngestJob[]> {
    const body = await this.json<{ jobs?: IngestJob[] }>(
      "GET",
      `/ingest/jobs${stackQuery(stackId)}`,
      undefined,
      undefined,
      (response) => this.ingestErrorFrom(response),
    );
    return body.jobs ?? [];
  }

  async getIngestJob(id: string, stackId?: string): Promise<IngestJob> {
    return this.json<IngestJob>(
      "GET",
      `/ingest/jobs/${encodeURIComponent(id)}${stackQuery(stackId)}`,
      undefined,
      undefined,
      (response) => this.ingestErrorFrom(response),
    );
  }

  /**
   * Delete one ingest job.
   *
   * The Stack travels in the QUERY, exactly like the reads above, because these routes
   * are scoped by Stack and a body would be a second place to get it wrong.
   *
   * Success is silent: the service may answer `200`, `202` or `204`, and a `204` has no
   * body at all, so this deliberately does not parse one. `request` is used instead of
   * `json` for that reason — `json` would try to read a body that is not there.
   *
   * A refusal is NOT softened here. `409 job_still_working` (the job is alive and will
   * not be interrupted) and `409 job_changed` are the host's answers, so they arrive
   * with its own code and words through `ingestErrorFrom`, the same mapping every other
   * ingest call uses. There is no retry: one click is one request.
   */
  async deleteIngestJob(id: string, stackId?: string): Promise<void> {
    await this.request("DELETE", `/ingest/jobs/${encodeURIComponent(id)}${stackQuery(stackId)}`, undefined, {
      errorMapper: (response) => this.ingestErrorFrom(response),
    });
  }

  /**
   * Ask the service to ingest the same source again, as a NEW job.
   *
   * Returns the new job's id, or `null` when the body names none. Two field names are
   * accepted (`jobId`, then `id`) because the contract allows either; picking one and
   * guessing would leave the caller following an id that does not exist.
   *
   * Refusals are the host's: `job_still_working` and `job_changed` reach the caller as
   * `ApiError` with the service's code and message, and are not retried here.
   */
  async retryIngestJob(id: string, stackId?: string): Promise<string | null> {
    const response = await this.request(
      "POST",
      `/ingest/jobs/${encodeURIComponent(id)}/retry${stackQuery(stackId)}`,
      undefined,
      { errorMapper: (r) => this.ingestErrorFrom(r) },
    );
    // A 204 has no body, and a body that arrives unparsable still means the retry was
    // ACCEPTED: reporting a successful retry as an error because its envelope was not
    // JSON would be worse than not following the new id.
    if (response.status === 204) return null;
    const body: unknown = await response.json().catch(() => undefined);
    return newJobIdFrom(body);
  }

  /**
   * Follow a job until both dimensions settle.
   *
   * Stops are outcomes, not exceptions: a 503 (host without job tracking) and a
   * 404 (job expired) are different facts and both are reported as such.
   */
  pollIngestJob(
    id: string,
    options: {
      onUpdate: (job: IngestJob) => void;
      /** Which Stack to read, when it is not the endpoint's own. */
      stackId?: string;
      signal?: AbortSignal;
      fetchImpl?: typeof fetch;
      sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
      /** Forwarded to the loop: the reads that failed while it kept trying. */
      onTransient?: (failure: PollTransientFailure) => void;
    },
  ): Promise<PollOutcome> {
    return pollJob(id, {
      baseUrl: this.baseUrl,
      ...(options.stackId ? { stackId: options.stackId } : {}),
      headers: this.headers,
      onUpdate: options.onUpdate,
      ...(options.onTransient ? { onTransient: options.onTransient } : {}),
      // The client's own transport, so a poll goes wherever every other call
      // goes. Falling back to global `fetch` here would silently bypass an
      // injected transport and talk to a different origin than the rest of the
      // client.
      fetchImpl: options.fetchImpl ?? this.doFetch,
      ...(options.signal ? { signal: options.signal } : {}),
      ...(options.sleep ? { sleep: options.sleep } : {}),
    });
  }

  // -------------------------------------------------------------------------
  // Contradiction actions (R1-R5)
  // -------------------------------------------------------------------------

  /**
   * List one Stack's contradiction findings (R1).
   *
   * The Stack is a PATH SEGMENT here, not the `x-stack-id` header the document family uses: the
   * contradiction routes name it in the path, so encoding it into its own segment is what keeps
   * an id containing a slash from addressing a different route. The body is read through
   * `readContradictionFindings`, so a partial or legacy payload answers the findings it can read
   * instead of throwing over one row.
   */
  async listContradictions(stackId: string): Promise<ContradictionFinding[]> {
    const body = await this.json<unknown>(
      "GET",
      `/stacks/${encodeURIComponent(stackId)}/contradictions`,
      undefined,
      undefined,
      (response) => this.contradictionErrorFrom(response),
    );
    return readContradictionFindings(body);
  }

  /**
   * Resolve one finding (R2), or refuse the claim with the PROVISIONAL `refuted` status (S1/S2).
   *
   * The body is `{status}` and NOTHING else for the six statuses the contract already published: a
   * stray key there is a rejected request. `refuted` is the seventh status, appended by the
   * provisional refuted contract, and its body is `{status, reason, actor, refutedBy?}`:
   *
   *  - `reason` and `actor` are required and non-blank on the backend, and the local non-blank
   *    check is the form's job, not this transport's;
   *  - `refutedBy` is the SUBSET of the finding's affected relationships to retire. It is sent ONLY
   *    when the caller named it (conditional spread, never `refutedBy: undefined`): with a single
   *    affected edge the backend defaults to that edge, and sending a subset the caller never chose
   *    would retire edges nobody picked. Its key order is `status, reason, actor, refutedBy`.
   *
   * The status arrives either as a bare status string (the form every existing caller uses) or as
   * an input object carrying the optional fields; both go through the same path. The finding id
   * travels as its own encoded path segment, and the response body is read through
   * `readContradictionResolveResult`, so the appended `refutedRelationshipIds` is read there and
   * nowhere else.
   */
  async resolveContradiction(
    stackId: string,
    findingId: string,
    statusOrInput: ContradictionResolveStatus | ContradictionResolveInput,
  ): Promise<ContradictionResolveResult> {
    const input: ContradictionResolveInput =
      typeof statusOrInput === "string" ? { status: statusOrInput } : statusOrInput;
    const body = await this.json<unknown>(
      "POST",
      `/stacks/${encodeURIComponent(stackId)}/contradictions/${encodeURIComponent(findingId)}/resolve`,
      {
        status: input.status,
        ...(input.reason !== undefined ? { reason: input.reason } : {}),
        ...(input.actor !== undefined ? { actor: input.actor } : {}),
        ...(input.refutedBy !== undefined ? { refutedBy: input.refutedBy } : {}),
      },
      undefined,
      (response) => this.contradictionErrorFrom(response),
    );
    return readContradictionResolveResult(body);
  }

  /**
   * Accept one finding (R3), accepting the lower-threat claim.
   *
   * NO BODY AT ALL, not even `{}`: the route takes none, and `json` with `undefined` sends neither
   * a payload nor a JSON content type. The refusal for a Stack that does not exist arrives as a
   * 200 `{outcome: "refused"}` — that is the contract's answer, not an error to raise here.
   */
  async acceptFinding(stackId: string, findingId: string): Promise<FindingAcceptResult> {
    const body = await this.json<unknown>(
      "POST",
      `/stacks/${encodeURIComponent(stackId)}/findings/${encodeURIComponent(findingId)}/accept`,
      undefined,
      undefined,
      (response) => this.contradictionErrorFrom(response),
    );
    return readFindingAcceptResult(body);
  }

  /**
   * List one Stack's contradiction blocks (R4).
   *
   * `status` defaults to `open`, the quarantine's own state: a caller that names nothing means
   * the blocks still waiting for a human, never every block ever recorded.
   */
  async listContradictionBlocks(
    stackId: string,
    status: ContradictionBlockStatus = "open",
  ): Promise<ContradictionBlock[]> {
    const body = await this.json<unknown>(
      "GET",
      `/stacks/${encodeURIComponent(stackId)}/contradiction-blocks?status=${encodeURIComponent(status)}`,
      undefined,
      undefined,
      (response) => this.contradictionErrorFrom(response),
    );
    return readContradictionBlocks(body);
  }

  /**
   * Answer one contradiction block (R5).
   *
   * The body is exactly the three required fields `{resolution, reason, actor}` — all three are
   * required and non-blank on the backend, and the local non-blank check is the form's job, not
   * this transport's. The block `token` travels as its own encoded path segment.
   */
  async resolveContradictionBlock(
    stackId: string,
    token: string,
    input: { resolution: ContradictionBlockResolution; reason: string; actor: string },
  ): Promise<ContradictionBlockResolveResult> {
    const body = await this.json<unknown>(
      "POST",
      `/stacks/${encodeURIComponent(stackId)}/contradiction-blocks/${encodeURIComponent(token)}/resolve`,
      { resolution: input.resolution, reason: input.reason, actor: input.actor },
      undefined,
      (response) => this.contradictionErrorFrom(response),
    );
    return readContradictionBlockResolveResult(body);
  }

  // -------------------------------------------------------------------------
  // Entity override actions (S6)
  // -------------------------------------------------------------------------

  /**
   * List one Stack's relationships (S1).
   *
   * `include_retired` is sent ONLY when the caller named it: the backend's own default decides
   * when the argument is absent, and this client only ever sends the lowercase literal
   * `true`/`false` or omits the parameter; the backend decides validity, and an invalid answer
   * comes back as a 422 whose `detail[]` body surfaces through `detailErrorFrom`. The Stack id
   * travels as ONE percent-encoded path segment, and the body is read through
   * `readStackRelationships`, so a partial payload answers the rows it can read instead of
   * throwing over one.
   */
  async listRelationships(
    stackId: string,
    includeRetired?: boolean,
  ): Promise<StackRelationship[]> {
    const query =
      includeRetired === undefined ? "" : `?include_retired=${includeRetired ? "true" : "false"}`;
    const body = await this.json<unknown>(
      "GET",
      `/stacks/${encodeURIComponent(stackId)}/relationships${query}`,
      undefined,
      undefined,
      (response) => this.detailErrorFrom(response),
    );
    return readStackRelationships(body);
  }

  /**
   * List the documents that still source one Stack (S2).
   *
   * Named `listStackDocuments` and NOT `listDocuments`: this client already has `listDocuments()`
   * for our own `GET /documents`, and shadowing it would break every existing caller. It mirrors
   * the server adapter's own `listStackDocuments` and reads the body through
   * `readStackDocuments`.
   */
  async listStackDocuments(stackId: string): Promise<SourceDocument[]> {
    const body = await this.json<unknown>(
      "GET",
      `/stacks/${encodeURIComponent(stackId)}/documents`,
      undefined,
      undefined,
      (response) => this.detailErrorFrom(response),
    );
    return readStackDocuments(body);
  }

  /**
   * Retire one relationship (R7).
   *
   * The body is exactly `{reason, actor}` and NOTHING else: both are required and non-blank on
   * the backend, and the local non-blank check belongs to the form, not this transport. The
   * relationship id travels as its own encoded path segment.
   */
  async retireRelationship(
    stackId: string,
    relationshipId: string,
    input: { reason: string; actor: string },
  ): Promise<RelationshipRetireResult> {
    const body = await this.json<unknown>(
      "POST",
      `/stacks/${encodeURIComponent(stackId)}/relationships/${encodeURIComponent(relationshipId)}/retire`,
      { reason: input.reason, actor: input.actor },
      undefined,
      (response) => this.detailErrorFrom(response),
    );
    return readRelationshipRetireResult(body);
  }

  /**
   * Supersede one relationship (R6).
   *
   * RESERVED FOR A FUTURE UI (s6-panel-ux, S24): no component consumes this method today — the
   * entity-override panel offers only «Actualizar fuente» and «Retirar la relación» — and the
   * method, its result reader and its tests are kept ON PURPOSE, because the BFF and backend
   * routes stay live and a future UI must be able to offer the act without rebuilding the
   * transport contract.
   *
   * The body is exactly the three required fields `{supersededBy, reason, actor}`; the
   * relationship id travels as its own encoded path segment.
   */
  async supersedeRelationship(
    stackId: string,
    relationshipId: string,
    input: { supersededBy: string; reason: string; actor: string },
  ): Promise<RelationshipSupersedeResult> {
    const body = await this.json<unknown>(
      "POST",
      `/stacks/${encodeURIComponent(stackId)}/relationships/${encodeURIComponent(relationshipId)}/supersede`,
      { supersededBy: input.supersededBy, reason: input.reason, actor: input.actor },
      undefined,
      (response) => this.detailErrorFrom(response),
    );
    return readRelationshipSupersedeResult(body);
  }

  /**
   * Supersede one document (R8).
   *
   * RESERVED FOR A FUTURE UI (s6-panel-ux, S24): same reason as `supersedeRelationship` — no
   * component calls it today, and both the method and its tests are kept so the live BFF route
   * stays reachable from this client.
   *
   * Same three required fields as the relationship supersede; the document id travels as its
   * own encoded path segment.
   */
  async supersedeDocument(
    stackId: string,
    documentId: string,
    input: { supersededBy: string; reason: string; actor: string },
  ): Promise<DocumentSupersedeResult> {
    const body = await this.json<unknown>(
      "POST",
      `/stacks/${encodeURIComponent(stackId)}/documents/${encodeURIComponent(documentId)}/supersede`,
      { supersededBy: input.supersededBy, reason: input.reason, actor: input.actor },
      undefined,
      (response) => this.detailErrorFrom(response),
    );
    return readDocumentSupersedeResult(body);
  }

  /**
   * Replace one document's source bytes in place (S5 / CONTRATO 1).
   *
   * The body is a `FormData` holding exactly ONE field named `file`: no `reason` and no `actor`
   * travel from here — the backend's act fixes those. `content-type` is NOT set: the runtime
   * writes the multipart boundary itself, and setting the header by hand would lose it.
   *
   * Both ids travel as their own percent-encoded path segments (never a query string), mirroring
   * every other Stack-scoped call in this file. This deliberately avoids `json()`: that helper
   * treats only a `Blob` as raw, so a `FormData` would be JSON-stringified to `{}` and the
   * upload would arrive empty. It uses `request` with `rawBody` for that reason.
   *
   * The 200 body goes through `readDocumentSourceUpdateResult`, so a partial or unexpected payload
   * answers what can be read instead of throwing. Refusals go through `sourceUpdateErrorFrom`,
   * the one mapper that reads both `code` and `detail` off the KG envelope (`detailErrorFrom` stays
   * untouched for the calls that share it).
   */
  async updateDocumentSource(
    stackId: string,
    documentId: string,
    file: File,
  ): Promise<DocumentSourceUpdateResult> {
    const form = new FormData();
    form.append("file", file);
    const response = await this.request(
      "PUT",
      `/stacks/${encodeURIComponent(stackId)}/documents/${encodeURIComponent(documentId)}`,
      undefined,
      {
        rawBody: form,
        errorMapper: (failed) => this.sourceUpdateErrorFrom(failed),
      },
    );
    const body: unknown = await response.json().catch(() => undefined);
    return readDocumentSourceUpdateResult(body);
  }

  /**
   * Re-compile the Stack's wiki prose from the content already stored (update-source-in-doc-row
   * S12/S14).
   *
   * `POST /stacks/:stackId/compile` is OUR BFF route (the `/api` prefix is added by nginx/vite);
   * the server proxies it to the host's synchronous `POST /api/compile?stackId=<stackId>`. The
   * Stack travels as ONE encoded path segment — no `x-stack-id` header on the `/stacks/*` family.
   *
   * NO BODY AT ALL, not even `{}`: `json` with `undefined` sends neither a payload nor a
   * `content-type`. The 200 `{...CompileResult, dimensions}` is read through
   * `readStackCompileResult`, and refusals go through the same envelope mapper the source update
   * uses: `409 {"error":{"code":"busy","message":...}}` reaches the caller as `ApiError` with
   * status 409, code `busy` and the message verbatim; 404, 422, 503 and 502 keep their decoding.
   *
   * `mode` is an optional passthrough of the engine contract: provided, the URL carries
   * `?mode=<value>`; absent, the URL is byte-identical and the service's default applies.
   */
  async compileStack(stackId: string, mode?: CompileMode): Promise<StackCompileResult> {
    const body = await this.json<unknown>(
      "POST",
      `/stacks/${encodeURIComponent(stackId)}/compile${compileModeQuery(mode)}`,
      undefined,
      undefined,
      (response) => this.sourceUpdateErrorFrom(response),
    );
    return readStackCompileResult(body);
  }

  /**
   * Run the stack-wide KG compile (recompile-todo S1/S2/S6; honest status S1).
   *
   * `POST /stacks/:stackId/compile-kg` is OUR BFF route, whose upstream is the KG service's
   * synchronous compile for every live document of the Stack. It travels in the SAME `/stacks/*`
   * family as `compileStack`: the Stack is ONE encoded path segment — never an `x-stack-id`
   * header — and there is NO BODY AT ALL: `request` with no body sends neither a payload nor a
   * `content-type`.
   *
   * The 200 body IS read now, through `readStackCompileKgResult`: the step has to say how many
   * documents compiled, how many were skipped (and why) and which ones failed, because a 200 that
   * skipped every document is not a success (recompile-todo-honest-status S3). The body is read
   * TOLERANTLY like the wiki compile's: an absent or unparseable body resolves to an empty result
   * — never a throw and never an invented zero, so the caller can report the outcome as unknown.
   *
   * The shared `sourceUpdateErrorFrom` still owns every refusal, unchanged: it turns
   * `409 {"error":{"code":"busy","message":…}}` into an `ApiError` carrying status 409, code
   * `busy` and the message verbatim — which is what lets the sequence stop on the lock rather than
   * on the message text.
   *
   * `mode` is the same optional passthrough as `compileStack`: provided, `?mode=<value>`;
   * absent, the URL is byte-identical.
   */
  async compileStackKg(stackId: string, mode?: CompileMode): Promise<StackCompileKgResult> {
    const response = await this.request(
      "POST",
      `/stacks/${encodeURIComponent(stackId)}/compile-kg${compileModeQuery(mode)}`,
      undefined,
      { errorMapper: (response) => this.sourceUpdateErrorFrom(response) },
    );
    const body: unknown = await response.json().catch(() => undefined);
    return readStackCompileKgResult(body);
  }

  /**
   * Run the KG lint for the whole Stack (recompile-todo S1/S3/S6).
   *
   * Same family and same rules as `compileStackKg`: one encoded Stack segment, no body, no
   * `content-type`, and the shared KG envelope mapper for every refusal. `lintCorpus` keeps the
   * `x-stack-id` header it has always sent; that route is NOT this one and is not normalised into
   * this shape.
   */
  async lintStackKg(stackId: string): Promise<void> {
    await this.request("POST", `/stacks/${encodeURIComponent(stackId)}/lint-kg`, undefined, {
      errorMapper: (response) => this.sourceUpdateErrorFrom(response),
    });
  }

  /**
   * Ask the service to start a compile job for this Stack (compile-job-consumer S3).
   *
   * `POST /stacks/:stackId/compile-jobs` is OUR BFF route (the `/api` prefix is added by
   * nginx/vite), in the same `/stacks/*` family as `compileStackKg`: ONE encoded Stack path
   * segment — never an `x-stack-id` header — and NO BODY AT ALL, so no `content-type` is sent.
   *
   * The 202 body is read through `readCompileJobAccepted`, which answers `undefined` when the
   * payload carries no readable non-blank `jobId` — the caller reads that as "no compile job was
   * accepted" instead of an invented identity. A body that does not parse also answers `undefined`,
   * never a throw. Refusals go through the shared KG envelope mapper, so `409 busy`, `404` and
   * `501` reach the caller as `ApiError` with the server's status verbatim.
   *
   * `mode` is the same optional passthrough as `compileStack`: provided, `?mode=<value>`;
   * absent, the URL is byte-identical.
   */
  async createCompileJob(
    stackId: string,
    mode?: CompileMode,
  ): Promise<CompileJobAccepted | undefined> {
    const response = await this.request(
      "POST",
      `/stacks/${encodeURIComponent(stackId)}/compile-jobs${compileModeQuery(mode)}`,
      undefined,
      { errorMapper: (response) => this.sourceUpdateErrorFrom(response) },
    );
    const body: unknown = await response.json().catch(() => undefined);
    return readCompileJobAccepted(body);
  }

  /**
   * List this Stack's compile jobs (compile-job-consumer S3).
   *
   * Same family and same rules as `createCompileJob`: one encoded Stack segment, no body, no
   * `x-stack-id`, shared envelope mapper for refusals. `readCompileJobs` answers `undefined` for a
   * body that does not parse or carries no `jobs` array — never a fabricated empty list.
   */
  async listCompileJobs(stackId: string): Promise<CompileJob[] | undefined> {
    const response = await this.request(
      "GET",
      `/stacks/${encodeURIComponent(stackId)}/compile-jobs`,
      undefined,
      { errorMapper: (response) => this.sourceUpdateErrorFrom(response) },
    );
    const body: unknown = await response.json().catch(() => undefined);
    return readCompileJobs(body);
  }

  /**
   * Read one compile job (compile-job-consumer S3).
   *
   * Both ids travel as their own percent-encoded path segments (never a query string), same family
   * rules as the other two: no body, no `x-stack-id`, shared envelope mapper. `readCompileJob`
   * answers `undefined` for a body that does not parse or carries no readable `jobId`.
   */
  async getCompileJob(jobId: string, stackId: string): Promise<CompileJob | undefined> {
    const response = await this.request(
      "GET",
      `/stacks/${encodeURIComponent(stackId)}/compile-jobs/${encodeURIComponent(jobId)}`,
      undefined,
      { errorMapper: (response) => this.sourceUpdateErrorFrom(response) },
    );
    const body: unknown = await response.json().catch(() => undefined);
    return readCompileJob(body);
  }

  /**
   * One request.
   *
   * `rawBody` exists for uploads: a File must be sent as bytes, not JSON. It is a
   * separate parameter rather than a `body: unknown` overload so that sending a
   * binary body without also setting its content type is impossible to do by
   * accident — JSON.stringify on a File would produce `{}` and a silent empty
   * upload.
   */
  private async request(
    method: string,
    path: string,
    body?: unknown,
    options: {
      rawBody?: BodyInit;
      headers?: Record<string, string>;
      /**
       * Who turns a failed response into an error. Defaults to `errorFrom`; the
       * ingest calls pass their own so the service's message survives, without
       * touching the copy every other route reports.
       */
      errorMapper?: (response: Response) => Promise<ApiError>;
    } = {},
  ): Promise<Response> {
    const hasRaw = options.rawBody !== undefined;
    const response = await this.doFetch(`${this.baseUrl}${path}`, {
      method,
      headers: {
        ...this.headers(),
        ...(hasRaw ? {} : body === undefined ? {} : { "content-type": "application/json" }),
        ...(options.headers ?? {}),
      },
      ...(hasRaw
        ? { body: options.rawBody }
        : body === undefined
          ? {}
          : { body: JSON.stringify(body) }),
    });
    if (!response.ok) {
      throw await (options.errorMapper ? options.errorMapper(response) : this.errorFrom(response));
    }
    return response;
  }

  private async json<T>(
    method: string,
    path: string,
    body?: unknown,
    headers?: Record<string, string>,
    /** Per-call overrides (the ingest and detail-envelope calls pass one); the rest keep `errorFrom`. */
    errorMapper?: (response: Response) => Promise<ApiError>,
  ): Promise<T> {
    // A File (or any BodyInit that is not plain JSON) is sent as bytes.
    const isRaw = typeof Blob !== "undefined" && body instanceof Blob;
    const response = await this.request(
      method,
      path,
      isRaw ? undefined : body,
      {
        ...(isRaw ? { rawBody: body as BodyInit } : {}),
        ...(headers ? { headers } : {}),
        ...(errorMapper ? { errorMapper } : {}),
      },
    );
    if (response.status === 204) return undefined as T;
    return (await response.json()) as T;
  }

  /**
   * An error from the ingest service, told in the service's own words.
   *
   * Our server forwards the upstream envelope `{error: {code, message}}` unchanged, so
   * the sentence a person needs — "'not-a-stack' is not a Stack id." — is already on
   * the wire. Reporting `request failed with 400` would throw it away and leave the
   * user with a status code and nothing to act on.
   *
   * Two things keep this from spreading. It is used ONLY by the ingest calls, and its
   * fallback IS `errorFrom` — the response is cloned so the body survives for the
   * shared formatter. That means every other shape keeps its copy byte-identical by
   * construction: a chat-style `{error: "code"}` body, a body with no message, and a
   * non-JSON body all take the same path they always took.
   */
  private async ingestErrorFrom(response: Response): Promise<ApiError> {
    let envelope: { code: string | undefined; message: string } | undefined;
    try {
      const body = (await response.clone().json()) as { error?: unknown };
      const error = body?.error;
      if (error && typeof error === "object") {
        const candidate = error as { code?: unknown; message?: unknown };
        // A blank message is not a better message than the status: "@" would read as
        // success-adjacent noise, so it falls through to the shared formatter.
        if (typeof candidate.message === "string" && candidate.message.trim() !== "") {
          envelope = {
            code: typeof candidate.code === "string" ? candidate.code : undefined,
            message: candidate.message,
          };
        }
      }
    } catch {
      // Not JSON, or not our envelope: `errorFrom` owns the rest.
    }
    if (!envelope) return this.errorFrom(response);
    // A 401 still has to report identity rejection, and that is `errorFrom`'s job; the
    // envelope only spares us its generic message.
    if (response.status === 401) this.reportUnauthorized();
    return new ApiError(response.status, envelope.code, envelope.message);
  }

  /**
   * An error from the backend routes that answer FastAPI's detail envelope.
   *
   * The routes on the other side of the contradiction actions and the entity-override actions
   * answer FastAPI's envelopes: `{detail: "<msg>"}` on 404 and 409, and
   * `{detail: [{type, loc, msg, input}]}` on 422. The shared `errorFrom` reads only
   * `{error, message}`, so without this a 409 "finding 'f-1' is already resolved" would reach
   * the screen as `request failed with 409` — a status code and nothing to act on, in the exact
   * place where the sentence is what tells a person the finding was already answered.
   *
   * The 422 case takes the FIRST entry's `msg` on purpose: FastAPI lists one entry per rejected
   * field, and the first is the one the request hit first. A detail that is blank, empty or of
   * another shape falls through to `errorFrom`, so every other envelope keeps the copy it always
   * had — and the response is cloned so the body survives for that fallback.
   *
   * Shared by the five contradiction calls and the entity-override calls (`listRelationships`,
   * `listStackDocuments`, `retireRelationship`, `supersedeRelationship`, `supersedeDocument`);
   * every other route keeps `errorFrom`'s copy byte-identical.
   */
  private async detailErrorFrom(response: Response): Promise<ApiError> {
    let detailMessage: string | undefined;
    try {
      const body: unknown = await response.clone().json();
      const record =
        typeof body === "object" && body !== null && !Array.isArray(body)
          ? (body as { detail?: unknown })
          : undefined;
      const detail = record?.detail;
      if (typeof detail === "string" && detail.trim() !== "") {
        if (response.status === 404 || response.status === 409) detailMessage = detail;
      } else if (Array.isArray(detail) && response.status === 422) {
        const first: unknown = detail[0];
        if (typeof first === "object" && first !== null) {
          const msg = (first as { msg?: unknown }).msg;
          if (typeof msg === "string" && msg.trim() !== "") detailMessage = msg;
        }
      }
    } catch {
      // Not JSON, or not a detail envelope: `errorFrom` owns the rest.
    }
    if (detailMessage === undefined) return this.errorFrom(response);
    return new ApiError(response.status, undefined, detailMessage);
  }

  /**
   * The contradiction calls' name for {@link ApiClient.detailErrorFrom}, plus the ONE shape the
   * provisional refuted contract adds (S1/S2).
   *
   * A 422 on these routes can carry a plain string `detail` — a domain refusal (a `refutedBy`
   * outside the affected relationships, a missing `reason`) rather than Fastify's per-field array —
   * and `detailErrorFrom` reads a string `detail` only on 404 and 409. Surfacing it here keeps the
   * shared mapper byte-identical for the entity-override routes that also call it, while the
   * sentence a person needs survives on the contradiction route it was written for.
   */
  private async contradictionErrorFrom(response: Response): Promise<ApiError> {
    if (response.status === 422) {
      let detailMessage: string | undefined;
      try {
        const body: unknown = await response.clone().json();
        const detail =
          typeof body === "object" && body !== null && !Array.isArray(body)
            ? (body as { detail?: unknown }).detail
            : undefined;
        if (typeof detail === "string" && detail.trim() !== "") detailMessage = detail;
      } catch {
        // Not JSON, or not a detail envelope: `detailErrorFrom` owns the rest.
      }
      if (detailMessage !== undefined) return new ApiError(422, undefined, detailMessage);
    }
    return this.detailErrorFrom(response);
  }

  /**
   * An error from the document source update call (S5) AND the stack compile (S12/S14), told in the
   * backend's own words.
   *
   * Both calls answer the KG envelope extended additively — `{detail, code}`, plus
   * `existingDocumentId` on a `409 hash_conflict` — and/or the ingest envelope
   * `{error:{code,message}}` / `{error, message}`, so `detailErrorFrom`'s mapping is not enough:
   * that mapper drops `code` (`code === undefined` is pinned by its own callers' tests), and the UI
   * maps codes to its own copy. It started as the source update's private mapper and is now SHARED
   * by exactly these two calls (widened, not duplicated, because the compile's `409 busy` and its
   * 404/422/503/502 refusals decode through the same rules); `detailErrorFrom` and `errorFrom` stay
   * byte-identical for every other route that already shares them.
   *
   * The code comes from the envelope first. When the envelope carries none, the unambiguous
   * statuses still name their documented code (`413 payload_too_large`, `400 invalid_file`,
   * `502 ingest_service_error`); `404`, `409` and `422` carry more than one possible code each (or
   * none at all, for a pydantic array), so nothing is invented for them: guessing between
   * `stack_not_found` and `document_not_found`, or labelling a malformed path UUID `invalid_file`,
   * would report a failure that did not happen.
   *
   * The message is the envelope's `detail` — a string, or the FIRST entry's `msg` on FastAPI's 422
   * array — then a `{error, message}` body's own sentence (the server's local errors and the
   * passthrough's `502 ingest_service_error`), then the shared status-only fallback. A 401 still
   * reports the rejected credential, exactly as `ingestErrorFrom` does. The response is cloned so
   * the body survives every fallback.
   */
  private async sourceUpdateErrorFrom(response: Response): Promise<ApiError> {
    if (response.status === 401) this.reportUnauthorized();

    let envelopeCode: string | undefined;
    let detailMessage: string | undefined;
    let existingDocumentId: string | undefined;
    let fallbackCode: string | undefined;
    let fallbackMessage: string | undefined;

    try {
      const body: unknown = await response.clone().json();
      if (typeof body === "object" && body !== null && !Array.isArray(body)) {
        const record = body as {
          code?: unknown;
          detail?: unknown;
          existingDocumentId?: unknown;
          error?: unknown;
          message?: unknown;
        };
        if (typeof record.code === "string" && record.code.trim() !== "") {
          envelopeCode = record.code;
        }
        if (
          typeof record.existingDocumentId === "string" &&
          record.existingDocumentId.trim() !== ""
        ) {
          existingDocumentId = record.existingDocumentId;
        }
        const detail = record.detail;
        if (typeof detail === "string" && detail.trim() !== "") {
          detailMessage = detail;
        } else if (Array.isArray(detail)) {
          const first: unknown = detail[0];
          if (typeof first === "object" && first !== null) {
            const msg = (first as { msg?: unknown }).msg;
            if (typeof msg === "string" && msg.trim() !== "") detailMessage = msg;
          }
        }
        // The server's OWN local errors answer `{error: "<code>", message: "<sentence>"}`, and the
        // ingest service's envelope nests the same two keys under `error`; both are read so neither
        // sentence is lost.
        if (typeof record.error === "string" && record.error.trim() !== "") {
          fallbackCode = record.error;
        } else if (typeof record.error === "object" && record.error !== null) {
          const nested = record.error as { code?: unknown; message?: unknown };
          if (typeof nested.code === "string" && nested.code.trim() !== "") {
            fallbackCode = nested.code;
          }
          if (typeof nested.message === "string" && nested.message.trim() !== "") {
            fallbackMessage = nested.message;
          }
        }
        if (typeof record.message === "string" && record.message.trim() !== "") {
          fallbackMessage = record.message;
        }
      }
    } catch {
      // Not JSON: the status-based fallbacks below own the answer.
    }

    const statusCode =
      response.status === 413
        ? "payload_too_large"
        : response.status === 400
          ? "invalid_file"
          : response.status === 502
            ? "ingest_service_error"
            : undefined;

    const code = envelopeCode ?? fallbackCode ?? statusCode;
    const message = detailMessage ?? fallbackMessage ?? `request failed with ${response.status}`;

    return new ApiError(response.status, code, message, existingDocumentId);
  }

  private async errorFrom(response: Response): Promise<ApiError> {
    if (response.status === 401) this.reportUnauthorized();
    let code: string | undefined;
    let message = `request failed with ${response.status}`;
    try {
      const body = (await response.json()) as { error?: string; message?: string };
      code = body.error;
      if (body.message) message = body.message;
    } catch {
      // A non-JSON error body is still an error; keep the status-based message.
    }
    return new ApiError(response.status, code, message);
  }
}

/**
 * A stable idempotency key for one user action.
 *
 * Generated when the user hits send and reused for every retry of that same
 * action, which is what lets a retry be safe. A new key per attempt would defeat
 * the whole mechanism.
 */
export function newIdempotencyKey(): string {
  const random = globalThis.crypto?.randomUUID?.();
  if (random) return random;
  return `k-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

/** `?stackId=` or nothing: an empty value would name a Stack called "". */
function stackQuery(stackId: string | undefined): string {
  const trimmed = stackId?.trim();
  return trimmed ? `?stackId=${encodeURIComponent(trimmed)}` : "";
}

/** `?mode=` or nothing: an absent mode adds no query key at all. */
function compileModeQuery(mode: CompileMode | undefined): string {
  return mode === undefined ? "" : `?mode=${encodeURIComponent(mode)}`;
}

/**
 * The new job's id, from whichever field the body used.
 *
 * `jobId` first because that is the field the create route already answers with, then
 * `id`. A blank or non-string value is no id at all: following `""` would poll a job
 * nobody named.
 */
function newJobIdFrom(body: unknown): string | null {
  if (!body || typeof body !== "object") return null;
  const candidate = body as { jobId?: unknown; id?: unknown };
  for (const value of [candidate.jobId, candidate.id]) {
    if (typeof value === "string" && value.trim() !== "") return value.trim();
  }
  return null;
}

/** Whether a parsed JSON value is a plain object, for tolerant readers. */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * A NON-BLANK string, or `undefined`.
 *
 * The one reader every tolerant field goes through for text: a blank string is not a value this
 * surface will put on screen, and a non-string (a number, an object, `null`) is not one either.
 */
function nonBlankString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() !== "" ? value : undefined;
}

/** A FINITE number, or `undefined`: a numeric string is not a number, and neither is NaN. */
function finiteNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

/**
 * An array's readable string entries, or `undefined` when the payload published no array at all.
 *
 * An entry that is not a non-blank string is SKIPPED rather than replaced: the array stays what
 * the payload published, with the unreadable entries left out of it.
 */
function readableStringArray(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const entries: string[] = [];
  for (const entry of value) {
    const read = nonBlankString(entry);
    if (read !== undefined) entries.push(read);
  }
  return entries;
}

/**
 * Read the stack compile's 200 `{...CompileResult, dimensions}` tolerantly.
 *
 * Only fields the payload actually published are copied, and a key is written ONLY when it could
 * be read: `compiled` when it is a boolean OR a finite number (the legacy producer sent a boolean,
 * the real `CompileResult` sends the count), `status` when it is a non-blank string, the real
 * counts `skipped`/`deleted`/`concepts`/`pages` when they are finite numbers, `errors` and
 * `removedPages` when the payload published an ARRAY (its readable entries kept, the rest skipped),
 * `busy` when it is a boolean, and `dimensions.source` (its `status`, `chunks` and `requests`) when
 * `dimensions` is the legacy object carrying at least one readable field. Nothing is invented.
 *
 * `dimensions` is tolerated in BOTH shapes the two producers send: the array `[{wiki, kg}]` the real
 * compile answers is recognised and deliberately contributes nothing (it has no `source`, and
 * fabricating one would invent a field the payload never carried).
 */
function readStackCompileResult(body: unknown): StackCompileResult {
  const result: StackCompileResult = {};
  if (!isRecord(body)) return result;
  if (typeof body.compiled === "boolean") {
    result.compiled = body.compiled;
  } else {
    const compiled = finiteNumber(body.compiled);
    if (compiled !== undefined) result.compiled = compiled;
  }
  const status = nonBlankString(body.status);
  if (status !== undefined) result.status = status;
  const skipped = finiteNumber(body.skipped);
  if (skipped !== undefined) result.skipped = skipped;
  const deleted = finiteNumber(body.deleted);
  if (deleted !== undefined) result.deleted = deleted;
  const concepts = finiteNumber(body.concepts);
  if (concepts !== undefined) result.concepts = concepts;
  const pages = finiteNumber(body.pages);
  if (pages !== undefined) result.pages = pages;
  const errors = readableStringArray(body.errors);
  if (errors !== undefined) result.errors = errors;
  if (typeof body.busy === "boolean") result.busy = body.busy;
  const removedPages = readableStringArray(body.removedPages);
  if (removedPages !== undefined) result.removedPages = removedPages;
  const dimensions = isRecord(body.dimensions) ? body.dimensions : undefined;
  const source = dimensions && isRecord(dimensions.source) ? dimensions.source : undefined;
  if (source) {
    const readSource: StackCompileSource = {};
    const sourceStatus = nonBlankString(source.status);
    if (sourceStatus !== undefined) readSource.status = sourceStatus;
    const chunks = finiteNumber(source.chunks);
    if (chunks !== undefined) readSource.chunks = chunks;
    const requests = finiteNumber(source.requests);
    if (requests !== undefined) readSource.requests = requests;
    if (Object.keys(readSource).length > 0) result.source = readSource;
  }
  return result;
}

/**
 * The status tokens a `compile-kg` document entry may carry: an ALLOW-LIST.
 *
 * A token outside it is dropped rather than passed through, so the consumer's closed vocabulary
 * stays closed — a fourth status a later producer invents cannot reach the screen as an unbounded
 * string.
 */
const KG_DOCUMENT_STATUSES: ReadonlySet<string> = new Set(["compiled", "skipped", "failed"]);

/**
 * Read ONE `documents[]` entry tolerantly.
 *
 * Returns `undefined` when the entry is not a plain object or carries no readable field at all, so
 * an unreadable entry is SKIPPED by the caller instead of becoming an empty document that would
 * inflate every count.
 */
function readStackCompileKgDocument(entry: unknown): StackCompileKgDocument | undefined {
  if (!isRecord(entry)) return undefined;
  const document: StackCompileKgDocument = {};
  const documentId = nonBlankString(entry.documentId);
  if (documentId !== undefined) document.documentId = documentId;
  const filename = nonBlankString(entry.filename);
  if (filename !== undefined) document.filename = filename;
  const status = nonBlankString(entry.status);
  if (status !== undefined && KG_DOCUMENT_STATUSES.has(status)) {
    document.status = status as StackCompileKgDocumentStatus;
  }
  const reason = nonBlankString(entry.reason);
  if (reason !== undefined) document.reason = reason;
  const findingsCreated = finiteNumber(entry.findingsCreated);
  if (findingsCreated !== undefined) document.findingsCreated = findingsCreated;
  const edgesRetired = finiteNumber(entry.edgesRetired);
  if (edgesRetired !== undefined) document.edgesRetired = edgesRetired;
  const concepts = finiteNumber(entry.concepts);
  if (concepts !== undefined) document.concepts = concepts;
  const durationMs = finiteNumber(entry.durationMs);
  if (durationMs !== undefined) document.durationMs = durationMs;
  const error = nonBlankString(entry.error);
  if (error !== undefined) document.error = error;
  return Object.keys(document).length > 0 ? document : undefined;
}

/**
 * Read the stack-wide KG compile's 200 body tolerantly (recompile-todo-honest-status S1).
 *
 * `stackId` only when it is a non-blank string; `documents` only when the payload published an
 * ARRAY (each entry read through `readStackCompileKgDocument`, unreadable ones skipped); `totals`
 * only when the object carried at least one readable count. An absent, non-object or wholly
 * unreadable body therefore answers `{}` — which the caller reads as "unknown", never as "zero".
 */
function readStackCompileKgResult(body: unknown): StackCompileKgResult {
  const result: StackCompileKgResult = {};
  if (!isRecord(body)) return result;
  const stackId = nonBlankString(body.stackId);
  if (stackId !== undefined) result.stackId = stackId;
  if (Array.isArray(body.documents)) {
    const documents: StackCompileKgDocument[] = [];
    for (const entry of body.documents) {
      const document = readStackCompileKgDocument(entry);
      if (document !== undefined) documents.push(document);
    }
    result.documents = documents;
  }
  if (isRecord(body.totals)) {
    const totals: StackCompileKgTotals = {};
    const documents = finiteNumber(body.totals.documents);
    if (documents !== undefined) totals.documents = documents;
    const compiled = finiteNumber(body.totals.compiled);
    if (compiled !== undefined) totals.compiled = compiled;
    const skipped = finiteNumber(body.totals.skipped);
    if (skipped !== undefined) totals.skipped = skipped;
    const failed = finiteNumber(body.totals.failed);
    if (failed !== undefined) totals.failed = failed;
    const findingsCreated = finiteNumber(body.totals.findingsCreated);
    if (findingsCreated !== undefined) totals.findingsCreated = findingsCreated;
    const durationMs = finiteNumber(body.totals.durationMs);
    if (durationMs !== undefined) totals.durationMs = durationMs;
    if (Object.keys(totals).length > 0) result.totals = totals;
  }
  return result;
}

/** Derive a conversation title from its first message, as chat products do. */
export function titleFromMessage(message: string, max = 60): string {
  const collapsed = message.replace(/\s+/g, " ").trim();
  if (collapsed.length <= max) return collapsed;
  const cut = collapsed.slice(0, max);
  const lastSpace = cut.lastIndexOf(" ");
  return `${(lastSpace > 20 ? cut.slice(0, lastSpace) : cut).trimEnd()}…`;
}
