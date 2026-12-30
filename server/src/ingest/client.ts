/**
 * @file src/ingest/client.ts
 * @description HTTP adapter for an external ingest service: start a job, read it, and
 * run the operator's two controls over it (delete a liquidated one, retry it).
 *
 * ## This file knows the PROTOCOL, not the provider
 *
 * The service behind this adapter lives in another repository and is deployed
 * separately. Nothing here encodes how it is built, started, bound or migrated:
 * that knowledge belongs to whoever operates it. If it moves, changes its address,
 * or is replaced by another implementation of the same protocol, the fix is
 * configuration — `INGEST_API_BASE_URL` — and this file does not change.
 *
 * What it does encode is the wire contract, because a client cannot be ignorant of
 * the protocol it speaks: two independent dimensions, real stage names, no
 * percentage, and `404` ≠ `503`.
 *
 * ## Two rules about headers that are not negotiable
 *
 * The service rejects a request whose `Host` is not the address it bound, and
 * rejects a foreign `Origin`. It publishes no CORS headers and answers no
 * preflight. Both follow from one decision: this adapter is server-side only.
 *
 *  1. **Never forward the browser's `Host`.** The browser talks to this product,
 *     so its `Host` names this product. Node derives `Host` from the request URL
 *     and ignores an explicit one, which happens to make the correct construction
 *     the only possible one: build the URL from the configured origin and send no
 *     `Host` of our own.
 *  2. **Never forward the browser's `Origin`.** It would name this product's
 *     origin and fail the service's same-origin check. This adapter sends no
 *     `Origin` at all.
 *
 * ## What it does NOT do
 *
 * It does not reshape the payload. Every field (`ingest.status`, `ingest.stage`,
 * `ingest.attempts`, `compile.status`, `compile.stage`, `compile.progress`) is
 * forwarded byte for byte. A proxy that "normalizes" the two dimensions is exactly
 * how a UI starts inventing state the pipeline never reported.
 */

/** An upstream answer, whether or not it was a success. */
export interface UpstreamResponse {
  /** Status the upstream answered with, preserved so 404 and 503 stay distinct. */
  status: number;
  /** Parsed JSON body, or `undefined` when the body was not JSON. */
  body: unknown;
}

/** The upstream could not be reached at all, which is NOT one of its HTTP answers. */
export class IngestServiceUnreachable extends Error {
  readonly reason: "timeout" | "network";

  constructor(reason: "timeout" | "network", message: string) {
    super(message);
    this.reason = reason;
  }
}

/** What `createJob` needs to start a job. */
export interface CreateJobInput {
  source: string;
  compile: boolean;
  stackId?: string | undefined;
  /**
   * The ontology contract, as the service's own literal (`open` / `strict` / `persist`).
   *
   * A plain `string` on purpose: validation belongs to the route layer (`requireTarget`),
   * which refuses anything else before any upstream call. An adapter that validated again
   * would be a second authority for a rule the service owns.
   */
  ontologyContract?: string | undefined;
}

/** One job as accepted by the async start endpoint. */
export interface AcceptedJob {
  jobId: string;
  status: string;
  stage: string;
  ingest: unknown;
  compile: unknown;
}

export interface IngestClientOptions {
  /** Origin of the service, e.g. `http://host:4173`. Never a path. */
  baseUrl: string;
  /**
   * Read timeout in milliseconds. Job reads are snapshots and return immediately;
   * a slow one means the service is wedged, and a poller must learn that quickly
   * rather than hanging behind a socket that will never answer.
   */
  timeoutMs?: number;
  /**
   * Deadline in milliseconds for `compileStack` alone. Absent -> the general `timeoutMs`
   * applies, so existing callers keep their current behaviour. The synchronous stack
   * compile can legitimately outlive the read deadline that suits a job snapshot.
   */
  compileTimeoutMs?: number;
  /**
   * Deadline in milliseconds for `compileStackKg` alone, the stack-wide KG recompile.
   * Absent -> the general `timeoutMs` applies, so existing callers keep their current
   * behaviour. That call runs the KG phase for every live document of the Stack inside ONE
   * synchronous request, so it legitimately outlives both the read deadline and the wiki
   * stack compile deadline; no other method (not even `lintStackKg`) uses it.
   */
  recompileKgTimeoutMs?: number;
  /** Injection seam for tests. */
  fetchImpl?: typeof fetch;
}

/**
 * The stack compile call (`compileStack`) speaks the host's `/api/compile?stackId=` route,
 * not a `/stacks/*` resource, and takes no body.
 *
 * The eight contradiction acts (R1-R8) this adapter speaks on the `/stacks/*` resource family.
 *
 * Types quote the backend contract field for field and invent none: a field the contract
 * names without a type stays `unknown` here instead of receiving a constraint this client
 * has no authority to state. Every 200 payload still travels unreshaped through
 * `UpstreamResponse`; these interfaces exist so a consumer reads the contract as written.
 */

