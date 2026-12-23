/**
 * @file src/api/document-retraction.ts
 * @description The one path that removes compiled content from the wiki: our `POST
 * /documents/:id/retract`, translated into the wiki's own source deletion.
 *
 * ## What is ours to decide, and what is emphatically not
 *
 * Ours: whether we ever asked for these bytes to be ingested in this Stack (`a
 * document_ingests` row exists), and which wiki source describes them.
 *
 * Not ours: whether the wiki still "holds something". The wiki publishes its own
 * deletion semantics, and a client that asks for a retraction of content that is no
 * longer there is answered by the wiki, not by a local opinion. That is why nothing here
 * reads `ingest.current`: a request whose file changed after the compile is exactly the
 * request an owner makes, and a handler that refused it would be deciding, on the wiki's
 * behalf, that there was nothing to retract.
 *
 * Which source is OURS is not that decision either, and it is not a hash comparison: it
 * answers a different question — "which of the wiki's sources IS the row we built?" — and
 * the answer is a LOOKUP. The capability URL we hand the ingest service
 * (`/documents/<id>/<secret>/<filename>`) is published back as the row's `storagePath`, so
 * the matcher anchors on those two values inside it (`resolveCapabilityRows` in
 * `src/ingest/source-capability.ts`, the ONE owner of the anchor and of the duplicate rule D). A content hash never
 * could: two producers wrote two preimages into `source_hash`, so a hash chose a ROW while
 * `storage_path` was the argument sent. When no row carries our anchor there is no identity
 * to send, so the request is refused rather than guessed — and the refusal says what OUR
 * search found, never what the wiki holds.
 *
 * ## Why the identity is the wiki's `storage_path`
 *
 * The wiki deletes the file IT stored. Our document id means nothing to it, and the
 * upload's filename is not the name the source landed under. `storage_path`, read from the
 * wiki's own listing, is the only handle that names the thing being deleted, and it travels
 * as ONE encoded path segment (see `IngestClient.deleteSource`).
 *
 * ## The enable flag
 *
 * The upstream deletion is E7, which this deployment cannot assume exists. With
 * `SOURCE_RETRACTION_ENABLED` off, the endpoint answers `503 retraction_disabled` naming
 * that variable, before any identity is resolved and without a single upstream call. A
 * disabled deployment must never record a retraction it did not perform.
 *
 * ## One code per cause, because one code carried four sentences
 *
 * Every `503` here used to be `source_retraction_unavailable`, and the identity-reading
 * path used ONE sentence for four different causes: the wiki call failed, its answer could
 * not be read, the Stack listed nothing, or the listing carried no row for our bytes. In
 * the first two of those the sentence — "the wiki lists no source in Stack … that holds
 * the content of document …" — is a claim about a listing **we may never have read**, and
 * it was false. A user told "the wiki holds no source for your content" when we never got
 * an answer was told a fact about another service that nothing established.
 *
 * So the codes are ADDITIVE (nothing was renamed away) and each one is true of its own
 * cause. The two causes that never reached the listing answer with codes that say so, and
 * their sentences state what WE know — we could not reach it / could not read its answer —
 * and say explicitly that the ABSENCE OF A SOURCE IS NOT ESTABLISHED, which is a different
 * fact from "absent". The two causes that DID read the listing answer `source_identity_unresolved`
 * and speak about OUR SEARCH: a capability path is not an axis that can establish absence.
 */

import { HttpError } from "../http/router.ts";
import type { DocumentIngest } from "../db/document-store.ts";
import { IngestServiceUnreachable, newJobId, type UpstreamResponse } from "../ingest/client.ts";
import { readWikiRows, type WikiSourceRow } from "./document-ingest-state.ts";
import { resolveCapabilityRows, type CapabilityCandidateRow } from "../ingest/source-capability.ts";
import { capabilityPath } from "./document-routes.ts";

/**
 * The two wiki calls a retraction needs, and nothing else.
 *
 * Narrower than `IngestClient` on purpose: the retraction must not acquire an opinion
 * about jobs, and a two-method seam is what lets a test count "zero upstream calls"
 * without a network.
 */
export interface RetractionClient {
  /** `GET /stacks/:stackId/sources`: the listing that carries each source's `storagePath`. */
  listStackSources(stackId: string): Promise<UpstreamResponse>;
  deleteSource(stackId: string, identity: string): Promise<UpstreamResponse>;
}

