/**
 * @file src/api/contradiction-routes.ts
 * @description Server-side BFF proxy for the external compilation backend's eight
 * contradiction acts (R1-R8): findings, contradiction blocks, relationship supersede/retire
 * and document supersede — plus the two read-only entity-override listings (S6): the Stack's
 * relationships and its documents, the CONTRATO 1 source replacement
 * (`PUT /stacks/:stackId/documents/:documentId`), the HOST stack compile
 * (`POST /stacks/:stackId/compile`) and the two KG service proxies the stack-wide recompile
 * drives: `POST /stacks/:stackId/compile-kg` and `POST /stacks/:stackId/lint-kg`.
 *
 * ## Why this is a proxy at all
 *
 * Same reasoning as `api/ingest-routes.ts` and `api/lint-routes.ts`: the backend publishes no
 * CORS headers, answers no preflight and has no credential of its own, so the browser talks
 * to this server and this server calls the backend server-side.
 *
 * ## Paths are registered WITHOUT the `/api` prefix
 *
 * The `/api` prefix belongs to the web client's proxy (`web/nginx.conf`, `web/vite.config.ts`):
 * it is stripped before a request reaches this process, so the router's own paths are the
 * ones registered here — exactly as `router.ts` states for its public allowlist.
 *
 * ## Local validation BEFORE any upstream call — for the ACTS; delegated for the listings
 *
 * Every enum and every required string of the eight acts is refused here with a `400` and a
 * snake_case code, before a single upstream request is made: a caller mistake must never travel
 * as if it were a valid instruction, and for those writes the backend's `422` envelope is not
 * the shape this product's clients read. The two read-only listings (S6) deliberately delegate
 * that decision to the service: `GET /stacks/:stackId/relationships` forwards every occurrence
 * of `include_retired` RAW and lets the service's own answer (`422 bool_parsing`, body verbatim,
 * `404` with its own `detail` text) reach the client, because the parameter's accepted tokens
 * and its default belong to the service's contract and not to this proxy.
 *
 * Only the keys the contract names are forwarded; unknown body keys are dropped rather than
 * rejected, because the contract does not forbid them and refusing would invent a rule the
 * service owns. Admitted values travel RAW — never trimmed — and every path segment travels
 * percent-encoded. Query keys outside the contract are never forwarded.
 *
 * ## The source replacement resolves the id space locally, then forwards bytes untouched
 *
 * `PUT /stacks/:stackId/documents/:documentId` is a multipart upload with ONE `file` field and
 * no `reason` nor `actor`. The BODY is forwarded TRANSPARENTLY: the raw body bytes and the
 * caller's `content-type` header (boundary included) reach the backend verbatim, with no
 * multipart parser and no re-encoding anywhere in this server. The contract assigns the
 * `400`/`422 invalid_file` answers — and the extension, UUID and field-count refusals — to the
 * backend, so a form rebuilt here would change who answers them.
 *
 * TWO local decisions happen before that forward, both in the KG envelope `{detail, code}` and
 * both with zero requests to the upstream PUT:
 *
 *  1. The ceiling: `MAX_UPLOAD_BYTES`, answered as `413 payload_too_large`.
 *  2. The ID SPACE (`api/document-id-resolution.ts`). `:documentId` from the document row is a
 *     BFF UUID (`documents.id`), while the upstream expects its own `stack_documents.id`. When
 *     a BFF record exists for `ctx.userId`, the upstream id is resolved from the Stack's
 *     documents listing by exact filename and content-hash disambiguation, refusing `409
 *     document_id_unresolved` / `409 document_id_ambiguous` (or `502
 *     document_listing_unreadable`) rather than guessing. Any id that is not a BFF document of
 *     this user (unknown, foreign, or not a well-formed UUID) travels VERBATIM, so the legacy
 *     upstream-id flow keeps working without reading the listing. Absent the optional store
 *     port the handler always passes the id verbatim.
 *
 * ## Status mapping (mirrors `api/ingest-routes.ts`)
 *
 * `deps.ingest` absent -> `503 ingest_not_configured`. `IngestServiceUnreachable` -> `502
 * ingest_service_<reason>`. Any upstream status below `500`, and `503` itself, travels
 * unchanged with the upstream body — the rule rather than an enumeration, so `400`, `404`,
 * `405`, `409`, `422` and a future `4xx` all pass through. Any other `5xx` is a deployment
 * fault and becomes `502 ingest_service_error`. A `200` payload is forwarded bare: no
 * envelope, no reshape.
 */

