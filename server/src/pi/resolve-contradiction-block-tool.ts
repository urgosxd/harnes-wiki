import { createHash } from "node:crypto";
import { defineTool } from "@earendil-works/pi-coding-agent";
import type { AgentTool } from "@earendil-works/pi-agent-core";
import { Type } from "typebox";
import type { Static, TSchema } from "typebox";
import { NOT_CONFIGURED_DETAIL } from "../api/document-id-resolution.ts";
import {
  IngestServiceUnreachable,
  type ContradictionBlockResolution,
  type IngestClient,
  type ResolveContradictionBlockInput,
  type UpstreamResponse,
} from "../ingest/client.ts";
import { currentStackId, currentUserId } from "./stack-context.ts";

/**
 * The LOCAL `resolve_contradiction_block` tool — not an MCP grant. Mounted by
 * `createAgentTools` only with the write gate (`MCP_GRANT_ALL_TOOLS`) on and deps supplied,
 * exactly like `resolve_contradiction` and `replace_document`. Identity and Stack come from the
 * request ALS (`currentUserId()` and `currentStackId()`), never from a parameter.
 *
 * Preview writes nothing and never calls the resolve endpoint: it reads the Stack's block
 * listings (open first, then justified/rejected only when absent) to show the block, the
 * chosen resolution and the effect (`justified` lifts the quarantine, `rejected` sustains it),
 * and binds the exact write action in a sha256. Confirm requires `previewSha256` equal to that
 * digest, mirrors the BFF's local validation before any upstream call, forwards ONLY the three
 * contract keys and returns the real upstream payload (including an `outcome:"refused"` body).
 */