/** The local state a retraction reads and writes. */
export interface RetractionStore {
  /** Our record for one document in one Stack. Its ABSENCE is the only local gate. */
  ingestFor(documentId: string, userId: string, stackId: string): Promise<DocumentIngest | undefined>;
  /** Mark the row retracted once the wiki accepted the deletion. */
  markRetracted(documentId: string, userId: string, stackId: string): Promise<void>;
  /**
   * The document's own filename, the third half of the capability path rule D compares
   * against (K3). The route hands this module only the secret, so the filename comes from
   * the same store read the ownership check already uses; `DocumentStore.findOwned` already
   * satisfies this shape, so the composition root needs no change.
   */
  findOwned(documentId: string, userId: string): Promise<{ filename: string } | undefined>;
}

export interface DocumentRetractionOptions {
  /**
   * The wiki adapter, or `undefined` when this deployment consumes no ingest service.
   * Absent is not the same failure as disabled, and the two messages say so.
   */
  client: RetractionClient | undefined;
  ingests: RetractionStore;
  /** `SOURCE_RETRACTION_ENABLED`. Off by default: see the file overview. */
  enabled: boolean;
  /**
   * Where the sweep's one log line goes. Injection seam for tests; production emits one JSON
   * line per sweep. The capability secret is REDACTED from every path before it is emitted.
   */
  log?: (line: string) => void;
}

/**
 * The one code for "there was nothing to retract", whether we knew it before the call or
 * the wiki told us so. Two codes for one fact would make every client branch twice.
 *
 * Scoped to the LOCAL and the WIKI-TOLD-US facts: "we recorded no ingest" and "the wiki
 * said the source is gone" are the same client-visible answer.
 */
const NOTHING_TO_RETRACT = "document_not_ingested";

/**
 * Every `503` code this module answers with, one per cause.
 *
 * Grouped in one object so the additive rule above is visible in a single read: the last
 * entry is the only one that asserts anything about the wiki's contents, and the six
 * before it are all about a capability or an answer we did not get.
 */
const CODE = {
  /** This deployment consumes no ingest service at all, so it has nothing to call. */
  notConfigured: "retraction_not_configured",
  /** The service exists, and `SOURCE_RETRACTION_ENABLED` has not cleared it to mutate. */
  disabled: "retraction_disabled",
  /** The wiki does not serve the source deletion: E7 is not deployed here. */
  routeMissing: "retraction_route_not_served",
  /** The listing call never produced an answer (transported failure, timeout, throw). */
  listingUnreachable: "source_listing_unreachable",
  /** It answered, and the answer could not be read as a listing of sources. */
  listingUnreadable: "source_listing_unreadable",
  /**
   * The listing WAS read and no row carries OUR capability path — so there is no identity
   * to delete. A fact about our search, never a claim about what the wiki holds.
   *
   * Duplicates carrying the SAME capability path no longer refuse with this code: rule D
   * (the single owner is `ingest/source-capability.ts`) orders them and the sweep deletes
   * every one of them, so the legacy duplicate an old re-ingest left behind stops being a
   * dead end.
   */
  identityUnresolved: "source_identity_unresolved",
  /**
   * NO LONGER EMITTED. It meant "the listing holds no source for these bytes", a claim the
   * capability selector cannot earn — a content hash is not an identity for a FILE. Declared
   * only so the retired code stays visible, and so nothing re-uses the string by accident.
   */
  noSourceForContent: "source_retraction_unavailable",
} as const;

export class DocumentRetraction {
  private readonly client: RetractionClient | undefined;
  private readonly ingests: RetractionStore;
  private readonly enabled: boolean;
  private readonly log: (line: string) => void;

  constructor(options: DocumentRetractionOptions) {
    this.client = options.client;
    this.ingests = options.ingests;
    this.enabled = options.enabled;
    this.log = options.log ?? ((line) => console.info(line));
  }