import type { Router } from "../http/router.ts";
import { HttpError, sendJson } from "../http/router.ts";
import { IngestServiceUnreachable, type UpstreamResponse } from "../ingest/client.ts";
import type {
  ResolveContradictionBlockInput,
  ResolveContradictionInput,
  RetireRelationshipInput,
  SupersedeDocumentInput,
  SupersedeRelationshipInput,
  UpdateDocumentSourceInput,
} from "../ingest/client.ts";
import { capabilityPath, MAX_UPLOAD_BYTES } from "./document-routes.ts";
import {
  isUuid,
  readWikiDocumentRows,
  resolveCapabilityFirst,
  resolveUpstreamDocumentSelection,
  type BffDocumentIdentity,
} from "./document-id-resolution.ts";
import { logUpstream502 } from "./upstream-502-log.ts";

/**
 * The fifteen backend calls these routes need, and nothing else.
 *
 * Narrower than `IngestClient` on purpose, the way `RetractionClient` is in
 * `api/document-retraction.ts`: these routes acquire no opinion about ingest jobs or Stack
 * listings, and a narrow seam lets a test count "zero upstream calls" without a network.
 */
export interface ContradictionClient {
  /**
   * S6: `GET /stacks/:stackId/relationships[?include_retired=...]`.
   *
   * The second argument carries EVERY occurrence the caller sent, in order and verbatim: the
   * adapter emits one upstream pair per entry and holds no opinion about which values are
   * valid — that decision belongs to the service.
   */
  listStackRelationships(
    stackId: string,
    includeRetired?: readonly string[],
  ): Promise<UpstreamResponse>;
  /** S6: `GET /stacks/:stackId/documents` (the existing Stack documents read). */
  listStackDocuments(stackId: string): Promise<UpstreamResponse>;
  /**
   * `GET /stacks/:stackId/sources`: the ONLY listing that publishes the capability path we
   * built at ingest (`storagePath`), read by the source replacement to resolve the id space.
   */
  listStackSources(stackId: string): Promise<UpstreamResponse>;
  /** R1: `GET /stacks/:stackId/contradictions`. */
  listContradictions(stackId: string): Promise<UpstreamResponse>;
  /** R2: `POST /stacks/:stackId/contradictions/:findingId/resolve`. */
  resolveContradiction(
    stackId: string,
    findingId: string,
    input: ResolveContradictionInput,
  ): Promise<UpstreamResponse>;
  /** R3: `POST /stacks/:stackId/findings/:findingId/accept` (no body). */
  acceptFinding(stackId: string, findingId: string): Promise<UpstreamResponse>;
  /** R4: `GET /stacks/:stackId/contradiction-blocks[?status=...]`. */
  listContradictionBlocks(stackId: string, status?: string): Promise<UpstreamResponse>;
  /** R5: `POST /stacks/:stackId/contradiction-blocks/:token/resolve`. */
  resolveContradictionBlock(
    stackId: string,
    token: string,
    input: ResolveContradictionBlockInput,
  ): Promise<UpstreamResponse>;
  /** R6: `POST /stacks/:stackId/relationships/:relationshipId/supersede`. */
  supersedeRelationship(
    stackId: string,
    relationshipId: string,
    input: SupersedeRelationshipInput,
  ): Promise<UpstreamResponse>;
  /** R7: `POST /stacks/:stackId/relationships/:relationshipId/retire`. */
  retireRelationship(
    stackId: string,
    relationshipId: string,
    input: RetireRelationshipInput,
  ): Promise<UpstreamResponse>;
  /** R8: `POST /stacks/:stackId/documents/:documentId/supersede`. */
  supersedeDocument(
    stackId: string,
    documentId: string,
    input: SupersedeDocumentInput,
  ): Promise<UpstreamResponse>;
  /**
   * CONTRATO 1: `PUT /stacks/:stackId/documents/:documentId` — the transparent multipart
   * forward of a source replacement (raw bytes plus the caller's own `content-type`).
   */
  updateDocumentSource(
    stackId: string,
    documentId: string,
    input: UpdateDocumentSourceInput,
  ): Promise<UpstreamResponse>;
  /**
   * HOST stack compile: `POST /api/compile?stackId=<stackId>` — regenerates the wiki prose
   * synchronously from the stored sources, no body and no API key.
   */
  compileStack(stackId: string): Promise<UpstreamResponse>;
  /**
   * Stack-wide KG recompile: `POST /stacks/:stackId/compile-kg` — the KG compile phase for
   * every live document of the Stack, synchronously, no body and no API key. Carries its own
   * deadline in the adapter (`recompileKgTimeoutMs`), never one chosen here.
   */
  compileStackKg(stackId: string): Promise<UpstreamResponse>;
  /**
   * KG lint for the whole Stack: `POST /stacks/:stackId/lint` — no body and no API key. One
   * path segment of difference on this side (`lint-kg`), none upstream.
   */
  lintStackKg(stackId: string): Promise<UpstreamResponse>;
}

