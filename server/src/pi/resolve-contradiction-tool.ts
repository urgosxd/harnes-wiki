import { createHash } from "node:crypto";
import { defineTool } from "@earendil-works/pi-coding-agent";
import type { AgentTool } from "@earendil-works/pi-agent-core";
import { Type } from "typebox";
import type { Static, TSchema } from "typebox";
import { RESOLVE_STATUSES } from "../api/contradiction-routes.ts";
import { NOT_CONFIGURED_DETAIL } from "../api/document-id-resolution.ts";
import {
  IngestServiceUnreachable,
  type ContradictionResolveStatus,
  type IngestClient,
  type ResolveContradictionInput,
  type UpstreamResponse,
} from "../ingest/client.ts";
import { currentStackId, currentUserId } from "./stack-context.ts";

/**
 * The LOCAL `resolve_contradiction` tool — not an MCP grant. Mounted by `createAgentTools` only
 * with the write gate (`MCP_GRANT_ALL_TOOLS`) on and deps supplied, exactly like
 * `ingest_markdown` and `replace_document`. Identity and Stack come from the request ALS
 * (`currentUserId()` and `currentStackId()`), never from a parameter.
 *
 * Preview writes nothing and never calls the resolve endpoint: it reads the Stack's
 * contradiction listing once, shows the finding, the chosen verdict, the effective
 * `refutedRelationshipIds` and the effect of the verdict, and binds the exact write action in a
 * sha256. Confirm requires `previewSha256` equal to that digest, mirrors the BFF's local
 * validation before any upstream call, forwards ONLY the keys the contract names, and returns
 * the real upstream body (including `refutedRelationshipIds` and `refutedSourceDocumentIds`).
 */
