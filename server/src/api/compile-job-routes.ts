/**
 * @file src/api/compile-job-routes.ts
 * @description Server-side BFF proxy for the host's compile-job family — three ADDITIVE
 * routes that forward to the contract the engine repository implements in its own half:
 *
 *   BFF: POST /stacks/:stackId/compile-jobs          -> host POST /api/compile/jobs?stackId=<id>
 *   BFF: GET  /stacks/:stackId/compile-jobs          -> host GET  /api/compile/jobs?stackId=<id>
 *   BFF: GET  /stacks/:stackId/compile-jobs/:jobId   -> host GET  /api/compile/jobs/<jobId>?stackId=<id>
 *
 * ## Why this is a proxy at all
 *
 * Same reasoning as `api/ingest-routes.ts`, `api/lint-routes.ts` and
 * `api/contradiction-routes.ts`: the service publishes no CORS headers, answers no preflight
 * and has no credential of its own, so the browser talks to this server and this server calls
 * the service server-side.
 *
 * ## Paths are registered WITHOUT the `/api` prefix
 *
 * The `/api` prefix belongs to the web client's proxy (`web/nginx.conf`, `web/vite.config.ts`):
 * it is stripped before a request reaches this process, so the router's own paths are the ones
 * registered here — exactly as `router.ts` states for its public allowlist.
 *
 * ## The body travels nowhere, and the Stack is NOT pre-validated
 *
 * The create takes no body and no `content-type` upstream: the host contract carries the Stack
 * in the `?stackId=` query only, and a client body is IGNORED rather than forwarded. The Stack
 * id is forwarded as the path supplied it — this module never reads a listing to refuse an
 * unknown Stack. The host owns that refusal, and a proxy that pre-validated would answer a code
 * of its own invention.
 *
 * ## Status mapping (mirrors `api/ingest-routes.ts`) — with ONE deliberate exception
 *
 * `deps.ingest` absent -> `503 ingest_not_configured`. `IngestServiceUnreachable` -> `502
 * ingest_service_<reason>`. Any upstream status below `500`, `503` itself, AND `501` travel
 * unchanged with the upstream body — the one exception to the copied rule, recorded below and
 * in the feature document (`odd/tasks/compile-job-consumer.md`, S7). Any other `5xx` is a
 * deployment fault and becomes `502 ingest_service_error` after the `[ingest-upstream-502]`
 * record. A `200`/`202` payload is forwarded bare: no envelope, no reshape.
 */

import type { Router } from "../http/router.ts";
import { HttpError, sendJson } from "../http/router.ts";
import { IngestServiceUnreachable, type UpstreamResponse } from "../ingest/client.ts";
import { logUpstream502 } from "./upstream-502-log.ts";

/**
 * The three host calls these routes need, and nothing else.
 *
 * Narrower than `IngestClient` on purpose, the way `ContradictionClient` is in
 * `api/contradiction-routes.ts`: these routes acquire no opinion about ingest jobs, Stack
 * listings or contradiction acts, and a narrow seam lets a test count "zero upstream calls"
 * without a network.
 */
export interface CompileJobClient {
  /**
   * `POST /api/compile/jobs?stackId=<stackId>[&mode=<mode>]`, body-less, answering `202`
   * with the accept. The optional `mode` is forwarded only when the route validated it.
   */
  createCompileJob(stackId: string, mode?: string): Promise<UpstreamResponse>;
  /** `GET /api/compile/jobs?stackId=<stackId>`, the Stack's retained jobs as `{jobs}`. */
  listCompileJobs(stackId: string): Promise<UpstreamResponse>;
  /** `GET /api/compile/jobs/:jobId?stackId=<stackId>`, one job snapshot. */
  getCompileJob(jobId: string, stackId: string): Promise<UpstreamResponse>;
}

export interface CompileJobRouteDeps {
  /**
   * `undefined` when this deployment consumes no ingest service. The routes still exist and
   * answer `503 ingest_not_configured`, which tells a client "not configured" instead of a
   * `404` that reads as "this product cannot compile".
   */
  ingest: CompileJobClient | undefined;
}

/** The compile-mode literals the engine contract accepts for `?mode=`. */
const COMPILE_MODES = ["changed", "all"] as const;

/** How a refused value is spelled in the message; `undefined` has no JSON spelling. */
function describe(raw: unknown): string {
  return JSON.stringify(raw) ?? "undefined";
}

/**
 * Refuse a mode outside the literals, mirroring `requireEnumField` in
 * `api/contradiction-routes.ts` (R4 precedent): exact match, case-sensitive, untrimmed.
 */
function requireEnumField<T extends string>(
  raw: unknown,
  code: string,
  label: string,
  literals: readonly T[],
): T {
  if (typeof raw === "string" && (literals as readonly string[]).includes(raw)) return raw as T;
  const quoted = literals.map((value) => JSON.stringify(value));
  const list =
    quoted.length > 1 ? `${quoted.slice(0, -1).join(", ")} or ${quoted.at(-1)}` : (quoted[0] ?? "");
  throw new HttpError(
    400,
    code,
    `${label} must be exactly ${list} (case-sensitive, untrimmed), got ${describe(raw)}`,
  );
}

