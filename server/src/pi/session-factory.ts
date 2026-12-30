import {
  createAgentSession,
  SessionManager,
} from "@earendil-works/pi-coding-agent";
import type { AgentSession, SessionEntry } from "@earendil-works/pi-coding-agent";
import type { Api, Model } from "@earendil-works/pi-ai";
import type { ThinkingLevel } from "@earendil-works/pi-agent-core";
import type { TenantRuntime } from "./tenant-runtime.ts";
import { skillsInOutput } from "./activity.ts";

/** Ledger of persisted entries for one conversation. The only storage contract the
 *  agent needs: read all entries, append new ones. */
export interface EntryStore {
  read(conversationId: string): Promise<SessionEntry[]>;
  append(conversationId: string, entries: readonly SessionEntry[]): Promise<void>;
}

/** Outcome of one turn, derived from the persisted assistant message, never from
 *  the fact that prompt() resolved. */
export type RunOutcome = "ok" | "error" | "aborted" | "length" | "toolUse" | "deferred";

export interface TurnResult {
  outcome: RunOutcome;
  /** Text the assistant produced for this turn. */
  text: string;
  /** Provider error message when outcome is "error". */
  errorMessage: string | undefined;
  /** Entries appended by this turn, in order. */
  appended: readonly SessionEntry[];
  usage: TurnUsage | undefined;
  /** Wall-clock duration of the turn. */
  durationMs: number;
}

export interface TurnUsage {
  input: number;
  output: number;
  totalTokens: number;
  costTotal: number;
}

export interface TurnHooks {
  /** Called for every streamed text chunk. */
  onTextDelta?(delta: string): void;
  /** The model's reasoning, when the provider exposes it. */
  onThinkingDelta?(delta: string): void;
  /** Called when the agent starts executing a tool. */
  onToolStart?(toolName: string): void;
  /**
   * Called when a tool finishes.
   *
   * `notice` is set only when the call was sent to a Stack the turn's own Stack did not name
   * (`resolveStackArgument` in `tenant-runtime.ts`), and it is already a sentence: the
   * caller's job is to carry it to the person, not to word it again.
   */
  onToolEnd?(toolName: string, isError: boolean, notice?: string): void;
  /**
   * Called with the tool's own output, for tools whose result the caller needs.
   *
   * Separate from {@link onToolEnd} because almost every tool's output is the
   * model's business and nobody else's; only a declared few are lifted out.
   */
  onToolResult?(toolName: string, text: string, isError: boolean): void;
  /** Called once per skill the model consulted during this turn. */
  onSkillUsed?(name: string): void;
}

export const SESSION_HEADER_VERSION = 3;

/**
 * Tools whose output is lifted out to the browser.
 *
 * An allowlist, not a pattern. `list_stacks` is here because that list is the only
 * thing this server cannot obtain itself without opening a second, separately
 * authenticated MCP connection — so asking the model's session for it is both
 * simpler and the same data path the agent uses.
 *
 * `ingest_markdown` is here because its preview is the thing a human must read before
 * approving the write: the markdown, filename and sha256 have to reach the browser for
 * that decision, untruncated (the 25 MB validation cap is the only bound).
 *
 * `replace_document` is here for the same human-approval reason: its preview carries the
 * markdown, filename and sha256 the person must read, and its confirmed result is the
 * record of what the write did — `sourceHash`, `chunks`, `wikiSource` and the
 * `retiredEdges` that stopped being served. Nothing there is sensitive: the caller owns
 * the document and the values are hashes, counts and graph keys the person needs to see
 * to believe the replacement.
 *
 * `resolve_contradiction` is here for the same human-approval reason: its preview carries the
 * finding summary, the chosen status, the effective `refutedRelationshipIds`, the effect and the
 * sha256 the person must read before approving the write, and its confirmed result is the
 * engine's record with `refutedRelationshipIds` and `refutedSourceDocumentIds`. Nothing there is
 * sensitive: the caller owns the Stack and the values are ids and sentences the person needs to
 * believe the resolution.
 *
 * `accept_finding` and `resolve_contradiction_block` are here for the same human-approval
 * reason: each preview carries the finding or block summary, the effect and the sha256 the
 * person must read before approving the write, and each confirmed result is the engine's
 * record (counts and sentences, or the block's finding id and resolution status). Nothing
 * there is sensitive: the caller owns the Stack and the values are ids and sentences the
 * person needs to believe the action.
 *
 * Adding a name here is a privacy decision: whatever that tool returns reaches the
 * browser, so it belongs only if the answer is not sensitive.
 */
export const TOOLS_WITH_OBSERVABLE_RESULT: ReadonlySet<string> = new Set([
  "list_stacks",
  "ingest_markdown",
  "replace_document",
  "resolve_contradiction",
  "accept_finding",
  "resolve_contradiction_block",
]);

/**
 * Run one turn in a fresh Pi session rebuilt from the stored transcript.
 *
 * A session is never kept alive between turns. The SDK keeps entries flat during a
 * turn and writes its session file only after the first assistant message, so a
 * crash mid-turn would lose the turn; rebuilding from the store is what makes
 * history survive a restart.
 */
