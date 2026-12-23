/**
 * @file src/api/lint-routes.ts
 * @description Proxy for the ingest service's corpus lint, and the ONLY place this
 * server talks about it.
 *
 * ## Why this is a proxy at all
 *
 * The service publishes no CORS headers, answers no preflight, and has no credential
 * of its own; the browser talks to this server, which calls the service server-side.
 * Same reasoning as `api/ingest-routes.ts`, and it is the same adapter underneath.
 *
 * ## What this route adds: a timestamp, and nothing else
 *
 * The answer is `{ ranAt, summary }`, where `summary` is the service's body VERBATIM.
 * The wrapper is not a reshape: `health` and the flat `results` array are forwarded
 * even though no consumer here reads them, because the day this server filters a field
 * it does not use is the day it silently drops the field the provider adds next. The
 * severity axis inside a lint summary (`errors` / `warnings` / `info`) is likewise NOT
 * mapped onto the HIGH/MEDIUM/LOW `threat` tiers this product shows elsewhere: those
 * are different axes, and a translated one would relabel findings nobody re-assessed.
 *
 * ## The one thing this route must never grow
 *
 * A cache. No memo, no module-level "last summary", no ETag, no conditional
 * revalidation, no dedupe of concurrent calls. Every request runs the lint again and
 * stamps a NEW `ranAt`; the timestamp exists so a consumer can say when the corpus was
 * measured. A stored result served as current is exactly the lie this feature is for,
 * and the cost of a fresh run is the service's to answer for, not this route's.
 *
 * ## Status passthrough, because the codes carry different facts
 *
 * A `4xx` is the CALLER's answer (a Stack that is not there, a Stack id the service
 * refuses) and travels with its own status and body. `503` is the service stating a
 * fact about itself rather than failing on this call, so it travels too. Only a `5xx`
 * other than `503` is a deployment fault, and becomes `502` with the upstream status
 * named. This is the convention written in `api/ingest-routes.ts`'s `forward()`.
 *
 * It is DUPLICATED here rather than shared, deliberately and with regret: that helper
 * is a closure inside `registerIngestRoutes`, and the two routes do not want the same
 * shape from it — this one wraps a success body and answers no `204` case for a run —
 * so sharing it would mean refactoring a route module this change does not touch. The
 * rule is copied exactly; if it ever moves into a shared module, this copy goes with it.
 */

import type { Router } from "../http/router.ts";
import { HttpError, sendJson } from "../http/router.ts";
import type { IngestClient } from "../ingest/client.ts";
import { IngestServiceUnreachable } from "../ingest/client.ts";
import { logUpstream502 } from "./upstream-502-log.ts";

/**
 * The Stack this request names, as the browser stated it.
 *
 * A SELECTION, never an authorisation: nothing here is derived from it and no row is
 * written with it. Absent, blank, joined from two headers, or comma-separated are all
 * the same fact — no Stack — because the one thing that must never be guessed is which
 * tenant's corpus was linted. Same rule, and same reasoning, as the turn endpoint
 * (`api/routes.ts`) and the document routes; repeated there for the same reason it is
 * repeated here: the helper is private to a module this one must not depend on.
 */
function requestStackId(ctx: { req: import("node:http").IncomingMessage }): string | undefined {
  const header = ctx.req.headers["x-stack-id"];
  if (Array.isArray(header)) return undefined;
  const raw = header?.trim();
  if (!raw || raw.includes(",")) return undefined;
  return raw;
}

export interface LintRouteDeps {
  /**
   * `undefined` when this deployment consumes no ingest service. The route still
   * exists and answers 503 with a code that says so, which tells a client "not
   * configured" instead of a 404 that reads as "this product cannot lint".
   */
  ingest: IngestClient | undefined;
}

export function registerLintRoutes(router: Router, deps: LintRouteDeps): void {
  const client = deps.ingest;

  /** No configured host is a deployment fact, not a failed lint. */
  const requireClient = (): IngestClient => {
    if (!client) {
      throw new HttpError(
        503,
        "ingest_not_configured",
        "this deployment has no INGEST_API_BASE_URL, so it cannot lint a corpus",
      );
    }
    return client;
  };

  /**
   * Run the corpus lint and answer it, stamped.
   *
   * `ranAt` is stamped AFTER the call returns: it names when this run finished, and it
   * is computed per request rather than stored, which is what makes a stale answer
   * impossible to produce here. A run that FAILED gets no timestamp — a `ranAt` beside a
   * refusal would read as "a lint ran and this is what it found".
   */
  router.post("/lint/corpus", async (ctx) => {
    const c = requireClient();

    let upstream: { status: number; body: unknown };
    try {
      upstream = await c.lintCorpus(requestStackId(ctx));
    } catch (error) {
      if (error instanceof IngestServiceUnreachable) {
        // 502, not 503: the deployment IS configured, the host is just not answering,
        // and the two need different operator responses.
        throw new HttpError(502, `ingest_service_${error.reason}`, error.message);
      }
      throw error;
    }

    if (upstream.status >= 200 && upstream.status < 300) {
      // Nothing below reads a field. `health` is knowingly IGNORED rather than projected
      // out, and `results` is neither grouped nor capped, so whatever the service sent is
      // what a client gets — including a shape nobody here expects.
      //
      // `?? {}` only when the service answered a success with NO body at all: `summary` is
      // still whatever it sent, and an absent key would be a shape the client has to
      // special-case. Nothing is added to the body itself.
      sendJson(ctx.res, 200, { ranAt: new Date().toISOString(), summary: upstream.body ?? {} });
      return;
    }

    // Every 4xx is the CALLER's answer, and `503` is the service saying something about
    // itself rather than failing on this call; both travel untouched. The rule rather
    // than an enumeration, for the reason `ingest-routes.ts` records at length: a proxy
    // that passes only the codes someone thought of rewrites the next one the service
    // adds.
    if (upstream.status < 500 || upstream.status === 503) {
      sendJson(ctx.res, upstream.status, upstream.body ?? {});
      return;
    }
    logUpstream502({ status: upstream.status, body: upstream.body });
    throw new HttpError(502, "ingest_service_error", `the ingest service answered ${upstream.status}`);
  });
}