/**
 * The narrow read this route needs from the BFF document store: one owned record, scoped by
 * the authenticated user. Shaped like `IngestStateStore` in `api/document-ingest-state.ts`,
 * and deliberately NOT `DocumentStore`: the route holds no opinion about uploads, secrets or
 * ingest state, and a narrow seam lets a test supply one record without a database.
 */
export interface ContradictionDocumentStore {
  findOwned(
    documentId: string,
    userId: string,
  ): Promise<BffDocumentIdentity | undefined>;
}

export interface ContradictionRouteDeps {
  /**
   * `undefined` when this deployment consumes no compilation backend. The routes still
   * exist and answer `503 ingest_not_configured`, which tells a client "not configured"
   * instead of a `404` that reads as "this product does not have the act".
   */
  ingest: ContradictionClient | undefined;
  /**
   * Optional BFF document lookup used by the source replacement to resolve a BFF document id
   * (`documents.id`) to the upstream id (`stack_documents.id`). Absent -> every id travels
   * verbatim, which is the legacy upstream-id flow and what existing callers rely on.
   */
  documents?: ContradictionDocumentStore;
}

/**
 * R2's resolve literals, exactly and case-sensitively, in the provider's order.
 *
 * Exported so the parity contract test (S5) can pin it against the web enum.
 */
export const RESOLVE_STATUSES = [
  "keep_both",
  "mark_disputed",
  "supersede",
  "reject_claim",
  "request_more_evidence",
  "human_review",
  "refuted",
] as const;

/** R4's `?status=` filter literals. */
const BLOCK_STATUSES = ["open", "justified", "rejected"] as const;

/** R5's resolution literals. */
const BLOCK_RESOLUTIONS = ["justified", "rejected"] as const;

/**
 * Refuse an enum value here, before any upstream call, quoting the accepted literals.
 *
 * Exact match, case-sensitive, untrimmed: the service's own values are these literals, and a
 * proxy that folded `KEEP_BOTH` or ` keep_both` into one of them would accept a caller
 * mistake the service refuses. The accepted value is returned RAW so it travels as received.
 */
function requireEnumField<T extends string>(
  raw: unknown,
  code: string,
  label: string,
  literals: readonly T[],
): T {
  if (typeof raw === "string" && (literals as readonly string[]).includes(raw)) return raw as T;
  const quoted = literals.map((value) => JSON.stringify(value));
  const list = quoted.length > 1 ? `${quoted.slice(0, -1).join(", ")} or ${quoted.at(-1)}` : (quoted[0] ?? "");
  throw new HttpError(
    400,
    code,
    `${label} must be exactly ${list} (case-sensitive, untrimmed), got ${describe(raw)}`,
  );
}

/**
 * Refuse a missing, non-string or blank-able field before any upstream call.
 *
 * The accepted value is returned RAW, never trimmed: the route forwards what the caller sent.
 */
function requireRawString(raw: unknown, code: string, label: string): string {
  if (typeof raw !== "string" || raw.trim() === "") {
    throw new HttpError(400, code, `${label} must be a non-empty string`);
  }
  return raw;
}

