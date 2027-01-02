/**
 * @file src/components/contradiction-actions.tsx
 * @description The contradiction surface: the R1 listing, the R2 resolve actions and the R3 accept
 * action for MEDIUM findings, and the R4 block listing with the R5 resolve form for HIGH ones.
 *
 * ## Why this is a sibling component and not a change inside `DimensionContradictions`
 *
 * `IngestJobView`'s contradictions block is INERT by design: it draws what one job's compile
 * reported and carries no button, input, select, textarea, form, anchor or `[role=button]`, and
 * `ingest-lint-view.test.tsx` pins that absence. Acting on a finding is a DIFFERENT surface, scoped
 * to a STACK and not to a job, so it lives here — a new component receiving the session's own
 * client and the link's Stack as REQUIRED props, mounted beside the corpus lint panel.
 *
 * ## Availability is gated on the WIRE, never on a guess
 *
 * A finding carries a `findingId` or it does not. R2 and R3 act on that id, so the controls exist
 * ONLY where the payload published one: a MEDIUM finding without a `findingId` renders its row as
 * text and nothing else. A threat that is not exactly `MEDIUM` gets no control here either — `LOW`
 * and `HIGH` are different answers, and this component does not decide them.
 *
 * ## A finding the backend already auto-retired is NOT actionable (S1/S2)
 *
 * `status: "auto_retired"` is the backend's own verdict, outside the R2 resolve enum. A
 * non-actionable finding wears its own state badge and gets NO resolve, refute or accept control —
 * the whole MEDIUM control block is skipped, so a status the backend already decided never gets a
 * button. Its `HIGH` threat does not light the quarantine either: `hasHigh` ignores it, so no
 * blocks request leaves the browser for a Stack whose only HIGH findings were auto-retired.
 *
 * ## The bodies are the contract's, and they are minimal on purpose
 *
 * R2 takes `{status}` and NOTHING else: no `reason`, no `actor`. R3 takes NO BODY AT ALL. Both
 * facts are the backend's, and both are the transport's (`ApiClient`), which is why this component
 * passes a status and never assembles a payload itself.
 *
 * ## The refuted status is the one action with its own form (PROVISIONAL, S1/S2/S6)
 *
 * `refuted` is offered under the SAME gate as the six older R2 statuses — a MEDIUM finding that
 * published a `findingId` — and it does not send on the click: it opens a per-finding form with
 * `reason` and `actor` (both required and non-blank) plus, ONLY when the finding published TWO OR
 * MORE `affectedRelationshipIds`, a checkbox selector for the `refutedBy` subset. A finding with
 * zero, one or no published edges still gets the form: the backend decides that refusal, and its
 * 409/422 `detail` is what the form shows verbatim. Nothing here invents an availability rule the
 * contract did not state.
 *
 * The component never assembles that body itself: it hands the trimmed form fields to
 * `ApiClient.resolveContradiction`, which owns the key order and leaves `refutedBy` off the wire
 * when none was chosen. A blank field, or an empty selection when the selector exists, is refused
 * LOCALLY with no request at all.
 *
 * The result is three facts and no invented fourth: the server's own `message`, the ids the answer
 * published in `refutedRelationshipIds` (only when non-empty), and the reminder that a HIGH block,
 * if one exists, stays pending until it is answered — refuting retires edges, it does not close a
 * quarantine.
 *
 * ## The listing row wears the refuted badge and its evidence (PROVISIONAL, S1/S3/S7)
 *
 * A finding whose wire `status` is `refuted` wears the badge the listing's own key names, and a
 * finding with any other or no status wears nothing. The three provisional evidence fields —
 * `documentId`, `affectedRelationshipIds` and `refutedRelationshipIds` — are drawn as field rows
 * in the row's own field block, and ONLY when the reader published the key: an empty published
 * array is drawn as the empty list it is, while an ABSENT key has no row at all. Nothing here
 * derives an id list from the payload: the wire's value is the value on screen.
 *
 * ## A prose contradiction carries its provenance in its own block (provider `db2e29ca`)
 *
 * A finding wears the prose provenance block when `rule === "prose-contradiction"` OR when the
 * reader published a `prose` object — exactly those two triggers and no third. The block draws the
 * `wiki` chip plus the composed `page:line` location, `claim`, `citation` and `fragment`, each
 * ONLY when present and never `null`/`undefined`. Its elements have their own testids and never
 * reuse the flat field rows' one. No control is added: the existing resolve, refute and accept
 * actions already work on a prose finding, and nothing here calls a prose-audit route.
 *
 * ## The HIGH half is a QUARANTINE, and it is only requested when one exists
 *
 * A HIGH finding is not resolved by picking an action: the compile QUARANTINES it, and the block
 * that holds it is answered with a `resolution`, a `reason` and an `actor`. So the block listing
 * (R4) is requested ONLY when the loaded R1 list carries at least one `HIGH` finding — a Stack
 * with none never sees that request, and the section that explains the quarantine is not drawn
 * at all. Each block is listed with the fields the payload published, and its form exists only
 * where the payload published the `token` R5 resolves by.
 *
 * ## Locally blank is never sent
 *
 * R5 requires all three of `resolution`, `reason` and `actor` non-blank. The form checks that
 * BEFORE anything leaves the browser: a blank or whitespace-only field, or a resolution nobody
 * chose, shows the local message and issues NO request. Sending it and letting the backend
 * answer 422 would turn a field the user forgot into a server refusal about the same form.
 *
 * ## A 200 can still say no
 *
 * `{outcome: "refused"}` is a 200 with a refusal inside it, and the server's own `message` is what
 * the row shows for BOTH outcomes — resolving or refusing, accepting or refusing. A refused action
 * is not drawn as a failure and not drawn as a success: it is drawn as the sentence the server
 * sent. An error (404/409) is the other channel and it keeps the `detail` message verbatim.
 *
 * ## Nothing is invented, and no sentence lives at the call site
 *
 * Every field drawn on a row comes from the payload and is drawn only when the payload published
 * it; every sentence around those fields comes from `ingestText`. The wire vocabulary — `threat`
 * values, the six raw R2 statuses (the refuted one is the single labelled exception), field names
 * — is quoted exactly, because those are the only names those values have.
 */

