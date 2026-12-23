/**
 * @file src/components/entity-overrides.tsx
 * @description The entity-override surface (S6/S7, restructured by s6-panel-ux): the Stack's
 * source-document listing with the «Actualizar fuente» action visible in every row, and — behind
 * an «Acciones avanzadas» disclosure that starts CLOSED — the Stack's relationship listing with
 * the «Retirar la relación» action.
 *
 * ## Why this is a sibling component and not a change inside `IngestJobView`
 *
 * `IngestJobView`'s contradictions block is INERT by design: it draws what one job's compile
 * reported and carries no control at all, and `ingest-lint-view.test.tsx` pins that absence.
 * Retiring an entity or updating a document source is a DIFFERENT surface, scoped to a STACK and
 * not to a job, so it lives here — a new component receiving the session's own client and the
 * link's Stack as REQUIRED props, mounted as a sibling of `ContradictionActions` beside the ingest
 * panels.
 *
 * ## The default panel: documents first, «Actualizar fuente» in the row (S2/S5/S18)
 *
 * The documents section renders immediately after the panel heading, and every document row
 * carries its own «Actualizar fuente» button — visible without opening, toggling or searching for
 * anything. Its one-line micro-explanation (`entity-overrides-update-source-hint`) sits beside the
 * documents list and is on screen with the panel. Everything else lives behind the disclosure.
 *
 * ## «Acciones avanzadas»: an accessible disclosure that renders NOTHING while closed (S19/S22)
 *
 * The toggle is a real button with `aria-expanded` and `aria-controls`, and the content container
 * is CONDITIONALLY RENDERED — not hidden with CSS — so a closed panel carries no relationship row,
 * no checkbox and no advanced copy in the DOM at all. The relationship listing itself still loads
 * at mount while the disclosure is closed, so opening it emits NO new request.
 *
 * ## One shared form per list, ALWAYS outside the rows (S4/S5/S15)
 *
 * A row button only OPENS its list's single shared form and marks the chosen target; nothing is
 * created per row. The shared relationship form is prefilled with the chosen relationship
 * (`from -> to · type · estado`) and the shared document form with the chosen document
 * (`filename · id`), both drawn through `entity-overrides-shared-form-target`, and every action
 * field and state line of the old per-row forms keeps its own data-testid inside the shared form.
 * No `<form>` is ever nested in a row.
 *
 * ## No supersede UI in this panel (S23-S25/S27)
 *
 * This surface offers exactly two acts: «Actualizar fuente» on a document and «Retirar la
 * relación» on a relationship. There is no supersede button, form, `supersededBy` field or label
 * anywhere in it. The supersede transport methods (`ApiClient.supersedeRelationship`,
 * `ApiClient.supersedeDocument`) stay exported in `web/src/lib/api.ts` with their tests, reserved
 * for a future UI, and the BFF, backend and MCP routes stay untouched — they are simply no longer
 * offered here. The derived state still carries the `superseded` word: the wire can still report a
 * superseded row, and its badge is drawn as data with no action offered on it.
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
 * its row as data and nothing else. And an action is HIDDEN — not disabled — on a relationship row
 * that is already `retired` or `superseded`: those rows are the outcome of an act that already
 * happened, and offering the same act again would invite a request the server can only refuse.
 *
 * ## Locally blank is never sent, and a retire is confirmed first
 *
 * Every act requires all of its fields non-blank after trimming (`reason` + `actor` for a retire;
 * a chosen `file` for a source update). The form checks that BEFORE anything leaves the browser:
 * a missing field shows the local sentence and issues NO request — letting the backend answer 422
 * would turn a field the reader forgot into a server refusal about the same form. Retiring is the
 * act that REMOVES the relationship from what is served, so it also has a confirmation step: the
 * first click only asks, and only the confirmation sends the request.
 *
 * ## `include_retired` starts at `false` and always travels explicitly (S12)
 *
 * The upstream default is `true`, so the listing of a mount names its choice instead of leaning on
 * the backend's default: `include_retired=false`. The checkbox starts UNCHECKED, and every flip
 * states the new value — `include_retired=true` when it is on and `include_retired=false` when it
 * is off. Nothing else about that request changes: same path, same method.
 *
 * ## The list controls are derived from the loaded rows (S13/S14/S29)
 *
 * The counter counts the active and retired rows through `relationshipState`, the type filter
 * offers "todos" plus the distinct `type` tokens the rows actually carry (never
 * `KNOWN_RELATIONSHIP_TYPES`), and the state filter offers "todos" plus the three derived states.
 * The text search matches case-insensitive substrings over `fromLabel`, `toLabel`, `type` and
 * `relationshipId` ONLY — a null or absent field matches nothing and is never replaced by an
 * entity id — and the three filters compose with AND. The list renders 25 filtered rows at a time
 * with a shown/total counter beside the «Mostrar más» button; the button is not rendered once
 * every filtered row is on screen, and any change of the search, a filter, `include_retired` or a
 * re-listing resets the page to 25. None of these controls issues a request of its own.
 *
 * ## Nothing is invented, and every explanation is text on screen
 *
 * A field the payload did not publish has no element here; an outcome line is the server's own
 * `message`, and a 404 or 409 keeps its `detail` sentence verbatim. Every visible sentence comes
 * from `ingestText` and lives in `web/src/lib/ingest-texts.ts` — the component hardcodes no copy
 * at all. The micro-explanations are visible one-line paragraphs with their own data-testid, not
 * tooltips: retiring is the act that removes the relationship from what is served, and updating a
 * source replaces the document's content and retires the edges the new content no longer supports.
 *
 * ## The source update (S6/S7/S13-S15): file required, confirmed, and a per-state copy
 *
 * The shared document form refuses locally — with ZERO requests — when no file was chosen, and its
 * confirmation step states what the act does before anything travels: it REPLACES the bytes at the
 * same id and RETIRES the edges the new content no longer supports, irreversibly (graph_events is
 * append-only). The 200 is drawn as data (sourceHash, chunks and the retired edges, or "sin
 * aristas retiradas"), the failure as the sentence of its own code.
 *
 * Two lines carry the copy the result earns: the surviving clause of the retired-edges notice is
 * ALWAYS visible inside the update form (the retired edges stop being served whatever happens),
 * and after a successful result the tri-state line is dispatched by `ingest-texts.ts` from the
 * result's own state — this component branches on no state token and decides no wording. The
 * surface sends NO compile request: the sentence names the existing `Recompilar` control, and the
 * reader presses it.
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

/**
 * The last request of the shared retire form.
 *
 * `confirm` is the step between the click and the request: the fields passed the local check and
 * the question is on screen, and nothing has been sent yet.
 */