  /**
   * Retract one document in one Stack, or refuse with the contract's status.
   *
   * Ownership is NOT re-checked here: it is the route's first answer, and doing it twice
   * would put the same decision in two places. What this method owns is the order of the
   * facts it can see — deployment capability, then our own record, then the wiki.
   *
   * @returns the wiki's job id for the deletion-and-recompile it accepted.
   */
  async retract(input: {
    documentId: string;
    userId: string;
    stackId: string;
    /**
     * The document's capability secret. Half of the anchor the wiki publishes back inside
     * `storagePath`, and the half that makes it ONE file instead of one document's worth.
     */
    secret: string;
  }): Promise<{ jobId: string }> {
    const { documentId, userId, stackId } = input;
    const client = this.requireCapability();

    // THE GATE, and the only one. A row means we asked for these bytes in this Stack;
    // nothing about the hash comparison below may turn into a second opinion on it.
    const recorded = await this.ingests.ingestFor(documentId, userId, stackId);
    if (!recorded) {
      throw new HttpError(
        409,
        NOTHING_TO_RETRACT,
        `Document "${documentId}" has no ingest recorded in Stack "${stackId}"; there is nothing to retract`,
      );
    }

    const identity = await this.matchingRows(
      client,
      stackId,
      documentId,
      input.secret,
      await this.wantedCapabilityPath(documentId, userId, input.secret),
    );

    // THE SWEEP: every row that carries our capability path, in rule D order. One duplicate
    // left behind would keep serving the same capability path after the retraction, so the
    // whole set is addressed instead of refusing as ambiguous.
    const identities = identity.ordered.map((row) => row.storagePath as string);
    const deleted: string[] = [];
    let jobId: string | undefined;

    for (let index = 0; index < identities.length; index += 1) {
      const storagePath = identities[index]!;
      const answer = await this.deleteSource(client, stackId, storagePath);

      if (answer.status === 202 || answer.status === 200) {
        if (jobId === undefined) {
          const accepted = newJobId(answer.body);
          if (!accepted) {
            // Accepted without the id that proves it: there is no `202 { jobId }` to answer
            // with, and no local state to record on the strength of a body we cannot read.
            this.logSweep(
              stackId,
              documentId,
              input.secret,
              identities.length,
              deleted,
              identities.slice(index),
              identity.hashLikeDiffers,
            );
            throw new HttpError(
              502,
              "ingest_service_error",
              "the ingest service accepted the retraction but answered without a job id",
            );
          }
          jobId = accepted;
        }
        deleted.push(storagePath);
        continue;
      }

      if (answer.status === 404 && deleted.length > 0) {
        // A 404 is tolerated ONLY after at least one 2xx of this same sweep: a duplicate row
        // publishes the SAME `storagePath`, so the second DELETE addresses a file the previous
        // one already removed. A first-DELETE 404 is reported exactly as before.
        continue;
      }

      // Reported as today, and the partial state is logged rather than hidden.
      this.logSweep(
        stackId,
        documentId,
        input.secret,
        identities.length,
        deleted,
        identities.slice(index),
        identity.hashLikeDiffers,
      );
      this.throwDeletionFailure(answer, documentId, stackId);
    }

    if (jobId === undefined) {
      // Unreachable: a sweep that completes always deleted at least one row. Kept so the
      // return type cannot be satisfied by an empty sweep.
      throw new HttpError(
        502,
        "ingest_service_error",
        "the ingest service accepted no deletion of the source",
      );
    }

    this.logSweep(
      stackId,
      documentId,
      input.secret,
      identities.length,
      deleted,
      [],
      identity.hashLikeDiffers,
    );
    // ACCEPTED means the wiki is deleting and recompiling NOW. The row says so from here on,
    // and a re-ingest resets it (`recordIngest`), which is the reversibility.
    await this.ingests.markRetracted(documentId, userId, stackId);
    return { jobId };
  }

  /**
   * The capability path rule D compares against (K3), built by the ONE builder
   * (`capabilityPath()`) and NEVER re-implemented here. The route hands this module only the
   * secret, so the filename comes from the same store the ownership check read; when the
   * record is gone, `null` disables K3 for the sweep instead of inventing a path.
   */
  private async wantedCapabilityPath(
    documentId: string,
    userId: string,
    secret: string,
  ): Promise<string | null> {
    const owned = await this.ingests.findOwned(documentId, userId);
    if (!owned) return null;
    return capabilityPath({ id: documentId, secret, filename: owned.filename });
  }

