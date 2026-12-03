/**
 * @file src/api/document-routes.ts
 * @description Uploads, and the capability URL the ingest service fetches.
 *
 * ## Why uploads exist at all
 *
 * The ingest service understands REFERENCES, not bytes: a URL it can fetch or a
 * path it can read. There is no endpoint that takes an upload, and its own MCP tool
 * says the same (`source: URL or absolute path`). So a browser upload cannot reach
 * it directly — the bytes need an address first.
 *
 * This module is that address, and nothing more. It does not parse, convert or
 * summarize: the service does that, better, and closer to its own format rules.
 *
 * ## The two halves, and why they authenticate differently
 *
 * `POST /documents` is an ordinary authenticated write: a user stores a file.
 *
 * `GET /documents/:id/:secret/:filename` CANNOT be authenticated. The caller is the
 * ingest service, which holds no credential of ours, so the URL has to carry its
 * own authorisation. The id alone is not enough (it is guessable-ish and appears in
 * UIs); the 32-byte secret is what makes holding the link equivalent to permission.
 * That is a deliberate, narrow exception, and the only one in this router.
 *
 * ## Why the filename is in the path
 *
 * The service routes by FILE EXTENSION, not by content type:
 *
 *   extname === ".pdf"      -> pdf adapter
 *   IMAGE_EXTENSIONS        -> image adapter
 *   otherwise (not a URL)   -> "file" adapter
 *   starts with http(s)     -> web adapter, which parses HTML
 *
 * A PDF served at a path without `.pdf` is therefore fetched as a WEB PAGE and dies
 * in the HTML extraction step. The extension is part of the wire contract, so the
 * filename travels in the path, and a header alone would not be enough.
 *
 * ## What the listing answers now, and what it refuses to answer
 *
 * Each document carries its CONTENT HASH and, when the request named a Stack, the state
 * of its ingest in that Stack. The hash is what makes the "ingested" mark self-invalidating:
 * it is the value compared against the wiki's own `source_hash`, so replacing the file drops
 * the mark with nothing having to remember to clear it.
 *
 * None of that is allowed to cost the listing. Documents are NOT Stack-scoped, so a request
 * with no Stack still lists everything, with `ingest: null`; and a wiki that cannot be read
 * makes the state UNKNOWN (`known: false`, no `current` key), never "not ingested".
 */

import { createHash } from "node:crypto";
import type { Router, RequestContext } from "../http/router.ts";
import { HttpError, sendJson } from "../http/router.ts";
import type { DocumentStore } from "../db/document-store.ts";
import { sanitizeFilename } from "../db/document-store.ts";
import type { DocumentIngestState } from "./document-ingest-state.ts";
import type { DocumentRetraction } from "./document-retraction.ts";

/**
 * Upload ceiling: 25 MB.
 *
 * Not an arbitrary number. The ingest service truncates a source to 100,000
 * characters of extracted text, so a much larger upload buys nothing but memory:
 * `readJsonBody` buffers the whole body before this code ever sees it. 25 MB
 * comfortably holds a long PDF or a large image while keeping that buffer bounded.
 */
export const MAX_UPLOAD_BYTES = 25 * 1024 * 1024;

export interface DocumentRouteDeps {
  documents: DocumentStore;
  /**
   * Absolute origin this server is reachable at FROM the ingest service, e.g.
   * `http://server:8080`. Needed because the capability URL is handed to another
   * container: a relative path would be meaningless to it, and reusing the
   * browser's origin would be the wrong name entirely.
   *
   * `undefined` disables uploads-with-ingest: without a reachable base there is no
   * URL to hand over, and pretending otherwise would create documents the service
   * can never read.
   */
  publicBaseUrl: string | undefined;
  /**
   * The ingest state seam: our record for one document in one Stack, merged with what the
   * wiki says it holds.
   *
   * `undefined` disables the state, and the listing then answers `ingest: null` for every
   * document without talking to any other service. That is the honest answer for a
   * deployment that consumes no ingest service at all.
   */
  ingestState?: DocumentIngestState | undefined;
  /**
   * The retraction path, or `undefined` in a deployment that cannot retract at all.
   *
   * The capability itself (a flag, an adapter, and which upstream call it makes) lives in
   * `document-retraction.ts`: the route's job is to establish WHO is asking about WHICH
   * document in WHICH Stack, and then to answer with what that module decided.
   */
  retraction?: DocumentRetraction | undefined;
}

/** The path the ingest service will fetch. Exported so the ingest route reuses it. */
export function capabilityPath(document: { id: string; secret: string; filename: string }): string {
  return `/documents/${document.id}/${document.secret}/${encodeURIComponent(document.filename)}`;
}