type RetireFormState =
  | { kind: "invalid" }
  | { kind: "confirm" }
  | { kind: "pending" }
  | { kind: "error"; message: string }
  | { kind: "outcome"; message: string };

/**
 * The last submit of the source update in the shared document form.
 *
 * `confirm` is the step between the submit and the request: a file was chosen, the warning is on
 * screen and NOTHING has been sent yet. `outcome` carries the parsed 200 because the form draws
 * `sourceHash`, `chunks` and the retired edges rather than one sentence.
 */
type SourceUpdateFormState =
  | { kind: "invalid" }
  | { kind: "confirm" }
  | { kind: "pending" }
  | { kind: "error"; message: string }
  | { kind: "outcome"; result: DocumentSourceUpdateResult };

/** The relationship the shared retire form is prefilled with. Nothing is chosen for anybody. */
interface RetireTarget {
  readonly relationshipId: string;
  readonly from: string;
  readonly to: string;
  readonly type: string | undefined;
  readonly state: RelationshipState;
}

/** The document the shared source-update form is prefilled with. */
interface UpdateTarget {
  readonly documentId: string;
  readonly filename: string | undefined;
}

/** The retire form's two fields, as the reader has filled them so far. Nothing is prefilled. */
interface RetireDraft {
  readonly reason: string;
  readonly actor: string;
}

const EMPTY_RETIRE_DRAFT: RetireDraft = { reason: "", actor: "" };

/**
 * The word each derived state renders as, read once from the texts module.
 *
 * A table rather than a `switch` at the row: the three states are the closed set the tolerant
 * helper can answer, and a fourth one is a compile error here instead of a missing word on screen.
 * `superseded` stays in the table: the wire may still report a superseded row, even though this
 * panel no longer offers a supersede act.
 */
const STATE_WORDS: Readonly<Record<RelationshipState, string>> = {
  active: ingestText("entityOverridesStateActive"),
  retired: ingestText("entityOverridesStateRetired"),
  superseded: ingestText("entityOverridesStateSuperseded"),
};

/** The three derived states, in the order the state filter offers them (S14). */
const RELATIONSHIP_STATES: readonly RelationshipState[] = ["active", "retired", "superseded"];