/**
 * R1: one contradiction finding, exactly the keys the backend publishes.
 *
 * `prose` is the optional provenance object (provider `db2e29ca`) appended LAST on the wire —
 * after `refutedRelationshipIds` — and only when the stored value is not null; its six keys are
 * all optional.
 */
export interface ContradictionFinding {
  stackId: string;
  findingId: string;
  rule: string;
  threat: "HIGH" | "MEDIUM" | "LOW";
  tier: unknown;
  class: "entity" | "relationship";
  subject: unknown;
  message: string;
  confidence: unknown;
  classification: unknown;
  severityBand: unknown;
  explanation: unknown;
  evidenceFingerprint: unknown;
  status: string;
  resolvedAt: string | null;
  runs: unknown;
  firstSeenAt: string;
  lastSeenAt: string;
  prose?: {
    documentId?: string | null;
    page?: string;
    line?: number;
    claim?: string;
    citation?: string;
    fragment?: string;
  };
}

/** R2: the seven literals the resolve act admits, matched case-sensitively and untrimmed. */
export type ContradictionResolveStatus =
  | "keep_both"
  | "mark_disputed"
  | "supersede"
  | "reject_claim"
  | "request_more_evidence"
  | "human_review"
  | "refuted";

/**
 * R2 request body: `status` always; `reason` and `actor` are required only for `refuted`, and
 * `refutedBy` is its optional array of relationship ids. For the other six statuses the route
 * supplies `status` ALONE and these optional keys stay absent.
 */
export interface ResolveContradictionInput {
  status: ContradictionResolveStatus;
  reason?: string;
  actor?: string;
  refutedBy?: readonly string[];
}

/** R2 200 payload. */
export interface ResolveContradictionResult {
  outcome: "resolved" | "refused";
  findingId: string;
  status: string;
  reason: string;
  resolvedAt: string;
  message: string;
  /** The finding's relationship sides retired by this call, sorted; `[]` when none or refused. */
  refutedRelationshipIds: readonly string[];
  /** Source documents behind the refuted claims, sorted and deduplicated; `[]` when none or refused. */
  refutedSourceDocumentIds: readonly string[];
}

/** R3 200 payload (the act takes no request body at all). */
export interface AcceptFindingResult {
  outcome: "accepted" | "refused";
  findingId: string;
  rule: string;
  reason: string;
  findingCount: number;
  acceptedCount: number;
  message: string;
}

/** R4: the literals the `?status=` filter admits. */
export type ContradictionBlockStatus = "open" | "justified" | "rejected";

/** R4: one contradiction block. */
export interface ContradictionBlock {
  stackId: string;
  token: string;
  findingId: string;
  status: ContradictionBlockStatus;
  note: unknown;
  createdAt: string;
  resolvedAt: string | null;
}

/** R5: the two answers a block admits; `justified` lifts the quarantine, `rejected` keeps it. */
export type ContradictionBlockResolution = "justified" | "rejected";

/** R5 request body: all three fields required and non-blank. */
export interface ResolveContradictionBlockInput {
  resolution: ContradictionBlockResolution;
  reason: string;
  actor: string;
}

/** R5 200 payload; `note` is the contract's literal `null`. */
export interface ResolveContradictionBlockResult {
  outcome: string;
  token: string;
  findingId: string;
  status: ContradictionBlockResolution;
  reason: string;
  note: null;
  resolvedAt: string;
  message: string;
}

/** R6 request body: all three fields required and non-blank. */
export interface SupersedeRelationshipInput {
  supersededBy: string;
  reason: string;
  actor: string;
}

/** R6 200 payload. */
export interface SupersedeRelationshipResult {
  outcome: "superseded";
  relationshipId: string;
  supersededBy: string;
  supersededAt: string;
  message: string;
}

/** R7 request body: both fields required and non-blank. */
export interface RetireRelationshipInput {
  reason: string;
  actor: string;
}

/** R7 200 payload. */
export interface RetireRelationshipResult {
  outcome: "retired";
  relationshipId: string;
  from: unknown;
  to: unknown;
  type: unknown;
  polarity: unknown;
  modality: unknown;
  retiredAt: string;
  message: string;
}

/** R8 request body: all three fields required and non-blank. */
export interface SupersedeDocumentInput {
  supersededBy: string;
  reason: string;
  actor: string;
}

/** R8 200 payload. */
export interface SupersedeDocumentResult {
  outcome: "superseded";
  documentId: string;
  supersededBy: string;
  supersededAt: string;
  message: string;
}