export async function runTurn(options: {
  runtime: TenantRuntime;
  store: EntryStore;
  conversationId: string;
  message: string;
  workspaceDir: string;
  agentDir: string;
  model: Model<Api>;
  thinkingLevel: ThinkingLevel;
  hooks?: TurnHooks;
}): Promise<TurnResult> {
  const { runtime, store, conversationId, message, workspaceDir, agentDir, hooks } = options;

  const before = await store.read(conversationId);
  const sessionManager = SessionManager.inMemory(
    workspaceDir,
    { id: conversationId },
    before,
  );

  const { session } = await createAgentSession({
    cwd: workspaceDir,
    agentDir,
    modelRuntime: runtime.modelRuntime,
    model: options.model,
    thinkingLevel: options.thinkingLevel,
    resourceLoader: runtime.resourceLoader,
    settingsManager: runtime.settingsManager,
    sessionManager,
    // The coding tools the runtime allows are supplied explicitly, already confined
    // to the workspace; the SDK's own defaults are suppressed so nothing arrives
    // that the runtime did not choose.
    noTools: "builtin",
    customTools: [...(runtime.builtinTools as never[]), ...runtime.customTools],
    tools: runtime.toolNames,
  });

  // Without this the tools never register and the model claims it cannot see them.
  await session.bindExtensions({
    mode: "print",
    commandContextActions: {
      waitForIdle: () => session.waitForIdle(),
      newSession: async () => ({ cancelled: true }),
      fork: async () => ({ cancelled: true }),
      navigateTree: async () => ({ cancelled: true }),
      switchSession: async () => ({ cancelled: true }),
      reload: async () => {
        await session.reload();
      },
    },
    onError: () => {
      // Extension errors must never abort a user turn; they surface as tool errors.
    },
  });

  let streamed = "";
  const reportedSkills = new Set<string>();
  const startedAt = Date.now();

  const settled = new Promise<void>((resolve) => {
    session.subscribe((event) => {
      switch (event.type) {
        case "message_update": {
          const assistantEvent = event.assistantMessageEvent;
          if (assistantEvent.type === "text_delta") {
            streamed += assistantEvent.delta;
            hooks?.onTextDelta?.(assistantEvent.delta);
            // A skill's content can arrive inside the text stream; report the name
            // once so the client can show which documentation was consulted.
            for (const skill of skillsInOutput(assistantEvent.delta)) {
              if (!reportedSkills.has(skill)) {
                reportedSkills.add(skill);
                hooks?.onSkillUsed?.(skill);
              }
            }
          } else if (assistantEvent.type === "thinking_delta") {
            hooks?.onThinkingDelta?.(assistantEvent.delta);
          }
          break;
        }
        case "tool_execution_start":
          hooks?.onToolStart?.(event.toolName);
          break;
        case "tool_execution_end": {
          hooks?.onToolEnd?.(event.toolName, event.isError, stackNoticeFromResult(event.result));
          // Only the tools whose output the caller needs, and never as a general
          // channel: a tool result can contain anything the model was allowed to
          // read, and forwarding all of them would leak that to the browser.
          // `replace_document` puts its whole result in one text block, so the
          // joined text below is all the browser needs.
          if (TOOLS_WITH_OBSERVABLE_RESULT.has(event.toolName)) {
            const content = event.result?.content as
              | Array<{ type?: string; text?: string }>
              | undefined;
            const text =
              content
                ?.filter((block) => block.type === "text" && typeof block.text === "string")
                .map((block) => block.text as string)
                .join("") ?? "";
            if (text.length > 0) hooks?.onToolResult?.(event.toolName, text, event.isError);
          }
          break;
        }
        case "agent_settled":
          // The run is over only when Pi will not continue on its own. agent_end
          // can still be followed by retries or queued work.
          resolve();
          break;
        default:
          break;
      }
    });
  });

  // A throw from the awaited work — the model call, or any step before the settlement —
  // is this turn's cause of failure. It is captured here, never returned past the
  // `finally`: a `return` inside `finally` discards the very exception that explains the
  // failure, and the caller then reports a failed turn with no reason at all.
  let failure: unknown;
  let appended: readonly SessionEntry[] = [];
  let transcriptOutcome: RunOutcome = "error";
  let transcriptUsage: TurnUsage | undefined;
  let transcriptErrorMessage: string | undefined;
  let transcriptText: string | undefined;

  try {
    await session.prompt(message);
    await settled;
  } catch (error) {
    failure = error;
  } finally {
    // The settlement duties run on both paths. Read the transcript before disposing: the
    // in-memory manager is the only record of what this turn appended.
    const after = sessionManager.getEntries();
    appended = after.slice(before.length);
    session.dispose();

    if (appended.length > 0) {
      await store.append(conversationId, appended);
    }

    const lastAssistant = [...sessionManager.getEntries()]
      .reverse()
      .find(
        (entry): entry is Extract<SessionEntry, { type: "message" }> =>
          entry.type === "message" && entry.message.role === "assistant",
      );

    transcriptOutcome = toOutcome(lastAssistant?.message);
    transcriptUsage = toUsage(lastAssistant?.message);
    transcriptErrorMessage =
      lastAssistant?.message.role === "assistant" ? lastAssistant.message.errorMessage : undefined;
    transcriptText = lastAssistantText(lastAssistant?.message);
  }

  // A thrown cause outranks whatever the transcript happens to hold: the turn did not
  // answer, so it is an error turn (never `ok`), and the cause the user needs is the
  // one that was thrown. The transcript's own message is the fallback for the case where
  // nothing was thrown at all.
  const thrownMessage = failure === undefined ? undefined : failureText(failure);
  const errorMessage = thrownMessage ?? transcriptErrorMessage;

  return {
    outcome: failure === undefined ? transcriptOutcome : "error",
    text: streamed || transcriptText || "",
    errorMessage,
    appended,
    usage: transcriptUsage,
    durationMs: Date.now() - startedAt,
  };
}