export function registerCompileJobRoutes(router: Router, deps: CompileJobRouteDeps): void {
  const client = deps.ingest;

  /** No configured host is a deployment fact, not a missing compile job. */
  const requireClient = (): CompileJobClient => {
    if (!client) {
      throw new HttpError(
        503,
        "ingest_not_configured",
        "this deployment has no INGEST_API_BASE_URL, so it cannot run compile jobs",
      );
    }
    return client;
  };

  /**
   * Forward one upstream call, preserving every status below `500`, `503` itself, and `501`.
   *
   * Copied from `api/lint-routes.ts`'s `forward()` (and `api/ingest-routes.ts`'s before it)
   * rather than shared, for the reason both modules record: the helper is a closure over a
   * private client seam, and extracting it would refactor route modules this change must not
   * touch. If it ever moves into a shared module, this copy goes with it.
   *
   * The rule rather than an enumeration is the point: a proxy that passes only the codes
   * someone thought of silently rewrites the next one the service adds.
   */
  const forward = async (
    res: import("node:http").ServerResponse,
    call: (c: CompileJobClient) => Promise<UpstreamResponse>,
  ): Promise<void> => {
    const c = requireClient();
    let upstream: UpstreamResponse;
    try {
      upstream = await call(c);
    } catch (error) {
      if (error instanceof IngestServiceUnreachable) {
        // 502, not 503: the deployment IS configured, the host is just not answering, and
        // the two need different operator responses.
        throw new HttpError(502, `ingest_service_${error.reason}`, error.message);
      }
      throw error;
    }

    // DELIBERATE EXCEPTION TO THE COPIED RULE, and the only one: `501` travels verbatim
    // beside the `< 500` statuses and `503`. The web fallback triggers on host 404-or-501
    // ("ruta inexistente": see `odd/tasks/compile-job-consumer.md`, S4 and S7): a host that
    // does not implement the compile-job family answers 501, and folding that into `502
    // ingest_service_error` would hide the "not implemented yet" fact behind a
    // transient-looking deployment fault — and break the fallback. Every OTHER 5xx (500,
    // 502, 504...) still maps to `502 ingest_service_error` below.
    if (upstream.status < 500 || upstream.status === 503 || upstream.status === 501) {
      // A `204` forbids a body by definition. `sendJson` would write `{}` with a
      // `content-length` for it, which is a payload nobody can read and a header that lies
      // to whatever proxy sits in front of this server.
      if (upstream.status === 204) {
        res.writeHead(204).end();
        return;
      }
      sendJson(res, upstream.status, upstream.body ?? {});
      return;
    }
    logUpstream502({ status: upstream.status, body: upstream.body });
    throw new HttpError(
      502,
      "ingest_service_error",
      `the ingest service answered ${upstream.status}`,
    );
  };

  // ---------------------------------------------------------------------------
  // Compile jobs — additive routes over the host's `/api/compile/jobs` family
  // ---------------------------------------------------------------------------

  router.post("/stacks/:stackId/compile-jobs", async (ctx) => {
    const stackId = ctx.params.stackId ?? "";
    // No body is read: the host contract carries the Stack in the query only, and a client
    // body is ignored rather than forwarded.
    // Optional `?mode=changed|all` is validated here before any upstream call, mirroring
    // the R4 query-enum precedent in `api/contradiction-routes.ts`: every occurrence is
    // read, absent (or a single blank) stays absent so the host default applies, a single
    // value must match a literal exactly, and a repeated parameter is refused.
    const values = ctx.url.searchParams.getAll("mode");
    let mode: string | undefined;
    if (values.length === 0 || (values.length === 1 && (values[0] as string).trim() === "")) {
      mode = undefined;
    } else if (values.length === 1) {
      mode = requireEnumField(values[0], "invalid_mode", "mode", COMPILE_MODES);
    } else {
      throw new HttpError(
        400,
        "invalid_mode",
        'mode must name exactly one of "changed" or "all" (case-sensitive, untrimmed); ' +
          `the request sent ${values.length} values: ${describe(values)}`,
      );
    }
    await forward(ctx.res, (c) => c.createCompileJob(stackId, mode));
  });

  router.get("/stacks/:stackId/compile-jobs", async (ctx) => {
    const stackId = ctx.params.stackId ?? "";
    await forward(ctx.res, (c) => c.listCompileJobs(stackId));
  });

  router.get("/stacks/:stackId/compile-jobs/:jobId", async (ctx) => {
    const stackId = ctx.params.stackId ?? "";
    const jobId = ctx.params.jobId ?? "";
    // The job id is ONE path segment upstream; the adapter percent-encodes it, and the
    // Stack travels in the query beside it.
    await forward(ctx.res, (c) => c.getCompileJob(jobId, stackId));
  });
}