/**
 * CONTRATO 1: the raw multipart body of a source replacement, exactly as the browser sent it.
 *
 * No parser and no re-encoder: the bytes and the caller's own `content-type` (boundary
 * included) travel upstream verbatim. The contract assigns the `400`/`422 invalid_file`
 * answers to the backend, so a form rebuilt here would change who answers them.
 */
export interface UpdateDocumentSourceInput {
  /** The raw request bytes, forwarded untouched. */
  bytes: Uint8Array;
  /**
   * The incoming request's `content-type` header verbatim, boundary included. `undefined`
   * when the caller sent none: no header is invented, and the service's own refusal is the
   * answer.
   */
  contentType: string | undefined;
}

export class IngestClient {
  private readonly baseUrl: string;
  private readonly timeoutMs: number;
  /** The compile deadline, falling back to the general one when no caller set it. */
  private readonly compileTimeoutMs: number;
  /** The stack-wide KG recompile deadline, falling back to the general one. */
  private readonly recompileKgTimeoutMs: number;
  private readonly doFetch: typeof fetch;

  constructor(options: IngestClientOptions) {
    // Trailing slashes would produce `//ingest/...`; the origin is the whole address.
    this.baseUrl = options.baseUrl.replace(/\/+$/, "");
    this.timeoutMs = options.timeoutMs ?? 10_000;
    this.compileTimeoutMs = options.compileTimeoutMs ?? this.timeoutMs;
    this.recompileKgTimeoutMs = options.recompileKgTimeoutMs ?? this.timeoutMs;
    this.doFetch = options.fetchImpl ?? fetch.bind(globalThis);
  }

  /**
   * Start an asynchronous ingest.
   *
   * The async flag is FORCED, not forwarded from the caller. Without it the
   * endpoint runs the whole pipeline inside the response and blocks for minutes,
   * which is the failure this feature removes; a caller that forgot the flag would
   * turn a status screen into a hung request. The compile choice is honoured,
   * because that is a real decision.
   *
   * @param input - Source identity, resolved on the SERVICE's filesystem, and
   *   whether to compile afterwards.
   */
  async createJob(input: CreateJobInput): Promise<UpstreamResponse> {
    // `stackId` and `ontologyContract` travel in the QUERY, matching the read routes,
    // so a caller always names the Stack in the same place regardless of the verb - and
    // the contract is NEVER a body field: the service ignores one there, so a caller
    // who sent it in the body would believe it asked for something it did not.
    return this.request("POST", `/api/ingest${createQuery(input)}`, {
      source: input.source,
      async: true,
      compile: input.compile,
    });
  }

  /**
   * The Stack ids this endpoint can reach.
   *
   * A plain read of the service's own `/stacks` listing: it costs one request and
   * needs no MCP session, which is why it is usable on a request path where opening
   * a second protocol connection would be out of proportion. A failure here is
   * deliberately NOT fatal - if the listing cannot be read, callers fall back to the
   * upstream's own validation rather than refusing every create.
   */
  async listStackIds(): Promise<string[] | undefined> {
    const response = await this.request("GET", "/stacks");
    if (response.status !== 200 || !Array.isArray(response.body)) return undefined;
    return (response.body as Array<{ id?: unknown }>)
      .map((entry) => (typeof entry?.id === "string" ? entry.id : undefined))
      .filter((id): id is string => id !== undefined);
  }

  /**
   * Every source the wiki holds in one Stack: its content hashes and when they landed.
   *
   * The Stack is a PATH segment here, not a `?stackId=` query parameter, and that is not
   * an inconsistency: this is the service's own Stack RESOURCE (`/stacks/*`), whose routes
   * take the id in the path, while `stackQuery` belongs to the ingest job API
   * (`/api/ingest/*`) which selects a Stack with a parameter. One base URL serves both.
   *
   * The body is returned unreshaped, like every other read here: what the listing carries
   * is the provider's contract, and reading it is the caller's job.
   */
  async listStackDocuments(stackId: string): Promise<UpstreamResponse> {
    return this.request("GET", `/stacks/${encodeURIComponent(stackId)}/documents`);
  }

  /**
   * Every source the wiki publishes in one Stack, WITH the document each one came from.
   *
   * A DIFFERENT resource from the listing above, and the difference is the whole reason this
   * method exists: `GET /stacks/<stackId>/documents` publishes content hashes (what the mark
   * compares), while `GET /stacks/<stackId>/sources` publishes, per source,
   * `{ documentId, storagePath, sourceIdentity, state }` — an `documentId` we can compare to
   * OUR document id, beside the `storagePath` a deletion addresses.
   *
   * The id is a PATH segment and travels encoded, like every other `/stacks/*` call here.
   * The body is returned unreshaped: reading it is the caller's job
   * (`readWikiSources`/`selectWikiSource` in `../api/document-ingest-state.ts`), because a
   * client that reshaped another service's answer is a client that drops the next field the
   * provider adds.
   */
  async listStackSources(stackId: string): Promise<UpstreamResponse> {
    return this.request("GET", `/stacks/${encodeURIComponent(stackId)}/sources`);
  }