  /**
   * Map one refused deletion to the answer this module has always given. Extracted so the
   * sweep and the single-row case share every literal: a 404 that names the missing source is
   * our 409, any other 404 is the undeployed route, 409 is `busy`, everything else is a 502.
   */
  private throwDeletionFailure(
    answer: UpstreamResponse,
    documentId: string,
    stackId: string,
  ): never {
    if (answer.status === 404) {
      // A `404` from the wiki has TWO meanings, and telling them apart is not pedantry.
      // One is the wiki saying "this Stack holds no such source": our one code for
      // "there was nothing to retract", carrying the wiki's own sentence, which names the
      // source and ours cannot.
      //
      // The other is the wiki not SERVING the route at all — a deployment where the
      // upstream deletion is not there yet. Folding that into the same `409` would report
      // "there was nothing to retract" about a deletion nobody attempted: a false
      // statement about the caller's data, made by us. So the marker decides, and a `404`
      // that carries none is answered as the deployment gap it is.
      if (namesMissingSource(answer.body)) {
        throw new HttpError(
          409,
          NOTHING_TO_RETRACT,
          upstreamMessage(answer.body) ??
            `Document "${documentId}" has no compiled source in Stack "${stackId}" to retract`,
        );
      }
      throw new HttpError(
        503,
        CODE.routeMissing,
        "this deployment does not offer source retraction: the ingest service answered 404 to the " +
          "source deletion without saying the source is missing, so the route it addresses is not " +
          "served here. Set SOURCE_RETRACTION_ENABLED=true once the ingest service carries it",
      );
    }

    if (answer.status === 409) {
      // A mutation for this Stack is in flight upstream. `busy` is a retry signal, and
      // the row is left alone: nothing was retracted.
      throw new HttpError(
        409,
        "busy",
        upstreamMessage(answer.body) ??
          `an ingest or retraction for document "${documentId}" in Stack "${stackId}" is already in flight`,
      );
    }

    // Every other status is the wiki failing, not refusing. `502` matches the vocabulary
    // the ingest routes already answer with: the deployment IS configured, the service
    // just did not do its job.
    throw new HttpError(
      502,
      "ingest_service_error",
      `the ingest service answered ${answer.status} to a source deletion`,
    );
  }

  /**
   * ONE structured log line per sweep: the count and the paths deleted, plus the paths that
   * REMAINED when a sweep stopped part-way. The capability secret travels inside every path,
   * so it is masked here: a secret never reaches a log.
   */
  private logSweep(
    stackId: string,
    documentId: string,
    secret: string,
    matched: number,
    deleted: readonly string[],
    remaining: readonly string[],
    hashLikeDiffers: boolean,
  ): void {
    const mask = (path: string): string =>
      secret ? path.split(secret).join("[redacted]") : path;
    try {
      this.log(
        JSON.stringify({
          time: new Date().toISOString(),
          level: remaining.length > 0 ? "warn" : "info",
          message: "retraction source sweep",
          stackId,
          documentId,
          matched,
          deleted: deleted.length,
          ...(deleted.length > 0 ? { deletedPaths: deleted.map(mask) } : {}),
          ...(remaining.length > 0
            ? { remaining: remaining.length, remainingPaths: remaining.map(mask) }
            : {}),
          hashLikeDiffers,
        }),
      );
    } catch {
      // Observability must never change the HTTP answer.
    }
  }

  /**
   * Whether this deployment may delete sources at all, decided before anything else.
   *
   * Two distinct absences, two messages: no adapter at all is a deployment with no ingest
   * service, and a flag turned off is one that has the service but has not been cleared to
   * mutate it. The messages name the variable because the reader is an operator.
   */
  private requireCapability(): RetractionClient {
    const client = this.client;
    if (!client) {
      throw new HttpError(
        503,
        CODE.notConfigured,
        "this deployment has no INGEST_API_BASE_URL, so it cannot retract a source: " +
          "SOURCE_RETRACTION_ENABLED alone does not give it one",
      );
    }
    if (!this.enabled) {
      throw new HttpError(
        503,
        CODE.disabled,
        "source retraction is not enabled in this deployment: set SOURCE_RETRACTION_ENABLED=true " +
          "to let the wiki delete a compiled source and recompile without it",
      );
    }
    return client;
  }

