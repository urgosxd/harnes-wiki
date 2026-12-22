/**
 * @file src/components/entity-overrides.tsx
 * @description The entity-override surface (S6/S7): the Stack's relationship listing with the
 * retire and supersede actions, and its source-document listing with the document supersede action.
 *
 * ## Why this is a sibling component and not a change inside `IngestJobView`
 *
 * `IngestJobView`'s contradictions block is INERT by design: it draws what one job's compile
 * reported and carries no control at all, and `ingest-lint-view.test.tsx` pins that absence.
 * Retiring or superseding an entity is a DIFFERENT surface, scoped to a STACK and not to a job, so
 * it lives here — a new component receiving the session's own client and the link's Stack as
 * REQUIRED props, mounted as a sibling of `ContradictionActions` beside the ingest panels.
 *
 * ## The wire names live in `relationships.ts`, never here (S12)
 *
 * Every row drawn here goes through the tolerant readers and helpers of `web/src/lib/relationships.ts`:
 * `relationshipDisplayLabels` decides label-versus-id, `relationshipState` derives the state, and
 * `ApiClient` is what carries the contract's paths and bodies. This component indexes no raw wire
 * key, so a rename on the backend is a one-file edit there and not a hunt through the view.
 *
 * ## Availability is gated on the wire, never on a guess
 *
 * An action travels by the row's own identity, so the controls exist ONLY where the payload
 * published one: a relationship without a `relationshipId` or a document without an `id` renders
 * its row as data and nothing else. And the actions are HIDDEN — not disabled — on a row that is
 * already `retired` or `superseded`: those rows are the outcome of an act that already happened,
 * and offering the same act again would invite a request the server can only refuse.
 *
 * ## Locally blank is never sent, and a retire is confirmed first
 *
 * Every act requires all of its fields non-blank after trimming (`reason` + `actor`, and
 * `supersededBy` chosen from the SAME listing for a supersede). The form checks that BEFORE
 * anything leaves the browser: a blank field shows the local sentence and issues NO request —
 * letting the backend answer 422 would turn a field the reader forgot into a server refusal about
 * the same form. Retiring is the act that REMOVES the relationship from what is served, so it also
 * has a confirmation step: the first click only asks, and only the confirmation sends the request.
 *
 * ## `include_retired`: the first listing lets the backend decide, the toggle speaks for itself
 *
 * The first listing of a mount sends NO `include_retired` query, so the backend's own default
 * applies. Once the reader flips the toggle the choice is explicit, and every later listing states
 * it: `include_retired=true` when it is on and `include_retired=false` when it is off.
 *
 * ## Nothing is invented, and the honest notice is text on screen
 *
 * A field the payload did not publish has no element here; an outcome line is the server's own
 * `message`, and a 404 or 409 keeps its `detail` sentence verbatim. Every sentence comes from
 * `ingestText`, and the S7 notice is a visible paragraph and not a tooltip: the three effects do
 * not match what the verbs suggest, and retiring is the only one of the three that removes
 * anything from what is served.
 *
 * ## The source update (S6/S7/S13-S15): file required, confirmed, and a per-state copy
 *
 * Each document row also carries «Actualizar fuente»: a file input that refuses locally — with
 * ZERO requests — when no file was chosen, and a confirmation step that states what the act
 * does before anything travels: it REPLACES the bytes at the same id and RETIRES the edges the
 * new content no longer supports, irreversibly (graph_events is append-only). The 200 is drawn
 * as data (sourceHash, chunks and the retired edges, or "sin aristas retiradas"), the failure
 * as the sentence of its own code.
 *
 * Two lines carry the copy the result earns: the surviving clause of the retired-edges notice is
 * ALWAYS visible inside the update form (the retired edges stop being served whatever happens),
 * and after a successful result the tri-state line is dispatched by `ingest-texts.ts` from the
 * result's own state — this component branches on no state token and decides no wording. The
 * surface sends NO compile request: the sentence names the existing `Recompilar` control, and
 * the reader presses it.
 */

import { useEffect, useRef, useState, type ReactElement } from "react";
import { ApiClient, ApiError } from "../lib/api.ts";
import {
  relationshipDisplayLabels,
  relationshipState,
  type DocumentSourceUpdateResult,
  type RelationshipState,
  type SourceDocument,
  type StackRelationship,
} from "../lib/relationships.ts";
import { entityOverridesUpdateWikiStateMessage, ingestText } from "../lib/ingest-texts.ts";
import { SpacedParts } from "./spaced-parts.tsx";

/**
 * The two dependencies this surface never builds for itself.
 *
 * `client` is REQUIRED for the same reason `ContradictionActions` requires it: the client the
 * session already uses carries `onUnauthorized`, so a 401 here signs the user out exactly like
 * every other surface instead of becoming a local error sentence. `stackId` is the link's Stack,
 * which every path of this surface names as a segment; without one the caller does not mount this.
 */
export interface EntityOverridesProps {
  client: ApiClient;
  stackId: string;
}

/** What one listing currently is: loading, an answer, or a refusal. */
type ListPhase<Row> =
  | { kind: "loading" }
  | { kind: "ready"; rows: readonly Row[] }
  | { kind: "error"; message: string };

/** The last request of a supersede form, keyed by the row's own identity. */
type SupersedeRowState =
  | { kind: "invalid" }
  | { kind: "pending" }
  | { kind: "error"; message: string }
  | { kind: "outcome"; message: string };

/**
 * The last request of a retire form, keyed by the row's own identity.
 *
 * `confirm` is the step between the click and the request: the fields passed the local check and
 * the question is on screen, and nothing has been sent yet.
 */