/**
 * Refuse a missing, non-string or blank string before any upstream call.
 *
 * The accepted value is returned RAW, never trimmed: the route forwards what the caller sent.
 */
function requireNonBlankString(raw: unknown, code: string, label: string): string {
  if (typeof raw !== "string" || raw.trim() === "") {
    throw new HttpError(400, code, `${label} must be a non-blank string`);
  }
  return raw;
}

/**
 * Validate an OPTIONAL array of strings before any upstream call.
 *
 * Absent stays absent (returned `undefined`); present must be an array whose every entry is a
 * string. An empty array is admitted and passed through: the domain refusal belongs to the
 * provider, not to this proxy. Values travel RAW, never trimmed.
 */
function optionalStringArray(
  raw: unknown,
  code: string,
  label: string,
): readonly string[] | undefined {
  if (raw === undefined) return undefined;
  if (!Array.isArray(raw) || raw.some((entry) => typeof entry !== "string")) {
    throw new HttpError(400, code, `${label} must be an array of strings`);
  }
  return raw as readonly string[];
}

/** A JSON body read as a key bag; anything else is an empty one (every field then missing). */
function asRecord(body: unknown): Record<string, unknown> {
  return typeof body === "object" && body !== null && !Array.isArray(body)
    ? (body as Record<string, unknown>)
    : {};
}

/** How a refused value is spelled in the message; `undefined` has no JSON spelling. */
function describe(raw: unknown): string {
  return JSON.stringify(raw) ?? "undefined";
}