export interface ResolveContradictionDeps {
  /** `undefined` when INGEST_API_BASE_URL is unset: preview and confirm refuse 503. */
  ingest: Pick<IngestClient, "resolveContradiction" | "listContradictions"> | undefined;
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

/** The exact quoted enum list the BFF names in `invalid_status`. */
const STATUS_LIST = (() => {
  const quoted = RESOLVE_STATUSES.map((value) => JSON.stringify(value));
  return quoted.length > 1 ? `${quoted.slice(0, -1).join(", ")} or ${quoted.at(-1)}` : (quoted[0] ?? "");
})();

const DESCRIPTION =
  "Record a human's verdict about one contradiction finding in the Stack selected for this turn. " +
  "The flow is two steps: call resolve_contradiction WITHOUT confirm first to get a preview, show " +
  "preview.finding, the chosen status, preview.refutedRelationshipIds, the effect and preview.sha256 " +
  "to the user verbatim, and only after the user approves call it again with confirm: true and " +
  "previewSha256 equal to the preview's sha256. Preview writes nothing: nothing was written or sent, " +
  "and it only reads the Stack's contradiction listing to show the finding. Never confirm without the " +
  "user's explicit approval. status must be exactly one of: " +
  RESOLVE_STATUSES.join(" | ") +
  " (case-sensitive, untrimmed). Six of the seven verdicts (keep_both, mark_disputed, supersede, " +
  "reject_claim, request_more_evidence, human_review) record only the status and the resolution time " +
  "and retire no graph edges; reason, actor and refutedBy are ignored for them. " +
  "WARNING: refuted retires relationship edges. The refuted verdict is the one that applies " +
  "something: reason and actor are then required non-blank strings (forwarded as given, never " +
  "trimmed), and refutedBy, when present, is an array of relationship ids naming which affected " +
  "relationship sides to retire. refutedBy defaults to the sole affected relationship when exactly " +
  "one is affected and is required when two or more are affected (the engine refuses " +
  "refuted_by_required); an id outside the affected sides is refused not_an_affected_relationship " +
  "and a finding with no relationship side is refused no_refutable_claim. Refuting records the " +
  "resolution and retires the listed edges via EdgeRetired; an open HIGH block stays open. " +
  "The confirmed answer is the engine's real payload: outcome, findingId, status, reason, resolvedAt, " +
  "message, refutedRelationshipIds and refutedSourceDocumentIds (the source documents behind the " +
  "refuted claims, sorted and deduplicated). Both arrays are passed through untouched, and an " +
  "outcome:\"refused\" payload is returned visibly. An upstream error exposes its status, code and " +
  "detail.";

const parameters = Type.Object({
  findingId: Type.String({
    description:
      "The finding id (the kgf: row id one list_contradictions row carried) naming the stored finding to resolve",
  }),
  status: Type.String({
    description:
      `The verdict to record; must be exactly one of: ${RESOLVE_STATUSES.join(" | ")} (case-sensitive, untrimmed)`,
  }),
  reason: Type.Optional(
    Type.String({
      description: "Required non-blank when status is refuted; ignored and never forwarded for the other six statuses",
    }),
  ),
  actor: Type.Optional(
    Type.String({
      description: "Required non-blank when status is refuted; ignored and never forwarded for the other six statuses",
    }),
  ),
  refutedBy: Type.Optional(
    Type.Array(Type.String(), {
      description:
        "Relationship ids to retire when status is refuted; a subset of the finding's affected relationships, " +
        "defaulting to the sole affected relationship and required when two or more are affected",
    }),
  ),
  confirm: Type.Optional(Type.Boolean({ description: "Perform the resolution; omit for a preview" })),
  previewSha256: Type.Optional(
    Type.String({ description: "sha256 from the preview; required with confirm: true" }),
  ),
});

type ResolveContradictionParams = Static<typeof parameters>;

export function createResolveContradictionTool(deps: ResolveContradictionDeps): AgentTool<TSchema, unknown> {
  const { ingest } = deps;

  const tool = defineTool({
    name: "resolve_contradiction",
    label: "Resolve contradiction",
    description: DESCRIPTION,
    parameters,
    execute: async (_toolCallId: string, params: ResolveContradictionParams): Promise<ToolResult> => {
      // Identity and Stack come ONLY from the request ALS. Neither is a parameter, and a
      // missing or blank value fails closed instead of falling back to anything.
      const userId = currentUserId()?.trim();
      if (!userId) {
        return refusal(
          "resolve_contradiction needs the user identity this request carries, and this call has none. " +
            "Sign in and ask again; nothing was written or sent.",
        );
      }

      const stackId = currentStackId()?.trim();
      if (!stackId) {
        return refusal(
          "resolve_contradiction needs a selected Stack, and no Stack is selected for this turn. " +
            "Open the app with a link that ends in ?stackId=<stack-id> and ask again; nothing was written or sent.",
        );
      }

      // Local validation mirrors the BFF (`contradiction-routes.ts`) and refuses BEFORE any
      // upstream call: a caller mistake never travels as if it were a valid instruction.
      const findingId = typeof params.findingId === "string" ? params.findingId.trim() : "";
      if (findingId === "") {
        return refusal(
          "resolve_contradiction needs a non-blank findingId naming the contradiction finding to resolve. " +
            "List the Stack's findings and pass one findingId; nothing was written or sent.",
        );
      }

      const rawStatus: unknown = params.status;
      if (
        typeof rawStatus !== "string" ||
        !(RESOLVE_STATUSES as readonly string[]).includes(rawStatus)
      ) {
        return refusalJson({
          status: 400,
          code: "invalid_status",
          detail:
            `status must be exactly ${STATUS_LIST} (case-sensitive, untrimmed), got ` +
            `${JSON.stringify(rawStatus) ?? "undefined"}`,
        });
      }
      const status = rawStatus as ContradictionResolveStatus;

      let reason: string | undefined;
      let actor: string | undefined;
      let refutedBy: readonly string[] | undefined;
      let input: ResolveContradictionInput;
      if (status === "refuted") {
        const rawReason: unknown = params.reason;
        if (typeof rawReason !== "string" || rawReason.trim() === "") {
          return refusalJson({
            status: 400,
            code: "invalid_reason",
            detail: "reason must be a non-blank string",
          });
        }
        const rawActor: unknown = params.actor;
        if (typeof rawActor !== "string" || rawActor.trim() === "") {
          return refusalJson({
            status: 400,
            code: "invalid_actor",
            detail: "actor must be a non-blank string",
          });
        }
        const rawRefutedBy: unknown = params.refutedBy;
        let checkedRefutedBy: readonly string[] | undefined;
        if (rawRefutedBy !== undefined) {
          if (!Array.isArray(rawRefutedBy) || rawRefutedBy.some((entry) => typeof entry !== "string")) {
            return refusalJson({
              status: 400,
              code: "invalid_refuted_by",
              detail: "refutedBy must be an array of strings",
            });
          }
          checkedRefutedBy = rawRefutedBy as readonly string[];
        }
        reason = rawReason;
        actor = rawActor;
        refutedBy = checkedRefutedBy;
        input = {
          status,
          reason: rawReason,
          actor: rawActor,
          ...(checkedRefutedBy === undefined ? {} : { refutedBy: checkedRefutedBy }),
        };
      } else {
        // Only `status` is forwarded for the other six: reason/actor/refutedBy are ignored
        // and never travel, not even as undefined keys.
        input = { status };
      }

      // The digest commits the exact write action: the Stack and finding ids in the path plus
      // the conditional body keys exactly as they will be sent.
      const action = {
        stackId,
        findingId,
        status: input.status,
        ...(reason === undefined ? {} : { reason }),
        ...(actor === undefined ? {} : { actor }),
        ...(refutedBy === undefined ? {} : { refutedBy }),
      };
      const sha256 = createHash("sha256").update(JSON.stringify(action), "utf8").digest("hex");

      if (params.confirm === true) {
        const claimed =
          typeof params.previewSha256 === "string" ? params.previewSha256.trim().toLowerCase() : "";
        if (claimed === "" || claimed !== sha256) {
          return refusal(
            `resolve_contradiction needs previewSha256 equal to the sha256 of this exact resolve action ` +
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
          upstream = await ingest.resolveContradiction(stackId, findingId, input);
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
            code: "resolve_contradiction_failed",
            detail: `resolving the contradiction failed: ${messageOf(error)}`,
          });
        }

        if (upstream.status < 200 || upstream.status >= 300) return upstreamFailure(upstream);
        return recordResult(upstream.body);
      }

      // Preview: ZERO writes. Read the contradiction listing once to show what will be resolved.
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
          code: "resolve_contradiction_failed",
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
            `Finding '${findingId}' is not in this Stack's contradiction listing, so resolve_contradiction ` +
            "has nothing to resolve. Pass a findingId from the listing and ask again; nothing was written or sent.",
        });
      }