type RetireRowState =
  | { kind: "invalid" }
  | { kind: "confirm" }
  | { kind: "pending" }
  | { kind: "error"; message: string }
  | { kind: "outcome"; message: string };

/**
 * The last submit of the source update, keyed by the document's own id.
 *
 * `confirm` is the step between the submit and the request: a file was chosen, the warning is on
 * screen and NOTHING has been sent yet. `outcome` carries the parsed 200 because the row draws
 * `sourceHash`, `chunks` and the retired edges rather than one sentence.
 */
type SourceUpdateRowState =
  | { kind: "invalid" }
  | { kind: "confirm" }
  | { kind: "pending" }
  | { kind: "error"; message: string }
  | { kind: "outcome"; result: DocumentSourceUpdateResult };

/** One row's form fields, as the reader has filled them so far. Nothing is prefilled. */
interface Draft {
  readonly reason: string;
  readonly actor: string;
  /** Empty until a listed relationship (or document) is chosen: nothing is chosen for anybody. */
  readonly supersededBy: string;
}

const EMPTY_DRAFT: Draft = { reason: "", actor: "", supersededBy: "" };

/**
 * The word each derived state renders as, read once from the texts module.
 *
 * A table rather than a `switch` at the row: the three states are the closed set the tolerant
 * helper can answer, and a fourth one is a compile error here instead of a missing word on screen.
 */
const STATE_WORDS: Readonly<Record<RelationshipState, string>> = {
  active: ingestText("entityOverridesStateActive"),
  retired: ingestText("entityOverridesStateRetired"),
  superseded: ingestText("entityOverridesStateSuperseded"),
};

/** The server's own sentence, because it is the part a person can act on. */
function refusalOf(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}

/**
 * The source update's refusal, told in the sentence of its own code.
 *
 * `ApiError` carries the envelope's `code` and `existingDocumentId`, so the copy is chosen by the
 * text map and never by the component; an error that is not an `ApiError` keeps its own message.
 */
function sourceUpdateRefusalOf(error: unknown): string {
  if (error instanceof ApiError) {
    return ingestText("entityOverridesUpdateError")(
      error.status,
      error.code,
      error.existingDocumentId,
      error.message,
    );
  }
  return ingestText("entityOverridesUpdateErrorUnknown")(refusalOf(error));
}

/**
 * One wire field of a relationship row, named the way the payload names it.
 *
 * A field the payload did not publish has no element at all: absence is drawn as absence.
 */
function RelationshipField({ field, value }: { field: string; value: string }): ReactElement {
  return (
    <span
      className="entity-overrides__field"
      data-testid="entity-overrides-relationship-field"
      data-field={field}
    >
      {ingestText("entityOverridesFieldRow")(field, value)}
    </span>
  );
}

/** One wire field of a document row. Same rule: what the payload did not publish is not drawn. */
function DocumentField({ field, value }: { field: string; value: string }): ReactElement {
  return (
    <span
      className="entity-overrides__field"
      data-testid="entity-overrides-document-field"
      data-field={field}
    >
      {ingestText("entityOverridesFieldRow")(field, value)}
    </span>
  );
}

/** One field of the source update's 200: `sourceHash` and `chunks` are the wire's own names. */
function UpdateResultField({ field, value }: { field: string; value: string }): ReactElement {
  return (
    <span
      className="entity-overrides__field"
      data-testid="entity-overrides-update-result-field"
      data-field={field}
    >
      {ingestText("entityOverridesFieldRow")(field, value)}
    </span>
  );
}

/** One field of a retired edge: `from`, `to`, `type`, `polarity` and `modality`, named as sent. */
function RetiredEdgeField({ field, value }: { field: string; value: string }): ReactElement {
  return (
    <span
      className="entity-overrides__field"
      data-testid="entity-overrides-update-retired-edge-field"
      data-field={field}
    >
      {ingestText("entityOverridesFieldRow")(field, value)}
    </span>
  );
}