import { useEffect, useRef, useState, type ReactElement } from "react";
import { ApiClient } from "../lib/api.ts";
import {
  CONTRADICTION_BLOCK_RESOLUTIONS,
  CONTRADICTION_RESOLVE_STATUSES,
  isNonActionableStatus,
  type ContradictionBlock,
  type ContradictionBlockResolution,
  type ContradictionFinding,
  type ContradictionResolveStatus,
} from "../lib/contradictions.ts";
import { ingestText } from "../lib/ingest-texts.ts";
import { SpacedParts } from "./spaced-parts.tsx";

/**
 * THE QUARANTINE SECTION'S DOM ID, declared once. `CompileJobView` imports this constant so the
 * anchor target is spelled in one place and never duplicated as a literal across components.
 */
export const CONTRADICTION_ACTIONS_QUARANTINE_ID = "contradiction-actions-quarantine";

/**
 * The two dependencies this surface never builds for itself.
 *
 * `client` is REQUIRED for the same reason `CorpusLintPanel` requires it: the client the session
 * already uses carries `onUnauthorized`, so a 401 here signs the user out exactly like every other
 * surface instead of becoming a local error sentence. `stackId` is the link's Stack, which R1-R3
 * name as a PATH SEGMENT; without one there is no path to list, and the caller does not mount this.
 */
export interface ContradictionActionsProps {
  client: ApiClient;
  stackId: string;
  /**
   * ADDITIVE refresh token (recompile-todo S7): when it MOVES, the listing is re-read.
   *
   * A counter rather than a callback or a second fetch, because this component keeps owning its
   * own listing, its own error state and its own one read on mount: the surface that changed the
   * findings elsewhere (the «Recompilar todo» sequence, a source update whose assessment
   * succeeded) only tells it that the findings are stale. Absent means `0` — a mount that never
   * passes it behaves byte-for-byte like the component before the prop existed.
   */
  refreshToken?: number;
}

/** What the R1 listing currently is: loading, an answer, or a refusal. */
type ListPhase =
  | { kind: "loading" }
  | { kind: "ready"; findings: readonly ContradictionFinding[] }
  | { kind: "error"; message: string };

/**
 * What the R4 block listing currently is.
 *
 * `idle` is the state a Stack with no HIGH finding stays in: the listing was never asked for, and
 * there is nothing to draw — not an empty list, not an error.
 */
type BlocksPhase =
  | { kind: "idle" }
  | { kind: "loading" }
  | { kind: "ready"; blocks: readonly ContradictionBlock[] }
  | { kind: "error"; message: string };

/**
 * What one row's last request ended as, keyed by the finding it belongs to.
 *
 * The key is the `findingId` and not the row's position: an action is only ever offered for a
 * finding that HAS an id, and after the re-list that follows a successful action the answer keeps
 * belonging to the same finding even if the list around it changed.
 */
type RowState =
  | { kind: "pending" }
  | { kind: "error"; message: string }
  | { kind: "outcome"; message: string };

/** What one block's R5 form currently is, keyed by its `token`. */
type BlockState =
  | { kind: "invalid"; missing: readonly BlockMissingField[] }
  | { kind: "pending" }
  | { kind: "error"; message: string }
  | { kind: "outcome"; message: string };

/** The three R5 fields, named the way the body names them, in the order the message lists them. */
type BlockMissingField = "resolution" | "reason" | "actor";

/** One block's form fields, as the user has filled them so far. */
interface BlockDraft {
  /** Absent until a radio is chosen: nothing is decided on the user's behalf. */
  readonly resolution: ContradictionBlockResolution | undefined;
  readonly reason: string;
  readonly actor: string;
}

const EMPTY_DRAFT: BlockDraft = { resolution: undefined, reason: "", actor: "" };

/**
 * One finding's refuted form fields, as the user has filled them so far.
 *
 * `selected` holds the relationship ids whose checkbox is ticked, in the order they were ticked;
 * the order that travels is the finding's own `affectedRelationshipIds` order, derived at submit
 * time. Nothing is pre-ticked on the user's behalf.
 */
interface RefuteDraft {
  readonly reason: string;
  readonly actor: string;
  readonly selected: readonly string[];
}

const EMPTY_REFUTE_DRAFT: RefuteDraft = { reason: "", actor: "", selected: [] };

/**
 * What one finding's refuted form currently is, keyed by its `findingId`.
 *
 * The two `invalid` kinds are different sentences because they are different mistakes: a blank
 * required field and an empty subset selection are refused locally, each with its own message and
 * neither with a request. `outcome` carries the server's `message` and the ids the answer published
 * as retired — `undefined` when the answer published no list, which is NOT the same as retiring
 * none.
 */
type RefuteState =
  | { kind: "invalid-text" }
  | { kind: "invalid-selection" }
  | { kind: "pending" }
  | { kind: "error"; message: string }
  | { kind: "outcome"; message: string | undefined; retired: readonly string[] | undefined };

/**
 * One wire field of a block, named the way the payload names it.
 *
 * A field the payload did not publish has no element at all: absence is drawn as absence. A
 * published `null` (the contract sends `note: null`) is drawn as the JSON token `null` rather than
 * as an empty string, because "the payload said null" and "the payload said nothing" are two
 * different readings of the same screen.
 */
function WireField({ field, value }: { field: string; value: string }): ReactElement {
  return (
    <span
      className="contradiction-actions__field"
      data-testid="contradiction-actions-block-field"
      data-field={field}
    >
      {ingestText("lintContradictionsActionsFieldRow")(field, value)}
    </span>
  );
}

