import { createHash } from "node:crypto";
import { defineTool } from "@earendil-works/pi-coding-agent";
import type { AgentTool } from "@earendil-works/pi-agent-core";
import { Type } from "typebox";
import type { Static, TSchema } from "typebox";
import { MAX_UPLOAD_BYTES, capabilityPath } from "../api/document-routes.ts";
import { sanitizeFilename, type DocumentRecord, type DocumentStore } from "../db/document-store.ts";
import { IngestServiceUnreachable, newJobId, type IngestClient } from "../ingest/client.ts";
import { currentUserId } from "./stack-context.ts";

/**
 * The LOCAL `ingest_markdown` tool — not an MCP grant. Mounted by `createAgentTools` only
 * with the write gate (`MCP_GRANT_ALL_TOOLS`) on and deps supplied. Identity is the
 * request ALS (`currentUserId()`), never a parameter. Preview writes nothing and calls
 * nothing upstream; confirm requires the preview's sha256, stores the same document
 * `POST /documents` stores, and starts the same ingest call the Ingestar path makes.
 */
export interface IngestMarkdownDeps {
  documents: Pick<DocumentStore, "create" | "recordIngest">;
  /** `undefined` when INGEST_API_BASE_URL is unset: confirm refuses before storing. */
  ingest: Pick<IngestClient, "createJob"> | undefined;
  /** `undefined` when PUBLIC_BASE_URL is unset: preview and confirm both refuse. */
  publicBaseUrl: string | undefined;
}

interface ToolResult {
  content: Array<{ type: "text"; text: string }>;
  details: Record<string, unknown>;
  isError?: boolean;
}

const refusal = (text: string): ToolResult => ({ content: [{ type: "text", text }], details: {}, isError: true });
const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/** `sanitizeFilename` slices to 200 characters; a longer name is cut again on insert. */
const MAX_FILENAME_LENGTH = 200;

function markdownFilename(sanitized: string): string {
  const hasExtension = /\.md$/i.test(sanitized);
  const extension = hasExtension ? sanitized.slice(-3) : ".md";
  const stem = hasExtension ? sanitized.slice(0, -3) : sanitized;
  return `${stem.slice(0, MAX_FILENAME_LENGTH - extension.length)}${extension}`;
}

function upstreamDetail(body: unknown): string {
  if (!body || typeof body !== "object") return "";
  const { error, message } = body as { error?: unknown; message?: unknown };
  const pick = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : "");
  const detail = pick(error) || pick(message);
  return detail ? ` (${detail})` : "";
}

const DESCRIPTION =
  "Ingest one markdown document into the wiki Stack named by stackId. Call this tool " +
  "WITHOUT confirm first to get a preview. Show preview.content (the exact markdown) to " +
  "the user verbatim, with preview.filename, preview.bytes and preview.sha256. Only after " +
  "the user approves, call it again with confirm: true and previewSha256 equal to the " +
  "preview's sha256. Never confirm without the user's explicit approval: confirming stores " +
  "the document in Subidos (uploads) and starts the ingest job.";

const parameters = Type.Object({
  stackId: Type.String({ description: "Stack id that receives the document" }),
  markdown: Type.String({ description: "Exact markdown content to ingest" }),
  filename: Type.Optional(Type.String({ description: "Filename; sanitized and forced to end in .md" })),
  title: Type.Optional(Type.String({ description: "Optional title; accepted but not stored" })),
  confirm: Type.Optional(Type.Boolean({ description: "Write and start the ingest; omit for a preview" })),
  previewSha256: Type.Optional(Type.String({ description: "sha256 from the preview; required with confirm: true" })),
});

type IngestMarkdownParams = Static<typeof parameters>;