export interface ResolveContradictionBlockDeps {
  /** `undefined` when INGEST_API_BASE_URL is unset: preview and confirm refuse 503. */
  ingest: Pick<IngestClient, "resolveContradictionBlock" | "listContradictionBlocks"> | undefined;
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

const stringOrNull = (value: unknown): string | null => (typeof value === "string" ? value : null);

/**
 * The upstream envelope with our `status` fixed to the HTTP status, fields kept as-is:
 * `code` and `detail` are never dropped, an unexpected body field cannot overwrite `status`,
 * and an unrecognized body travels under `body`.
 */
function upstreamEnvelope(status: number, body: unknown): Record<string, unknown> {
  if (isRecord(body)) return { ...body, status };
  if (body === undefined || body === null) return { status };
  return { status, body };
}

/** The BFF forward mapping: status < 500 and 503 verbatim, any other 5xx -> 502. */
function upstreamFailure(upstream: UpstreamResponse): ToolResult {
  if (upstream.status < 500 || upstream.status === 503) {
    return refusalJson(upstreamEnvelope(upstream.status, upstream.body));
  }
  return refusalJson({
    status: 502,
    code: "ingest_service_error",
    detail: `the ingest service answered ${upstream.status}`,
  });
}

function recordResult(body: unknown): ToolResult {
  return {
    content: [{ type: "text", text: JSON.stringify(body ?? null, null, 2) }],
    details: isRecord(body) ? body : { body: body ?? null },
  };
}

/** Find one block by token in a listing body, if present and a record. */
function findBlock(body: unknown, token: string): Record<string, unknown> | undefined {
  const rows = Array.isArray(body) ? body : [];
  return rows.find((entry): entry is Record<string, unknown> => isRecord(entry) && entry.token === token);
}

/** R5's two answers, exact and case-sensitive, in the provider's order. */
const BLOCK_RESOLUTIONS: readonly ContradictionBlockResolution[] = ["justified", "rejected"];

/** The exact quoted enum list the BFF names in `invalid_resolution`. */
const RESOLUTION_LIST = (() => {
  const quoted = BLOCK_RESOLUTIONS.map((value) => JSON.stringify(value));
  return quoted.length > 1 ? `${quoted.slice(0, -1).join(", ")} or ${quoted.at(-1)}` : (quoted[0] ?? "");
})();

const DESCRIPTION =
  "Resolve one contradiction block (quarantine) in the Stack selected for this turn. The flow is two " +
  "steps: call resolve_contradiction_block WITHOUT confirm first to get a preview, show preview.block, " +
  "the chosen resolution, the effect and preview.sha256 to the user verbatim, and only after the user " +
  "approves call it again with confirm: true and previewSha256 equal to the preview's sha256. Preview " +
  "writes nothing: nothing was written or sent, and it only reads the Stack's contradiction block " +
  "listings to show the block. Never confirm without the user's explicit approval. resolution must be " +
  "exactly one of: justified | rejected (case-sensitive, untrimmed). justified LIFTS the quarantine " +
  "this block imposes on the finding; rejected SUSTAINS it and the finding stays quarantined. reason " +
  "and actor are required non-blank strings, forwarded as given, never trimmed. The confirmed answer " +
  "is the engine's real payload: outcome, token, findingId, status, reason, note, resolvedAt and " +
  "message; an outcome:\"refused\" payload is returned visibly. An upstream error exposes its status, " +
  "code and detail.";

const parameters = Type.Object({
  token: Type.String({
    description: "The block token (the token one list_contradiction_blocks row carried) naming the block to resolve",
  }),
  resolution: Type.String({
    description:
      'The resolution to record; must be exactly "justified" or "rejected" (case-sensitive, untrimmed)',
  }),
  reason: Type.String({ description: "Required non-blank string forwarded as given, never trimmed" }),
  actor: Type.String({ description: "Required non-blank string forwarded as given, never trimmed" }),
  confirm: Type.Optional(Type.Boolean({ description: "Perform the resolution; omit for a preview" })),
  previewSha256: Type.Optional(
    Type.String({ description: "sha256 from the preview; required with confirm: true" }),
  ),
});

type ResolveContradictionBlockParams = Static<typeof parameters>;

export function createResolveContradictionBlockTool(
  deps: ResolveContradictionBlockDeps,
): AgentTool<TSchema, unknown> {
  const { ingest } = deps;

  const tool = defineTool({
    name: "resolve_contradiction_block",
    label: "Resolve contradiction block",
    description: DESCRIPTION,
    parameters,
    execute: async (
      _toolCallId: string,
      params: ResolveContradictionBlockParams,
    ): Promise<ToolResult> => {
      // Identity and Stack come ONLY from the request ALS. Neither is a parameter, and a
      // missing or blank value fails closed instead of falling back to anything.
      const userId = currentUserId()?.trim();
      if (!userId) {
        return refusal(
          "resolve_contradiction_block needs the user identity this request carries, and this call has none. " +
            "Sign in and ask again; nothing was written or sent.",
        );
      }

      const stackId = currentStackId()?.trim();
      if (!stackId) {
        return refusal(
          "resolve_contradiction_block needs a selected Stack, and no Stack is selected for this turn. " +
            "Open the app with a link that ends in ?stackId=<stack-id> and ask again; nothing was written or sent.",
        );
      }

      // Local validation mirrors the BFF (`contradiction-routes.ts`) and refuses BEFORE any
      // upstream call: a caller mistake never travels as if it were a valid instruction.
      const token = typeof params.token === "string" ? params.token.trim() : "";
      if (token === "") {
        return refusal(
          "resolve_contradiction_block needs a non-blank token naming the contradiction block to resolve. " +
            "List the Stack's blocks and pass one token; nothing was written or sent.",
        );
      }

      const rawResolution: unknown = params.resolution;
      if (
        typeof rawResolution !== "string" ||
        !(BLOCK_RESOLUTIONS as readonly string[]).includes(rawResolution)
      ) {
        return refusalJson({
          status: 400,
          code: "invalid_resolution",
          detail:
            `resolution must be exactly ${RESOLUTION_LIST} (case-sensitive, untrimmed), got ` +
            `${JSON.stringify(rawResolution) ?? "undefined"}`,
        });
      }
      const resolution = rawResolution as ContradictionBlockResolution;

      const rawReason: unknown = params.reason;
      if (typeof rawReason !== "string" || rawReason.trim() === "") {
        return refusalJson({
          status: 400,
          code: "invalid_reason",
          detail: "reason must be a non-empty string",
        });
      }

      const rawActor: unknown = params.actor;
      if (typeof rawActor !== "string" || rawActor.trim() === "") {
        return refusalJson({
          status: 400,
          code: "invalid_actor",
          detail: "actor must be a non-empty string",
        });
      }

      const input: ResolveContradictionBlockInput = {
        resolution,
        reason: rawReason,
        actor: rawActor,
      };

      // The digest commits the exact write action: the Stack and token in the path plus the
      // three body keys exactly as they will be sent.
      const action = { stackId, token, resolution, reason: rawReason, actor: rawActor };
      const sha256 = createHash("sha256").update(JSON.stringify(action), "utf8").digest("hex");

      if (params.confirm === true) {
        const claimed =
          typeof params.previewSha256 === "string" ? params.previewSha256.trim().toLowerCase() : "";
        if (claimed === "" || claimed !== sha256) {
          return refusal(
            `resolve_contradiction_block needs previewSha256 equal to the sha256 of this exact block ` +
              `resolution action (expected ${sha256}, received ${claimed === "" ? "(missing)" : claimed}) ` +
              "before it can confirm. Call it without confirm to get the preview, show it to the user, and " +
              "call again with confirm: true and that sha256 only after they approve; nothing was written or sent.",
          );
        }

        if (ingest === undefined) {
          return refusalJson({
            status: 503,
            code: "ingest_not_configured",
            detail: NOT_CONFIGURED_DETAIL,
          });
        }

        let upstream: UpstreamResponse;
        try {
          upstream = await ingest.resolveContradictionBlock(stackId, token, input);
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
            code: "resolve_contradiction_block_failed",
            detail: `resolving the contradiction block failed: ${messageOf(error)}`,
          });
        }

        if (upstream.status < 200 || upstream.status >= 300) return upstreamFailure(upstream);
        return recordResult(upstream.body);
      }

      // Preview: ZERO writes. Read the block listings to show what will be resolved: the open
      // listing first, then justified/rejected only when the token is absent, so an already
      // resolved block is still visible.
      if (ingest === undefined) {
        return refusalJson({
          status: 503,
          code: "ingest_not_configured",
          detail: NOT_CONFIGURED_DETAIL,
        });
      }

      const readListing = async (
        status?: string,
      ): Promise<{ listing: UpstreamResponse } | { failure: ToolResult }> => {
        try {
          const listing = await ingest.listContradictionBlocks(stackId, status);
          if (listing.status < 200 || listing.status >= 300) {
            return { failure: upstreamFailure(listing) };
          }
          return { listing };
        } catch (error) {
          if (error instanceof IngestServiceUnreachable) {
            return {
              failure: refusalJson({
                status: 502,
                code: `ingest_service_${error.reason}`,
                detail: error.message,
              }),
            };
          }
          return {
            failure: refusalJson({
              status: 500,
              code: "resolve_contradiction_block_failed",
              detail: `listing the contradiction blocks failed: ${messageOf(error)}`,
            }),
          };
        }
      };

      let found: Record<string, unknown> | undefined;
      for (const status of [undefined, "justified", "rejected"] as const) {
        const read = await readListing(status);
        if ("failure" in read) return read.failure;
        found = findBlock(read.listing.body, token);
        if (found !== undefined) break;
      }
      if (found === undefined) {
        return refusalJson({
          status: 404,
          code: "block_not_found",
          detail:
            `Block '${token}' is not in this Stack's contradiction block listings, so ` +
            "resolve_contradiction_block has nothing to resolve. Pass a token from the listing and ask " +
            "again; nothing was written or sent.",
        });
      }

      const blockSummary = {
        token: typeof found.token === "string" ? found.token : token,
        findingId: stringOrNull(found.findingId),
        status: stringOrNull(found.status),
        note: found.note === undefined ? null : found.note,
        createdAt: stringOrNull(found.createdAt),
        resolvedAt: stringOrNull(found.resolvedAt),
      };

      const effect =
        input.resolution === "justified"
          ? "justified LIFTS the quarantine: resolving this block as justified lifts it and releases the finding."
          : "rejected SUSTAINS it: resolving this block as rejected sustains the quarantine and the finding stays quarantined.";

      const preview = {
        token,
        resolution: input.resolution,
        reason: input.reason,
        actor: input.actor,
        block: blockSummary,
        effect,
        sha256,
      };
      const payload = { requires_confirmation: true as const, preview };
      return { content: [{ type: "text", text: JSON.stringify(payload, null, 2) }], details: payload };
    },
  });

  return tool as unknown as AgentTool<TSchema, unknown>;
}