/** The server's own sentence, because it is the part a person can act on. */
function refusalOf(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}

export function ContradictionActions({ client, stackId, refreshToken = 0 }: ContradictionActionsProps) {
  const [phase, setPhase] = useState<ListPhase>({ kind: "loading" });
  const [rows, setRows] = useState<Readonly<Record<string, RowState>>>({});
  const [blocks, setBlocks] = useState<BlocksPhase>({ kind: "idle" });
  /** Bumped by a successful R5 answer, so the block listing is re-read and never left stale. */
  const [blocksReload, setBlocksReload] = useState(0);
  const [drafts, setDrafts] = useState<Readonly<Record<string, BlockDraft>>>({});
  const [blockStates, setBlockStates] = useState<Readonly<Record<string, BlockState>>>({});
  /** Which findings have their refuted form open: the refuted button opens it, nothing sends. */
  const [refuteOpen, setRefuteOpen] = useState<Readonly<Record<string, boolean>>>({});
  const [refuteDrafts, setRefuteDrafts] = useState<Readonly<Record<string, RefuteDraft>>>({});
  const [refuteStates, setRefuteStates] = useState<Readonly<Record<string, RefuteState>>>({});
  /**
   * The in-flight guard, as a ref and not as the rendered state.
   *
   * A second click can arrive before the disabled state has been painted, and "one click is one
   * request" has to hold at the moment of the click. Per finding, so one row's request never
   * blocks another row.
   */
  const inFlight = useRef<Set<string>>(new Set());
  /** The same guard for one block's R5 answer, keyed by its `token`. */
  const blocksInFlight = useRef<Set<string>>(new Set());
  /** The same guard for one finding's refuted answer, keyed by its `findingId`. */
  const refuteInFlight = useRef<Set<string>>(new Set());

  /*
    The listing is what this surface is: it loads on mount and again after every successful
    action, because a resolved finding's own `status` on the wire is the next thing a reader needs
    to see. A `cancelled` flag keeps a slow answer from writing state into an unmounted component.

    `refreshToken` is the caller's counter (recompile-todo S7): it is in the dependency list so
    the read runs again when the surface that changed the findings somewhere else says so — and
    it is a VALUE, not a callback, so re-rendering with the same token re-reads nothing.
  */
  useEffect(() => {
    let cancelled = false;
    client.listContradictions(stackId).then(
      (findings) => {
        if (!cancelled) setPhase({ kind: "ready", findings });
      },
      (error: unknown) => {
        if (!cancelled) setPhase({ kind: "error", message: refusalOf(error) });
      },
    );
    return () => {
      cancelled = true;
    };
  }, [client, stackId, refreshToken]);

  /**
   * One action, from the click to the outcome line.
   *
   * `request` is the transport call itself, so this function never assembles a body: R2's `{status}`
   * and R3's empty body are the `ApiClient`'s, in one place. On a 200 the server's `message` is the
   * outcome line for BOTH `resolved`/`refused` and `accepted`/`refused`; when the body published no
   * readable message, no sentence is invented for it. On a refusal (409/404) the `detail` sentence
   * is drawn verbatim and nothing is re-listed, because nothing changed.
   */
  const act = async (
    findingId: string,
    request: () => Promise<{ readonly message: string | undefined }>,
  ): Promise<void> => {
    if (inFlight.current.has(findingId)) return;
    inFlight.current.add(findingId);
    setRows((previous) => ({ ...previous, [findingId]: { kind: "pending" } }));

    try {
      const { message } = await request();

      if (message !== undefined) {
        setRows((previous) => ({ ...previous, [findingId]: { kind: "outcome", message } }));
      } else {
        setRows((previous) => {
          const next = { ...previous };
          delete next[findingId];
          return next;
        });
      }

      try {
        const findings = await client.listContradictions(stackId);
        setPhase({ kind: "ready", findings });
      } catch (reloadError: unknown) {
        // The action itself landed; what failed is the re-read. The listing says so, in the
        // server's words, instead of leaving findings on screen that were just changed.
        setPhase({ kind: "error", message: refusalOf(reloadError) });
      }
    } catch (error: unknown) {
      setRows((previous) => ({
        ...previous,
        [findingId]: { kind: "error", message: refusalOf(error) },
      }));
    } finally {
      inFlight.current.delete(findingId);
    }
  };

  const resolve = (findingId: string, status: ContradictionResolveStatus): Promise<void> =>
    act(findingId, async () => {
      const result = await client.resolveContradiction(stackId, findingId, status);
      return { message: result.message };
    });

  const accept = (findingId: string): Promise<void> =>
    act(findingId, async () => {
      const result = await client.acceptFinding(stackId, findingId);
      return { message: result.message };
    });

  /**
   * A HIGH finding anywhere in the listing is what makes the quarantine surface exist at all —
   * except one the backend already auto-retired, which is not actionable and not quarantined.
   */
  const hasHigh =
    phase.kind === "ready" &&
    phase.findings.some(
      (finding) => finding.threat === "HIGH" && !isNonActionableStatus(finding.status),
    );

  /*
    R4, requested ONLY for a Stack whose listing carries a HIGH finding.

    Nothing here asks for blocks on a Stack whose findings are MEDIUM or LOW: no HIGH means no
    quarantine, and a request nobody needs would be a network call invented by a screen. The
    listing replaces itself after a successful R5 answer (`blocksReload`), and while it re-reads,
    the previous list stays on screen instead of blanking out under the outcome line.
  */
  useEffect(() => {
    if (!hasHigh) {
      setBlocks((previous) => (previous.kind === "idle" ? previous : { kind: "idle" }));
      return;
    }
    let cancelled = false;
    setBlocks((previous) => (previous.kind === "ready" ? previous : { kind: "loading" }));
    client.listContradictionBlocks(stackId).then(
      (list) => {
        if (!cancelled) setBlocks({ kind: "ready", blocks: list });
      },
      (error: unknown) => {
        if (!cancelled) setBlocks({ kind: "error", message: refusalOf(error) });
      },
    );
    return () => {
      cancelled = true;
    };
  }, [hasHigh, client, stackId, blocksReload]);

  /** One block's draft, with the ONE field the caller is changing replaced. */
  const updateDraft = (token: string, patch: Partial<BlockDraft>): void => {
    setDrafts((previous) => ({
      ...previous,
      [token]: { ...(previous[token] ?? EMPTY_DRAFT), ...patch },
    }));
  };

  /** One finding's refuted draft, with the ONE field the caller is changing replaced. */
  const updateRefuteDraft = (findingId: string, patch: Partial<RefuteDraft>): void => {
    setRefuteDrafts((previous) => ({
      ...previous,
      [findingId]: { ...(previous[findingId] ?? EMPTY_REFUTE_DRAFT), ...patch },
    }));
  };

  /**
   * One refuted answer, from the submit to the result lines.
   *
   * `affected` is the finding's own published `affectedRelationshipIds`, which is what decides
   * whether a `refutedBy` selector exists: TWO OR MORE edges need a chosen subset, and zero or one
   * edge needs none. Both required fields are checked HERE, before anything leaves the browser: a
   * blank or whitespace-only field, or a missing selection where the selector exists, shows its
   * local message and issues NO request. The trimmed values travel, and `refutedBy` is passed ONLY
   * when a selector was rendered and something was chosen, so a single-edge body carries exactly
   * `{status, reason, actor}`.
   */
  const submitRefute = async (findingId: string, affected: readonly string[]): Promise<void> => {
    const draft = refuteDrafts[findingId] ?? EMPTY_REFUTE_DRAFT;
    const reason = draft.reason.trim();
    const actor = draft.actor.trim();

    if (reason === "" || actor === "") {
      setRefuteStates((previous) => ({ ...previous, [findingId]: { kind: "invalid-text" } }));
      return;
    }

    const offersChoice = affected.length >= 2;
    // The chosen subset in the finding's own order, never in click order.
    const selected = affected.filter((id) => draft.selected.includes(id));
    if (offersChoice && selected.length === 0) {
      setRefuteStates((previous) => ({
        ...previous,
        [findingId]: { kind: "invalid-selection" },
      }));
      return;
    }

    if (refuteInFlight.current.has(findingId)) return;
    refuteInFlight.current.add(findingId);
    setRefuteStates((previous) => ({ ...previous, [findingId]: { kind: "pending" } }));

    try {
      const result = await client.resolveContradiction(stackId, findingId, {
        status: "refuted",
        reason,
        actor,
        ...(offersChoice && selected.length > 0 ? { refutedBy: selected } : {}),
      });

      setRefuteStates((previous) => ({
        ...previous,
        [findingId]: {
          kind: "outcome",
          message: result.message,
          retired: result.refutedRelationshipIds,
        },
      }));

      // The answer changed the finding, so the listing is re-read for the same reason every other
      // action re-reads it: the `refuted` status on screen has to come from the wire.
      try {
        const findings = await client.listContradictions(stackId);
        setPhase({ kind: "ready", findings });
      } catch (reloadError: unknown) {
        setPhase({ kind: "error", message: refusalOf(reloadError) });
      }
    } catch (error: unknown) {
      setRefuteStates((previous) => ({
        ...previous,
        [findingId]: { kind: "error", message: refusalOf(error) },
      }));
    } finally {
      refuteInFlight.current.delete(findingId);
    }
  };

  /**
   * One R5 answer, from the submit to the outcome line.
   *
   * The three fields are checked HERE, before anything leaves the browser: `resolution` must have
   * been chosen and `reason`/`actor` must be non-blank after trimming. A failure shows the local
   * message and returns without touching the transport — a 422 from the backend about the same
   * blank field would be a server refusal for a mistake the form can see for itself. The trimmed
   * values are what travel: a blank-by-whitespace field is exactly what the contract rejects.
   */
  const submitBlock = async (token: string): Promise<void> => {
    const draft = drafts[token] ?? EMPTY_DRAFT;
    const resolution = draft.resolution;
    const reason = draft.reason.trim();
    const actor = draft.actor.trim();

    if (resolution === undefined || reason === "" || actor === "") {
      // Name EXACTLY the fields that are missing, in the body's own vocabulary and in a stable
      // order, so the local refusal tells the reader what to complete instead of everything.
      const missing: BlockMissingField[] = [];
      if (resolution === undefined) missing.push("resolution");
      if (reason === "") missing.push("reason");
      if (actor === "") missing.push("actor");
      setBlockStates((previous) => ({ ...previous, [token]: { kind: "invalid", missing } }));
      return;
    }

    if (blocksInFlight.current.has(token)) return;
    blocksInFlight.current.add(token);
    setBlockStates((previous) => ({ ...previous, [token]: { kind: "pending" } }));

    try {
      const result = await client.resolveContradictionBlock(stackId, token, {
        resolution,
        reason,
        actor,
      });

      if (result.message !== undefined) {
        setBlockStates((previous) => ({
          ...previous,
          [token]: { kind: "outcome", message: result.message as string },
        }));
      } else {
        setBlockStates((previous) => {
          const next = { ...previous };
          delete next[token];
          return next;
        });
      }

      // The answer changed the quarantine, so the listing is re-read for the same reason the
      // finding listing is: what is on screen has to be what the server now holds.
      setBlocksReload((count) => count + 1);
    } catch (error: unknown) {
      setBlockStates((previous) => ({
        ...previous,
        [token]: { kind: "error", message: refusalOf(error) },
      }));
    } finally {
      blocksInFlight.current.delete(token);
    }
  };

  /**
   * The R1 findings by their own `findingId`, so a block can resolve its finding's message
   * locally from the listing already in memory instead of issuing another GET. A finding the
   * listing does not carry contributes nothing: absence is drawn as absence.
   */
  const findingsById = new Map<string, ContradictionFinding>();
  if (phase.kind === "ready") {
    for (const finding of phase.findings) {
      if (finding.findingId !== undefined) findingsById.set(finding.findingId, finding);
    }
  }

  return (
    <section
      className="contradiction-actions"
      data-testid="contradiction-actions"
      aria-label={ingestText("lintContradictionsActionsTitle")}
    >
      <h3 className="jobs-panel__subtitle">{ingestText("lintContradictionsActionsTitle")}</h3>

      {phase.kind === "loading" && (
        <p className="jobs-panel__hint" data-testid="contradiction-actions-loading">
          {ingestText("lintContradictionsActionsLoading")}
        </p>
      )}

      {phase.kind === "error" && (
        <p
          className="contradiction-actions__notice"
          role="status"
          data-testid="contradiction-actions-load-error"
        >
          {ingestText("lintContradictionsActionsLoadError")(phase.message)}
        </p>
      )}

      {phase.kind === "ready" && phase.findings.length === 0 && (
        <p className="jobs-panel__hint" data-testid="contradiction-actions-empty">
          {ingestText("lintContradictionsActionsEmpty")}
        </p>
      )}

      {phase.kind === "ready" && phase.findings.length > 0 && (
        <ul className="contradiction-actions__rows">
          {phase.findings.map((finding, position) => {
            const findingId = finding.findingId;
            const rowState = findingId === undefined ? undefined : rows[findingId];
            const pending = rowState?.kind === "pending";
            /** The published affected edges, or none: what decides whether refutedBy is offered. */
            const affected = finding.affectedRelationshipIds ?? [];
            const refuteDraft =
              findingId === undefined
                ? EMPTY_REFUTE_DRAFT
                : (refuteDrafts[findingId] ?? EMPTY_REFUTE_DRAFT);
            const refuteState = findingId === undefined ? undefined : refuteStates[findingId];
            const refutePending = refuteState?.kind === "pending";
            const rowBusy = pending || refutePending;
            /** The prose provenance, when the payload published one (provider `db2e29ca`). */
            const prose = finding.prose;
            /** `page:line` when both arrived; a lone page or lone line stands alone. */
            const proseLocation =
              prose === undefined
                ? undefined
                : prose.page !== undefined && prose.line !== undefined
                  ? `${prose.page}:${prose.line}`
                  : prose.page !== undefined
                    ? prose.page
                    : prose.line !== undefined
                      ? `${prose.line}`
                      : undefined;

            return (
              <li
                key={`${findingId ?? "sin-findingId"}-${position}`}
                className="contradiction-actions__row"
                data-testid="contradiction-actions-row"
              >
                {/* The status marks this listing draws: each is a static word, not a control.
                    `refutada` for a refuted finding, its own badge for a finding the backend
                    auto-retired (never the refuted testid). Any other or absent status wears
                    nothing. */}
                {finding.status === "refuted" && (
                  <span
                    className="contradiction-actions__badge"
                    data-testid="contradiction-actions-refuted-badge"
                  >
                    {ingestText("lintContradictionsActionsRefutedBadge")}
                  </span>
                )}
                {isNonActionableStatus(finding.status) && (
                  <span
                    className="contradiction-actions__badge"
                    data-testid="contradiction-actions-auto-retired-badge"
                  >
                    {ingestText("lintContradictionsActionsAutoRetiredBadge")}
                  </span>
                )}

                {/* The claim pair, exactly as the producer wrote it: carried, never parsed. */}
                {finding.message !== undefined && (
                  <p className="contradiction-actions__message" data-testid="contradiction-actions-message">
                    {finding.message}
                  </p>
                )}

                <SpacedParts as="p" className="contradiction-actions__fields">
                  {finding.findingId !== undefined && (
                    <span
                      className="contradiction-actions__field"
                      data-testid="contradiction-actions-field"
                      data-field="findingId"
                    >
                      {ingestText("lintContradictionsActionsFieldRow")("findingId", finding.findingId)}
                    </span>
                  )}
                  {finding.subject !== undefined && (
                    <span
                      className="contradiction-actions__field"
                      data-testid="contradiction-actions-field"
                      data-field="subject"
                    >
                      {ingestText("lintContradictionsActionsFieldRow")("subject", finding.subject)}
                    </span>
                  )}
                  {finding.threat !== undefined && (
                    <span
                      className="contradiction-actions__field"
                      data-testid="contradiction-actions-field"
                      data-field="threat"
                    >
                      {ingestText("lintContradictionsActionsFieldRow")("threat", finding.threat)}
                    </span>
                  )}
                  {finding.status !== undefined && (
                    <span
                      className="contradiction-actions__field"
                      data-testid="contradiction-actions-field"
                      data-field="status"
                    >
                      {ingestText("lintContradictionsActionsFieldRow")("status", finding.status)}
                    </span>
                  )}
                  {/*
                    The PROVISIONAL evidence (S1/S3/S7), each row present ONLY when the reader
                    published its key: an absent key invents no list and no placeholder, while a
                    published EMPTY array is drawn as the empty list the payload actually said.
                    The list is joined with ", " and the field name stays the wire's own.
                  */}
                  {finding.documentId !== undefined && (
                    <span
                      className="contradiction-actions__field"
                      data-testid="contradiction-actions-field"
                      data-field="documentId"
                    >
                      {ingestText("lintContradictionsActionsFieldRow")(
                        "documentId",
                        finding.documentId,
                      )}
                    </span>
                  )}
                  {finding.affectedRelationshipIds !== undefined && (
                    <span
                      className="contradiction-actions__field"
                      data-testid="contradiction-actions-field"
                      data-field="affectedRelationshipIds"
                    >
                      {ingestText("lintContradictionsActionsFieldRow")(
                        "affectedRelationshipIds",
                        finding.affectedRelationshipIds.join(", "),
                      )}
                    </span>
                  )}
                  {finding.refutedRelationshipIds !== undefined && (
                    <span
                      className="contradiction-actions__field"
                      data-testid="contradiction-actions-field"
                      data-field="refutedRelationshipIds"
                    >
                      {ingestText("lintContradictionsActionsFieldRow")(
                        "refutedRelationshipIds",
                        finding.refutedRelationshipIds.join(", "),
                      )}
                    </span>
                  )}
                </SpacedParts>

                {/*
                  THE PROSE PROVENANCE (provider db2e29ca): drawn when the rule IS
                  `prose-contradiction` or when the payload published a `prose` object — those
                  two triggers and no third. Each datum is present only when published, never
                  `null`/`undefined`, and none reuses the flat field rows' testid.
                */}
                {(finding.rule === "prose-contradiction" || finding.prose != null) && (
                  <div
                    className="contradiction-actions__fields"
                    data-testid="contradiction-actions-prose"
                  >
                    <span
                      className="contradiction-actions__badge"
                      data-testid="contradiction-actions-prose-chip"
                    >
                      {ingestText("lintContradictionsActionsProseChip")}
                    </span>
                    {proseLocation !== undefined && (
                      <span data-testid="contradiction-actions-prose-location">
                        {ingestText("lintContradictionsActionsProseLocation")(proseLocation)}
                      </span>
                    )}
                    {prose?.claim !== undefined && (
                      <span data-testid="contradiction-actions-prose-claim">
                        {ingestText("lintContradictionsActionsProseClaim")(prose.claim)}
                      </span>
                    )}
                    {prose?.citation !== undefined && (
                      <span data-testid="contradiction-actions-prose-citation">
                        {ingestText("lintContradictionsActionsProseCitation")(prose.citation)}
                      </span>
                    )}
                    {prose?.fragment !== undefined && (
                      <span data-testid="contradiction-actions-prose-fragment">
                        {ingestText("lintContradictionsActionsProseFragment")(prose.fragment)}
                      </span>
                    )}
                  </div>
                )}

                {/*
                  The controls: ONLY for an ACTIONABLE MEDIUM finding that published a
                  `findingId`. A non-actionable finding (`auto_retired`) is skipped whole, so no
                  resolve, refute or accept control — nor the refute form — is drawn for it. The
                  enum is enumerated from the contract's own array, so no status the backend
                  rejects can ever get a button. The six statuses that predate `refuted` keep the
                  wire value as their label verbatim; `refuted` is the one labelled in Spanish,
                  and its click OPENS THE FORM instead of sending.
                */}
                {finding.threat === "MEDIUM" &&
                  findingId !== undefined &&
                  !isNonActionableStatus(finding.status) && (
                  <>
                    <ul className="contradiction-actions__controls">
                      {CONTRADICTION_RESOLVE_STATUSES.map((status) => (
                        <li key={status}>
                          <button
                            type="button"
                            className="button button--small"
                            data-testid={`contradiction-actions-resolve-${status}`}
                            disabled={rowBusy}
                            onClick={() => {
                              if (status === "refuted") {
                                setRefuteOpen((previous) => ({
                                  ...previous,
                                  [findingId]: previous[findingId] !== true,
                                }));
                                return;
                              }
                              void resolve(findingId, status);
                            }}
                          >
                            {status === "refuted"
                              ? ingestText("lintContradictionsActionsRefute")
                              : status}
                          </button>
                        </li>
                      ))}
                      <li>
                        <button
                          type="button"
                          className="button button--small"
                          data-testid="contradiction-actions-accept"
                          disabled={rowBusy}
                          onClick={() => void accept(findingId)}
                        >
                          {ingestText("lintContradictionsActionsAccept")}
                        </button>
                      </li>
                    </ul>

                    {rowState?.kind === "pending" && (
                      <p
                        className="contradiction-actions__pending"
                        role="status"
                        data-testid="contradiction-actions-pending"
                      >
                        {ingestText("lintContradictionsActionsPending")}
                      </p>
                    )}

                    {rowState?.kind === "error" && (
                      <p
                        className="contradiction-actions__notice"
                        role="status"
                        data-testid="contradiction-actions-action-error"
                      >
                        {ingestText("lintContradictionsActionsError")(rowState.message)}
                      </p>
                    )}

                    {rowState?.kind === "outcome" && (
                      <p
                        className="contradiction-actions__outcome"
                        role="status"
                        data-testid="contradiction-actions-outcome"
                      >
                        {rowState.message}
                      </p>
                    )}

                    {/* The refuted form, beside the button that opened it. */}
                    {refuteOpen[findingId] === true && (
                      <form
                        className="contradiction-actions__form"
                        data-testid="contradiction-actions-refute-form"
                        onSubmit={(event) => {
                          event.preventDefault();
                          void submitRefute(findingId, affected);
                        }}
                      >
                        <label className="jobs-panel__field">
                          <span className="jobs-panel__label">
                            {ingestText("lintContradictionsActionsReasonLabel")}
                          </span>
                          <input
                            type="text"
                            className="jobs-panel__input"
                            data-testid="contradiction-actions-refute-reason"
                            value={refuteDraft.reason}
                            disabled={refutePending}
                            onChange={(event) =>
                              updateRefuteDraft(findingId, { reason: event.target.value })
                            }
                          />
                        </label>

                        <label className="jobs-panel__field">
                          <span className="jobs-panel__label">
                            {ingestText("lintContradictionsActionsActorLabel")}
                          </span>
                          <input
                            type="text"
                            className="jobs-panel__input"
                            data-testid="contradiction-actions-refute-actor"
                            value={refuteDraft.actor}
                            disabled={refutePending}
                            onChange={(event) =>
                              updateRefuteDraft(findingId, { actor: event.target.value })
                            }
                          />
                        </label>

                        {/*
                          ONLY with TWO OR MORE affected edges: the backend defaults a single
                          edge, so a selector there would ask a question with one answer. With
                          zero, one or no published edges there is NO refutedBy control at all.
                        */}
                        {affected.length >= 2 && (
                          <fieldset className="contradiction-actions__refuted-by">
                            <legend className="contradiction-actions__legend">
                              {ingestText("lintContradictionsActionsRefutedByLegend")}
                            </legend>
                            {affected.map((id) => (
                              <label key={id} className="jobs-panel__checkbox">
                                <input
                                  type="checkbox"
                                  value={id}
                                  data-testid={`contradiction-actions-refuted-by-${id}`}
                                  checked={refuteDraft.selected.includes(id)}
                                  disabled={refutePending}
                                  onChange={(event) => {
                                    const checked = event.target.checked;
                                    updateRefuteDraft(findingId, {
                                      selected: checked
                                        ? [...refuteDraft.selected, id]
                                        : refuteDraft.selected.filter((entry) => entry !== id),
                                    });
                                  }}
                                />
                                <span>{id}</span>
                              </label>
                            ))}
                          </fieldset>
                        )}

                        <button
                          type="submit"
                          className="button button--primary"
                          data-testid="contradiction-actions-refute-submit"
                          disabled={refutePending}
                        >
                          {refutePending
                            ? ingestText("lintContradictionsActionsRefuteSubmitting")
                            : ingestText("lintContradictionsActionsRefuteSubmit")}
                        </button>

                        {refuteState?.kind === "invalid-text" && (
                          <p
                            className="contradiction-actions__notice"
                            role="status"
                            data-testid="contradiction-actions-refute-validation"
                          >
                            {ingestText("lintContradictionsActionsRefuteValidation")}
                          </p>
                        )}

                        {refuteState?.kind === "invalid-selection" && (
                          <p
                            className="contradiction-actions__notice"
                            role="status"
                            data-testid="contradiction-actions-refute-selection-validation"
                          >
                            {ingestText("lintContradictionsActionsRefuteSelectionValidation")}
                          </p>
                        )}

                        {refuteState?.kind === "pending" && (
                          <p
                            className="contradiction-actions__pending"
                            role="status"
                            data-testid="contradiction-actions-refute-pending"
                          >
                            {ingestText("lintContradictionsActionsPending")}
                          </p>
                        )}

                        {refuteState?.kind === "error" && (
                          <p
                            className="contradiction-actions__notice"
                            role="status"
                            data-testid="contradiction-actions-refute-error"
                          >
                            {ingestText("lintContradictionsActionsError")(refuteState.message)}
                          </p>
                        )}

                        {refuteState?.kind === "outcome" && (
                          <>
                            {refuteState.message !== undefined && (
                              <p
                                className="contradiction-actions__outcome"
                                role="status"
                                data-testid="contradiction-actions-refute-outcome"
                              >
                                {refuteState.message}
                              </p>
                            )}

                            {/* Only a non-empty published list is drawn: an absent or empty one
                                invents no sentence. */}
                            {refuteState.retired !== undefined &&
                              refuteState.retired.length > 0 && (
                                <p
                                  className="contradiction-actions__outcome"
                                  role="status"
                                  data-testid="contradiction-actions-refute-retired"
                                >
                                  {ingestText("lintContradictionsActionsRefuteRetired")(
                                    refuteState.retired.join(", "),
                                  )}
                                </p>
                              )}

                            <p
                              className="jobs-panel__hint"
                              data-testid="contradiction-actions-refute-high-reminder"
                            >
                              {ingestText("lintContradictionsActionsRefuteHighReminder")}
                            </p>
                          </>
                        )}
                      </form>
                    )}
                  </>
                )}
              </li>
            );
          })}
        </ul>
      )}

      {/*
        THE QUARANTINE, drawn only for a Stack whose listing carries a HIGH finding.

        The notice comes first and is not a tooltip: a reader has to know that these are the
        contradictions the compile QUARANTINED, that the quarantine is what blocks progress, and
        that the block listed below is where the answer token lives. The blocks themselves are
        listed as the payload published them, and the R5 form exists only on a block that carries
        a `token` — the identity R5 resolves by.
      */}
      {hasHigh && (
        <section
          id={CONTRADICTION_ACTIONS_QUARANTINE_ID}
          className="contradiction-actions__quarantine"
          data-testid="contradiction-actions-quarantine"
          aria-label={ingestText("lintContradictionsActionsQuarantineTitle")}
        >
          <h4 className="contradiction-actions__heading">
            {ingestText("lintContradictionsActionsQuarantineTitle")}
          </h4>
          <p className="contradiction-actions__notice" data-testid="contradiction-actions-quarantine-notice">
            {ingestText("lintContradictionsActionsQuarantineNotice")}
          </p>

          {blocks.kind === "loading" && (
            <p className="jobs-panel__hint" data-testid="contradiction-actions-blocks-loading">
              {ingestText("lintContradictionsActionsBlocksLoading")}
            </p>
          )}

          {blocks.kind === "error" && (
            <p
              className="contradiction-actions__notice"
              role="status"
              data-testid="contradiction-actions-blocks-error"
            >
              {ingestText("lintContradictionsActionsBlocksError")(blocks.message)}
            </p>
          )}

          {blocks.kind === "ready" && blocks.blocks.length === 0 && (
            <p className="jobs-panel__hint" data-testid="contradiction-actions-blocks-empty">
              {ingestText("lintContradictionsActionsBlocksEmpty")}
            </p>
          )}

          {blocks.kind === "ready" && blocks.blocks.length > 0 && (
            <ul className="contradiction-actions__blocks">
              {blocks.blocks.map((block, position) => {
                const token = block.token;
                const draft = token === undefined ? undefined : (drafts[token] ?? EMPTY_DRAFT);
                const blockState = token === undefined ? undefined : blockStates[token];
                const blockPending = blockState?.kind === "pending";
                /** The finding's message, resolved locally by `findingId` from the R1 listing. */
                const findingMessage =
                  block.findingId === undefined
                    ? undefined
                    : findingsById.get(block.findingId)?.message;

                return (
                  <li
                    key={token ?? `block-sin-token-${position}`}
                    className="contradiction-actions__block"
                    data-testid="contradiction-actions-block"
                  >
                    <SpacedParts as="p" className="contradiction-actions__fields">
                      {block.token !== undefined && <WireField field="token" value={block.token} />}
                      {block.findingId !== undefined && (
                        <WireField field="findingId" value={block.findingId} />
                      )}
                      {block.status !== undefined && (
                        <WireField field="status" value={block.status} />
                      )}
                      {block.note !== undefined && (
                        <WireField field="note" value={block.note === null ? "null" : block.note} />
                      )}
                      {block.createdAt !== undefined && (
                        <WireField field="createdAt" value={block.createdAt} />
                      )}
                    </SpacedParts>

                    {/* The finding's own sentence, carried verbatim from the R1 listing. A
                        finding the listing does not carry draws no message at all: absence is
                        drawn as absence, never as an invented sentence. */}
                    {findingMessage !== undefined && (
                      <p
                        className="contradiction-actions__message"
                        data-testid="contradiction-actions-block-finding-message"
                      >
                        {findingMessage}
                      </p>
                    )}

                    {token !== undefined && draft !== undefined && (
                      <form
                        className="contradiction-actions__form"
                        data-testid="contradiction-actions-block-form"
                        onSubmit={(event) => {
                          event.preventDefault();
                          void submitBlock(token);
                        }}
                      >
                        <fieldset className="contradiction-actions__resolution">
                          <legend className="contradiction-actions__legend">
                            {ingestText("lintContradictionsActionsResolutionLegend")}{" "}
                            <span
                              className="contradiction-actions__required"
                              data-testid="contradiction-actions-required-mark"
                            >
                              {ingestText("lintContradictionsActionsRequiredMark")}
                            </span>
                          </legend>
                          {CONTRADICTION_BLOCK_RESOLUTIONS.map((resolution) => (
                            <label key={resolution} className="jobs-panel__checkbox">
                              <input
                                type="radio"
                                name={`contradiction-resolution-${token}`}
                                value={resolution}
                                data-testid={`contradiction-actions-resolution-${resolution}`}
                                aria-required="true"
                                checked={draft.resolution === resolution}
                                disabled={blockPending}
                                onChange={() => updateDraft(token, { resolution })}
                              />
                              <span>{resolution}</span>
                            </label>
                          ))}
                        </fieldset>

                        <label className="jobs-panel__field">
                          <span className="jobs-panel__label">
                            {ingestText("lintContradictionsActionsBlockReasonLabel")}{" "}
                            <span
                              className="contradiction-actions__required"
                              data-testid="contradiction-actions-required-mark"
                            >
                              {ingestText("lintContradictionsActionsRequiredMark")}
                            </span>
                          </span>
                          <input
                            type="text"
                            className="jobs-panel__input"
                            data-testid="contradiction-actions-reason"
                            aria-required="true"
                            value={draft.reason}
                            disabled={blockPending}
                            onChange={(event) => updateDraft(token, { reason: event.target.value })}
                          />
                        </label>

                        <label className="jobs-panel__field">
                          <span className="jobs-panel__label">
                            {ingestText("lintContradictionsActionsBlockActorLabel")}{" "}
                            <span
                              className="contradiction-actions__required"
                              data-testid="contradiction-actions-required-mark"
                            >
                              {ingestText("lintContradictionsActionsRequiredMark")}
                            </span>
                          </span>
                          <input
                            type="text"
                            className="jobs-panel__input"
                            data-testid="contradiction-actions-actor"
                            aria-required="true"
                            value={draft.actor}
                            disabled={blockPending}
                            onChange={(event) => updateDraft(token, { actor: event.target.value })}
                          />
                        </label>

                        <button
                          type="submit"
                          className="button button--primary"
                          data-testid="contradiction-actions-submit"
                          disabled={blockPending}
                        >
                          {blockPending
                            ? ingestText("lintContradictionsActionsBlockSubmitting")
                            : ingestText("lintContradictionsActionsBlockSubmit")}
                        </button>

                        {/* The effect, beside the control that causes it: one raises the
                            quarantine and the other keeps it. */}
                        <p className="jobs-panel__hint" data-testid="contradiction-actions-effect">
                          {ingestText("lintContradictionsActionsEffect")}
                        </p>

                        {/* What answering does NOT do: the withheld job stays failed and a new
                            compile job has to be created. */}
                        <p
                          className="jobs-panel__hint"
                          data-testid="contradiction-actions-block-guidance"
                        >
                          {ingestText("lintContradictionsActionsBlockGuidance")}
                        </p>

                        {blockState?.kind === "invalid" && (
                          <p
                            className="contradiction-actions__notice"
                            role="status"
                            data-testid="contradiction-actions-validation"
                          >
                            {ingestText("lintContradictionsActionsBlockValidation")(
                              blockState.missing.join(", "),
                            )}
                          </p>
                        )}

                        {blockState?.kind === "pending" && (
                          <p
                            className="contradiction-actions__pending"
                            role="status"
                            data-testid="contradiction-actions-block-pending"
                          >
                            {ingestText("lintContradictionsActionsBlockSubmitting")}
                          </p>
                        )}

                        {blockState?.kind === "error" && (
                          <p
                            className="contradiction-actions__notice"
                            role="status"
                            data-testid="contradiction-actions-block-error"
                          >
                            {ingestText("lintContradictionsActionsBlockError")(blockState.message)}
                          </p>
                        )}

                        {blockState?.kind === "outcome" && (
                          <p
                            className="contradiction-actions__outcome"
                            role="status"
                            data-testid="contradiction-actions-block-outcome"
                          >
                            {blockState.message}
                          </p>
                        )}
                      </form>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      )}
    </section>
  );
}