export function EntityOverrides({ client, stackId }: EntityOverridesProps) {
  /**
   * The `include_retired` choice: `undefined` until the reader flips the toggle.
   *
   * `undefined` is NOT `false` here: it means nobody has chosen yet, so the first listing omits the
   * query and the backend's own default decides. Once the reader flips it, `true`/`false` is sent.
   */
  const [includeRetired, setIncludeRetired] = useState<boolean | undefined>(undefined);
  const [relationships, setRelationships] = useState<ListPhase<StackRelationship>>({
    kind: "loading",
  });
  const [documents, setDocuments] = useState<ListPhase<SourceDocument>>({ kind: "loading" });
  /** Bumped by a successful act of each listing, so what is on screen is what the server now holds. */
  const [relationshipsReload, setRelationshipsReload] = useState(0);
  const [documentsReload, setDocumentsReload] = useState(0);

  const [retireDrafts, setRetireDrafts] = useState<Readonly<Record<string, Draft>>>({});
  const [retireStates, setRetireStates] = useState<Readonly<Record<string, RetireRowState>>>({});
  const [relationshipDrafts, setRelationshipDrafts] = useState<Readonly<Record<string, Draft>>>({});
  const [relationshipStates, setRelationshipStates] = useState<
    Readonly<Record<string, SupersedeRowState>>
  >({});
  const [documentDrafts, setDocumentDrafts] = useState<Readonly<Record<string, Draft>>>({});
  const [documentStates, setDocumentStates] = useState<
    Readonly<Record<string, SupersedeRowState>>
  >({});
  /** The file each document row chose for its update. Absent until the reader picks one. */
  const [updateFiles, setUpdateFiles] = useState<Readonly<Record<string, File | null>>>({});
  const [updateStates, setUpdateStates] = useState<
    Readonly<Record<string, SourceUpdateRowState>>
  >({});

  /**
   * The in-flight guard, as a ref and not as the rendered state.
   *
   * A second click can arrive before the disabled state has been painted, and "one click is one
   * request" has to hold at the moment of the click. Keyed per action and per row, so one row's
   * request never blocks another row.
   */
  const inFlight = useRef<Set<string>>(new Set());

  /* The relationship listing: on mount, on every toggle flip and after every successful act. */
  useEffect(() => {
    let cancelled = false;
    client.listRelationships(stackId, includeRetired).then(
      (rows) => {
        if (!cancelled) setRelationships({ kind: "ready", rows });
      },
      (error: unknown) => {
        if (!cancelled) setRelationships({ kind: "error", message: refusalOf(error) });
      },
    );
    return () => {
      cancelled = true;
    };
  }, [client, stackId, includeRetired, relationshipsReload]);

  /* The document listing: on mount and after every successful act of its own. */
  useEffect(() => {
    let cancelled = false;
    client.listStackDocuments(stackId).then(
      (rows) => {
        if (!cancelled) setDocuments({ kind: "ready", rows });
      },
      (error: unknown) => {
        if (!cancelled) setDocuments({ kind: "error", message: refusalOf(error) });
      },
    );
    return () => {
      cancelled = true;
    };
  }, [client, stackId, documentsReload]);

  const patchRetireDraft = (relationshipId: string, patch: Partial<Draft>): void => {
    setRetireDrafts((previous) => ({
      ...previous,
      [relationshipId]: { ...(previous[relationshipId] ?? EMPTY_DRAFT), ...patch },
    }));
  };

  const patchRelationshipDraft = (relationshipId: string, patch: Partial<Draft>): void => {
    setRelationshipDrafts((previous) => ({
      ...previous,
      [relationshipId]: { ...(previous[relationshipId] ?? EMPTY_DRAFT), ...patch },
    }));
  };

  const patchDocumentDraft = (documentId: string, patch: Partial<Draft>): void => {
    setDocumentDrafts((previous) => ({
      ...previous,
      [documentId]: { ...(previous[documentId] ?? EMPTY_DRAFT), ...patch },
    }));
  };

  /**
   * One act, from the click to the outcome line.
   *
   * `request` is the transport call itself, so this function never assembles a body. On a 200 the
   * server's own `message` is the outcome line; when the body published none, the row keeps no
   * sentence instead of getting an invented one. On a refusal (404/409) the `detail` sentence is
   * drawn verbatim and nothing is re-listed, because nothing changed.
   */
  const runAct = async (
    key: string,
    request: () => Promise<{ readonly message: string | undefined }>,
    setState: (state: SupersedeRowState) => void,
    clearState: () => void,
    onSuccess: () => void,
  ): Promise<void> => {
    if (inFlight.current.has(key)) return;
    inFlight.current.add(key);
    setState({ kind: "pending" });

    try {
      const { message } = await request();
      if (message !== undefined) setState({ kind: "outcome", message });
      else clearState();
      onSuccess();
    } catch (error: unknown) {
      setState({ kind: "error", message: refusalOf(error) });
    } finally {
      inFlight.current.delete(key);
    }
  };

  const setRetireState = (relationshipId: string, state: RetireRowState): void => {
    setRetireStates((previous) => ({ ...previous, [relationshipId]: state }));
  };

  const clearRetireState = (relationshipId: string): void => {
    setRetireStates((previous) => {
      const next = { ...previous };
      delete next[relationshipId];
      return next;
    });
  };

  const setRelationshipState = (relationshipId: string, state: SupersedeRowState): void => {
    setRelationshipStates((previous) => ({ ...previous, [relationshipId]: state }));
  };

  const clearRelationshipState = (relationshipId: string): void => {
    setRelationshipStates((previous) => {
      const next = { ...previous };
      delete next[relationshipId];
      return next;
    });
  };

  const setDocumentState = (documentId: string, state: SupersedeRowState): void => {
    setDocumentStates((previous) => ({ ...previous, [documentId]: state }));
  };

  const clearDocumentState = (documentId: string): void => {
    setDocumentStates((previous) => {
      const next = { ...previous };
      delete next[documentId];
      return next;
    });
  };

  const setUpdateFile = (documentId: string, file: File | null): void => {
    setUpdateFiles((previous) => ({ ...previous, [documentId]: file }));
  };

  const setUpdateState = (documentId: string, state: SourceUpdateRowState): void => {
    setUpdateStates((previous) => ({ ...previous, [documentId]: state }));
  };

  const clearUpdateState = (documentId: string): void => {
    setUpdateStates((previous) => {
      const next = { ...previous };
      delete next[documentId];
      return next;
    });
  };

  /**
   * The retire form's first step: the local non-blank check, and then the confirmation question.
   *
   * Nothing leaves the browser here. A blank or whitespace-only field shows the local sentence and
   * the form offers no confirmation to accept, so the transport is never reached with it.
   */
  const askRetire = (relationshipId: string): void => {
    const draft = retireDrafts[relationshipId] ?? EMPTY_DRAFT;
    if (draft.reason.trim() === "" || draft.actor.trim() === "") {
      setRetireState(relationshipId, { kind: "invalid" });
      return;
    }
    setRetireState(relationshipId, { kind: "confirm" });
  };

  /** The confirmed retire: the only path that sends the request. The trimmed values are what travel. */
  const retireRelationship = async (relationshipId: string): Promise<void> => {
    const draft = retireDrafts[relationshipId] ?? EMPTY_DRAFT;
    const reason = draft.reason.trim();
    const actor = draft.actor.trim();
    if (reason === "" || actor === "") {
      setRetireState(relationshipId, { kind: "invalid" });
      return;
    }
    await runAct(
      `retire:${relationshipId}`,
      async () => {
        const result = await client.retireRelationship(stackId, relationshipId, { reason, actor });
        return { message: result.message };
      },
      (state) => setRetireState(relationshipId, state),
      () => clearRetireState(relationshipId),
      () => setRelationshipsReload((count) => count + 1),
    );
  };

  /** The relationship supersede: all three fields non-blank, checked here before anything travels. */
  const supersedeRelationship = async (relationshipId: string): Promise<void> => {
    const draft = relationshipDrafts[relationshipId] ?? EMPTY_DRAFT;
    const supersededBy = draft.supersededBy.trim();
    const reason = draft.reason.trim();
    const actor = draft.actor.trim();
    if (supersededBy === "" || reason === "" || actor === "") {
      setRelationshipState(relationshipId, { kind: "invalid" });
      return;
    }
    await runAct(
      `supersede-relationship:${relationshipId}`,
      async () => {
        const result = await client.supersedeRelationship(stackId, relationshipId, {
          supersededBy,
          reason,
          actor,
        });
        return { message: result.message };
      },
      (state) => setRelationshipState(relationshipId, state),
      () => clearRelationshipState(relationshipId),
      () => setRelationshipsReload((count) => count + 1),
    );
  };

  /** The document supersede: the same three non-blank fields against the same documents listing. */
  const supersedeDocument = async (documentId: string): Promise<void> => {
    const draft = documentDrafts[documentId] ?? EMPTY_DRAFT;
    const supersededBy = draft.supersededBy.trim();
    const reason = draft.reason.trim();
    const actor = draft.actor.trim();
    if (supersededBy === "" || reason === "" || actor === "") {
      setDocumentState(documentId, { kind: "invalid" });
      return;
    }
    await runAct(
      `supersede-document:${documentId}`,
      async () => {
        const result = await client.supersedeDocument(stackId, documentId, {
          supersededBy,
          reason,
          actor,
        });
        return { message: result.message };
      },
      (state) => setDocumentState(documentId, state),
      () => clearDocumentState(documentId),
      () => setDocumentsReload((count) => count + 1),
    );
  };

  /**
   * The source update's first step: the required file, checked here, and then the confirmation.
   *
   * Nothing leaves the browser here. With no file chosen the row shows the local sentence and
   * offers no confirmation to accept, so the transport is never reached without a file.
   */
  const askUpdateSource = (documentId: string): void => {
    const file = updateFiles[documentId] ?? null;
    if (file === null) {
      setUpdateState(documentId, { kind: "invalid" });
      return;
    }
    setUpdateState(documentId, { kind: "confirm" });
  };

  /** The confirmed source update: the only path that sends the PUT, guarded per row. */
  const updateSource = async (documentId: string): Promise<void> => {
    const file = updateFiles[documentId] ?? null;
    if (file === null) {
      setUpdateState(documentId, { kind: "invalid" });
      return;
    }
    const key = `update-source:${documentId}`;
    if (inFlight.current.has(key)) return;
    inFlight.current.add(key);
    setUpdateState(documentId, { kind: "pending" });
    try {
      const result = await client.updateDocumentSource(stackId, documentId, file);
      setUpdateState(documentId, { kind: "outcome", result });
    } catch (error: unknown) {
      setUpdateState(documentId, { kind: "error", message: sourceUpdateRefusalOf(error) });
    } finally {
      inFlight.current.delete(key);
    }
  };

  /** The relationship ids the supersede picker offers: the SAME listing, by `relationshipId`. */
  const relationshipChoices =
    relationships.kind === "ready"
      ? relationships.rows
          .map((row) => row.relationshipId)
          .filter((id): id is string => id !== undefined)
      : [];

  /** The document ids the supersede picker offers: the SAME listing, by `id`. */
  const documentChoices =
    documents.kind === "ready"
      ? documents.rows
          .map((row) => row.id)
          .filter((id): id is string => id !== undefined)
      : [];

  return (
    <section
      className="entity-overrides"
      data-testid="entity-overrides"
      aria-label={ingestText("entityOverridesTitle")}
    >
      <h3 className="jobs-panel__subtitle">{ingestText("entityOverridesTitle")}</h3>

      {/*
        THE HONEST NOTICE (S7): a visible paragraph, not a tooltip. It comes before a single
        control, because retiring is the one of the three acts that REMOVES something from what is
        served and the other two do not.
      */}
      <p className="entity-overrides__notice" data-testid="entity-overrides-honest-notice">
        {ingestText("entityOverridesHonestNotice")}
      </p>

      {/*
        THE RELATIONSHIP LISTING, and the `include_retired` toggle that decides what it asks for.
        A relationship the listing did not return is not drawn: absence is drawn as absence.
      */}
      <section
        className="entity-overrides__relationships"
        data-testid="entity-overrides-relationships"
        aria-label={ingestText("entityOverridesRelationshipsTitle")}
      >
        <h4 className="entity-overrides__heading">
          {ingestText("entityOverridesRelationshipsTitle")}
        </h4>

        <label className="jobs-panel__checkbox">
          <input
            type="checkbox"
            data-testid="entity-overrides-include-retired"
            checked={includeRetired === true}
            onChange={(event) => setIncludeRetired(event.target.checked)}
          />
          <span>{ingestText("entityOverridesIncludeRetiredLabel")}</span>
        </label>

        {relationships.kind === "loading" && (
          <p className="jobs-panel__hint" data-testid="entity-overrides-relationships-loading">
            {ingestText("entityOverridesRelationshipsLoading")}
          </p>
        )}

        {relationships.kind === "error" && (
          <p
            className="entity-overrides__notice"
            role="status"
            data-testid="entity-overrides-relationships-load-error"
          >
            {ingestText("entityOverridesRelationshipsLoadError")(relationships.message)}
          </p>
        )}

        {relationships.kind === "ready" && relationships.rows.length === 0 && (
          <p className="jobs-panel__hint" data-testid="entity-overrides-relationships-empty">
            {ingestText("entityOverridesRelationshipsEmpty")}
          </p>
        )}

        {relationships.kind === "ready" && relationships.rows.length > 0 && (
          <ul className="entity-overrides__rows">
            {relationships.rows.map((row, position) => {
              const relationshipId = row.relationshipId;
              const state = relationshipState(row);
              const labels = relationshipDisplayLabels(row);
              const active = state === "active";
              const retireDraft =
                relationshipId === undefined
                  ? EMPTY_DRAFT
                  : (retireDrafts[relationshipId] ?? EMPTY_DRAFT);
              const retireState =
                relationshipId === undefined ? undefined : retireStates[relationshipId];
              const draft =
                relationshipId === undefined
                  ? EMPTY_DRAFT
                  : (relationshipDrafts[relationshipId] ?? EMPTY_DRAFT);
              const supersedeState =
                relationshipId === undefined ? undefined : relationshipStates[relationshipId];
              const pending =
                retireState?.kind === "pending" || supersedeState?.kind === "pending";

              return (
                <li
                  key={`${relationshipId ?? "sin-relationshipId"}-${position}`}
                  className="entity-overrides__row"
                  data-testid="entity-overrides-relationship-row"
                >
                  <SpacedParts as="p" className="entity-overrides__fields">
                    {row.relationshipId !== undefined && (
                      <RelationshipField
                        field={ingestText("entityOverridesRelationshipIdLabel")}
                        value={row.relationshipId}
                      />
                    )}
                    <RelationshipField
                      field={ingestText("entityOverridesFromLabel")}
                      value={labels.from}
                    />
                    <RelationshipField
                      field={ingestText("entityOverridesToLabel")}
                      value={labels.to}
                    />
                    {row.type !== undefined && (
                      <RelationshipField
                        field={ingestText("entityOverridesTypeLabel")}
                        value={row.type}
                      />
                    )}
                    {row.polarity !== undefined && (
                      <RelationshipField
                        field={ingestText("entityOverridesPolarityLabel")}
                        value={row.polarity}
                      />
                    )}
                    {row.modality !== undefined && (
                      <RelationshipField
                        field={ingestText("entityOverridesModalityLabel")}
                        value={row.modality}
                      />
                    )}
                    <RelationshipField
                      field={ingestText("entityOverridesStateLabel")}
                      value={STATE_WORDS[state]}
                    />
                  </SpacedParts>

                  {/*
                    The controls exist ONLY for a relationship that published its id AND that the
                    wire still reports as active. A retired or superseded row is the outcome of an
                    act that already happened: its actions are HIDDEN, not disabled.
                  */}
                  {relationshipId !== undefined && active && (
                    <>
                      <form
                        className="entity-overrides__form"
                        data-testid="entity-overrides-retire-form"
                        onSubmit={(event) => {
                          event.preventDefault();
                          askRetire(relationshipId);
                        }}
                      >
                        <h5 className="entity-overrides__heading">
                          {ingestText("entityOverridesRetireRelationship")}
                        </h5>

                        <label className="jobs-panel__field">
                          <span className="jobs-panel__label">
                            {ingestText("entityOverridesReasonLabel")}
                          </span>
                          <input
                            type="text"
                            className="jobs-panel__input"
                            data-testid="entity-overrides-retire-reason"
                            value={retireDraft.reason}
                            disabled={pending}
                            onChange={(event) =>
                              patchRetireDraft(relationshipId, { reason: event.target.value })
                            }
                          />
                        </label>

                        <label className="jobs-panel__field">
                          <span className="jobs-panel__label">
                            {ingestText("entityOverridesActorLabel")}
                          </span>
                          <input
                            type="text"
                            className="jobs-panel__input"
                            data-testid="entity-overrides-retire-actor"
                            value={retireDraft.actor}
                            disabled={pending}
                            onChange={(event) =>
                              patchRetireDraft(relationshipId, { actor: event.target.value })
                            }
                          />
                        </label>

                        <button
                          type="submit"
                          className="button button--primary"
                          data-testid="entity-overrides-retire-submit"
                          disabled={pending}
                        >
                          {retireState?.kind === "pending"
                            ? ingestText("entityOverridesRetiring")
                            : ingestText("entityOverridesRetireRelationship")}
                        </button>

                        {retireState?.kind === "invalid" && (
                          <p
                            className="entity-overrides__notice"
                            role="status"
                            data-testid="entity-overrides-retire-validation"
                          >
                            {ingestText("entityOverridesRetireValidation")}
                          </p>
                        )}

                        {retireState?.kind === "confirm" && (
                          <div
                            className="entity-overrides__confirm"
                            data-testid="entity-overrides-retire-confirm"
                          >
                            <p role="status" data-testid="entity-overrides-retire-confirm-prompt">
                              {ingestText("entityOverridesRetireConfirmPrompt")}
                            </p>
                            <button
                              type="button"
                              className="button button--primary"
                              data-testid="entity-overrides-retire-confirm-button"
                              disabled={pending}
                              onClick={() => void retireRelationship(relationshipId)}
                            >
                              {ingestText("entityOverridesRetireConfirm")}
                            </button>
                            <button
                              type="button"
                              className="button"
                              data-testid="entity-overrides-retire-cancel"
                              disabled={pending}
                              onClick={() => clearRetireState(relationshipId)}
                            >
                              {ingestText("entityOverridesRetireCancel")}
                            </button>
                          </div>
                        )}

                        {retireState?.kind === "pending" && (
                          <p
                            className="entity-overrides__pending"
                            role="status"
                            data-testid="entity-overrides-retire-pending"
                          >
                            {ingestText("entityOverridesRetiring")}
                          </p>
                        )}

                        {retireState?.kind === "error" && (
                          <p
                            className="entity-overrides__notice"
                            role="status"
                            data-testid="entity-overrides-retire-error"
                          >
                            {ingestText("entityOverridesActionError")(retireState.message)}
                          </p>
                        )}

                        {retireState?.kind === "outcome" && (
                          <p
                            className="entity-overrides__outcome"
                            role="status"
                            data-testid="entity-overrides-retire-outcome"
                          >
                            {retireState.message}
                          </p>
                        )}
                      </form>

                      <form
                        className="entity-overrides__form"
                        data-testid="entity-overrides-supersede-relationship-form"
                        onSubmit={(event) => {
                          event.preventDefault();
                          void supersedeRelationship(relationshipId);
                        }}
                      >
                        <h5 className="entity-overrides__heading">
                          {ingestText("entityOverridesSupersedeRelationship")}
                        </h5>

                        <label className="jobs-panel__field">
                          <span className="jobs-panel__label">
                            {ingestText("entityOverridesSupersededByLabel")}
                          </span>
                          <select
                            className="jobs-panel__input"
                            data-testid="entity-overrides-relationship-superseded-by"
                            value={draft.supersededBy}
                            disabled={pending}
                            onChange={(event) =>
                              patchRelationshipDraft(relationshipId, {
                                supersededBy: event.target.value,
                              })
                            }
                          >
                            <option value="">
                              {ingestText("entityOverridesChooseSupersededBy")}
                            </option>
                            {relationshipChoices.map((choice) => (
                              <option key={choice} value={choice}>
                                {choice}
                              </option>
                            ))}
                          </select>
                        </label>

                        <label className="jobs-panel__field">
                          <span className="jobs-panel__label">
                            {ingestText("entityOverridesReasonLabel")}
                          </span>
                          <input
                            type="text"
                            className="jobs-panel__input"
                            data-testid="entity-overrides-supersede-relationship-reason"
                            value={draft.reason}
                            disabled={pending}
                            onChange={(event) =>
                              patchRelationshipDraft(relationshipId, {
                                reason: event.target.value,
                              })
                            }
                          />
                        </label>

                        <label className="jobs-panel__field">
                          <span className="jobs-panel__label">
                            {ingestText("entityOverridesActorLabel")}
                          </span>
                          <input
                            type="text"
                            className="jobs-panel__input"
                            data-testid="entity-overrides-supersede-relationship-actor"
                            value={draft.actor}
                            disabled={pending}
                            onChange={(event) =>
                              patchRelationshipDraft(relationshipId, {
                                actor: event.target.value,
                              })
                            }
                          />
                        </label>

                        <button
                          type="submit"
                          className="button button--primary"
                          data-testid="entity-overrides-supersede-relationship-submit"
                          disabled={pending}
                        >
                          {supersedeState?.kind === "pending"
                            ? ingestText("entityOverridesSuperseding")
                            : ingestText("entityOverridesSupersedeRelationship")}
                        </button>

                        {supersedeState?.kind === "invalid" && (
                          <p
                            className="entity-overrides__notice"
                            role="status"
                            data-testid="entity-overrides-supersede-relationship-validation"
                          >
                            {ingestText("entityOverridesSupersedeValidation")}
                          </p>
                        )}

                        {supersedeState?.kind === "pending" && (
                          <p
                            className="entity-overrides__pending"
                            role="status"
                            data-testid="entity-overrides-supersede-relationship-pending"
                          >
                            {ingestText("entityOverridesSuperseding")}
                          </p>
                        )}

                        {supersedeState?.kind === "error" && (
                          <p
                            className="entity-overrides__notice"
                            role="status"
                            data-testid="entity-overrides-supersede-relationship-error"
                          >
                            {ingestText("entityOverridesActionError")(supersedeState.message)}
                          </p>
                        )}

                        {supersedeState?.kind === "outcome" && (
                          <p
                            className="entity-overrides__outcome"
                            role="status"
                            data-testid="entity-overrides-supersede-relationship-outcome"
                          >
                            {supersedeState.message}
                          </p>
                        )}
                      </form>
                    </>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </section>

      {/*
        THE DOCUMENT LISTING: the Stack's source documents, each with the supersede form. The
        picker is the SAME listing, so the two documents an act relates are both on this screen.
      */}
      <section
        className="entity-overrides__documents"
        data-testid="entity-overrides-documents"
        aria-label={ingestText("entityOverridesDocumentsTitle")}
      >
        <h4 className="entity-overrides__heading">{ingestText("entityOverridesDocumentsTitle")}</h4>

        {documents.kind === "loading" && (
          <p className="jobs-panel__hint" data-testid="entity-overrides-documents-loading">
            {ingestText("entityOverridesDocumentsLoading")}
          </p>
        )}

        {documents.kind === "error" && (
          <p
            className="entity-overrides__notice"
            role="status"
            data-testid="entity-overrides-documents-load-error"
          >
            {ingestText("entityOverridesDocumentsLoadError")(documents.message)}
          </p>
        )}

        {documents.kind === "ready" && documents.rows.length === 0 && (
          <p className="jobs-panel__hint" data-testid="entity-overrides-documents-empty">
            {ingestText("entityOverridesDocumentsEmpty")}
          </p>
        )}

        {documents.kind === "ready" && documents.rows.length > 0 && (
          <ul className="entity-overrides__rows">
            {documents.rows.map((row, position) => {
              const documentId = row.id;
              const draft =
                documentId === undefined
                  ? EMPTY_DRAFT
                  : (documentDrafts[documentId] ?? EMPTY_DRAFT);
              const rowState =
                documentId === undefined ? undefined : documentStates[documentId];
              const pending = rowState?.kind === "pending";
              const updateState =
                documentId === undefined ? undefined : updateStates[documentId];
              const updatePending = updateState?.kind === "pending";

              return (
                <li
                  key={`${documentId ?? "sin-id"}-${position}`}
                  className="entity-overrides__row"
                  data-testid="entity-overrides-document-row"
                >
                  <SpacedParts as="p" className="entity-overrides__fields">
                    {row.filename !== undefined && (
                      <DocumentField
                        field={ingestText("entityOverridesFilenameLabel")}
                        value={row.filename}
                      />
                    )}
                    {row.id !== undefined && (
                      <DocumentField
                        field={ingestText("entityOverridesDocumentIdLabel")}
                        value={row.id}
                      />
                    )}
                  </SpacedParts>

                  {documentId !== undefined && (
                    <form
                      className="entity-overrides__form"
                      data-testid="entity-overrides-supersede-document-form"
                      onSubmit={(event) => {
                        event.preventDefault();
                        void supersedeDocument(documentId);
                      }}
                    >
                      <h5 className="entity-overrides__heading">
                        {ingestText("entityOverridesSupersedeDocument")}
                      </h5>

                      <label className="jobs-panel__field">
                        <span className="jobs-panel__label">
                          {ingestText("entityOverridesSupersededByLabel")}
                        </span>
                        <select
                          className="jobs-panel__input"
                          data-testid="entity-overrides-document-superseded-by"
                          value={draft.supersededBy}
                          disabled={pending}
                          onChange={(event) =>
                            patchDocumentDraft(documentId, { supersededBy: event.target.value })
                          }
                        >
                          <option value="">{ingestText("entityOverridesChooseSupersededBy")}</option>
                          {documentChoices.map((choice) => (
                            <option key={choice} value={choice}>
                              {choice}
                            </option>
                          ))}
                        </select>
                      </label>

                      <label className="jobs-panel__field">
                        <span className="jobs-panel__label">
                          {ingestText("entityOverridesReasonLabel")}
                        </span>
                        <input
                          type="text"
                          className="jobs-panel__input"
                          data-testid="entity-overrides-supersede-document-reason"
                          value={draft.reason}
                          disabled={pending}
                          onChange={(event) =>
                            patchDocumentDraft(documentId, { reason: event.target.value })
                          }
                        />
                      </label>

                      <label className="jobs-panel__field">
                        <span className="jobs-panel__label">
                          {ingestText("entityOverridesActorLabel")}
                        </span>
                        <input
                          type="text"
                          className="jobs-panel__input"
                          data-testid="entity-overrides-supersede-document-actor"
                          value={draft.actor}
                          disabled={pending}
                          onChange={(event) =>
                            patchDocumentDraft(documentId, { actor: event.target.value })
                          }
                        />
                      </label>

                      <button
                        type="submit"
                        className="button button--primary"
                        data-testid="entity-overrides-supersede-document-submit"
                        disabled={pending}
                      >
                        {pending
                          ? ingestText("entityOverridesSuperseding")
                          : ingestText("entityOverridesSupersedeDocument")}
                      </button>

                      {rowState?.kind === "invalid" && (
                        <p
                          className="entity-overrides__notice"
                          role="status"
                          data-testid="entity-overrides-supersede-document-validation"
                        >
                          {ingestText("entityOverridesSupersedeValidation")}
                        </p>
                      )}

                      {rowState?.kind === "pending" && (
                        <p
                          className="entity-overrides__pending"
                          role="status"
                          data-testid="entity-overrides-supersede-document-pending"
                        >
                          {ingestText("entityOverridesSuperseding")}
                        </p>
                      )}

                      {rowState?.kind === "error" && (
                        <p
                          className="entity-overrides__notice"
                          role="status"
                          data-testid="entity-overrides-supersede-document-error"
                        >
                          {ingestText("entityOverridesActionError")(rowState.message)}
                        </p>
                      )}

                      {rowState?.kind === "outcome" && (
                        <p
                          className="entity-overrides__outcome"
                          role="status"
                          data-testid="entity-overrides-supersede-document-outcome"
                        >
                          {rowState.message}
                        </p>
                      )}
                    </form>
                  )}

                  {documentId !== undefined && (
                    <form
                      className="entity-overrides__form"
                      data-testid="entity-overrides-update-form"
                      onSubmit={(event) => {
                        event.preventDefault();
                        askUpdateSource(documentId);
                      }}
                    >
                      <h5 className="entity-overrides__heading">
                        {ingestText("entityOverridesUpdateSource")}
                      </h5>

                      {/*
                        THE RETIRED-EDGES NOTICE (S14): always visible inside the row's update
                        section, never a tooltip. It is the surviving clause of the S7 notice -
                        whatever the result's state, the retired edge stops being served.
                      */}
                      <p
                        className="entity-overrides__notice"
                        data-testid="entity-overrides-update-retired-edges-notice"
                      >
                        {ingestText("entityOverridesUpdateRetiredEdgesNotice")}
                      </p>

                      <label className="jobs-panel__field">
                        <span className="jobs-panel__label">
                          {ingestText("entityOverridesUpdateFileLabel")}
                        </span>
                        <input
                          type="file"
                          className="jobs-panel__input"
                          data-testid="entity-overrides-update-file"
                          disabled={updatePending}
                          onChange={(event) =>
                            setUpdateFile(documentId, event.target.files?.[0] ?? null)
                          }
                        />
                      </label>

                      <button
                        type="submit"
                        className="button button--primary"
                        data-testid="entity-overrides-update-submit"
                        disabled={updatePending}
                      >
                        {updatePending
                          ? ingestText("entityOverridesUpdating")
                          : ingestText("entityOverridesUpdateSource")}
                      </button>

                      {updateState?.kind === "invalid" && (
                        <p
                          className="entity-overrides__notice"
                          role="status"
                          data-testid="entity-overrides-update-validation"
                        >
                          {ingestText("entityOverridesUpdateFileRequired")}
                        </p>
                      )}

                      {updateState?.kind === "confirm" && (
                        <div
                          className="entity-overrides__confirm"
                          data-testid="entity-overrides-update-confirm"
                        >
                          <p role="status" data-testid="entity-overrides-update-confirm-prompt">
                            {ingestText("entityOverridesUpdateConfirmPrompt")}
                          </p>
                          <button
                            type="button"
                            className="button button--primary"
                            data-testid="entity-overrides-update-confirm-button"
                            disabled={updatePending}
                            onClick={() => void updateSource(documentId)}
                          >
                            {ingestText("entityOverridesUpdateConfirm")}
                          </button>
                          <button
                            type="button"
                            className="button"
                            data-testid="entity-overrides-update-cancel"
                            disabled={updatePending}
                            onClick={() => clearUpdateState(documentId)}
                          >
                            {ingestText("entityOverridesUpdateCancel")}
                          </button>
                        </div>
                      )}

                      {updateState?.kind === "pending" && (
                        <p
                          className="entity-overrides__pending"
                          role="status"
                          data-testid="entity-overrides-update-pending"
                        >
                          {ingestText("entityOverridesUpdating")}
                        </p>
                      )}

                      {updateState?.kind === "error" && (
                        <p
                          className="entity-overrides__notice"
                          role="status"
                          data-testid="entity-overrides-update-error"
                        >
                          {updateState.message}
                        </p>
                      )}

                      {updateState?.kind === "outcome" && (
                        <div
                          className="entity-overrides__outcome"
                          data-testid="entity-overrides-update-outcome"
                        >
                          <SpacedParts as="p" className="entity-overrides__fields">
                            <UpdateResultField
                              field={ingestText("entityOverridesUpdateSourceHashLabel")}
                              value={updateState.result.sourceHash}
                            />
                            <UpdateResultField
                              field={ingestText("entityOverridesUpdateChunksLabel")}
                              value={String(updateState.result.chunks)}
                            />
                          </SpacedParts>

                          {updateState.result.retiredEdges.length === 0 ? (
                            <p data-testid="entity-overrides-update-no-retired-edges">
                              {ingestText("entityOverridesUpdateNoRetiredEdges")}
                            </p>
                          ) : (
                            <div data-testid="entity-overrides-update-retired-edges">
                              <p>{ingestText("entityOverridesUpdateRetiredEdgesLabel")}</p>
                              <ul className="entity-overrides__rows">
                                {updateState.result.retiredEdges.map((edge, position) => (
                                  <li
                                    key={`${edge.from}-${edge.to}-${edge.type}-${position}`}
                                    className="entity-overrides__row"
                                    data-testid="entity-overrides-update-retired-edge"
                                  >
                                    <SpacedParts as="p" className="entity-overrides__fields">
                                      <RetiredEdgeField
                                        field={ingestText("entityOverridesFromLabel")}
                                        value={edge.from}
                                      />
                                      <RetiredEdgeField
                                        field={ingestText("entityOverridesToLabel")}
                                        value={edge.to}
                                      />
                                      <RetiredEdgeField
                                        field={ingestText("entityOverridesTypeLabel")}
                                        value={edge.type}
                                      />
                                      <RetiredEdgeField
                                        field={ingestText("entityOverridesPolarityLabel")}
                                        value={
                                          edge.polarity ??
                                          ingestText("entityOverridesUpdateEmptyValue")
                                        }
                                      />
                                      <RetiredEdgeField
                                        field={ingestText("entityOverridesModalityLabel")}
                                        value={
                                          edge.modality ??
                                          ingestText("entityOverridesUpdateEmptyValue")
                                        }
                                      />
                                    </SpacedParts>
                                  </li>
                                ))}
                              </ul>
                            </div>
                          )}

                          {/*
                            THE PER-STATE SENTENCE (S14), shown AFTER the result. The wording is
                            dispatched by `ingest-texts.ts` from the result's own state: this
                            component branches on no state token and chooses no sentence.
                          */}
                          <p
                            className="entity-overrides__outcome"
                            role="status"
                            data-testid="entity-overrides-update-wiki-state"
                          >
                            {entityOverridesUpdateWikiStateMessage(
                              updateState.result.wikiSource,
                            )}
                          </p>
                        </div>
                      )}
                    </form>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </section>
  );
}