  /**
   * EVERY row that carries our capability path in this Stack, ordered by rule D.
   *
   * Read fresh, from the Stack's sources listing, with no cache: a retraction is the
   * operation right after a compile, and a listing reused from five seconds ago may not
   * carry the source it has just written.
   *
   * Four causes refuse here, and they are kept APART. Two of them never obtained a listing
   * at all, so nothing may be said about what the wiki holds — the sentence says what WE
   * know and that absence is not established. The other two DID read it and could not name
   * an identity, which is a fact about our SEARCH: a capability path is not an axis that can
   * establish absence, so neither sentence claims the wiki holds nothing. Nothing is sent in
   * any of the four: the alternative is addressing a source nobody named.
   *
   * Duplicates carrying one capability path are NOT one of those causes anymore: the shared
   * rule D (`orderCapabilityRows` in `ingest/source-capability.ts`) orders them and this
   * module sweeps every row in that order.
   */
  private async matchingRows(
    client: RetractionClient,
    stackId: string,
    documentId: string,
    secret: string,
    wantedCapability: string | null,
  ): Promise<{ ordered: CapabilityCandidateRow[]; hashLikeDiffers: boolean }> {
    let rows: WikiSourceRow[] | undefined;
    /**
     * The listing's body, UNSHAPED, for the shared capability matcher.
     *
     * `readWikiRows` answers the narrower question the causes above need (`could this be
     * read at all?`) and drops every row that publishes no `source_hash`; the matcher needs
     * `storagePath`, `sourceIdentity` and `state` — so it reads the body as the wiki wrote
     * it. One body, two readers, no second fetch.
     */
    let listing: unknown = undefined;
    /** The status the listing answered, when it answered at all. */
    let answered: number | undefined;
    try {
      const response = await client.listStackSources(stackId);
      answered = response.status;
      // Only a 200 is a statement about what the wiki holds; anything else is it saying
      // it could not answer, which is not an empty Stack.
      if (response.status === 200) {
        rows = readWikiRows(response.body);
        listing = response.body;
      }
    } catch {
      rows = undefined;
    }

    if (!rows && answered === undefined) {
      // CAUSE 1: the call itself failed. We never obtained an answer, so the absence of a
      // source is NOT established — and saying otherwise is the defect this sentence fixes.
      throw new HttpError(
        503,
        CODE.listingUnreachable,
        `we could not reach the ingest service to list the sources in Stack "${stackId}", so ` +
          `whether it holds a source for the content of document "${documentId}" is NOT ` +
          "established: a listing we never received is not an empty one",
      );
    }

    if (!rows) {
      // CAUSE 2: it answered (a non-200, or a 200 whose body this reader could not read as
      // sources). Still not a statement about the wiki's contents: an unread answer is not
      // an absence, and the status is reported because it is all we actually know.
      throw new HttpError(
        503,
        CODE.listingUnreadable,
        `the ingest service answered ${answered} to the source listing for Stack ` +
          `"${stackId}", and that answer could not be read as sources, so whether it holds a ` +
          `source for the content of document "${documentId}" is NOT established: an unread ` +
          "answer is not an absence",
      );
    }

    // CAUSES 3 and 4 are ONE question, and the CAPABILITY MATCHER owns it — the SAME module
    // and the SAME rule the source replacement uses. Both halves of the anchor are required:
    // the id alone is not an identity for a FILE (one document may be ingested more than
    // once) and the filename alone is not one either (names repeat). Zero matches is UNKNOWN,
    // not absence, and it never falls back to the content hash.
    const resolution = resolveCapabilityRows(listing, documentId, secret, wantedCapability);
    if (resolution.outcome !== "matched") {
      // Our search found no anchor. The sentence is about OUR SEARCH on purpose: a listing
      // that does not carry our capability path does not establish that the wiki holds no
      // source for this document, and saying it did is the defect this wording removes.
      throw new HttpError(
        503,
        CODE.identityUnresolved,
        `our search of the source listing for Stack "${stackId}" found no source we can tie ` +
          `to document "${documentId}", so there is no identity to delete. That does not ` +
          "establish that the wiki holds no source for this document, and no deletion was sent.",
      );
    }

    return { ordered: resolution.ordered, hashLikeDiffers: resolution.hashLikeDiffers };
  }