  /**
   * Delete ONE source the wiki holds, and let it recompile without it.
   *
   * `DELETE /stacks/<stackId>/sources/<identity>`, where identity is the wiki's own
   * `storage_path` for the source — not our document id and not the upload's filename: the
   * wiki deletes the file IT stored, and that path is the only handle it accepts.
   *
   * PATH SEGMENTS, not `?stackId=`, for the same reason `listStackDocuments` uses them: this
   * is the service's own Stack RESOURCE (`/stacks/*`), whose routes take the id in the path,
   * while `stackQuery` belongs to the ingest job API (`/api/ingest/*`), which selects a Stack
   * with a parameter. One base URL serves both, and mixing them would 404 on one family.
   *
   * The identity is encoded as ONE path segment, and that is the whole point of the call
   * rather than a detail: a real `storage_path` looks like `wiki/sources/informe.md`, and
   * sending it raw would address three segments the wiki does not have. `encodeURIComponent`
   * makes the slashes part of the NAME. A blank identity is refused before the wire — `.../
   * sources/` with nothing after it names a collection, not a source — instead of being sent
   * as a request that cannot mean what the caller intended.
   */
  async deleteSource(stackId: string, identity: string): Promise<UpstreamResponse> {
    const source = identity.trim();
    if (!source) throw new Error("a source deletion needs the wiki's storage_path for the source");
    return this.request(
      "DELETE",
      `/stacks/${encodeURIComponent(stackId)}/sources/${encodeURIComponent(source)}`,
    );
  }

  /**
   * Run the wiki's corpus lint for one Stack, and hand back its summary unread.
   *
   * `POST /api/lint` returns counts by severity (`errors` / `warnings` / `info`) plus a
   * FLAT `results` array. Those severities are a different axis from the HIGH/MEDIUM/LOW
   * `threat` tiers the rest of this product talks about, so nothing here maps one onto the
   * other: reading a severity as a threat tier would relabel findings nobody re-assessed.
   *
   * The body is NOT inspected. `health` and `results` travel exactly as the service wrote
   * them, including the fields this product does not use, because a client that understands
   * one field is the client that drops the next one the provider adds.
   *
   * No request body: the service's lint route takes none, and a body invented here would be
   * this adapter guessing a contract it does not own. If the service ever demands one, its
   * refusal is the fact to report, not a shape to invent.
   *
   * NO result is remembered anywhere. Every call is a request, which is the whole point:
   * a corpus summary served from an earlier run would be shown as current, and "current" is
   * the only thing a lint result is good for.
   *
   * The Stack travels in the query like the job reads (`stackQuery`), because this is the
   * `?stackId=` family of the service's API rather than one of its `/stacks/*` resources.
   */
  async lintCorpus(stackId?: string): Promise<UpstreamResponse> {
    return this.request("POST", `/api/lint${stackQuery(stackId)}`);
  }

  /**
   * Regenerate the wiki prose for one Stack from the content already stored, SYNCHRONOUSLY.
   *
   * `POST /api/compile?stackId=<stackId>` is the HOST's stack compile: it reads
   * `wiki.source_documents` (already updated by a source replacement), compiles the whole
   * Stack and answers `{...CompileResult, dimensions}`. It does NOT re-read the source, and
   * it is NOT the KG per-document route `/stacks/:stackId/documents/:docId/compile`, which
   * reads stored chunks and writes KG without compiling prose.
   *
   * No request body, no `content-type` and no API key: the host's origin policy admits a
   * server-to-server call with no `Origin` header when the `Host` matches its bound address
   * and `Sec-Fetch-Site` is not `cross-site` — which is exactly what `request()` sends, since
   * it never forwards a browser header and never injects one.
   *
   * `mode` is an optional passthrough of the engine contract: provided, the query carries
   * `&mode=<value>`; absent, the URL is byte-identical and the service's default applies.
   */
  async compileStack(stackId: string, mode?: string): Promise<UpstreamResponse> {
    return this.request(
      "POST",
      `/api/compile${compileQuery({ stackId, mode })}`,
      undefined,
      undefined,
      this.compileTimeoutMs,
    );
  }