export function registerContradictionRoutes(router: Router, deps: ContradictionRouteDeps): void {
  const client = deps.ingest;

  /** Shared precondition: no configured backend is a deployment fact, not a missing resource. */
  const requireClient = (): ContradictionClient => {
    if (!client) {
      throw new HttpError(
        503,
        "ingest_not_configured",
        "this deployment has no INGEST_API_BASE_URL, so it cannot act on contradictions",
      );
    }
    return client;
  };

  /**
   * Forward one upstream act, preserving every status below `500` and `503` itself.
   *
   * The rule rather than an enumeration is the point (`api/ingest-routes.ts` records the
   * history): a proxy that passes only the codes someone thought of silently rewrites the
   * next one the service adds.
   */
  const forward = async (
    res: import("node:http").ServerResponse,
    call: (c: ContradictionClient) => Promise<UpstreamResponse>,
  ): Promise<void> => {
    const c = requireClient();
    let upstream: UpstreamResponse;
    try {
      upstream = await call(c);
    } catch (error) {
      if (error instanceof IngestServiceUnreachable) {
        // 502, not 503: the deployment IS configured, the backend is just not answering.
        throw new HttpError(502, `ingest_service_${error.reason}`, error.message);
      }
      throw error;
    }

    if (upstream.status < 500 || upstream.status === 503) {
      sendJson(res, upstream.status, upstream.body ?? {});
      return;
    }
    logUpstream502({ status: upstream.status, body: upstream.body });
    throw new HttpError(502, "ingest_service_error", `the ingest service answered ${upstream.status}`);
  };

  // ---------------------------------------------------------------------------
  // S6 — entity override listings (read-only)
  // ---------------------------------------------------------------------------

  router.get("/stacks/:stackId/relationships", async (ctx) => {
    const stackId = ctx.params.stackId ?? "";
    // EVERY occurrence is forwarded RAW, one upstream pair per occurrence and in the order the
    // caller wrote them: no trim, no lowercasing, no enum check, no blank special case. This
    // listing deliberately delegates the query contract to the service — validating
    // `include_retired` here would invent a token list and a default the service owns, and it
    // would hide the service's own `422 bool_parsing` answer from the client.
    const includeRetired = ctx.url.searchParams.getAll("include_retired");
    await forward(ctx.res, (c) => c.listStackRelationships(stackId, includeRetired));
  });

  router.get("/stacks/:stackId/documents", async (ctx) => {
    const stackId = ctx.params.stackId ?? "";
    // A read that carries nothing else: any query the caller added is NOT forwarded, the
    // Stack comes from the path alone, and `listStackDocuments` addresses the existing
    // Stack documents resource unreshaped.
    await forward(ctx.res, (c) => c.listStackDocuments(stackId));
  });

  // ---------------------------------------------------------------------------
  // HOST stack compile — regenerate the wiki prose, synchronously
  // ---------------------------------------------------------------------------

  router.post("/stacks/:stackId/compile", async (ctx) => {
    const stackId = ctx.params.stackId ?? "";
    // The body is deliberately NOT read: the stack compile takes none (only `?stackId=`),
    // and a client body is ignored rather than forwarded. The upstream path is the host's
    // `/api/compile?stackId=`, NOT the KG per-document route, which never compiles prose.
    await forward(ctx.res, (c) => c.compileStack(stackId));
  });

  // ---------------------------------------------------------------------------
  // Stack-wide KG recompile — the KG compile phase for EVERY live document
  // ---------------------------------------------------------------------------

  router.post("/stacks/:stackId/compile-kg", async (ctx) => {
    const stackId = ctx.params.stackId ?? "";
    // No body is read: the contract takes none, and a client body is ignored rather than
    // forwarded. The status rule, the `[ingest-upstream-502]` record and the
    // `503 ingest_not_configured` guard all come from `forward()`, like every other act.
    await forward(ctx.res, (c) => c.compileStackKg(stackId));
  });

  router.post("/stacks/:stackId/lint-kg", async (ctx) => {
    const stackId = ctx.params.stackId ?? "";
    // The BFF path says `lint-kg`; the KG service's own route is `/stacks/:stackId/lint`,
    // and that translation lives in the adapter's `lintStackKg`, not here. No body is read.
    await forward(ctx.res, (c) => c.lintStackKg(stackId));
  });

  // ---------------------------------------------------------------------------
  // R1 — findings
  // ---------------------------------------------------------------------------

  router.get("/stacks/:stackId/contradictions", async (ctx) => {
    const stackId = ctx.params.stackId ?? "";
    await forward(ctx.res, (c) => c.listContradictions(stackId));
  });

  // ---------------------------------------------------------------------------
  // R2 — resolve a finding
  // ---------------------------------------------------------------------------

  router.post("/stacks/:stackId/contradictions/:findingId/resolve", async (ctx) => {
    const stackId = ctx.params.stackId ?? "";
    const findingId = ctx.params.findingId ?? "";
    const body = asRecord(await ctx.body());
    const status = requireEnumField(body.status, "invalid_status", "status", RESOLVE_STATUSES);
    // Conditional body validation: ONLY `refuted` carries `reason`, `actor` and the optional
    // `refutedBy`; for the other six statuses the body stays `{ status }` alone and unknown
    // keys are dropped exactly as before. Everything here happens BEFORE any upstream call.
    let input: ResolveContradictionInput;
    if (status === "refuted") {
      const reason = requireNonBlankString(body.reason, "invalid_reason", "reason");
      const actor = requireNonBlankString(body.actor, "invalid_actor", "actor");
      const refutedBy = optionalStringArray(body.refutedBy, "invalid_refuted_by", "refutedBy");
      input = {
        status,
        reason,
        actor,
        ...(refutedBy === undefined ? {} : { refutedBy }),
      };
    } else {
      input = { status };
    }
    await forward(ctx.res, (c) => c.resolveContradiction(stackId, findingId, input));
  });

  // ---------------------------------------------------------------------------
  // R3 — accept a finding (no body, no Stack pre-check)
  // ---------------------------------------------------------------------------

  router.post("/stacks/:stackId/findings/:findingId/accept", async (ctx) => {
    const stackId = ctx.params.stackId ?? "";
    const findingId = ctx.params.findingId ?? "";
    // The body is deliberately NOT read: R3 takes none, and any client body is ignored
    // rather than forwarded. An unknown Stack answers `200 refused` upstream, so no
    // listing or existence check is made here.
    await forward(ctx.res, (c) => c.acceptFinding(stackId, findingId));
  });

  // ---------------------------------------------------------------------------
  // R4 — contradiction blocks
  // ---------------------------------------------------------------------------

  router.get("/stacks/:stackId/contradiction-blocks", async (ctx) => {
    const stackId = ctx.params.stackId ?? "";
    // EVERY occurrence of the parameter is read, not just the first: a repeated
    // parameter can carry an invalid value in second position, and reading only the
    // first would silently ignore the explicit value the caller also sent.
    const values = ctx.url.searchParams.getAll("status");
    // Absent, or a single blank value, stays absent: the upstream default is `open`, and
    // an empty parameter would name a status called "".
    let status: string | undefined;
    if (values.length === 0 || (values.length === 1 && (values[0] as string).trim() === "")) {
      status = undefined;
    } else if (values.length === 1) {
      status = requireEnumField(values[0], "invalid_status", "status", BLOCK_STATUSES);
    } else {
      // More than one value is refused rather than resolved by a precedence rule:
      // whichever value lost would be a silent surprise at exactly the moment the caller
      // also stated it.
      throw new HttpError(
        400,
        "invalid_status",
        'status must name exactly one of "open", "justified" or "rejected" (case-sensitive, ' +
          `untrimmed); the request sent ${values.length} values: ${describe(values)}`,
      );
    }
    await forward(ctx.res, (c) => c.listContradictionBlocks(stackId, status));
  });

  // ---------------------------------------------------------------------------
  // R5 — resolve a contradiction block
  // ---------------------------------------------------------------------------

  router.post("/stacks/:stackId/contradiction-blocks/:token/resolve", async (ctx) => {
    const stackId = ctx.params.stackId ?? "";
    const token = ctx.params.token ?? "";
    const body = asRecord(await ctx.body());
    const input: ResolveContradictionBlockInput = {
      resolution: requireEnumField(
        body.resolution,
        "invalid_resolution",
        "resolution",
        BLOCK_RESOLUTIONS,
      ),
      reason: requireRawString(body.reason, "invalid_reason", "reason"),
      actor: requireRawString(body.actor, "invalid_actor", "actor"),
    };
    await forward(ctx.res, (c) => c.resolveContradictionBlock(stackId, token, input));
  });

  // ---------------------------------------------------------------------------
  // R6 and R7 — relationships
  // ---------------------------------------------------------------------------

  router.post("/stacks/:stackId/relationships/:relationshipId/supersede", async (ctx) => {
    const stackId = ctx.params.stackId ?? "";
    const relationshipId = ctx.params.relationshipId ?? "";
    const body = asRecord(await ctx.body());
    const input: SupersedeRelationshipInput = {
      supersededBy: requireRawString(body.supersededBy, "invalid_superseded_by", "supersededBy"),
      reason: requireRawString(body.reason, "invalid_reason", "reason"),
      actor: requireRawString(body.actor, "invalid_actor", "actor"),
    };
    await forward(ctx.res, (c) => c.supersedeRelationship(stackId, relationshipId, input));
  });

  router.post("/stacks/:stackId/relationships/:relationshipId/retire", async (ctx) => {
    const stackId = ctx.params.stackId ?? "";
    const relationshipId = ctx.params.relationshipId ?? "";
    const body = asRecord(await ctx.body());
    const input: RetireRelationshipInput = {
      reason: requireRawString(body.reason, "invalid_reason", "reason"),
      actor: requireRawString(body.actor, "invalid_actor", "actor"),
    };
    await forward(ctx.res, (c) => c.retireRelationship(stackId, relationshipId, input));
  });

  // ---------------------------------------------------------------------------
  // R8 — supersede a document
  // ---------------------------------------------------------------------------

  router.post("/stacks/:stackId/documents/:documentId/supersede", async (ctx) => {
    const stackId = ctx.params.stackId ?? "";
    const documentId = ctx.params.documentId ?? "";
    const body = asRecord(await ctx.body());
    const input: SupersedeDocumentInput = {
      supersededBy: requireRawString(body.supersededBy, "invalid_superseded_by", "supersededBy"),
      reason: requireRawString(body.reason, "invalid_reason", "reason"),
      actor: requireRawString(body.actor, "invalid_actor", "actor"),
    };
    await forward(ctx.res, (c) => c.supersedeDocument(stackId, documentId, input));
  });

  // ---------------------------------------------------------------------------
  // CONTRATO 1 — replace a document's source bytes in place
  // ---------------------------------------------------------------------------

  /**
   * Resolve the upstream document id for the source replacement.
   *
   * Returns the id to forward, or `undefined` when an answer was already written to `res` (a
   * local KG envelope or a forwarded non-2xx listing): the caller then forwards nothing.
   *
   * - No store port, or an id that is not a well-formed UUID -> verbatim (no store, no
   *   listing, no chance of a Postgres uuid error).
   * - A UUID with no owned BFF record (unknown or foreign) -> verbatim (legacy flow).
   * - An owned BFF record -> CAPABILITY PATH FIRST: read `GET /stacks/:stackId/sources`, match
   *   our capability path with the ONE rule in `ingest/source-capability.ts` (duplicates are
   *   ordered by rule D, never rejected as ambiguous), then read `GET /stacks/:stackId/documents`
   *   and link the winner's `sourceIdentity`/`documentId` to exactly ONE row. When the path
   *   finds nothing, or links 0 or 2+ rows, the filename fallback decides over the same rows.
   *   Every refusal happens BEFORE any upstream PUT.
   */
  const resolveUpstreamDocumentId = async (
    res: import("node:http").ServerResponse,
    userId: string,
    stackId: string,
    documentId: string,
  ): Promise<string | undefined> => {
    const documents = deps.documents;
    if (!documents) return documentId;
    if (!isUuid(documentId)) return documentId;

    const record = await documents.findOwned(documentId, userId);
    if (!record) return documentId;

    const c = requireClient();

    /**
     * Read one listing with the `forward()` convention: 4xx and 503 travel verbatim with
     * their body, any other 5xx is logged and becomes 502 `ingest_service_error`, an
     * unreachable service becomes 502 `ingest_service_<reason>`. Returns the body of a 200,
     * or `undefined` when an answer was already written.
     */
    const fetchListing = async (resource: "sources" | "documents"): Promise<unknown | undefined> => {
      let listing: UpstreamResponse;
      try {
        listing =
          resource === "sources"
            ? await c.listStackSources(stackId)
            : await c.listStackDocuments(stackId);
      } catch (error) {
        if (error instanceof IngestServiceUnreachable) {
          throw new HttpError(502, `ingest_service_${error.reason}`, error.message);
        }
        throw error;
      }

      if (listing.status !== 200) {
        if (listing.status < 500 || listing.status === 503) {
          sendJson(res, listing.status, listing.body ?? {});
          return undefined;
        }
        logUpstream502({
          status: listing.status,
          body: listing.body,
          method: "GET",
          path: `/stacks/${encodeURIComponent(stackId)}/${resource}`,
        });
        throw new HttpError(
          502,
          "ingest_service_error",
          `the ingest service answered ${listing.status}`,
        );
      }
      return listing.body;
    };

    // (1)-(3) THE CAPABILITY PATH FIRST. It is the only anchor that names OUR row, and it
    // lives in the ONE builder (`capabilityPath()`): nothing is reconstructed here.
    const wanted = capabilityPath({
      id: record.id,
      secret: record.secret,
      filename: record.filename,
    });
    const sourcesBody = await fetchListing("sources");
    if (sourcesBody === undefined) return undefined;

    const capability = resolveCapabilityFirst(record, sourcesBody, wanted);
    if (capability.outcome === "unreadable") {
      // An unreadable listing is UNKNOWN, never "0 capability rows".
      sendJson(res, 502, {
        detail:
          `the upstream sources listing for stack "${stackId}" could not be read, so document ` +
          `"${documentId}" cannot be mapped to an upstream document id`,
        code: "document_listing_unreadable",
      });
      return undefined;
    }
    if (capability.outcome === "matched" && capability.hashLikeDiffers) {
      // INFORMATIONAL only: reported when duplicates disagree on hashLike, never a selector.
      try {
        console.info(
          JSON.stringify({
            time: new Date().toISOString(),
            level: "info",
            message: "capability-matched duplicate rows disagree on hashLike",
            stackId,
            documentId,
            matched: capability.ordered.length,
          }),
        );
      } catch {
        // Observability must never change the HTTP answer.
      }
    }

    // (4)-(5) THE DOCUMENTS LISTING links the capability winner, or the filename fallback
    // decides. Both branches read the same rows, so it is always fetched once.
    const documentsBody = await fetchListing("documents");
    if (documentsBody === undefined) return undefined;

    const rows = readWikiDocumentRows(documentsBody);
    if (rows === undefined) {
      // Unreadable is NOT "0 matches": the listing answered something we could not read, so
      // the upstream id is unknown rather than absent.
      sendJson(res, 502, {
        detail:
          `the upstream documents listing for stack "${stackId}" could not be read, so document ` +
          `"${documentId}" cannot be mapped to an upstream document id`,
        code: "document_listing_unreadable",
      });
      return undefined;
    }

    const { selection } = resolveUpstreamDocumentSelection(
      record,
      capability.outcome === "matched"
        ? { identityLink: capability.identityLink, docLink: capability.docLink }
        : undefined,
      rows,
    );
    if (selection.outcome === "resolved") return selection.documentId;
    if (selection.outcome === "unresolved") {
      sendJson(res, 409, {
        detail:
          `no document named "${record.filename}" exists in stack "${stackId}", so document ` +
          `"${record.id}" cannot be mapped to an upstream document id`,
        code: "document_id_unresolved",
      });
      return undefined;
    }
    const reason = selection.byHash
      ? `${selection.candidateCount} documents named "${record.filename}" carry the same content hash`
      : `${selection.candidateCount} documents in stack "${stackId}" are named "${record.filename}" ` +
        `and none carries its content hash`;
    sendJson(res, 409, {
      detail:
        `${reason}, so document "${record.id}" cannot be mapped to one upstream document id ` +
        `without guessing which one to overwrite`,
      code: "document_id_ambiguous",
    });
    return undefined;
  };

  router.put("/stacks/:stackId/documents/:documentId", async (ctx) => {
    const stackId = ctx.params.stackId ?? "";
    const documentId = ctx.params.documentId ?? "";

    // The local ceiling answers in the KG envelope `{detail, code}`, NOT in the router's
    // `{error, message}`: a client of this act reads `code` like it does for every other
    // answer of the contract, and a `414`-shaped local rendering would be a second shape.
    const refuseTooLarge = (): void => {
      sendJson(ctx.res, 413, {
        detail: `a document may be at most ${MAX_UPLOAD_BYTES} bytes`,
        code: "payload_too_large",
      });
    };

    // Refuse a DECLARED size above the ceiling before buffering anything, the way
    // `api/document-routes.ts` does. A missing length is not a refusal: a chunked body is
    // legal, and the bounded read below still enforces the same limit on the real bytes.
    const declared = ctx.req.headers["content-length"];
    const length = typeof declared === "string" ? Number(declared) : Number.NaN;
    if (Number.isFinite(length) && length > MAX_UPLOAD_BYTES) {
      refuseTooLarge();
      return;
    }

    // The router's global limit is sized for JSON, so the upload reads its OWN bytes under
    // the upload ceiling — the same seam document uploads already use.
    let content: Buffer;
    try {
      content = await ctx.bodyBytes(MAX_UPLOAD_BYTES);
    } catch (error) {
      // `bodyBytes` refuses a body that grew past the ceiling while being buffered. That is
      // the same local refusal as above and must answer the same envelope.
      if (error instanceof HttpError && error.status === 413) {
        refuseTooLarge();
        return;
      }
      throw error;
    }

    // The body is NEVER parsed or re-encoded here: the contract assigns the `400`/`422
    // `invalid_file` answers to the backend, so the raw bytes and the caller's own
    // `content-type` (boundary included) are what travels. Extension, UUID and field count
    // are the service's calls too, and its answer passes through via `forward`.
    const contentType = ctx.req.headers["content-type"];
    const input: UpdateDocumentSourceInput = {
      bytes: content,
      contentType: typeof contentType === "string" ? contentType : undefined,
    };

    // The id space is resolved AFTER the local ceiling and BEFORE any upstream write: a
    // refusal here (409 unresolved/ambiguous, 502 unreadable listing, or the listing's own
    // non-2xx answer) has already answered the client and must reach ZERO upstream PUTs.
    const upstreamDocumentId = await resolveUpstreamDocumentId(
      ctx.res,
      ctx.userId,
      stackId,
      documentId,
    );
    if (upstreamDocumentId === undefined) return;

    await forward(ctx.res, (c) => c.updateDocumentSource(stackId, upstreamDocumentId, input));
  });
}
