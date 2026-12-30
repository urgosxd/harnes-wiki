import { createHash } from "node:crypto";
import { defineTool } from "@earendil-works/pi-coding-agent";
import type { AgentTool } from "@earendil-works/pi-agent-core";
import { Type } from "typebox";
import type { Static, TSchema } from "typebox";
import { NOT_CONFIGURED_DETAIL } from "../api/document-id-resolution.ts";
import {
  IngestServiceUnreachable,
  type IngestClient,
  type UpstreamResponse,
} from "../ingest/client.ts";
import { currentStackId, currentUserId } from "./stack-context.ts";

/**
 * The LOCAL `accept_finding` tool — not an MCP grant. Mounted by `createAgentTools` only with
 * the write gate (`MCP_GRANT_ALL_TOOLS`) on and deps supplied, exactly like
 * `resolve_contradiction` and `replace_document`. Identity and Stack come from the request ALS
 * (`currentUserId()` and `currentStackId()`), never from a parameter.
 *
 * Preview writes nothing and never calls the accept endpoint: it reads the Stack's
 * contradiction listing once, shows the finding and the effect of accepting, and binds the
 * exact write action in a sha256. Confirm requires `previewSha256` equal to that digest and
 * calls the engine's body-less accept POST, returning the real upstream payload (including an
 * `outcome:"refused"` body).
 */
export interface AcceptFindingDeps {
  /** `undefined` when INGEST_API_BASE_URL is unset: preview and confirm refuse 503. */
  ingest: Pick<IngestClient, "acceptFinding" | "listContradictions"> | undefined;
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
const stringArray = (value: unknown): readonly string[] =>
  Array.isArray(value) && value.every((entry) => typeof entry === "string")
    ? (value as readonly string[])
    : [];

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

const DESCRIPTION =
  "Accept one contradiction finding in the Stack selected for this turn, recording the acceptance " +
  "decision. The flow is two steps: call accept_finding WITHOUT confirm first to get a preview, show " +
  "preview.finding, the effect and preview.sha256 to the user verbatim, and only after the user " +
  "approves call it again with confirm: true and previewSha256 equal to the preview's sha256. Preview " +
  "writes nothing: nothing was written or sent, and it only reads the Stack's contradiction listing to " +
  "show the finding. Never confirm without the user's explicit approval. Accepting records the " +
  "acceptance decision for this finding and retires no graph edges. The confirmed answer is the " +
  "engine's real payload: outcome, findingId, rule, reason, findingCount, acceptedCount and message; an " +
  "outcome:\"refused\" payload is returned visibly. An upstream error exposes its status, code and detail.";

const parameters = Type.Object({
  findingId: Type.String({
    description:
      "The finding id (the kgf: row id one list_contradictions row carried) naming the stored finding to accept",
  }),
  confirm: Type.Optional(Type.Boolean({ description: "Perform the acceptance; omit for a preview" })),
  previewSha256: Type.Optional(
    Type.String({ description: "sha256 from the preview; required with confirm: true" }),
  ),
});

type AcceptFindingParams = Static<typeof parameters>;

export function createAcceptFindingTool(deps: AcceptFindingDeps): AgentTool<TSchema, unknown> {
  const { ingest } = deps;

  const tool = defineTool({
    name: "accept_finding",
    label: "Accept finding",
    description: DESCRIPTION,
    parameters,
    execute: async (_toolCallId: string, params: AcceptFindingParams): Promise<ToolResult> => {
      // Identity and Stack come ONLY from the request ALS. Neither is a parameter, and a
      // missing or blank value fails closed instead of falling back to anything.
      const userId = currentUserId()?.trim();
      if (!userId) {
        return refusal(
          "accept_finding needs the user identity this request carries, and this call has none. " +
            "Sign in and ask again; nothing was written or sent.",
        );
      }

      const stackId = currentStackId()?.trim();
      if (!stackId) {
        return refusal(
          "accept_finding needs a selected Stack, and no Stack is selected for this turn. " +
            "Open the app with a link that ends in ?stackId=<stack-id> and ask again; nothing was written or sent.",
        );
      }

      // Local validation refuses BEFORE any upstream call.
      const findingId = typeof params.findingId === "string" ? params.findingId.trim() : "";
      if (findingId === "") {
        return refusal(
          "accept_finding needs a non-blank findingId naming the contradiction finding to accept. " +
            "List the Stack's findings and pass one findingId; nothing was written or sent.",
        );
      }

      // The digest commits the exact write action: the Stack and finding ids in the path.
      const action = { stackId, findingId };
      const sha256 = createHash("sha256").update(JSON.stringify(action), "utf8").digest("hex");

      if (params.confirm === true) {
        const claimed =
          typeof params.previewSha256 === "string" ? params.previewSha256.trim().toLowerCase() : "";
        if (claimed === "" || claimed !== sha256) {
          return refusal(
            `accept_finding needs previewSha256 equal to the sha256 of this exact accept action ` +
              `(expected ${sha256}, received ${claimed === "" ? "(missing)" : claimed}) before it can ` +
              "confirm. Call it without confirm to get the preview, show it to the user, and call again " +
              "with confirm: true and that sha256 only after they approve; nothing was written or sent.",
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
          upstream = await ingest.acceptFinding(stackId, findingId);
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
            code: "accept_finding_failed",
            detail: `accepting the finding failed: ${messageOf(error)}`,
          });
        }

        if (upstream.status < 200 || upstream.status >= 300) return upstreamFailure(upstream);
        return recordResult(upstream.body);
      }

      // Preview: ZERO writes. Read the contradiction listing once to show what will be accepted.
      if (ingest === undefined) {
        return refusalJson({
          status: 503,
          code: "ingest_not_configured",
          detail: NOT_CONFIGURED_DETAIL,
        });
      }

      let listing: UpstreamResponse;
      try {
        listing = await ingest.listContradictions(stackId);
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
          code: "accept_finding_failed",
          detail: `listing the contradiction findings failed: ${messageOf(error)}`,
        });
      }
      if (listing.status < 200 || listing.status >= 300) return upstreamFailure(listing);

      const rows = Array.isArray(listing.body) ? listing.body : [];
      const found = rows.find(
        (entry): entry is Record<string, unknown> => isRecord(entry) && entry.findingId === findingId,
      );
      if (found === undefined) {
        return refusalJson({
          status: 404,
          code: "finding_not_found",
          detail:
            `Finding '${findingId}' is not in this Stack's contradiction listing, so accept_finding has ` +
            "nothing to accept. Pass a findingId from the listing and ask again; nothing was written or sent.",
        });
      }

      const findingSummary = {
        findingId: typeof found.findingId === "string" ? found.findingId : findingId,
        status: stringOrNull(found.status),
        rule: stringOrNull(found.rule),
        threat: stringOrNull(found.threat),
        class: stringOrNull(found.class),
        subject: found.subject === undefined ? null : found.subject,
        message: stringOrNull(found.message),
        documentId: stringOrNull(found.documentId),
        affectedRelationshipIds: stringArray(found.affectedRelationshipIds),
        refutedRelationshipIds: stringArray(found.refutedRelationshipIds),
      };

      const preview = {
        findingId,
        finding: findingSummary,
        effect: "Accepting records the acceptance decision for this finding; no graph edges are retired.",
        sha256,
      };
      const payload = { requires_confirmation: true as const, preview };
      return { content: [{ type: "text", text: JSON.stringify(payload, null, 2) }], details: payload };
    },
  });

  return tool as unknown as AgentTool<TSchema, unknown>;
}