  /**
   * Recompile the KG for EVERY live document of one Stack, SYNCHRONOUSLY.
   *
   * `POST /stacks/:stackId/compile-kg` is the KG service's own Stack resource, so the Stack
   * id is ONE percent-encoded PATH segment like every other `/stacks/*` call here — not part
   * of the `?stackId=` family the ingest job API uses.
   *
   * No request body is passed on purpose: `request()` then sends neither a payload nor a
   * `content-type`, which is the contract's "SIN body". It also sends no `Origin`, no `Host`
   * of its own and no API key, which is what the service's origin policy admits from a
   * server-to-server call.
   *
   * This is the ONE caller of `recompileKgTimeoutMs`: a stack-wide KG compile runs per
   * document, sequentially, inside one response, so it can outlive every other deadline.
   *
   * `mode` is the same optional passthrough as `compileStack`: provided, `?mode=<value>`;
   * absent, the URL carries no query at all.
   */
  async compileStackKg(stackId: string, mode?: string): Promise<UpstreamResponse> {
    return this.request(
      "POST",
      `/stacks/${encodeURIComponent(stackId)}/compile-kg${compileQuery({ mode })}`,
      undefined,
      undefined,
      this.recompileKgTimeoutMs,
    );
  }

  /**
   * Run the KG lint for one Stack, SYNCHRONOUSLY.
   *
   * `POST /stacks/:stackId/lint`, addressed with the Stack id as ONE percent-encoded path
   * segment, no body and no `content-type`. It keeps the general `timeoutMs`: the contract
   * gives the lint no deadline of its own, and the recompile deadline belongs to the
   * stack-wide compile alone.
   */
  async lintStackKg(stackId: string): Promise<UpstreamResponse> {
    return this.request("POST", `/stacks/${encodeURIComponent(stackId)}/lint`);
  }

  /** Read one job snapshot. 404 (unknown id) and 503 (no tracking) are distinct. */
  async getJob(id: string, stackId?: string): Promise<UpstreamResponse> {
    return this.request("GET", `/api/ingest/jobs/${encodeURIComponent(id)}${stackQuery(stackId)}`);
  }

  /** Read every retained job, newest first, as the service orders them. */
  async listJobs(stackId?: string): Promise<UpstreamResponse> {
    return this.request("GET", `/api/ingest/jobs${stackQuery(stackId)}`);
  }

  // ---------------------------------------------------------------------------
  // Compile jobs — the host's `/api/compile/jobs` family, the `?stackId=` sibling of the
  // ingest job reads above. All three keep the general `timeoutMs`: the create answers `202`
  // immediately and the job is followed by polling, so none of them owns a dedicated
  // deadline, and none of them invents a body.
  // ---------------------------------------------------------------------------

  /**
   * Start a compile job for one Stack: `POST /api/compile/jobs?stackId=<stackId>`.
   *
   * Body-less on purpose: no body argument is passed to `request()`, so it sends neither a
   * payload nor a `content-type`. The host contract carries the Stack in the query only.
   * `mode` is the same optional passthrough as `compileStack`: provided,
   * `&mode=<value>`; absent, the URL is byte-identical.
   */
  async createCompileJob(stackId: string, mode?: string): Promise<UpstreamResponse> {
    return this.request("POST", `/api/compile/jobs${compileQuery({ stackId, mode })}`);
  }

  /** Read every retained compile job of one Stack: `GET /api/compile/jobs?stackId=<stackId>`. */
  async listCompileJobs(stackId: string): Promise<UpstreamResponse> {
    return this.request("GET", `/api/compile/jobs${stackQuery(stackId)}`);
  }

  /**
   * Read one compile job snapshot: `GET /api/compile/jobs/:id?stackId=<stackId>`.
   *
   * The id is ONE percent-encoded PATH segment, while the Stack travels in the query like
   * the ingest job reads beside it.
   */
  async getCompileJob(id: string, stackId: string): Promise<UpstreamResponse> {
    return this.request(
      "GET",
      `/api/compile/jobs/${encodeURIComponent(id)}${stackQuery(stackId)}`,
    );
  }

  /**
   * Delete a liquidated job row.
   *
   * Only the SERVICE decides whether a row may be cleaned up, and its refusals are
   * different facts rather than one failure: `409 job_still_working` says the job is
   * running and that this call does NOT interrupt it, `409 job_changed` says the row
   * moved since it was read, `404 job_not_found` says this host never had it. All three
   * travel to the caller unchanged, and none of them is retried here: repeating the
   * operation the host just refused is not a recovery, it is the same refusal again.
   */
  async deleteJob(id: string, stackId?: string): Promise<UpstreamResponse> {
    return this.request("DELETE", `/api/ingest/jobs/${encodeURIComponent(id)}${stackQuery(stackId)}`);
  }