      const affected = stringArray(found.affectedRelationshipIds);
      const findingSummary = {
        findingId: typeof found.findingId === "string" ? found.findingId : findingId,
        status: stringOrNull(found.status),
        rule: stringOrNull(found.rule),
        threat: stringOrNull(found.threat),
        class: stringOrNull(found.class),
        subject: found.subject === undefined ? null : found.subject,
        message: stringOrNull(found.message),
        documentId: stringOrNull(found.documentId),
        affectedRelationshipIds: affected,
        refutedRelationshipIds: stringArray(found.refutedRelationshipIds),
      };

      // Expected ids retired by this call: explicit refutedBy deduped, the sole affected side
      // when exactly one and refutedBy omitted, else none.
      let refutedRelationshipIds: string[] = [];
      if (input.status === "refuted") {
        if (refutedBy !== undefined) {
          refutedRelationshipIds = [...new Set(refutedBy)];
        } else if (affected.length === 1 && affected[0] !== undefined) {
          refutedRelationshipIds = [affected[0]];
        }
      }

      let effect: string;
      if (input.status === "refuted") {
        effect =
          "WARNING: the refuted verdict retires the listed relationship edges via EdgeRetired and records " +
          "the resolution; an open HIGH block stays open.";
        if (affected.length >= 2 && refutedBy === undefined) {
          effect +=
            " refutedBy is required when two or more relationships are affected, and the engine will " +
            "refuse this call (refuted_by_required).";
        }
      } else {
        effect =
          `Recording the ${input.status} verdict only writes the status and resolution time; ` +
          "no graph edges are retired.";
      }

      const preview = {
        findingId,
        status: input.status,
        ...(reason === undefined ? {} : { reason }),
        ...(actor === undefined ? {} : { actor }),
        ...(refutedBy === undefined ? {} : { refutedBy }),
        finding: findingSummary,
        refutedRelationshipIds,
        effect,
        sha256,
      };
      const payload = { requires_confirmation: true as const, preview };
      return { content: [{ type: "text", text: JSON.stringify(payload, null, 2) }], details: payload };
    },
  });

  return tool as unknown as AgentTool<TSchema, unknown>;
}