export function registerDocumentRoutes(router: Router, deps: DocumentRouteDeps): void {
  const { documents } = deps;

  /**
   * The Stack this request selects, as the browser named it.
   *
   * A SELECTION, never an authorisation: nothing here is derived from it and no row is
   * written with it. Absent, blank, joined from two headers, or comma-separated are all
   * the same fact — no Stack — because the one thing that must never be guessed is which
   * tenant's compile a mark describes. This is the same rule `routes.ts` applies to the
   * turn endpoint; it is repeated rather than shared because that helper is private to a
   * router this module must not depend on.
   */
  const requestStackId = (ctx: RequestContext): string | undefined => {
    const header = ctx.req.headers["x-stack-id"];
    if (Array.isArray(header)) return undefined;
    const raw = header?.trim();
    if (!raw || raw.includes(",")) return undefined;
    return raw;
  };

  /**
   * Store one document. The body is the raw bytes; the filename is a query
   * parameter because it decides parsing and must survive transport unambiguously.
   */
  router.post("/documents", async (ctx) => {
    const filename = ctx.url.searchParams.get("filename")?.trim();
    if (!filename) {
      throw new HttpError(
        400,
        "filename_required",
        "a filename is required (?filename=...): its extension decides how the file is parsed",
      );
    }

    // Reject an unusable size BEFORE buffering the body. A missing length is not a
    // refusal: chunked bodies are legal, and the router's own limit still applies.
    const declared = ctx.req.headers["content-length"];
    const length = typeof declared === "string" ? Number(declared) : Number.NaN;
    if (Number.isFinite(length) && length > MAX_UPLOAD_BYTES) {
      throw new HttpError(
        413,
        "document_too_large",
        `a document may be at most ${MAX_UPLOAD_BYTES} bytes`,
      );
    }

    const content = await ctx.bodyBytes(MAX_UPLOAD_BYTES);
    if (content.length === 0) {
      throw new HttpError(400, "empty_document", "the request body carried no bytes");
    }

    const header = ctx.req.headers["content-type"];
    const contentType =
      typeof header === "string" && header.trim() ? header.split(";")[0]!.trim() : "application/octet-stream";

    let stored;
    try {
      stored = await documents.create({
        userId: ctx.userId,
        filename,
        contentType,
        content,
        // The hash is computed HERE, on the bytes that are being written, and stored by
        // the same statement. Plain lowercase hex and no `sha256:` prefix, because it has
        // to be comparable byte for byte with the wiki's own `source_hash`; a decorated
        // value would silently never match and every document would read "not ingested".
        contentHash: createHash("sha256").update(content).digest("hex"),
      });
    } catch (error) {
      // sanitizeFilename refuses a name that cleans away to nothing.
      throw new HttpError(400, "invalid_filename", error instanceof Error ? error.message : String(error));
    }

    sendJson(ctx.res, 201, {
      id: stored.id,
      filename: stored.filename,
      bytes: stored.bytes,
      contentType: stored.contentType,
      createdAt: stored.createdAt,
      // The full URL is returned so a caller never has to build it, and so the one
      // place that knows it is this module.
      ...(deps.publicBaseUrl ? { url: `${deps.publicBaseUrl}${capabilityPath(stored)}` } : {}),
    });
  });

  /**
   * One user's documents, newest first. Never includes a secret.
   *
   * With a Stack named, each document also carries the state of its ingest THERE. The
   * wiki is read once for the whole listing (the state object caches per Stack), never
   * once per document.
   */
  router.get("/documents", async (ctx) => {
    const list = await documents.listForUser(ctx.userId);
    const stackId = requestStackId(ctx);
    const ingestState = deps.ingestState;

    const payload = [];
    for (const document of list) {
      payload.push({
        id: document.id,
        filename: document.filename,
        bytes: document.bytes,
        contentType: document.contentType,
        createdAt: document.createdAt,
        contentHash: document.contentHash,
        ingest: ingestState
          ? await ingestState.forDocument({
              documentId: document.id,
              contentHash: document.contentHash,
              userId: ctx.userId,
              stackId,
            })
          : null,
      });
    }

    sendJson(ctx.res, 200, { documents: payload });
  });

  /**
   * Serve the bytes at a capability URL. NO identity check, by design — see the
   * file overview. A wrong secret and an unknown id answer identically so the pair
   * cannot be probed one half at a time.
   */
  router.get("/documents/:id/:secret/:filename", async (ctx) => {
    const found = await documents.findByCapability(ctx.params.id ?? "", ctx.params.secret ?? "");
    if (!found) throw new HttpError(404, "not_found", "no such document");

    // Serve the STORED name, not the requested one: the URL is only a handle, and
    // trusting its last segment would let a caller relabel the content type of
    // bytes the ingest service is about to parse.
    ctx.res.writeHead(200, {
      "content-type": found.contentType,
      "content-length": found.content.length,
      // Another container fetches this; a cached copy would let a deleted document
      // keep being read.
      "cache-control": "no-store",
      "content-disposition": `inline; filename="${sanitizeFilename(found.filename)}"`,
    });
    ctx.res.end(found.content);
  });

  /**
   * Retract: ask the wiki to delete the compiled source for this document in one Stack.
   *
   * The order of the answers is the contract, and each step exists for a reason:
   *
   *  - OWNERSHIP FIRST, before the Stack, before the gate, before the flag. Answering `409`
   *    or `400` for a document that is not the caller's confirms that it exists (and, for
   *    the gate, that it was ingested). A foreign document keeps the identical `404` the
   *    rest of this router answers.
   *  - THEN THE STACK, which is required here and optional in the listing. A retraction
   *    deletes content in ONE Stack and recompiles it there, so "no Stack" has no sensible
   *    default: guessing one would delete another tenant's compiled source.
   *  - THEN the deployment capability, the local gate, the identity and the call, in that
   *    order and all of them inside `DocumentRetraction`.
   *
   * The answer is `202 { jobId }` even though the wiki's own body may say more: a client
   * that wanted to follow the recompile needs the id, and forwarding a body this layer did
   * not define would bind every client to a shape nobody promised.
   */
  router.post("/documents/:id/retract", async (ctx) => {
    const id = ctx.params.id ?? "";
    const owned = await documents.findOwned(id, ctx.userId);
    if (!owned) throw new HttpError(404, "not_found", "no such document");

    const stackId = requestStackId(ctx);
    if (!stackId) {
      throw new HttpError(
        400,
        "invalid_stack_id",
        "send one x-stack-id header naming the Stack to retract from",
      );
    }

    const retraction = deps.retraction;
    if (!retraction) {
      // Its own code, additively: "this deployment wired no retraction" is a different
      // fact from "the wiki lists no source for these bytes", and the two used to share
      // `source_retraction_unavailable`. The sentence stays true of THIS cause.
      throw new HttpError(
        503,
        "retraction_not_configured",
        "this deployment cannot retract sources: it has no ingest service configured",
      );
    }

    const accepted = await retraction.retract({
      documentId: id,
      userId: ctx.userId,
      stackId,
      // The identity the wiki is asked to delete is resolved from OUR OWN capability, not
      // from our bytes and not from the upload's filename: the capability path we handed
      // the ingest service is what the wiki publishes back as the row's `storagePath`, so
      // the pair (id, secret) is the anchor a selection is made by.
      secret: owned.secret,
    });

    // The listing's cached wiki rows describe the Stack as it was BEFORE this call, so a
    // mark read a moment later would still claim the wiki holds bytes it just deleted.
    deps.ingestState?.forget(stackId);

    sendJson(ctx.res, 202, { jobId: accepted.jobId });
  });

  /**
   * Delete an upload, unless the wiki still holds it.
   *
   * The order is load-bearing, twice over:
   *
   *  - OWNERSHIP FIRST. A guard evaluated before the ownership check would answer `409`
   *    for somebody else's document, which confirms both that it exists and that it was
   *    ingested. A foreign document must keep answering the plain `404` it answers today,
   *    whatever its rows say.
   *  - THE GUARD IS NOT STACK-SCOPED. Deleting this row cascades every Stack's ingest
   *    state, so the question is "does ANY Stack still hold these bytes compiled", not
   *    "does the Stack in this request". Reading `x-stack-id` here would make omitting
   *    the header the way to delete content another tenant still compiles.
   *
   * Local state only: no retraction, no call to the wiki. What the caller is told is to
   * retract first, and retracting is its own endpoint with its own semantics.
   */
  router.delete("/documents/:id", async (ctx) => {
    const id = ctx.params.id ?? "";
    const owned = await documents.findOwned(id, ctx.userId);
    if (!owned) throw new HttpError(404, "not_found", "no such document");

    if (await documents.hasActiveIngest(id)) {
      throw new HttpError(
        409,
        "document_ingested",
        `Document "${id}" is ingested; retract it with POST /documents/${id}/retract before deleting it`,
      );
    }

    // Repeated ownership in the DELETE itself: between the two reads the row can be gone
    // or handed over, and this statement is the one that decides.
    const removed = await documents.delete(id, ctx.userId);
    if (!removed) throw new HttpError(404, "not_found", "no such document");
    ctx.res.writeHead(204);
    ctx.res.end();
  });
}