  /**
   * Re-execute a liquidated job as a NEW job, minted by the service (`ing_${ulid()}`).
   *
   * The original row is untouched, so a caller must follow the id it gets BACK rather
   * than the one it sent; `newJobId` below reads it from whichever key the host used.
   * Both operations share the host's one guard — a row can be re-executed exactly when
   * it can be cleaned up — which is why a working job is refused here as well.
   */
  async retryJob(id: string, stackId?: string): Promise<UpstreamResponse> {
    return this.request(
      "POST",
      `/api/ingest/jobs/${encodeURIComponent(id)}/retry${stackQuery(stackId)}`,
    );
  }

  // ---------------------------------------------------------------------------
  // Contradiction acts (R1-R8). Same `/stacks/*` resource family as the reads above:
  // every id is ONE percent-encoded path segment, and every body carries ONLY the keys
  // the contract names (the route layer validated them before this call).
  // ---------------------------------------------------------------------------

  /** R1: `GET /stacks/:stackId/contradictions`, the Stack's findings unreshaped. */
  async listContradictions(stackId: string): Promise<UpstreamResponse> {
    return this.request("GET", `/stacks/${encodeURIComponent(stackId)}/contradictions`);
  }

  /**
   * R2: `POST /stacks/:stackId/contradictions/:findingId/resolve`, body `{ status, reason?,
   * actor?, refutedBy? }` with conditional spread: an optional key is sent only when the route
   * supplied it, never as `key: undefined`.
   */
  async resolveContradiction(
    stackId: string,
    findingId: string,
    input: ResolveContradictionInput,
  ): Promise<UpstreamResponse> {
    return this.request(
      "POST",
      `/stacks/${encodeURIComponent(stackId)}/contradictions/${encodeURIComponent(findingId)}/resolve`,
      {
        status: input.status,
        ...(input.reason === undefined ? {} : { reason: input.reason }),
        ...(input.actor === undefined ? {} : { actor: input.actor }),
        ...(input.refutedBy === undefined ? {} : { refutedBy: input.refutedBy }),
      },
    );
  }

  /**
   * R3: `POST /stacks/:stackId/findings/:findingId/accept`, with NO body at all.
   *
   * No body argument is passed on purpose: `request()` then sends neither a payload nor a
   * `content-type`, which is the contract's "SIN body". An unknown Stack answers `200
   * refused` upstream, so nothing here pre-checks the Stack.
   */
  async acceptFinding(stackId: string, findingId: string): Promise<UpstreamResponse> {
    return this.request(
      "POST",
      `/stacks/${encodeURIComponent(stackId)}/findings/${encodeURIComponent(findingId)}/accept`,
    );
  }

  /**
   * R4: `GET /stacks/:stackId/contradiction-blocks[?status=...]`.
   *
   * Absent or blank omits the parameter (the service's own default is `open`); a non-blank
   * value travels RAW, encoded, never trimmed — the route layer already refused anything
   * outside the admitted literals.
   */
  async listContradictionBlocks(stackId: string, status?: string): Promise<UpstreamResponse> {
    const raw = status;
    const query = raw !== undefined && raw.trim() !== "" ? `?status=${encodeURIComponent(raw)}` : "";
    return this.request(
      "GET",
      `/stacks/${encodeURIComponent(stackId)}/contradiction-blocks${query}`,
    );
  }

  /** R5: `POST /stacks/:stackId/contradiction-blocks/:token/resolve`, the three fields verbatim. */
  async resolveContradictionBlock(
    stackId: string,
    token: string,
    input: ResolveContradictionBlockInput,
  ): Promise<UpstreamResponse> {
    return this.request(
      "POST",
      `/stacks/${encodeURIComponent(stackId)}/contradiction-blocks/${encodeURIComponent(token)}/resolve`,
      { resolution: input.resolution, reason: input.reason, actor: input.actor },
    );
  }

  /**
   * S6: `GET /stacks/:stackId/relationships[?include_retired=...]`, the Stack's relationships
   * unreshaped.
   *
   * Every entry of `includeRetired` becomes its OWN `include_retired=` query pair, encoded and
   * in order; an absent or empty list sends no query at all, so the service's default decides.
   * Nothing is trimmed, lowercased, dropped or folded — a blank value travels as
   * `include_retired=`, a repeated key as repeated pairs — because validity is the service's
   * call, not this adapter's. The Stack id is one percent-encoded path segment, like every
   * other `/stacks/*` read here: this is the service's Stack RESOURCE, not the `?stackId=`
   * family.
   */
  async listStackRelationships(
    stackId: string,
    includeRetired?: readonly string[],
  ): Promise<UpstreamResponse> {
    const pairs = (includeRetired ?? []).map(
      (value) => `include_retired=${encodeURIComponent(value)}`,
    );
    const query = pairs.length === 0 ? "" : `?${pairs.join("&")}`;
    return this.request("GET", `/stacks/${encodeURIComponent(stackId)}/relationships${query}`);
  }

