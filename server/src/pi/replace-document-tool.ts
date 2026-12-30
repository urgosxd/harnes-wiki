import { createHash, randomBytes } from "node:crypto";
import { defineTool } from "@earendil-works/pi-coding-agent";
import type { AgentTool } from "@earendil-works/pi-agent-core";
import { Type } from "typebox";
import type { Static, TSchema } from "typebox";
import { MAX_UPLOAD_BYTES } from "../api/document-routes.ts";
import {
  NOT_CONFIGURED_DETAIL,
  isUuid,
  resolveUpstreamDocumentId,
  type DocumentIdResolutionResult,
} from "../api/document-id-resolution.ts";
import { sanitizeFilename, type DocumentStore } from "../db/document-store.ts";
import {
  IngestServiceUnreachable,
  type IngestClient,
  type UpstreamResponse,
} from "../ingest/client.ts";
import { currentStackId, currentUserId } from "./stack-context.ts";

/**
 * The LOCAL `replace_document` tool — not an MCP grant. Mounted by `createAgentTools` only
 * with the write gate (`MCP_GRANT_ALL_TOOLS`) on and deps supplied, exactly like
 * `ingest_markdown`. Identity and Stack come from the request ALS (`currentUserId()` and
 * `currentStackId()`), never from a parameter. Preview writes nothing and issues no
 * multipart PUT; confirm requires the preview's sha256 over the exact content bytes and
 * reaches the upstream contract through `IngestClient.updateDocumentSource` after the id
 * space is mapped by the ONE shared resolver (`resolveUpstreamDocumentId`).
 */
export interface ReplaceDocumentDeps {
  documents: Pick<DocumentStore, "findOwned" | "listForUser">;
  /** `undefined` when INGEST_API_BASE_URL is unset: an owned UUID refuses and confirm refuses. */
  ingest:
    | Pick<IngestClient, "listStackSources" | "listStackDocuments" | "updateDocumentSource">
    | undefined;
}

interface ToolResult {
  content: Array<{ type: "text"; text: string }>;
  details: Record<string, unknown>;
  isError?: boolean;
}

const refusal = (text: string): ToolResult => ({ content: [{ type: "text", text }], details: {}, isError: true });
const refusalJson = (payload: Record<string, unknown>): ToolResult => ({
  content: [{ type: "text", text: JSON.stringify(payload, null, 2) }],
  details: {},
  isError: true,
});
const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * The upstream envelope with our `status` fixed to the HTTP status, fields kept as-is:
 * `code`, `detail` and `existingDocumentId` are never dropped, an unexpected body field
 * cannot overwrite `status`, and an unrecognized body travels under `body`.
 */
function upstreamEnvelope(status: number, body: unknown): Record<string, unknown> {
  if (isRecord(body)) return { ...body, status };
  if (body === undefined || body === null) return { status };
  return { status, body };
}

/** Map the shared resolver's non-resolved arms to the same statuses and codes the BFF emits. */
function resolutionRefusal(result: Exclude<DocumentIdResolutionResult, { outcome: "resolved" }>): ToolResult {
  switch (result.outcome) {
    case "refused": {
      const status = result.code === "document_listing_unreadable" ? 502 : 409;
      return refusalJson({ status, code: result.code, detail: result.detail });
    }
    case "listing_refused":
      return refusalJson(upstreamEnvelope(result.upstreamStatus, result.body));
    case "upstream_failed":
      return refusalJson({ status: 502, code: result.code, detail: result.detail });
    case "not_configured":
      return refusalJson({ status: 503, code: "ingest_not_configured", detail: result.detail });
  }
}

/**
 * Build the `multipart/form-data` body the engine contract requires: one field named `file`,
 * the declared filename, `Content-Type: text/markdown`, and the UTF-8 content byte for byte.
 */
function multipartFileBody(filename: string, content: Buffer): { bytes: Buffer; contentType: string } {
  const boundary = `agentdocumentor-${randomBytes(16).toString("hex")}`;
  const head = Buffer.from(
    `--${boundary}\r\n` +
      `Content-Disposition: form-data; name="file"; filename="${filename}"\r\n` +
      "Content-Type: text/markdown\r\n" +
      "\r\n",
    "utf8",
  );
  const tail = Buffer.from(`\r\n--${boundary}--\r\n`, "utf8");
  return { bytes: Buffer.concat([head, content, tail]), contentType: `multipart/form-data; boundary=${boundary}` };
}