  /** One upstream deletion, with unreachable reported as the failure it is (a `502`). */
  private async deleteSource(
    client: RetractionClient,
    stackId: string,
    identity: string,
  ): Promise<UpstreamResponse> {
    try {
      return await client.deleteSource(stackId, identity);
    } catch (error) {
      if (error instanceof IngestServiceUnreachable) {
        throw new HttpError(502, `ingest_service_${error.reason}`, error.message);
      }
      throw error;
    }
  }
}

/**
 * The wiki's own sentence from an error body, in either spelling.
 *
 * Read rather than reshaped: a body this reader does not understand yields `undefined`,
 * and the caller falls back to a sentence of ours instead of forwarding `[object Object]`.
 */
function upstreamMessage(body: unknown): string | undefined {
  if (typeof body !== "object" || body === null) return undefined;
  const record = body as { error?: unknown; message?: unknown };
  if (typeof record.message === "string" && record.message.trim()) return record.message.trim();
  if (typeof record.error === "object" && record.error !== null) {
    const message = (record.error as { message?: unknown }).message;
    if (typeof message === "string" && message.trim()) return message.trim();
  }
  return undefined;
}

/**
 * The upstream code for "this Stack holds no such source", as the E7 contract spells it.
 *
 * Compared after normalisation, so a spelling with a dash, a space or capitals is the same
 * fact as the contract's own `source_not_found`.
 */
const SOURCE_NOT_FOUND_CODE = "source_not_found";

/**
 * The same fact spelled into a MESSAGE, in the shapes the wiki may choose.
 *
 * The list is narrow on purpose, and each entry is one sentence shape rather than "any
 * `404` that mentions a source": a framework's route-not-found body names the path it
 * could not match (`Route DELETE:/stacks/:id/sources/:identity not found`), and reading
 * that as this fact is the defect the caller must never be handed.
 */
const MISSING_SOURCE_TEXT: readonly RegExp[] = [
  // The code written into a sentence: "source_not_found", "source not found".
  /source[_ ]?not[_ ]?found/i,
  // The other phrasing of the same fact.
  /\bno such source\b/i,
  // One clause naming ONE source and saying it is not there: `Source
  // "wiki/sources/informe.md" was not found in Stack "s"`. `\bsource\b` is SINGULAR on
  // purpose: a route template names the PLURAL (`.../sources/:identity`), and the plural
  // is exactly what must not be read as "the source is gone".
  /\bsource\b[^\n]{0,80}?\bnot[\s_-]+found\b/i,
];

/**
 * Whether the wiki said "there is no such source".
 *
 * The one thing that turns an upstream `404` into our `409 document_not_ingested`. Both
 * spellings count — the error code and the sentence — because the wiki may answer with
 * either, and neither is an inference: one of them has to be present.
 *
 * A body with no marker is NOT this fact. That is the whole point of the closed list: a
 * `404` is also what an undeployed route answers, and guessing in that direction tells the
 * caller their content was not ingested when nothing was ever asked about it.
 */
function namesMissingSource(body: unknown): boolean {
  if (typeof body !== "object" || body === null) return false;
  const record = body as { error?: unknown; code?: unknown; message?: unknown };

  // Both the flat envelope (`{ error: { code, message } }`) and the code-as-a-string one
  // (`{ error: "source_not_found", message }`) are read: which shape arrives is the
  // service's business, and a reader that knew only one would answer 503 for a wiki that
  // was in fact telling us the source is gone.
  const codes: string[] = [];
  const messages: string[] = [];
  if (typeof record.code === "string") codes.push(record.code);
  if (typeof record.error === "string") codes.push(record.error);
  if (typeof record.message === "string") messages.push(record.message);
  if (typeof record.error === "object" && record.error !== null) {
    const envelope = record.error as { code?: unknown; message?: unknown };
    if (typeof envelope.code === "string") codes.push(envelope.code);
    if (typeof envelope.message === "string") messages.push(envelope.message);
  }

  const codeSaysIt = codes.some(
    (code) => code.trim().toLowerCase().replace(/[\s-]+/g, "_") === SOURCE_NOT_FOUND_CODE,
  );
  return (
    codeSaysIt || MISSING_SOURCE_TEXT.some((pattern) => messages.some((text) => pattern.test(text)))
  );
}