  /** R6: `POST /stacks/:stackId/relationships/:relationshipId/supersede`. */
  async supersedeRelationship(
    stackId: string,
    relationshipId: string,
    input: SupersedeRelationshipInput,
  ): Promise<UpstreamResponse> {
    return this.request(
      "POST",
      `/stacks/${encodeURIComponent(stackId)}/relationships/${encodeURIComponent(relationshipId)}/supersede`,
      { supersededBy: input.supersededBy, reason: input.reason, actor: input.actor },
    );
  }

  /** R7: `POST /stacks/:stackId/relationships/:relationshipId/retire`. */
  async retireRelationship(
    stackId: string,
    relationshipId: string,
    input: RetireRelationshipInput,
  ): Promise<UpstreamResponse> {
    return this.request(
      "POST",
      `/stacks/${encodeURIComponent(stackId)}/relationships/${encodeURIComponent(relationshipId)}/retire`,
      { reason: input.reason, actor: input.actor },
    );
  }

  /**
   * R8: `POST /stacks/:stackId/documents/:documentId/supersede`.
   *
   * `documentId` travels percent-encoded like every other segment, which is what makes the
   * upstream receive the SAME raw segment the browser sent: the router decoded it once on
   * the way in, and the backend does not decode it again.
   */
  async supersedeDocument(
    stackId: string,
    documentId: string,
    input: SupersedeDocumentInput,
  ): Promise<UpstreamResponse> {
    return this.request(
      "POST",
      `/stacks/${encodeURIComponent(stackId)}/documents/${encodeURIComponent(documentId)}/supersede`,
      { supersededBy: input.supersededBy, reason: input.reason, actor: input.actor },
    );
  }

  /**
   * CONTRATO 1: `PUT /stacks/:stackId/documents/:documentId`, multipart with ONE `file` field.
   *
   * NO `reason` and NO `actor` here: the act itself fixes `source_replaced` / `documents-api`,
   * and a caller-supplied pair would be a second authority for a field the service owns.
   *
   * The body travels as the RAW multipart bytes together with the caller's `content-type`
   * header verbatim (boundary included): this adapter neither parses nor re-encodes the form,
   * so the backend's `400`/`422 invalid_file` answers keep their authority. Both ids are one
   * percent-encoded path segment each — never `?stackId=` — and no query string is sent.
   * Extension, UUID and field count are NOT validated here: those answers are the service's,
   * and the response travels unreshaped like every other act.
   */
  async updateDocumentSource(
    stackId: string,
    documentId: string,
    input: UpdateDocumentSourceInput,
  ): Promise<UpstreamResponse> {
    return this.request(
      "PUT",
      `/stacks/${encodeURIComponent(stackId)}/documents/${encodeURIComponent(documentId)}`,
      undefined,
      { bytes: input.bytes, contentType: input.contentType },
    );
  }