/** How many filtered relationship rows one page renders (S13); «Mostrar más» appends this many. */
const RELATIONSHIP_PAGE_SIZE = 25;

/**
 * One searchable field of a row, or nothing at all.
 *
 * A null or absent field is not a match and is never replaced by another field: the search reads
 * exactly `fromLabel`, `toLabel`, `type` and `relationshipId` (S14).
 */
function searchable(value: string | null | undefined): readonly string[] {
  return typeof value === "string" && value !== "" ? [value] : [];
}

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

/**
 * The relationship's own identity, in a monospace copyable element.
 *
 * The label stays part of the same field so the compact line still reads `relationshipId: <id>`,
 * while the `<code>` holds ONLY the id: the part a reader copies.
 */
function RelationshipIdField({ value }: { value: string }): ReactElement {
  const field = ingestText("entityOverridesRelationshipIdLabel");
  return (
    <span
      className="entity-overrides__field"
      data-testid="entity-overrides-relationship-field"
      data-field={field}
    >
      {ingestText("entityOverridesFieldLabel")(field)}
      <code className="entity-overrides__id">{value}</code>
    </span>
  );
}

/** The derived state as a badge: the word the state renders as, never a guessed one. */
function RelationshipStateBadge({ state }: { state: RelationshipState }): ReactElement {
  return (
    <span
      className="entity-overrides__field entity-overrides__badge"
      data-testid="entity-overrides-relationship-field"
      data-field={ingestText("entityOverridesStateLabel")}
      data-state={state}
    >
      {ingestText("entityOverridesFieldRow")(
        ingestText("entityOverridesStateLabel"),
        STATE_WORDS[state],
      )}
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
   * The `include_retired` choice (S12): `false` at mount, because the upstream default is `true`.
   *
   * The choice is stated on every listing — `include_retired=false` at mount and after a flip
   * back off, `include_retired=true` after a flip on — and never left to the backend's default.
   */
  const [includeRetired, setIncludeRetired] = useState<boolean>(false);
  /** The list controls (S13/S14): what the reader typed or chose, and how many rows are shown. */
  const [search, setSearch] = useState("");
  const [typeFilter, setTypeFilter] = useState("");
  const [stateFilter, setStateFilter] = useState<"" | RelationshipState>("");
  const [visibleCount, setVisibleCount] = useState(RELATIONSHIP_PAGE_SIZE);
  /** «Acciones avanzadas»: CLOSED by default, and its content is not in the DOM while closed. */
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [relationships, setRelationships] = useState<ListPhase<StackRelationship>>({
    kind: "loading",
  });
  const [documents, setDocuments] = useState<ListPhase<SourceDocument>>({ kind: "loading" });
  /** Bumped by a successful act of each listing, so what is on screen is what the server now holds. */
  const [relationshipsReload, setRelationshipsReload] = useState(0);
  const [documentsReload, setDocumentsReload] = useState(0);

  /** The ONE shared retire form: its target, its two fields and the last request it made. */
  const [retireTarget, setRetireTarget] = useState<RetireTarget | null>(null);
  const [retireDraft, setRetireDraft] = useState<RetireDraft>(EMPTY_RETIRE_DRAFT);
  const [retireState, setRetireState] = useState<RetireFormState | undefined>(undefined);

  /** The ONE shared source-update form: its target, the chosen file and the last submit. */
  const [updateTarget, setUpdateTarget] = useState<UpdateTarget | null>(null);
  const [updateFile, setUpdateFile] = useState<File | null>(null);
  const [updateState, setUpdateState] = useState<SourceUpdateFormState | undefined>(undefined);

  /**
   * The in-flight guard, as a ref and not as the rendered state.
   *
   * A second click can arrive before the disabled state has been painted, and "one click is one
   * request" has to hold at the moment of the click. Keyed per action and per chosen row.
   */
  const inFlight = useRef<Set<string>>(new Set());

  /*
   * The relationship listing: on mount, on every toggle flip and after every successful act.
   * It mounts WITH the panel, not with the disclosure, so opening «Acciones avanzadas» emits no
   * request of its own. Every answer restarts the page at its first 25 rows (S13/S29).
   */
  useEffect(() => {
    let cancelled = false;
    client.listRelationships(stackId, includeRetired).then(
      (rows) => {
        if (!cancelled) {
          setVisibleCount(RELATIONSHIP_PAGE_SIZE);
          setRelationships({ kind: "ready", rows });
        }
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

  /**
   * One act, from the click to the outcome line.
   *
   * `request` is the transport call itself, so this function never assembles a body. On a 200 the
   * server's own `message` is the outcome line; when the body published none, the form keeps no
   * sentence instead of getting an invented one. On a refusal (404/409) the `detail` sentence is
   * drawn verbatim and nothing is re-listed, because nothing changed.
   */
  const runAct = async (
    key: string,
    request: () => Promise<{ readonly message: string | undefined }>,
    setState: (state: RetireFormState) => void,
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

  /**
   * Opens the shared retire form on the relationship a row's button chose.
   *
   * The button carries the row's own snapshot, so the prefill line is the row the reader clicked
   * even if a later listing changes what is on screen. A new target starts with empty fields and
   * no previous state: nothing is prefilled for anybody.
   */
  const openRetireForm = (row: StackRelationship): void => {
    const relationshipId = row.relationshipId;
    if (relationshipId === undefined) return;
    const labels = relationshipDisplayLabels(row);
    setRetireTarget({
      relationshipId,
      from: labels.from,
      to: labels.to,
      type: row.type,
      state: relationshipState(row),
    });
    setRetireDraft(EMPTY_RETIRE_DRAFT);
    setRetireState(undefined);
  };

  /** Closes the shared retire form: whatever it showed is gone and nothing is sent. */
  const closeRetireForm = (): void => {
    setRetireTarget(null);
    setRetireDraft(EMPTY_RETIRE_DRAFT);
    setRetireState(undefined);
  };

  /**
   * The retire form's first step: the local non-blank check, and then the confirmation question.
   *
   * Nothing leaves the browser here. A blank or whitespace-only field shows the local sentence and
   * the form offers no confirmation to accept, so the transport is never reached with it.
   */
  const askRetire = (): void => {
    if (retireTarget === null) return;
    if (retireDraft.reason.trim() === "" || retireDraft.actor.trim() === "") {
      setRetireState({ kind: "invalid" });
      return;
    }
    setRetireState({ kind: "confirm" });
  };

  /** The confirmed retire: the only path that sends the request. The trimmed values are what travel. */
  const retireRelationship = async (): Promise<void> => {
    if (retireTarget === null) return;
    const relationshipId = retireTarget.relationshipId;
    const reason = retireDraft.reason.trim();
    const actor = retireDraft.actor.trim();
    if (reason === "" || actor === "") {
      setRetireState({ kind: "invalid" });
      return;
    }
    await runAct(
      `retire:${relationshipId}`,
      async () => {
        const result = await client.retireRelationship(stackId, relationshipId, { reason, actor });
        return { message: result.message };
      },
      (state) => setRetireState(state),
      () => setRetireState(undefined),
      () => setRelationshipsReload((count) => count + 1),
    );
  };

  /** Opens the shared source-update form on the document a row's button chose. */
  const openUpdateForm = (row: SourceDocument): void => {
    if (row.id === undefined) return;
    setUpdateTarget({ documentId: row.id, filename: row.filename });
    setUpdateFile(null);
    setUpdateState(undefined);
  };

  /** Closes the shared source-update form: the chosen file and the last outcome are gone. */
  const closeUpdateForm = (): void => {
    setUpdateTarget(null);
    setUpdateFile(null);
    setUpdateState(undefined);
  };

  /**
   * The source update's first step: the required file, checked here, and then the confirmation.
   *
   * Nothing leaves the browser here. With no file chosen the form shows the local sentence and
   * offers no confirmation to accept, so the transport is never reached without a file.
   */
  const askUpdateSource = (): void => {
    if (updateTarget === null) return;
    if (updateFile === null) {
      setUpdateState({ kind: "invalid" });
      return;
    }
    setUpdateState({ kind: "confirm" });
  };

  /** The confirmed source update: the only path that sends the PUT, guarded per chosen document. */
  const updateSource = async (): Promise<void> => {
    if (updateTarget === null) return;
    const file = updateFile;
    if (file === null) {
      setUpdateState({ kind: "invalid" });
      return;
    }
    const documentId = updateTarget.documentId;
    const key = `update-source:${documentId}`;
    if (inFlight.current.has(key)) return;
    inFlight.current.add(key);
    setUpdateState({ kind: "pending" });
    try {
      const result = await client.updateDocumentSource(stackId, documentId, file);
      setUpdateState({ kind: "outcome", result });
    } catch (error: unknown) {
      setUpdateState({ kind: "error", message: sourceUpdateRefusalOf(error) });
    } finally {
      inFlight.current.delete(key);
    }
  };

  /** The shared retire form's pending flag: while its request is out, its controls are disabled. */
  const retirePending = retireState?.kind === "pending";
  /** The shared update form's pending flag: while the PUT is out, its controls are disabled. */
  const updatePending = updateState?.kind === "pending";

  /**
   * Every list control resets the page (S13/S29): a changed view starts again at the first 25 rows.
   * None of these handlers issues a request, except the include_retired flip which re-lists.
   */
  const changeSearch = (value: string): void => {
    setSearch(value);
    setVisibleCount(RELATIONSHIP_PAGE_SIZE);
  };
  const changeTypeFilter = (value: string): void => {
    setTypeFilter(value);
    setVisibleCount(RELATIONSHIP_PAGE_SIZE);
  };
  const changeStateFilter = (value: "" | RelationshipState): void => {
    setStateFilter(value);
    setVisibleCount(RELATIONSHIP_PAGE_SIZE);
  };
  const changeIncludeRetired = (checked: boolean): void => {
    setIncludeRetired(checked);
    setVisibleCount(RELATIONSHIP_PAGE_SIZE);
  };

  /** The rows the relationship listing returned; nothing else feeds the counter, filters or pages. */
  const loadedRelationships: readonly StackRelationship[] =
    relationships.kind === "ready" ? relationships.rows : [];
  /** The derived state of each loaded row, read once per render through the tolerant helper. */
  const loadedStates: readonly RelationshipState[] = loadedRelationships.map((row) =>
    relationshipState(row),
  );
  /** The counter (S14): active and retired rows; a superseded row counts as neither. */
  const activeCount = loadedStates.filter((state) => state === "active").length;
  const retiredCount = loadedStates.filter((state) => state === "retired").length;
  /**
   * The type filter's options (S14): the distinct `type` tokens the loaded rows carry, sorted.
   * `KNOWN_RELATIONSHIP_TYPES` is a styling hint and is never consulted here.
   */
  const typeOptions = [
    ...new Set(loadedRelationships.flatMap((row) => searchable(row.type))),
  ].sort();
  /** The search needle: trimmed and lowercased once, so every field is compared case-insensitively. */
  const needle = search.trim().toLowerCase();
  /** The filters, composed with AND over the loaded rows (S14). */
  const filteredRelationships = loadedRelationships.filter((row, index) => {
    if (stateFilter !== "" && loadedStates[index] !== stateFilter) return false;
    if (typeFilter !== "" && row.type !== typeFilter) return false;
    if (needle === "") return true;
    return [
      ...searchable(row.fromLabel),
      ...searchable(row.toLabel),
      ...searchable(row.type),
      ...searchable(row.relationshipId),
    ].some((value) => value.toLowerCase().includes(needle));
  });
  /** The page (S13/S29): at most `visibleCount` filtered rows, and whether more remain. */
  const shownRelationships = filteredRelationships.slice(0, visibleCount);
  const hasMoreRelationships = filteredRelationships.length > visibleCount;

  return (
    <section
      className="entity-overrides"
      data-testid="entity-overrides"
      aria-label={ingestText("entityOverridesTitle")}
    >
      <h3 className="jobs-panel__subtitle">{ingestText("entityOverridesTitle")}</h3>

      {/*
        THE DOCUMENT LISTING (S2/S5/S18): first, immediately after the heading, with «Actualizar
        fuente» visible in every row. A document the listing did not return is not drawn.
      */}
      <section
        className="entity-overrides__documents"
        data-testid="entity-overrides-documents"
        aria-label={ingestText("entityOverridesDocumentsTitle")}
      >
        <h4 className="entity-overrides__heading">{ingestText("entityOverridesDocumentsTitle")}</h4>

        {/*
          THE «Actualizar fuente» MICRO-EXPLANATION (S20/S26): one visible line beside the
          documents actions, on screen with nothing opened, never a tooltip.
        */}
        <p className="jobs-panel__hint" data-testid="entity-overrides-update-source-hint">
          {ingestText("entityOverridesUpdateSourceHint")}
        </p>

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

                  {/*
                    THE ROW'S ONE CONTROL: it only OPENS the shared form below the list. It is
                    hidden — not disabled — on a document that published no id, because a source
                    update travels by id.
                  */}
                  {documentId !== undefined && (
                    <button
                      type="button"
                      className="button"
                      data-testid="entity-overrides-update-source-open"
                      aria-expanded={updateTarget?.documentId === documentId}
                      onClick={() => openUpdateForm(row)}
                    >
                      {ingestText("entityOverridesUpdateSource")}
                    </button>
                  )}
                </li>
              );
            })}
          </ul>
        )}

        {/*
          THE ONE SHARED SOURCE-UPDATE FORM (S5/S15): rendered once, below the list and outside
          every row, and only when a row's «Actualizar fuente» button opened it. Its target line
          names the chosen document, and every field and state line keeps its old data-testid.
        */}
        {updateTarget !== null && (
          <div
            key={updateTarget.documentId}
            className="entity-overrides__shared-form"
            data-testid="entity-overrides-document-shared-form"
          >
            <form
              className="entity-overrides__form"
              data-testid="entity-overrides-update-form"
              onSubmit={(event) => {
                event.preventDefault();
                askUpdateSource();
              }}
            >
              <h5 className="entity-overrides__heading">
                {ingestText("entityOverridesUpdateSource")}
              </h5>

              <p className="jobs-panel__hint" data-testid="entity-overrides-shared-form-target">
                {ingestText("entityOverridesSharedDocumentTarget")(
                  updateTarget.filename ?? ingestText("entityOverridesUpdateEmptyValue"),
                  updateTarget.documentId,
                )}
              </p>

              {/*
                THE RETIRED-EDGES NOTICE (S14): always visible inside the update form, never a
                tooltip. It is the surviving clause of the S7 notice - whatever the result's
                state, the retired edge stops being served.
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
                  onChange={(event) => setUpdateFile(event.target.files?.[0] ?? null)}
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
                    onClick={() => void updateSource()}
                  >
                    {ingestText("entityOverridesUpdateConfirm")}
                  </button>
                  <button
                    type="button"
                    className="button"
                    data-testid="entity-overrides-update-cancel"
                    disabled={updatePending}
                    onClick={() => setUpdateState(undefined)}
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
                                  edge.polarity ?? ingestText("entityOverridesUpdateEmptyValue")
                                }
                              />
                              <RetiredEdgeField
                                field={ingestText("entityOverridesModalityLabel")}
                                value={
                                  edge.modality ?? ingestText("entityOverridesUpdateEmptyValue")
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
                    dispatched by `ingest-texts.ts` from the result's own state: this component
                    branches on no state token and chooses no sentence.
                  */}
                  <p
                    className="entity-overrides__outcome"
                    role="status"
                    data-testid="entity-overrides-update-wiki-state"
                  >
                    {entityOverridesUpdateWikiStateMessage(updateState.result.wikiSource)}
                  </p>
                </div>
              )}

              <button
                type="button"
                className="button"
                data-testid="entity-overrides-update-form-close"
                disabled={updatePending}
                onClick={closeUpdateForm}
              >
                {ingestText("entityOverridesUpdateCancel")}
              </button>
            </form>
          </div>
        )}
      </section>

      {/*
        «ACCIONES AVANZADAS» (S19/S22): an accessible disclosure, CLOSED by default. The content
        container is rendered only while open, so a closed panel carries no relationship row, no
        checkbox and no advanced copy in the DOM at all.
      */}
      <button
        type="button"
        className="button entity-overrides__toggle"
        data-testid="entity-overrides-advanced-toggle"
        aria-expanded={advancedOpen}
        aria-controls="entity-overrides-advanced-content"
        onClick={() => setAdvancedOpen((open) => !open)}
      >
        {ingestText("entityOverridesAdvancedToggle")}
      </button>

      {advancedOpen && (
        <div
          className="entity-overrides__advanced"
          id="entity-overrides-advanced-content"
          data-testid="entity-overrides-advanced-content"
        >
          {/*
            THE RELATIONSHIP LISTING (S4/S19/S24/S25): the ONLY content of the disclosure, with
            the `include_retired` toggle that decides what it asked for. Every row is ONE compact
            line carrying no form; its single «Retirar la relación» button opens the shared form.
          */}
          <section
            className="entity-overrides__relationships"
            data-testid="entity-overrides-relationships"
            aria-label={ingestText("entityOverridesRelationshipsTitle")}
          >
            <h4 className="entity-overrides__heading" data-testid="entity-overrides-relationships-title">
              {ingestText("entityOverridesRelationshipsTitle")}
            </h4>

            {/*
              THE «Retirar la relación» MICRO-EXPLANATION (S20/S26): one visible line inside the
              relationships section, never a tooltip.
            */}
            <p className="jobs-panel__hint" data-testid="entity-overrides-retire-hint">
              {ingestText("entityOverridesRetireHint")}
            </p>

            <label className="jobs-panel__checkbox">
              <input
                type="checkbox"
                data-testid="entity-overrides-include-retired"
                checked={includeRetired}
                onChange={(event) => changeIncludeRetired(event.target.checked)}
              />
              <span>{ingestText("entityOverridesIncludeRetiredLabel")}</span>
            </label>

            {/*
              THE COUNTER (S14): the active and retired rows of the loaded listing, derived through
              `relationshipState`. A superseded row is neither.
            */}
            {relationships.kind === "ready" && (
              <p className="jobs-panel__hint" data-testid="entity-overrides-relationships-counter">
                {ingestText("entityOverridesRelationshipsCounter")(
                  String(activeCount),
                  String(retiredCount),
                )}
              </p>
            )}

            {/*
              THE LIST CONTROLS (S14): a text search over fromLabel/toLabel/type/relationshipId,
              a type filter whose options come from the LOADED rows, and a state filter over the
              derived states. They compose with AND and none of them asks the server for anything.
            */}
            {relationships.kind === "ready" && relationships.rows.length > 0 && (
              <div className="entity-overrides__filters">
                <label className="jobs-panel__field">
                  <span className="jobs-panel__label">
                    {ingestText("entityOverridesRelationshipsSearchLabel")}
                  </span>
                  <input
                    type="search"
                    className="jobs-panel__input"
                    data-testid="entity-overrides-relationships-search"
                    placeholder={ingestText("entityOverridesRelationshipsSearchPlaceholder")}
                    value={search}
                    onChange={(event) => changeSearch(event.target.value)}
                  />
                </label>

                <label className="jobs-panel__field">
                  <span className="jobs-panel__label">
                    {ingestText("entityOverridesRelationshipsTypeFilterLabel")}
                  </span>
                  <select
                    className="jobs-panel__input"
                    data-testid="entity-overrides-relationships-type-filter"
                    value={typeFilter}
                    onChange={(event) => changeTypeFilter(event.target.value)}
                  >
                    <option value="">
                      {ingestText("entityOverridesRelationshipsFilterAll")}
                    </option>
                    {typeOptions.map((type) => (
                      <option key={type} value={type}>
                        {type}
                      </option>
                    ))}
                  </select>
                </label>

                <label className="jobs-panel__field">
                  <span className="jobs-panel__label">
                    {ingestText("entityOverridesRelationshipsStateFilterLabel")}
                  </span>
                  <select
                    className="jobs-panel__input"
                    data-testid="entity-overrides-relationships-state-filter"
                    value={stateFilter}
                    onChange={(event) =>
                      changeStateFilter(event.target.value as "" | RelationshipState)
                    }
                  >
                    <option value="">
                      {ingestText("entityOverridesRelationshipsFilterAll")}
                    </option>
                    {RELATIONSHIP_STATES.map((state) => (
                      <option key={state} value={state}>
                        {STATE_WORDS[state]}
                      </option>
                    ))}
                  </select>
                </label>
              </div>
            )}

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

            {relationships.kind === "ready" &&
              relationships.rows.length > 0 &&
              filteredRelationships.length === 0 && (
                <p
                  className="jobs-panel__hint"
                  data-testid="entity-overrides-relationships-no-matches"
                >
                  {ingestText("entityOverridesRelationshipsNoMatches")}
                </p>
              )}

            {relationships.kind === "ready" && filteredRelationships.length > 0 && (
              <ul className="entity-overrides__rows">
                {shownRelationships.map((row, position) => {
                  const relationshipId = row.relationshipId;
                  const state = relationshipState(row);
                  const labels = relationshipDisplayLabels(row);
                  const active = state === "active";

                  return (
                    <li
                      key={`${relationshipId ?? "sin-relationshipId"}-${position}`}
                      className="entity-overrides__row"
                      data-testid="entity-overrides-relationship-row"
                    >
                      <SpacedParts as="p" className="entity-overrides__fields">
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
                        <RelationshipStateBadge state={state} />
                        {row.relationshipId !== undefined && (
                          <RelationshipIdField value={row.relationshipId} />
                        )}
                      </SpacedParts>

                      {/*
                        THE ROW'S ONE CONTROL: it only OPENS the shared form below. The control
                        exists ONLY for a relationship that published its id AND that the wire
                        still reports as active. A retired or superseded row is the outcome of an
                        act that already happened: its action is HIDDEN, not disabled.
                      */}
                      {relationshipId !== undefined && active && (
                        <button
                          type="button"
                          className="button"
                          data-testid="entity-overrides-retire-open"
                          aria-expanded={retireTarget?.relationshipId === relationshipId}
                          onClick={() => openRetireForm(row)}
                        >
                          {ingestText("entityOverridesRetireRelationship")}
                        </button>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}

            {/*
              THE PAGINATION (S13/S29): at most 25 filtered rows per page. The shown/total counter
              sits beside the «Mostrar más» button, and the button is NOT rendered once every
              filtered row is on screen.
            */}
            {relationships.kind === "ready" && filteredRelationships.length > 0 && (
              <div className="entity-overrides__pagination">
                <p
                  className="jobs-panel__hint"
                  data-testid="entity-overrides-relationships-shown-count"
                >
                  {ingestText("entityOverridesRelationshipsShownCount")(
                    String(shownRelationships.length),
                    String(filteredRelationships.length),
                  )}
                </p>
                {hasMoreRelationships && (
                  <button
                    type="button"
                    className="button"
                    data-testid="entity-overrides-relationships-show-more"
                    onClick={() => setVisibleCount((count) => count + RELATIONSHIP_PAGE_SIZE)}
                  >
                    {ingestText("entityOverridesRelationshipsShowMore")}
                  </button>
                )}
              </div>
            )}

            {/*
              THE ONE SHARED RETIRE FORM (S4/S15): rendered once, outside every row, and only
              when a row's «Retirar la relación» button opened it. Its target line names the
              chosen relationship, and every field and state line keeps its old data-testid.
            */}
            {retireTarget !== null && (
              <div
                key={retireTarget.relationshipId}
                className="entity-overrides__shared-form"
                data-testid="entity-overrides-relationship-shared-form"
              >
                <form
                  className="entity-overrides__form"
                  data-testid="entity-overrides-retire-form"
                  onSubmit={(event) => {
                    event.preventDefault();
                    askRetire();
                  }}
                >
                  <h5 className="entity-overrides__heading">
                    {ingestText("entityOverridesRetireRelationship")}
                  </h5>

                  <p className="jobs-panel__hint" data-testid="entity-overrides-shared-form-target">
                    {ingestText("entityOverridesSharedRelationshipTarget")(
                      retireTarget.from,
                      retireTarget.to,
                      retireTarget.type ?? ingestText("entityOverridesUpdateEmptyValue"),
                      STATE_WORDS[retireTarget.state],
                    )}
                  </p>

                  <label className="jobs-panel__field">
                    <span className="jobs-panel__label">
                      {ingestText("entityOverridesReasonLabel")}
                    </span>
                    <input
                      type="text"
                      className="jobs-panel__input"
                      data-testid="entity-overrides-retire-reason"
                      value={retireDraft.reason}
                      disabled={retirePending}
                      onChange={(event) =>
                        setRetireDraft((previous) => ({
                          ...previous,
                          reason: event.target.value,
                        }))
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
                      disabled={retirePending}
                      onChange={(event) =>
                        setRetireDraft((previous) => ({
                          ...previous,
                          actor: event.target.value,
                        }))
                      }
                    />
                  </label>

                  <button
                    type="submit"
                    className="button button--primary"
                    data-testid="entity-overrides-retire-submit"
                    disabled={retirePending}
                  >
                    {retirePending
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
                        disabled={retirePending}
                        onClick={() => void retireRelationship()}
                      >
                        {ingestText("entityOverridesRetireConfirm")}
                      </button>
                      <button
                        type="button"
                        className="button"
                        data-testid="entity-overrides-retire-cancel"
                        disabled={retirePending}
                        onClick={() => setRetireState(undefined)}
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

                  <button
                    type="button"
                    className="button"
                    data-testid="entity-overrides-retire-form-close"
                    disabled={retirePending}
                    onClick={closeRetireForm}
                  >
                    {ingestText("entityOverridesRetireCancel")}
                  </button>
                </form>
              </div>
            )}
          </section>
        </div>
      )}
    </section>
  );
}
