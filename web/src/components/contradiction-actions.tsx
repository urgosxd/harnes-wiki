/**
 * @file src/components/contradiction-actions.tsx
 * @description The MEDIUM half of the contradiction surface: the R1 listing, the R2 resolve
 * actions and the R3 accept action.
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
 * ## The bodies are the contract's, and they are minimal on purpose
 *
 * R2 takes `{status}` and NOTHING else: no `reason`, no `actor`. R3 takes NO BODY AT ALL. Both
 * facts are the backend's, and both are the transport's (`ApiClient`), which is why this component
 * passes a status and never assembles a payload itself.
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
 * values, the six R2 statuses, field names — is quoted exactly, because those are the only names
 * those values have.
 */

import { useEffect, useRef, useState } from "react";
import { ApiClient } from "../lib/api.ts";
import {
  CONTRADICTION_RESOLVE_STATUSES,
  type ContradictionFinding,
  type ContradictionResolveStatus,
} from "../lib/contradictions.ts";
import { ingestText } from "../lib/ingest-texts.ts";
import { SpacedParts } from "./spaced-parts.tsx";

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
}

/** What the R1 listing currently is: loading, an answer, or a refusal. */
type ListPhase =
  | { kind: "loading" }
  | { kind: "ready"; findings: readonly ContradictionFinding[] }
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

/** The server's own sentence, because it is the part a person can act on. */
function refusalOf(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}

export function ContradictionActions({ client, stackId }: ContradictionActionsProps) {
  const [phase, setPhase] = useState<ListPhase>({ kind: "loading" });
  const [rows, setRows] = useState<Readonly<Record<string, RowState>>>({});
  /**
   * The in-flight guard, as a ref and not as the rendered state.
   *
   * A second click can arrive before the disabled state has been painted, and "one click is one
   * request" has to hold at the moment of the click. Per finding, so one row's request never
   * blocks another row.
   */
  const inFlight = useRef<Set<string>>(new Set());

  /*
    The listing is what this surface is: it loads on mount and again after every successful
    action, because a resolved finding's own `status` on the wire is the next thing a reader needs
    to see. A `cancelled` flag keeps a slow answer from writing state into an unmounted component.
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
  }, [client, stackId]);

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

            return (
              <li
                key={`${findingId ?? "sin-findingId"}-${position}`}
                className="contradiction-actions__row"
                data-testid="contradiction-actions-row"
              >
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
                </SpacedParts>

                {/*
                  The controls: ONLY for a MEDIUM finding that published a `findingId`. The enum
                  is enumerated from the contract's own array, so no status the backend rejects
                  can ever get a button, and each label is the wire value verbatim.
                */}
                {finding.threat === "MEDIUM" && findingId !== undefined && (
                  <>
                    <ul className="contradiction-actions__controls">
                      {CONTRADICTION_RESOLVE_STATUSES.map((status) => (
                        <li key={status}>
                          <button
                            type="button"
                            className="button button--small"
                            data-testid={`contradiction-actions-resolve-${status}`}
                            disabled={pending}
                            onClick={() => void resolve(findingId, status)}
                          >
                            {status}
                          </button>
                        </li>
                      ))}
                      <li>
                        <button
                          type="button"
                          className="button button--small"
                          data-testid="contradiction-actions-accept"
                          disabled={pending}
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
                  </>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