  private async request(
    method: string,
    path: string,
    body?: unknown,
    raw?: { bytes: Uint8Array; contentType: string | undefined },
    timeoutMs: number = this.timeoutMs,
  ): Promise<UpstreamResponse> {
    // The URL is the ONLY source of the Host header. Nothing from the incoming
    // browser request is consulted here: no Host, no Origin, no cookies.
    const url = `${this.baseUrl}${path}`;
    const headers: Record<string, string> = { accept: "application/json" };
    let payload: string | Uint8Array | undefined;
    if (raw) {
      // A transparent forward: the caller's `content-type` goes upstream as received, boundary
      // included, and the bytes are NOT re-encoded. A missing header sends none rather than an
      // invented boundary the service would then have to interpret.
      if (raw.contentType !== undefined && raw.contentType !== "") {
        headers["content-type"] = raw.contentType;
      }
      payload = raw.bytes;
    } else if (body !== undefined) {
      headers["content-type"] = "application/json";
      payload = JSON.stringify(body);
    }

    let response: Response;
    try {
      response = await this.doFetch(url, {
        method,
        headers,
        ...(payload === undefined ? {} : { body: payload }),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (error) {
      // A timeout and a refused connection are different operator problems, so
      // they are reported differently instead of collapsing into "it failed".
      const name = error instanceof Error ? error.name : "";
      if (name === "TimeoutError" || name === "AbortError") {
        throw new IngestServiceUnreachable(
          "timeout",
          `the ingest service did not answer within ${timeoutMs}ms at ${this.baseUrl}`,
        );
      }
      throw new IngestServiceUnreachable(
        "network",
        `cannot reach the ingest service at ${this.baseUrl}: ${messageOf(error)}`,
      );
    }

    return { status: response.status, body: await parseBody(response) };
  }
}

/**
 * The id of the job a retry minted, read from the payload the service answered with.
 *
 * Two keys appear in the wild: `jobId`, which the start route already answers with, and
 * `id`, which is what a job snapshot calls the same value. Reading both is the point —
 * a reader pinned to one shape eventually polls `undefined`, and the failure shows up as
 * a spinner rather than as an error. The payload is only READ: the retry route forwards
 * it byte for byte, because a body this adapter rewrote would bind every client to a
 * shape the provider never promised.
 *
 * Blank counts as absent: an id of whitespace names no job anyone can read.
 */
export function newJobId(body: unknown): string | undefined {
  if (typeof body !== "object" || body === null) return undefined;
  const record = body as { jobId?: unknown; id?: unknown };
  for (const candidate of [record.jobId, record.id]) {
    if (typeof candidate !== "string") continue;
    const trimmed = candidate.trim();
    if (trimmed) return trimmed;
  }
  return undefined;
}

/**
 * The `?stackId=` suffix, or nothing.
 *
 * Absent must stay absent rather than becoming an empty parameter: an empty value
 * would be sent as a Stack named `""`, and the service would have to guess whether
 * that means "the bound one" or "a Stack with no id".
 */
function stackQuery(stackId: string | undefined): string {
  const trimmed = stackId?.trim();
  return trimmed ? `?stackId=${encodeURIComponent(trimmed)}` : "";
}

/**
 * The query for the CREATE route only: `?stackId=...&ontology_contract=...`.
 *
 * Deliberately SEPARATE from `stackQuery`, which `getJob`, `listJobs`, `deleteJob`,
 * `retryJob`, `lintCorpus` and `listStackIds` share: widening that builder would change
 * URLs those calls have nothing to do with, so it stays byte-identical and this builder
 * serves `createJob` alone.
 *
 * The rules are the same per pair: a blank or absent value contributes nothing (never an
 * empty parameter), the value is `encodeURIComponent`-encoded, and the leading `?`
 * appears only when at least one pair survives. `ontologyContract` is NOT trimmed before
 * it is encoded: the service's values are exact literals, and normalizing one here would
 * send a value the caller did not type.
 */
function createQuery(input: {
  stackId?: string | undefined;
  ontologyContract?: string | undefined;
}): string {
  const pairs: string[] = [];
  const stackId = input.stackId?.trim();
  if (stackId) pairs.push(`stackId=${encodeURIComponent(stackId)}`);
  const contract = input.ontologyContract;
  if (contract !== undefined && contract.trim() !== "") {
    pairs.push(`ontology_contract=${encodeURIComponent(contract)}`);
  }
  return pairs.length > 0 ? `?${pairs.join("&")}` : "";
}

/**
 * The query for the compile-family routes that accept `mode`: `?stackId=...&mode=...` on
 * `compileStack` and `createCompileJob`, and `?mode=...` on `compileStackKg`.
 *
 * Deliberately SEPARATE from `stackQuery`, for the same reason `createQuery` is: widening
 * that shared builder would change URLs of every ingest-job read, so it stays byte-identical
 * and this builder serves the compile calls alone. The rules are the same per pair: a blank
 * or absent value contributes nothing, the value is `encodeURIComponent`-encoded without
 * trimming, and the leading `?` appears only when at least one pair survives.
 */
function compileQuery(input: {
  stackId?: string | undefined;
  mode?: string | undefined;
}): string {
  const pairs: string[] = [];
  const stackId = input.stackId?.trim();
  if (stackId) pairs.push(`stackId=${encodeURIComponent(stackId)}`);
  const mode = input.mode;
  if (mode !== undefined && mode.trim() !== "") {
    pairs.push(`mode=${encodeURIComponent(mode)}`);
  }
  return pairs.length > 0 ? `?${pairs.join("&")}` : "";
}

async function parseBody(response: Response): Promise<unknown> {
  const text = await response.text().catch(() => "");
  if (text.trim() === "") return undefined;
  try {
    return JSON.parse(text);
  } catch {
    // A non-JSON body is still an answer (a proxy error page, for instance). Keep
    // the text so the caller can show something truer than "unknown error".
    return { error: { code: "invalid_upstream_body", message: text.slice(0, 500) } };
  }
}

function messageOf(error: unknown): string {
  if (error instanceof Error) {
    // `fetch failed` hides the real cause, which is the only actionable part.
    const cause = (error as { cause?: unknown }).cause;
    if (cause instanceof Error) return `${error.message} (${cause.message})`;
    return error.message;
  }
  return String(error);
}