const DESCRIPTION =
  "Replace an existing document's markdown source bytes in place in the Stack selected for this turn. " +
  "Name the target with documentId or filename. This does NOT auto-compile the wiki: after a replacement " +
  "the wiki prose stays stale until you call compile_wiki. The flow is two steps: call replace_document " +
  "with confirm: true and the preview's previewSha256, then compile: call compile_wiki for the wiki AND " +
  "compile_kg for the knowledge graph. compile_kg takes the selected Stack's stackId, and optionally " +
  "documentId to compile one document and dryRun; dryRun applies ONLY with documentId, and compile_kg " +
  "with dryRun true and no documentId is refused invalid_request. Call this tool WITHOUT " +
  "confirm first to get a preview, show preview.content (the exact markdown) to the user verbatim with " +
  "preview.filename, preview.bytes and preview.sha256, and only after the user approves call it again with " +
  "confirm: true and previewSha256 equal to the preview's sha256. Preview then confirm with previewSha256 " +
  "is mandatory; never confirm without the user's explicit approval. The result reports wikiSource: " +
  "\"updated\" means the linked wiki page was regenerated, \"not_linked\" means this document has no wiki " +
  "page, and \"unchanged\" means the content hash was already current and nothing changed. retiredEdges " +
  "are the graph edges the new content no longer supports: they stop being served, and the retirement is " +
  "irreversible because graph_events is append-only. Both compile_wiki and compile_kg default to mode " +
  "\"changed\" (incremental); pass mode:\"all\" only when the user asks for a full recompilation.";

const parameters = Type.Object({
  documentId: Type.Optional(
    Type.String({
      description:
        "BFF document id (a UUID you own) or an upstream document id naming the document to replace",
    }),
  ),
  filename: Type.Optional(
    Type.String({
      description:
        "Filename to send; sanitized, never forced to change extension. Defaults to the resolved owned " +
        "document's filename, else document.md",
    }),
  ),
  content: Type.String({ description: "Exact markdown content that replaces the document's source bytes" }),
  confirm: Type.Optional(Type.Boolean({ description: "Perform the replacement; omit for a preview" })),
  previewSha256: Type.Optional(
    Type.String({ description: "sha256 from the preview; required with confirm: true" }),
  ),
});

type ReplaceDocumentParams = Static<typeof parameters>;