/**
 * The reason a thrown value carries, in the same shape the transport uses elsewhere.
 *
 * Never guesses: an `Error` contributes its message, anything else its `String()`, and a
 * blank result is no reason at all (`undefined`), so the caller can fall back instead of
 * showing an empty cause.
 */
function failureText(error: unknown): string | undefined {
  const text = error instanceof Error ? error.message : String(error);
  return text.trim().length > 0 ? text : undefined;
}

/**
 * The Stack notice a finished tool call carries, if any.
 *
 * `resolveStackArgument` attaches it to the tool result's `details` when — and only
 * when — the call was sent to a Stack the turn's own Stack did not name. Reading it here
 * rather than re-deriving it keeps one author of the sentence: the proxy knows which
 * two Stacks were involved, and this function only decides whether a value is a
 * notice at all.
 *
 * Never throws and never guesses: a missing result, missing details, a non-string or a
 * blank value is no notice. The result carries a tool's own payload, so nothing about
 * its shape can be assumed.
 */
export function stackNoticeFromResult(result: unknown): string | undefined {
  if (!result || typeof result !== "object") return undefined;
  const details = (result as { details?: unknown }).details;
  if (!details || typeof details !== "object") return undefined;
  const notice = (details as { stackNotice?: unknown }).stackNotice;
  if (typeof notice !== "string") return undefined;
  return notice.trim().length > 0 ? notice : undefined;
}

function toOutcome(message: unknown): RunOutcome {
  if (!message || typeof message !== "object") return "error";
  const stopReason = (message as { stopReason?: string }).stopReason;
  switch (stopReason) {
    case "stop":
      return "ok";
    case "aborted":
      return "aborted";
    case "length":
      return "length";
    case "toolUse":
      return "toolUse";
    case "deferred":
      return "deferred";
    default:
      // "error", "pending" and anything unknown are failures from the product's
      // point of view: the user did not get an answer.
      return "error";
  }
}

function toUsage(message: unknown): TurnUsage | undefined {
  if (!message || typeof message !== "object") return undefined;
  const usage = (message as { usage?: { input?: number; output?: number; totalTokens?: number; cost?: { total?: number } } }).usage;
  if (!usage) return undefined;
  return {
    input: usage.input ?? 0,
    output: usage.output ?? 0,
    totalTokens: usage.totalTokens ?? 0,
    costTotal: usage.cost?.total ?? 0,
  };
}

function lastAssistantText(message: unknown): string | undefined {
  if (!message || typeof message !== "object") return undefined;
  const content = (message as { content?: unknown }).content;
  if (!Array.isArray(content)) return typeof content === "string" ? content : undefined;
  const text = content
    .filter((block): block is { type: "text"; text: string } =>
      typeof block === "object" && block !== null && (block as { type?: string }).type === "text",
    )
    .map((block) => block.text)
    .join("");
  return text.length ? text : undefined;
}

/** An in-memory entry store, for tests and for the vertical slice before Postgres. */
export class MemoryEntryStore implements EntryStore {
  private readonly byConversation = new Map<string, SessionEntry[]>();

  async read(conversationId: string): Promise<SessionEntry[]> {
    return [...(this.byConversation.get(conversationId) ?? [])];
  }

  async append(conversationId: string, entries: readonly SessionEntry[]): Promise<void> {
    const current = this.byConversation.get(conversationId) ?? [];
    this.byConversation.set(conversationId, [...current, ...entries]);
  }

  count(conversationId: string): number {
    return this.byConversation.get(conversationId)?.length ?? 0;
  }

  /** Serialize to JSON so a test can simulate a process restart. */
  dump(conversationId: string): string {
    return JSON.stringify(this.byConversation.get(conversationId) ?? []);
  }

  static restore(conversationId: string, json: string): MemoryEntryStore {
    const store = new MemoryEntryStore();
    store.byConversation.set(conversationId, JSON.parse(json) as SessionEntry[]);
    return store;
  }
}

/** Read the session display name, which Pi persists as a session_info entry. */
export function sessionName(session: AgentSession): string | undefined {
  return session.sessionManager.getSessionName();
}