export function createIngestMarkdownTool(deps: IngestMarkdownDeps): AgentTool<TSchema, unknown> {
  const { documents, ingest, publicBaseUrl } = deps;

  const tool = defineTool({
    name: "ingest_markdown",
    label: "Ingest markdown",
    description: DESCRIPTION,
    parameters,
    execute: async (_toolCallId: string, params: IngestMarkdownParams): Promise<ToolResult> => {
      const userId = currentUserId();
      if (!userId) {
        return refusal("ingest_markdown needs the user identity this request carries, and this call has none. " +
          "Sign in and ask again; nothing was written or sent.");
      }

      const stackId = typeof params.stackId === "string" ? params.stackId.trim() : "";
      if (!stackId) {
        return refusal("ingest_markdown needs a non-blank stackId naming the target Stack. Open the app with a " +
          "link that ends in ?stackId=<stack-id> and ask again; nothing was written or sent.");
      }

      if (publicBaseUrl === undefined) {
        return refusal("ingest_markdown cannot build the capability URL because PUBLIC_BASE_URL is not set on " +
          "this server. Set PUBLIC_BASE_URL and ask again; nothing was written or sent.");
      }

      if (ingest === undefined) {
        return refusal("ingest_markdown cannot ingest because INGEST_API_BASE_URL is not set on this server, so " +
          "the ingest service is not configured. Set INGEST_API_BASE_URL and ask again; no document was stored.");
      }

      const markdown = typeof params.markdown === "string" ? params.markdown : "";
      if (markdown.trim() === "") {
        return refusal("ingest_markdown needs non-blank markdown content. Pass the markdown and ask again; " +
          "nothing was written or sent.");
      }

      const content = Buffer.from(markdown, "utf8");
      const bytes = content.length;
      if (bytes > MAX_UPLOAD_BYTES) {
        return refusal(`ingest_markdown accepts at most ${MAX_UPLOAD_BYTES} bytes of markdown (25 MB), and this ` +
          `call carried ${bytes} bytes. Shorten the markdown and ask again; nothing was written or sent.`);
      }

      const rawFilename = typeof params.filename === "string" ? params.filename.trim() : "";
      let filename = "document.md";
      if (rawFilename !== "") {
        try {
          filename = markdownFilename(sanitizeFilename(rawFilename));
        } catch (error) {
          return refusal(`ingest_markdown cannot use filename "${rawFilename}": ${messageOf(error)}. Pass a ` +
            "filename with at least one usable character and ask again; nothing was written or sent.");
        }
      }

      const sha256 = createHash("sha256").update(content).digest("hex");
      if (params.confirm !== true) {
        const payload = {
          requires_confirmation: true as const,
          preview: { filename, bytes, sha256, content: markdown },
        };
        return { content: [{ type: "text", text: JSON.stringify(payload, null, 2) }], details: payload };
      }

      const claimed =
        typeof params.previewSha256 === "string" ? params.previewSha256.trim().toLowerCase() : "";
      if (claimed === "" || claimed !== sha256) {
        return refusal(`ingest_markdown needs previewSha256 equal to the sha256 of this exact markdown ` +
          `(${sha256}) before it can confirm. Call it without confirm to get the preview, show it to the user, ` +
          "and call again with confirm: true and that sha256 only after they approve; nothing was written or sent.");
      }

      let stored: DocumentRecord;
      try {
        stored = await documents.create({
          userId,
          filename,
          contentType: "text/markdown",
          content,
          contentHash: sha256,
        });
      } catch (error) {
        return refusal(`ingest_markdown could not store the document: ${messageOf(error)}. ` +
          "Nothing was sent to the ingest service.");
      }

      const documentId = stored.id;
      const url = `${publicBaseUrl}${capabilityPath(stored)}`;
      let upstream;
      try {
        upstream = await ingest.createJob({ source: url, compile: true, stackId });
      } catch (error) {
        const reason = error instanceof IngestServiceUnreachable
          ? `the ingest service could not be reached: ${error.message}`
          : `starting the ingest failed: ${messageOf(error)}`;
        return refusal(`ingest_markdown stored document "${filename}" in Subidos (uploads) as documentId ` +
          `${documentId}, but ${reason}. The document remains in Subidos and is not ingested.`);
      }

      if (upstream.status < 200 || upstream.status >= 300) {
        return refusal(`ingest_markdown stored document "${filename}" in Subidos (uploads) as documentId ` +
          `${documentId}, but the ingest service refused the job: it answered status ${upstream.status}` +
          `${upstreamDetail(upstream.body)}. The document remains in Subidos and is not ingested.`);
      }

      const jobId = newJobId(upstream.body);
      if (jobId !== undefined) {
        try {
          await documents.recordIngest({ documentId, stackId, userId, jobId, status: "requested" });
        } catch (error) {
          return refusal(`ingest_markdown stored document "${filename}" in Subidos (uploads) as documentId ` +
            `${documentId} and the ingest service accepted job ${jobId}, but the local ingest mark could not ` +
            `be recorded: ${messageOf(error)}. The document and the job are real.`);
        }
      }

      const payload = {
        documentId,
        filename,
        sha256,
        ingest: { jobId, status: "requested" as const, compile: true as const, stackId },
      };
      return { content: [{ type: "text", text: JSON.stringify(payload, null, 2) }], details: payload };
    },
  });

  return tool as unknown as AgentTool<TSchema, unknown>;
}