export function createReplaceDocumentTool(deps: ReplaceDocumentDeps): AgentTool<TSchema, unknown> {
  const { documents, ingest } = deps;

  const tool = defineTool({
    name: "replace_document",
    label: "Replace document",
    description: DESCRIPTION,
    parameters,
    execute: async (_toolCallId: string, params: ReplaceDocumentParams): Promise<ToolResult> => {
      // Identity and Stack come ONLY from the request ALS. Neither is a parameter, and a
      // missing value fails closed instead of falling back to anything.
      const userId = currentUserId();
      if (!userId) {
        return refusal(
          "replace_document needs the user identity this request carries, and this call has none. " +
            "Sign in and ask again; nothing was written or sent.",
        );
      }

      const stackId = currentStackId();
      if (!stackId) {
        return refusal(
          "replace_document needs a selected Stack, and no Stack is selected for this turn. " +
            "Open the app with a link that ends in ?stackId=<stack-id> and ask again; nothing was written or sent.",
        );
      }

      // Content validation refuses BEFORE any store lookup or upstream call.
      const content = typeof params.content === "string" ? params.content : "";
      if (content.trim() === "") {
        return refusal(
          "replace_document needs non-blank content. Pass the markdown for the new document source and " +
            "ask again; nothing was written or sent.",
        );
      }

      const contentBytes = Buffer.from(content, "utf8");
      if (contentBytes.length > MAX_UPLOAD_BYTES) {
        return refusalJson({
          status: 413,
          code: "payload_too_large",
          detail: `a document may be at most ${MAX_UPLOAD_BYTES} bytes`,
        });
      }

      const sha256 = createHash("sha256").update(contentBytes).digest("hex");

      // S15: the digest commits the bytes only, so it is checked BEFORE resolution: a
      // wrong or missing digest refuses with zero writes and zero upstream calls.
      if (params.confirm === true) {
        const claimed =
          typeof params.previewSha256 === "string" ? params.previewSha256.trim().toLowerCase() : "";
        if (claimed === "" || claimed !== sha256) {
          return refusal(
            `replace_document needs previewSha256 equal to the sha256 of this exact content ` +
              `(expected ${sha256}, received ${claimed === "" ? "(missing)" : claimed}) before it can ` +
              "confirm. Call it without confirm to get the preview, show it to the user, and call again " +
              "with confirm: true and that sha256 only after they approve; nothing was written or sent.",
          );
        }
      }

      const rawDocumentId = typeof params.documentId === "string" ? params.documentId.trim() : "";
      const rawFilename = typeof params.filename === "string" ? params.filename.trim() : "";
      if (rawDocumentId === "" && rawFilename === "") {
        return refusal(
          "replace_document needs documentId or filename naming the document to replace. Pass one of them " +
            "and ask again; nothing was written or sent.",
        );
      }

      // An explicit filename is sanitized like a stored one; the extension is NEVER forced
      // or rewritten (the engine's 409 extension_mismatch is passed through).
      let explicitFilename: string | undefined;
      if (rawFilename !== "") {
        try {
          explicitFilename = sanitizeFilename(rawFilename);
        } catch (error) {
          return refusal(
            `replace_document cannot use filename "${rawFilename}": ${messageOf(error)}. Pass a filename ` +
              "with at least one usable character and ask again; nothing was written or sent.",
          );
        }
      }

      // S10: resolve the target to an owned listing id (when one exists) and then to the
      // upstream id through the ONE shared resolver.
      let owned: Awaited<ReturnType<ReplaceDocumentDeps["documents"]["findOwned"]>> | undefined;
      let targetId: string;
      if (rawDocumentId !== "") {
        targetId = rawDocumentId;
        if (isUuid(rawDocumentId)) owned = await documents.findOwned(rawDocumentId, userId);
      } else {
        const matches = (await documents.listForUser(userId)).filter(
          (record) => record.filename === explicitFilename,
        );
        if (matches.length === 0) {
          return refusalJson({
            status: 409,
            code: "document_id_unresolved",
            detail:
              `no document owned by this user is named "${explicitFilename}", so replace_document has no ` +
              "document to replace. Pass documentId or the filename of one of your documents and ask again; " +
              "nothing was written or sent.",
          });
        }
        if (matches.length > 1) {
          const ids = matches.map((record) => record.id).sort();
          return refusalJson({
            status: 409,
            code: "document_id_ambiguous",
            detail:
              `${matches.length} documents owned by this user are named "${explicitFilename}" ` +
              `(${ids.join(", ")}), so replace_document cannot pick one without guessing. Pass the ` +
              "documentId of the one you mean and ask again; nothing was written or sent.",
          });
        }
        owned = matches[0];
        targetId = owned!.id;
      }

      const resolution = await resolveUpstreamDocumentId(
        { documents, client: ingest },
        { userId, stackId, documentId: targetId },
      );
      if (resolution.outcome !== "resolved") return resolutionRefusal(resolution);
      const upstreamDocumentId = resolution.documentId;

      // S13: filename defaults to the resolved owned record's filename (preserving its
      // extension) and to document.md when no owned record resolved.
      const filename = explicitFilename ?? owned?.filename ?? "document.md";
      const previewDocumentId = owned ? owned.id : rawDocumentId;

      if (params.confirm !== true) {
        const payload = {
          requires_confirmation: true as const,
          preview: {
            documentId: previewDocumentId,
            upstreamDocumentId,
            filename,
            bytes: contentBytes.length,
            sha256,
            content,
          },
        };
        return { content: [{ type: "text", text: JSON.stringify(payload, null, 2) }], details: payload };
      }

      if (ingest === undefined) {
        return refusalJson({
          status: 503,
          code: "ingest_not_configured",
          detail: NOT_CONFIGURED_DETAIL,
        });
      }

      const multipart = multipartFileBody(filename, contentBytes);
      let upstream: UpstreamResponse;
      try {
        upstream = await ingest.updateDocumentSource(stackId, upstreamDocumentId, {
          bytes: multipart.bytes,
          contentType: multipart.contentType,
        });
      } catch (error) {
        if (error instanceof IngestServiceUnreachable) {
          return refusalJson({
            status: 502,
            code: `ingest_service_${error.reason}`,
            detail: error.message,
          });
        }
        return refusalJson({
          status: 500,
          code: "replace_document_failed",
          detail: `replacing the document source failed: ${messageOf(error)}`,
        });
      }

      // S16: the BFF forward mapping — status < 500 and 503 verbatim with the upstream
      // envelope as-is; any other 5xx becomes 502 ingest_service_error.
      if (upstream.status < 200 || upstream.status >= 300) {
        if (upstream.status < 500 || upstream.status === 503) {
          return refusalJson(upstreamEnvelope(upstream.status, upstream.body));
        }
        return refusalJson({
          status: 502,
          code: "ingest_service_error",
          detail: `the ingest service answered ${upstream.status}`,
        });
      }

      return {
        content: [{ type: "text", text: JSON.stringify(upstream.body ?? null, null, 2) }],
        details: isRecord(upstream.body) ? upstream.body : { body: upstream.body ?? null },
      };
    },
  });

  return tool as unknown as AgentTool<TSchema, unknown>;
}
