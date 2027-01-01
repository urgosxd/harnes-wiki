import { useEffect, useRef, useState, type ChangeEvent, type FormEvent, type ReactElement } from "react";
import { ApiClient, ApiError, type ListedDocument } from "../lib/api.ts";
import { describeJob, isJobSettled, type OntologyContract } from "../lib/ingest.ts";
import {
  entityOverridesAssessmentMessage,
  entityOverridesUpdateWikiStateMessage,
  ingestText,
  recompileSummaryText,
} from "../lib/ingest-texts.ts";
import type { DocumentSourceUpdateResult } from "../lib/relationships.ts";
import {
  mostRecentlyUpdatedRunning,
  documentOutcomeText,
  documentRecompileStepText,
  jobListEntries,
  type DocumentRecompileOutcome,
  type JobListEntry,
  type LocalRecompileEntry,
  type UseIngestResult,
} from "../lib/use-ingest.ts";
import { ContradictionActions } from "./contradiction-actions.tsx";
import { CorpusLintPanel } from "./corpus-lint-panel.tsx";
import { CompileJobView } from "./CompileJobView.tsx";
import { EntityOverrides } from "./entity-overrides.tsx";
import { IngestJobView } from "./IngestJobView.tsx";
import { SpacedParts } from "./spaced-parts.tsx";

/**
 * Byte counts a person can read at a glance.
 *
 * `B`, `KB` and `MB` are SI unit SYMBOLS, not prose: they are the same in every locale this
 * build will ever ship, and translating them would make a size wrong rather than foreign.
 * That is why they are the one piece of rendered text on this panel that does not come from
 * the texts module.
 */
function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024) } KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/**
 * What a row may say about its ingest, and the two things it may NOT say.
 *
 * Three states, never two:
 *
 *  - `current` — the wiki holds these exact bytes in this Stack (`current: true`);
 *  - nothing — the wiki does NOT hold them (`current: false`), or the row has no content
 *    identity at all (`contentHash: null`, stored before the hash existed). A verified
 *    "no" needs no marker, and an unverifiable one must not get one;
 *  - `unknown` — the wiki could not be read, which the server states as `known: false`
 *    with NO `current` key. This is the one that must never be rendered as "not
 *    ingested": that would be a claim about the user's data that nothing verified, and
 *    the user would act on it (re-ingest, or delete something still compiled).
 *
 * `contentHash: null` wins over everything: without a content identity nothing about
 * these bytes was compared, so the row stays bare and no error is invented from a null.
 * The `title` is part of the contract, not decoration — it is the only place the reason
 * for an unknown state is stated. Both sentences are the texts module's; this function
 * only decides WHICH of the three answers applies.
 */
type DocumentMark = { state: "current" | "unknown"; label: string; title: string } | null;

function documentMark(document: ListedDocument): DocumentMark {
  if (document.contentHash === null || document.contentHash === undefined) return null;
  const ingest = document.ingest;
  if (!ingest) return null;
  if (ingest.known === false) {
    return {
      state: "unknown",
      label: ingestText("documentNoDataMark"),
      title: ingestText("documentNoDataTitle"),
    };
  }
  if (ingest.current === true) {
    return {
      state: "current",
      label: ingestText("documentIngestedMark"),
      title: ingestText("documentIngestedTitle"),
    };
  }
  return null;
}

export interface IngestJobsPanelProps {
  ingest: UseIngestResult;
  onClose(): void;
}

/**
 * The last submit of a row's source update (update-source-in-doc-row S1/S2/S8).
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

/** The server's own sentence, because it is the part a person can act on. */
function refusalOf(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}

/**
 * The source update's refusal, told in the sentence of its own code.
 *
 * `ApiError` carries the envelope's `code` and `existingDocumentId`, so the copy is chosen by the
 * text map and never by this component; an error that is not an `ApiError` keeps its own message.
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

/**
 * THE SOURCE UPDATE FORM OF ONE ROW (update-source-in-doc-row S1/S2/S7/S8).
 *
 * Moved here from the S6 panel with its wire untouched: the same multipart `PUT` through
 * `client.updateDocumentSource`, the same literal labels, the same data-testids, the same local
 * file check that sends NOTHING, the same confirmation step and the same per-state copy. What
 * changed is WHERE it is drawn — inside that document's own `<li>` — and that its state is local
 * to this component, which is mounted only while the row's form is the one open.
 */
function SourceUpdateForm({
  client,
  stackId,
  documentId,
  filename,
  onClose,
  onFindingsRefresh,
}: {
  client: ApiClient;
  stackId: string;
  documentId: string;
  filename: string;
  onClose(): void;
  /**
   * Tells the surface that the findings this update just changed are stale (recompile-todo S7).
   *
   * Called ONLY when the 200's `assessment.status` is `succeeded`: a `failed` assessment changed
   * nothing to re-list, and it draws its own notice instead.
   */
  onFindingsRefresh(): void;
}): ReactElement {
  const [file, setFile] = useState<File | null>(null);
  const [state, setState] = useState<SourceUpdateFormState | undefined>(undefined);
  /**
   * The in-flight guard, as a ref and not as the rendered state: a second click can arrive before
   * the disabled state has been painted, and "one click is one request" has to hold at the click.
   */
  const inFlight = useRef(false);
  const pending = state?.kind === "pending";

  /**
   * The source update's first step: the required file, checked here, and then the confirmation.
   *
   * Nothing leaves the browser here. With no file chosen the form shows the local sentence and
   * offers no confirmation to accept, so the transport is never reached without a file.
   */
  const askUpdate = (): void => {
    if (file === null) {
      setState({ kind: "invalid" });
      return;
    }
    setState({ kind: "confirm" });
  };

  /** The confirmed source update: the only path that sends the PUT. */
  const updateSource = async (): Promise<void> => {
    if (file === null) {
      setState({ kind: "invalid" });
      return;
    }
    if (inFlight.current) return;
    inFlight.current = true;
    setState({ kind: "pending" });
    try {
      const result = await client.updateDocumentSource(stackId, documentId, file);
      setState({ kind: "outcome", result });
      // The assessment is the half that touches findings: `succeeded` re-lists them, `failed`
      // shows the notice below, and an absent assessment (an older deployment) does neither.
      if (result.assessment?.status === "succeeded") onFindingsRefresh();
    } catch (error: unknown) {
      setState({ kind: "error", message: sourceUpdateRefusalOf(error) });
    } finally {
      inFlight.current = false;
    }
  };

  /** The sentence a FAILED assessment draws, or `null` when there is none to draw. */
  const assessmentNotice =
    state?.kind === "outcome" ? entityOverridesAssessmentMessage(state.result.assessment) : null;

  return (
    <div className="entity-overrides__shared-form" data-testid="entity-overrides-document-shared-form">
      <form
        className="entity-overrides__form"
        data-testid="entity-overrides-update-form"
        onSubmit={(event) => {
          event.preventDefault();
          askUpdate();
        }}
      >
        <h5 className="entity-overrides__heading">{ingestText("entityOverridesUpdateSource")}</h5>

        <p className="jobs-panel__hint" data-testid="entity-overrides-shared-form-target">
          {ingestText("entityOverridesSharedDocumentTarget")(
            filename === "" ? ingestText("entityOverridesUpdateEmptyValue") : filename,
            documentId,
          )}
        </p>

        {/*
          THE RETIRED-EDGES NOTICE: always visible inside the update form, never a tooltip. It is
          the surviving clause of the S7 notice — whatever the result's state, the retired edge
          stops being served.
        */}
        <p
          className="entity-overrides__notice"
          data-testid="entity-overrides-update-retired-edges-notice"
        >
          {ingestText("entityOverridesUpdateRetiredEdgesNotice")}
        </p>

        <label className="jobs-panel__field">
          <span className="jobs-panel__label">{ingestText("entityOverridesUpdateFileLabel")}</span>
          <input
            type="file"
            className="jobs-panel__input"
            data-testid="entity-overrides-update-file"
            disabled={pending}
            onChange={(event) => setFile(event.target.files?.[0] ?? null)}
          />
        </label>

        <button
          type="submit"
          className="button button--primary"
          data-testid="entity-overrides-update-submit"
          disabled={pending}
        >
          {pending
            ? ingestText("entityOverridesUpdating")
            : ingestText("entityOverridesUpdateSource")}
        </button>

        {state?.kind === "invalid" && (
          <p
            className="entity-overrides__notice"
            role="status"
            data-testid="entity-overrides-update-validation"
          >
            {ingestText("entityOverridesUpdateFileRequired")}
          </p>
        )}

        {state?.kind === "confirm" && (
          <div className="entity-overrides__confirm" data-testid="entity-overrides-update-confirm">
            <p role="status" data-testid="entity-overrides-update-confirm-prompt">
              {ingestText("entityOverridesUpdateConfirmPrompt")}
            </p>
            <button
              type="button"
              className="button button--primary"
              data-testid="entity-overrides-update-confirm-button"
              disabled={pending}
              onClick={() => void updateSource()}
            >
              {ingestText("entityOverridesUpdateConfirm")}
            </button>
            <button
              type="button"
              className="button"
              data-testid="entity-overrides-update-cancel"
              disabled={pending}
              onClick={() => setState(undefined)}
            >
              {ingestText("entityOverridesUpdateCancel")}
            </button>
          </div>
        )}

        {state?.kind === "pending" && (
          <p
            className="entity-overrides__pending"
            role="status"
            data-testid="entity-overrides-update-pending"
          >
            {ingestText("entityOverridesUpdating")}
          </p>
        )}

        {state?.kind === "error" && (
          <p
            className="entity-overrides__notice"
            role="status"
            data-testid="entity-overrides-update-error"
          >
            {state.message}
          </p>
        )}

        {state?.kind === "outcome" && (
          <div className="entity-overrides__outcome" data-testid="entity-overrides-update-outcome">
            <SpacedParts as="p" className="entity-overrides__fields">
              <UpdateResultField
                field={ingestText("entityOverridesUpdateSourceHashLabel")}
                value={state.result.sourceHash}
              />
              <UpdateResultField
                field={ingestText("entityOverridesUpdateChunksLabel")}
                value={String(state.result.chunks)}
              />
            </SpacedParts>

            {state.result.retiredEdges.length === 0 ? (
              <p data-testid="entity-overrides-update-no-retired-edges">
                {ingestText("entityOverridesUpdateNoRetiredEdges")}
              </p>
            ) : (
              <div data-testid="entity-overrides-update-retired-edges">
                <p>{ingestText("entityOverridesUpdateRetiredEdgesLabel")}</p>
                <ul className="entity-overrides__rows">
                  {state.result.retiredEdges.map((edge, position) => (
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
                          value={edge.polarity ?? ingestText("entityOverridesUpdateEmptyValue")}
                        />
                        <RetiredEdgeField
                          field={ingestText("entityOverridesModalityLabel")}
                          value={edge.modality ?? ingestText("entityOverridesUpdateEmptyValue")}
                        />
                      </SpacedParts>
                    </li>
                  ))}
                </ul>
              </div>
            )}

            {/*
              THE PER-STATE SENTENCE, shown AFTER the result. The wording is dispatched by
              `ingest-texts.ts` from the result's own state: this component branches on no state
              token and chooses no sentence.
            */}
            <p
              className="entity-overrides__outcome"
              role="status"
              data-testid="entity-overrides-update-wiki-state"
            >
              {entityOverridesUpdateWikiStateMessage(state.result.wikiSource)}
            </p>

            {/*
              THE ASSESSMENT NOTICE (recompile-todo S7). The PUT answered 200, so the source WAS
              updated; what this line reports is that the assessment after it failed, in the
              sentence the texts module picks. Nothing is drawn for a succeeded or absent
              assessment.
            */}
            {assessmentNotice !== null && (
              <p
                className="entity-overrides__notice"
                role="status"
                data-testid="entity-overrides-update-assessment"
              >
                {assessmentNotice}
              </p>
            )}
          </div>
        )}

        <button
          type="button"
          className="button"
          data-testid="entity-overrides-update-form-close"
          disabled={pending}
          onClick={onClose}
        >
          {ingestText("entityOverridesUpdateCancel")}
        </button>
      </form>
    </div>
  );
}

/**
 * «ACTUALIZAR FUENTE» ON ONE DOCUMENT ROW (update-source-in-doc-row S1/S6/S7).
 *
 * A row action styled like its siblings (`button--small`), with the file in its accessible name.
 * It only OPENS this row's form and marks the choice: the form itself is rendered INSIDE the row's
 * own `<li>`, and the panel keeps at most one of them open.
 */
function SourceUpdateAction({
  client,
  stackId,
  documentId,
  filename,
  open,
  onToggle,
  onFindingsRefresh,
}: {
  client: ApiClient;
  stackId: string;
  documentId: string;
  filename: string;
  open: boolean;
  onToggle(): void;
  onFindingsRefresh(): void;
}): ReactElement {
  return (
    <>
      <button
        type="button"
        className="button button--small"
        data-testid="entity-overrides-update-source-open"
        aria-label={ingestText("entityOverridesUpdateSourceLabel")(filename)}
        aria-expanded={open}
        onClick={onToggle}
      >
        {ingestText("entityOverridesUpdateSource")}
      </button>
      {open && (
        <SourceUpdateForm
          key={documentId}
          client={client}
          stackId={stackId}
          documentId={documentId}
          filename={filename}
          onClose={onToggle}
          onFindingsRefresh={onFindingsRefresh}
        />
      )}
    </>
  );
}

/**
 * ONE LINE PER STEP of a «Recompilar todo» run (recompile-todo S6), in the order they ran.
 *
 * Each line carries its own state in a machine-readable attribute family
 * (`data-recompile-step` / `data-recompile-step-state`) BESIDE the sentence the texts module picks
 * by `kind`, never instead of it. ONLY a clean `ok` is `status`: `warning` (a wiki compile with
 * `errors[]`), `skipped` (a KG compile that compiled nothing), `unknown` (a 200 whose outcome could
 * not be read), `failed` and `busy` all announce as `alert`, because those are the ones the reader
 * has to look at (recompile-todo-honest-status S3). The state container around these lines is the
 * caller's, so a sequence in flight can show what already settled under the same «Recompilando…»
 * the row has always shown.
 */
function RecompileSteps({ steps }: { steps: DocumentRecompileOutcome["steps"] }): ReactElement {
  return (
    <>
      {steps.map((step, position) => (
        <span
          key={`${step.step}-${position}`}
          className={`document-list__recompile-step document-list__recompile-step--${step.kind}`}
          role={step.kind === "ok" ? "status" : "alert"}
          data-recompile-step={step.step}
          data-recompile-step-state={step.kind}
        >
          {documentRecompileStepText(step)}
        </span>
      ))}
    </>
  );
}

/**
 * THE LOCAL, EPHEMERAL «Recompilar todo» ROW OF THE RECENT LIST
 * (local-recompile-entry S1/S2/S3/S4/S8).
 *
 * ONE row in the SAME list the server's jobs render in, and visibly NOT an ingest job: its name is
 * the existing «Recompilar todo» verb, the discrete mark beside it comes from the texts module,
 * and there is no job id — no `<code>`, no follow button, nothing to press, because there is no
 * server job behind it to follow. It is derived from the hook's own state, OUTSIDE the server's
 * list, so the 5 s `refreshList` poll cannot erase it, and it lives only in memory, so a reload
 * loses it by construction.
 *
 * Its state is the document row's own record (`DocumentRecompileOutcome`), rendered with the same
 * machinery: `documentRecompileStepText` per step, `recompileSummaryText` for the settled summary,
 * the same `data-recompile-*` attributes, and the same role rule — only a clean `ok` announces as
 * `status`; every other kind announces as `alert`. No new toast or notice slot: the row is the
 * notice.
 */
function LocalRecompileRow({ entry }: { entry: LocalRecompileEntry }): ReactElement {
  const outcome = entry.outcome;
  const running = outcome.kind === "running";
  return (
    <li className="job-list__local" data-local-recompile={entry.key}>
      <span className="job-list__local-head">
        <span className="job-list__summary">{ingestText("recompileDocument")}</span>
        <span className="job-list__local-mark" title={ingestText("localRecompileHint")}>
          {ingestText("localRecompileMark")}
        </span>
      </span>
      {running ? (
        <span
          className="document-list__recompile"
          role="status"
          data-recompile-state="running"
        >
          {ingestText("recompiling")}
        </span>
      ) : (
        <span
          className={`document-list__recompile document-list__recompile--${outcome.kind}`}
          data-recompile-state={outcome.kind}
        >
          <span className="document-list__recompile-summary" data-recompile-summary="">
            {recompileSummaryText(outcome.steps)}
          </span>
        </span>
      )}
      {outcome.steps.length > 0 && (
        <span className="document-list__recompile document-list__recompile--running">
          <RecompileSteps steps={outcome.steps} />
        </span>
      )}
    </li>
  );
}

/**
 * THE RENDER DECIDER OF ONE ROW OF THE RECENT LIST (local-recompile-entry S8; compile-job-consumer
 * S5).
 *
 * The list is a local discriminated union — a server `IngestJob` row, a Stack compile-job row or
 * the local recompile entry — and this `switch` is the ONE place that decides which is drawn. The
 * server branch keeps exactly the row it always drew (its `describeJob` summary, its id and its
 * `follow()` control), the compile branch is the SAME clickable shape carrying the compile job id
 * and status text, and the local branch cannot reach `follow()`, `isJobSettled` or
 * `mostRecentlyUpdatedRunning`, because the entry it receives carries no job id and no status pair.
 */
function JobListRow({
  entry,
  activeId,
  selectedCompileJobId,
  onFollow,
  onFollowCompileJob,
}: {
  entry: JobListEntry;
  activeId: string | null;
  selectedCompileJobId: string | null;
  onFollow(id: string): void;
  onFollowCompileJob(id: string): void;
}): ReactElement {
  switch (entry.kind) {
    case "localRecompile":
      return <LocalRecompileRow entry={entry.entry} />;
    case "job": {
      const job = entry.job;
      return (
        <li>
          <button
            type="button"
            className={`job-list__row${job.id === activeId ? " job-list__row--active" : ""}`}
            onClick={() => onFollow(job.id)}
            title={job.source}
          >
            <span className="job-list__summary">{describeJob(job)}</span>
            <span className="job-list__meta">
              <code>{job.id}</code>
              {/* A closed job is a fact about the poll, not a status of
                  the job, so it is a separate word. */}
              {!isJobSettled(job) && (
                <span className="job-list__live">{ingestText("live")}</span>
              )}
            </span>
          </button>
        </li>
      );
    }
    case "compileJob": {
      const job = entry.job;
      return (
        <li>
          <button
            type="button"
            className={`job-list__row${
              job.jobId === selectedCompileJobId ? " job-list__row--active" : ""
            }`}
            data-testid="compile-job-row"
            data-compile-job-id={job.jobId}
            onClick={() => onFollowCompileJob(job.jobId)}
          >
            <span className="job-list__summary">{ingestText("compileJobTitle")}</span>
            <span className="job-list__meta">
              <code>{job.jobId}</code>
              {/* The status token the payload published, verbatim; an absent one states the
                  absence in words instead of inventing a state. */}
              <span className="job-list__status">
                {job.status ?? ingestText("compileJobStatusNotReported")}
              </span>
            </span>
          </button>
        </li>
      );
    }
  }
}

/**
 * The ingest-status surface: start a job, watch it, read what happened.
 *
 * Every notice here names which fact produced it, because the three failure-ish
 * notices need different responses:
 *
 *  - "not tracked" (503) — the host was started without a project root. The job
 *    is not necessarily gone, so this must not read as "your upload vanished".
 *  - "expired" (404) — the job existed and aged out of the 1 h / 200-entry
 *    retention window.
 *  - "busy" (409) — one ingest at a time; retry shortly.
 */
export function IngestJobsPanel({ ingest, onClose }: IngestJobsPanelProps) {
  const [source, setSource] = useState("");
  const [compile, setCompile] = useState(true);
  // ONE panel-level ontology-contract choice, shared by the ingest form and the document
  // ingest action. "" is the ABSENT option: it sends no body key at all. «Recompilar todo»
  // takes NO body on any of its four steps, so it carries no contract.
  const [ontologyContract, setOntologyContract] = useState<"" | OntologyContract>("");
  /**
   * FORCE THE FULL RECOMPILE (recompile-mode S1): panel-local, default OFF. OFF sends no
   * `mode` at all (the incremental default applies); ON threads `mode=all` to the compile-job
   * create and, on the exact sync fallback, to the wiki and KG compile steps.
   */
  const [forceFull, setForceFull] = useState(false);
  /**
   * WHICH ROW HAS ITS SOURCE-UPDATE FORM OPEN (update-source-in-doc-row S7): one at a time.
   *
   * The panel holds only the CHOICE; the form's own state (the chosen file, the last submit) lives
   * inside the row component that is mounted while its form is the open one.
   */
  const [updateOpenId, setUpdateOpenId] = useState<string | null>(null);
  /**
   * WHICH COMPILE JOB IS OPEN IN THE DETAIL PANE (compile-job-consumer S5).
   *
   * The compile row is clickable, so the panel holds the selected row's job id — never a copy of
   * the job. The job drawn is the hook's live `activeCompileJob` when its id matches the selection
   * and otherwise the row's own snapshot from the compile list, so nothing is ever fabricated. A
   * selection of an ingest row clears it, keeping the two detail views exclusive branches.
   */
  const [selectedCompileJobId, setSelectedCompileJobId] = useState<string | null>(null);
  /**
   * HOW MANY TIMES THIS PANEL DECLARED THE FINDINGS STALE (recompile-todo S7).
   *
   * One counter for two triggers: a settled «Recompilar todo» sequence (the hook's monotonic
   * `recompileSettled`) and a source update whose assessment succeeded (this panel's own bump).
   * The sum of two monotonic counters is itself monotonic, so the findings panel re-reads on
   * either change and on nothing else — no effect, and no extra read on mount.
   */
  const [findingsRefresh, setFindingsRefresh] = useState(0);
  // Included in a write's options only when a contract was chosen, so the default adds
  // no key anywhere (never null, never "persist").
  const contractChoice = ontologyContract ? { ontologyContract } : {};

  // The Stack every write from this panel belongs to. Never derived here: the hook owns
  // the order (choice first, link as fallback) so there is exactly one precedence rule.
  const stackId = ingest.resolvedStackId;

  // The job the user is looking at. Read once so the controls below cannot act on a
  // different id than the one on screen.
  const active = ingest.activeJob;

  /**
   * THE RECENT LIST, MERGED OUTSIDE THE SERVER'S OWN STATE (local-recompile-entry S1/S2/S8).
   *
   * `ingest.jobs` stays the server's answer verbatim — that is what `refreshList` writes, and what
   * `mostRecentlyUpdatedRunning` and the follow controls keep receiving. The local «Recompilar
   * todo» entries are derived beside it, so the 5 s poll cannot erase them and the empty state is
   * decided on the merged length.
   */
  const jobList = jobListEntries(ingest.jobs, ingest.localRecompiles, ingest.compileJobs);

  /**
   * THE SELECTED COMPILE JOB, read from the TWO sources the panel already holds (S5).
   *
   * The hook's live snapshot wins only when its `jobId` matches the selected row; otherwise the
   * row's own snapshot is what is on screen. When neither names the selection (the row vanished
   * from the last readable list and the follow has nothing), `undefined` is kept — no job is
   * fabricated.
   */
  const selectedCompileJob =
    selectedCompileJobId === null
      ? undefined
      : ingest.activeCompileJob?.jobId === selectedCompileJobId
        ? ingest.activeCompileJob
        : (ingest.compileJobs ?? []).find((job) => job.jobId === selectedCompileJobId);

  /**
   * OPEN A COMPILE ROW: select it for the detail pane AND follow the job (S5).
   *
   * The follow is scoped to the Stack every write on this panel belongs to (`resolvedStackId`);
   * with no Stack resolved nothing is followed, and the row's snapshot is still shown honestly.
   */
  const openCompileJob = (jobId: string): void => {
    setSelectedCompileJobId(jobId);
    if (stackId !== null) void ingest.followCompileJob?.(jobId, stackId);
  };

  /**
   * AUTO-SELECT THE ACTIVE COMPILE JOB (visible-compile-job S4): a recompile whose create was
   * accepted puts CompileJobView on screen without a click.
   *
   * Keyed on the job id and NOT on the job object: the follow replaces the snapshot on every read,
   * and re-running on each snapshot would steal an explicit ingest selection. It only selects —
   * `followCompileJob` was already started by whoever produced the active job, so nothing is
   * followed twice here (unlike `openCompileJob`, which selects AND follows).
   */
  const activeCompileJobId = ingest.activeCompileJob?.jobId;
  useEffect(() => {
    if (!activeCompileJobId) return;
    setSelectedCompileJobId(activeCompileJobId);
  }, [activeCompileJobId]);

  /*
    The list refreshes on an interval only while this panel is on screen. The hook cannot
    know: it is created above the view switch, on purpose, so a follow survives a trip to
    the chat tab — which is exactly why the interval has to be reported from here, and
    turned off again on the way out.
  */
  const setListLive = ingest.setListLive;
  useEffect(() => {
    setListLive(true);
    return () => setListLive(false);
  }, [setListLive]);

  const pick = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    // Clear the input so picking the SAME file twice still fires a change: a user
    // who deletes an upload and re-adds it must not be blocked by a browser that
    // thinks nothing changed.
    event.target.value = "";
    if (file) void ingest.upload(file);
  };

  const submit = (event: FormEvent) => {
    event.preventDefault();
    const trimmed = source.trim();
    if (!trimmed) return;
    // The chosen Stack travels with the write; `undefined` only when nothing resolved,
    // and then the panel is not offering this form at all.
    void ingest.start(trimmed, { compile, stackId: stackId ?? undefined, ...contractChoice });
    setSource("");
  };

  /*
    The Stack control. Options come from the host (`GET /stacks` through the hook) and
    always include the link's own value, so the page is usable before the list answers
    or when the host cannot list. The empty option exists ONLY while nothing is
    resolved: with a Stack chosen there is no "none" to go back to, and an empty value
    would name a Stack called "".
  */
  const stackField = (
    <label className="jobs-panel__field">
      <span className="jobs-panel__label">{ingestText("stackControl")}</span>
      <select
        className="jobs-panel__input"
        value={stackId ?? ""}
        onChange={(event) => ingest.chooseStackId(event.target.value)}
        aria-label={ingestText("stackControl")}
      >
        {stackId === null && <option value="">{ingestText("chooseStack")}</option>}
        {ingest.stackIds.map((id) => (
          <option key={id} value={id}>
            {id}
          </option>
        ))}
      </select>
    </label>
  );

  /*
    The ontology-contract control. ONE control on the panel, not one per row: the chosen
    contract applies to the body-carrying writes on this surface (the ingest form and the
    document ingest action). «Recompilar todo» takes no body on any of its steps, so it
    carries none. The absent
    option is the default and sends nothing.
  */
  const ontologyContractField = (
    <label className="jobs-panel__field">
      <span className="jobs-panel__label">{ingestText("ontologyContractControl")}</span>
      <select
        className="jobs-panel__input"
        value={ontologyContract}
        onChange={(event) =>
          setOntologyContract(event.target.value as "" | OntologyContract)
        }
        aria-label={ingestText("ontologyContractControl")}
      >
        <option value="">{ingestText("ontologyContractAbsent")}</option>
        <option value="strict">{ingestText("ontologyContractOptionStrict")}</option>
        <option value="open">{ingestText("ontologyContractOptionOpen")}</option>
      </select>
    </label>
  );

  const form = (
    <form className="jobs-panel__form" onSubmit={submit}>
      <label className="jobs-panel__field">
        <span className="jobs-panel__label">{ingestText("sourceLabel")}</span>
        <input
          className="jobs-panel__input"
          value={source}
          onChange={(event) => setSource(event.target.value)}
          placeholder={ingestText("sourcePlaceholder")}
          aria-label={ingestText("sourceLabel")}
        />
      </label>
      {stackField}
      {ontologyContractField}
      <label className="jobs-panel__checkbox">
        <input
          type="checkbox"
          checked={compile}
          onChange={(event) => setCompile(event.target.checked)}
        />
        <span>{ingestText("compileAfterIngesting")}</span>
      </label>
      <button
        type="submit"
        className="button button--primary"
        disabled={ingest.starting || source.trim().length === 0}
      >
        {ingest.starting ? ingestText("starting") : ingestText("startIngest")}
      </button>
    </form>
  );

  const header = (
    <header className="jobs-panel__header">
      <h2 className="jobs-panel__title">{ingestText("panelTitle")}</h2>
      <button type="button" className="button button--small" onClick={onClose}>
        {ingestText("backToChat")}
      </button>
    </header>
  );

  // No tenant in the link means no ingest READS: no upload, no document list and no job
  // list, because every one of those would either read another Stack or fail in a way
  // the user cannot act on. What stays is the choice S4 names — a Stack picked here
  // scopes the ingest this panel starts — so the surface is not a dead end. Without a
  // resolved Stack there is no form at all: nothing to submit into, and nothing that
  // would send a request nobody named. The chat itself stays available; the block is
  // scoped to ingest, not to the session.
  if (ingest.blockedProblem) {
    return (
      <main className="jobs-panel">
        {header}
        <section aria-label={ingestText("stackRequiredLabel")}>
          <h3 className="jobs-panel__subtitle">{ingestText("noStackHeading")}</h3>
          {/* The one ANNOUNCED notice: the read block, which names the link. */}
          <p className="jobs-panel__notice jobs-panel__notice--warn" role="alert">
            {ingest.blockedProblem}
          </p>
          {stackField}
          {/*
            The write block, stated but not announced: it describes the state the control
            above is in, not an event that just happened. Same S4 copy the hook reports —
            the same KEY, so the two cannot drift — reused here rather than rewritten.
          */}
          {stackId === null && (
            <p className="jobs-panel__notice jobs-panel__notice--warn">
              {ingestText("unresolvedStackIdNotice")}
            </p>
          )}
          {stackId !== null && form}
        </section>
      </main>
    );
  }

  return (
    <main className="jobs-panel">
      {header}

      {/*
        Upload and ingest are separate steps on purpose. A document is a resource
        with its own identity: it can be ingested again after a failed compile
        without being uploaded twice, and a file can be stored before anyone decides
        whether it belongs in the wiki.
      */}
      <section className="jobs-panel__upload" aria-label={ingestText("uploadSectionLabel")}>
        <label className="jobs-panel__filebutton">
          <input
            type="file"
            onChange={pick}
            disabled={ingest.uploading}
            aria-label={ingestText("chooseDocument")}
          />
          <span className="button">
            {ingest.uploading ? ingestText("uploading") : ingestText("chooseDocument")}
          </span>
        </label>
        <p className="jobs-panel__hint">{ingestText("uploadHint")}</p>
      </section>

      {ingest.documentsNotice && (
        <p className="jobs-panel__notice jobs-panel__notice--warn" role="alert">
          {ingest.documentsNotice.message}
        </p>
      )}

      {/*
        WHAT HAPPENED, as opposed to why nothing did: the outcome is the success channel, and
        the sentence is chosen by the outcome's KIND (`documentOutcomeText`), never by this
        component. That is the whole guard: a retraction and a file deletion leave different
        things behind — one a tombstone re-ingesting clears, the other nothing at all — so a
        single "removed" line would be false about one of them.

        Only the retraction has a control on this panel today; the type and this rendering
        already carry the second outcome, so the verb that lands later cannot be drawn as a
        retraction. `data-removal-outcome` names which one is on screen, for the same reason.

        `role="status"` and not `alert`: nothing here needs interrupting — the row it is about
        has already changed.
      */}
      {ingest.documentsOutcome && (
        <p
          className="jobs-panel__notice"
          role="status"
          data-removal-outcome={ingest.documentsOutcome.kind}
        >
          {documentOutcomeText(ingest.documentsOutcome)}
        </p>
      )}

      <section className="jobs-panel__documents" aria-label={ingestText("documentsSectionLabel")}>
        <h3 className="jobs-panel__subtitle">{ingestText("uploadedHeading")}</h3>
        {/*
          THE «Actualizar fuente» MICRO-EXPLANATION (update-source-in-doc-row S1/S2): one visible
          line beside the documents whose rows carry the action, on screen with nothing opened,
          never a tooltip. It moved here with the act it explains.
        */}
        <p className="jobs-panel__hint" data-testid="entity-overrides-update-source-hint">
          {ingestText("entityOverridesUpdateSourceHint")}
        </p>
        {/*
          THE FORCE-FULL RECOMPILE CONTROL (recompile-mode S1): one panel-level checkbox,
          default OFF. It applies to the per-document «Recompilar todo» control below; ON passes
          `mode=all` on the compile writes, OFF sends no `mode`.
        */}
        <label className="jobs-panel__checkbox">
          <input
            type="checkbox"
            checked={forceFull}
            onChange={(event) => setForceFull(event.target.checked)}
          />
          <span>{ingestText("forceFullRecompile")}</span>
        </label>
        {ingest.documents.length === 0 ? (
          <p className="jobs-panel__empty">{ingestText("noDocuments")}</p>
        ) : (
          <ul className="document-list">
            {ingest.documents.map((document) => {
              // One decision per row, read once: the mark, the hint and the refusal copy
              // all describe the same three-state answer.
              const mark = documentMark(document);
              /**
               * THIS row's «Recompilar todo» run, read from the hook and never decided here.
               *
               * `recompilingIds` is the in-flight marker: the row disables its control and says
               * «Recompilando…» while the four steps run. `recompileOutcomes` carries the per-step
               * result, from the steps that already settled while the run is out to the settled
               * verdict afterwards, and `documentRecompileStepText` picks each step's sentence by
               * its own `kind`. A failed or busy step is an ALERT; everything else is status.
               */
              const recompiling = ingest.recompilingIds.has(document.id);
              const recompileOutcome = ingest.recompileOutcomes[document.id];
              return (
                <li key={document.id} className="document-list__row" data-testid="document-list-row">
                  {mark && (
                    <span
                      className={`document-list__mark document-list__mark--${mark.state}`}
                      data-ingest-state={mark.state}
                      role="img"
                      aria-label={mark.title}
                      title={mark.title}
                    >
                      {mark.label}
                    </span>
                  )}
                  <span className="document-list__name" title={document.filename}>
                    {document.filename}
                  </span>
                  <span className="document-list__meta">{formatBytes(document.bytes)}</span>
                  <button
                    type="button"
                    className="button button--small"
                    onClick={() =>
                      void ingest.ingestDocument(document.id, {
                        compile,
                        stackId: stackId ?? undefined,
                        ...contractChoice,
                      })
                    }
                  >
                    {ingestText("ingestDocument")}
                  </button>
                  {/*
                    «RECOMPILAR TODO»: THE WHOLE STACK STEP BY STEP (recompile-todo S6). One
                    click runs FOUR body-less POSTs in order — the wiki compile, the stack-wide
                    KG compile, the KG lint and the corpus lint — and NOTHING re-ingests: no
                    `POST /ingest/jobs`, no job to follow, no contract on any body.

                    Disabled per row while THAT document's sequence is in flight, the same rule
                    the retraction and the job controls follow: one click is one sequence.
                    The accessible name carries the file so two rows never share a name.
                  */}
                  <button
                    type="button"
                    className="button button--small"
                    aria-label={ingestText("recompileDocumentLabel")(document.filename)}
                    disabled={recompiling}
                    onClick={() =>
                      void ingest.recompileDocument(document.id, {
                        stackId: stackId ?? undefined,
                        mode: forceFull ? "all" : undefined,
                      })
                    }
                  >
                    {recompiling
                      ? ingestText("recompiling")
                      : ingestText("recompileDocument")}
                  </button>
                  {/*
                    REMOVAL IS A RETRACTION, and the label says so: the file stays here
                    and the wiki's compiled source goes. The accessible name stays the
                    historical `Delete <filename>` — it is a stable key for assistive
                    tech and for the tests that address this control by it — while the
                    visible words name the action the operator actually gets.

                    Disabled per row while ITS request is out, like the job controls:
                    one click is one request.
                  */}
                  <button
                    type="button"
                    className="button button--small"
                    aria-label={ingestText("deleteDocumentLabel")(document.filename)}
                    disabled={ingest.retractingIds.has(document.id)}
                    onClick={() => void ingest.retractDocument(document.id)}
                  >
                    {ingest.retractingIds.has(document.id)
                      ? ingestText("removing")
                      : ingestText("removeFromWiki")}
                  </button>
                  {/*
                    «ACTUALIZAR FUENTE», on THIS row (update-source-in-doc-row S1/S6/S7/S8).

                    The act itself is unchanged — the same multipart PUT of one file to this
                    document's own path under the Stack this row already writes into — and the
                    form it opens is drawn INSIDE this `<li>`. The «Recompilar todo» handler above is
                    deliberately untouched (S4/S8); this action only opens its own form.
                  */}
                  {stackId !== null && (
                    <SourceUpdateAction
                      client={ingest.client}
                      stackId={stackId}
                      documentId={document.id}
                      filename={document.filename}
                      open={updateOpenId === document.id}
                      onToggle={() =>
                        setUpdateOpenId((current) => (current === document.id ? null : document.id))
                      }
                      onFindingsRefresh={() => setFindingsRefresh((count) => count + 1)}
                    />
                  )}
                  {/*
                    THE RESULT OF THAT SEQUENCE, ON THE ROW IT WAS ASKED FROM.

                    None of the four steps mints a job, so in flight the row says «Recompilando…»
                    and already lists the steps that settled; once the sequence ends the container
                    wears the settled verdict, the SUMMARY of what the click actually did
                    (`recompileSummaryText`, recompile-todo-honest-status S4) and each step's own
                    line (`documentRecompileStepText`, selected by that step's `kind`). Only a
                    clean `ok` announces as `status`; every other kind announces as `alert`,
                    because that is the one the reader has to look at.
                  */}
                  {recompiling && (
                    <span
                      className="document-list__recompile"
                      role="status"
                      data-recompile-state="running"
                    >
                      {ingestText("recompiling")}
                    </span>
                  )}
                  {recompileOutcome &&
                    recompileOutcome.steps.length > 0 &&
                    (recompiling ? (
                      // Mid-sequence: the steps that already settled, beside the running word.
                      <span className="document-list__recompile document-list__recompile--running">
                        <RecompileSteps steps={recompileOutcome.steps} />
                      </span>
                    ) : (
                      <span
                        className={`document-list__recompile document-list__recompile--${recompileOutcome.kind}`}
                        data-recompile-state={recompileOutcome.kind}
                      >
                        <span className="document-list__recompile-summary" data-recompile-summary="">
                          {recompileSummaryText(recompileOutcome.steps)}
                        </span>
                        <RecompileSteps steps={recompileOutcome.steps} />
                      </span>
                    ))}
                </li>
              );
            })}
          </ul>
        )}
      </section>

      {form}

      {/*
        A path is resolved on the machine running the ingest service, not in this
        container, so a file that only exists here is not a valid source. Said once,
        in place, instead of being discovered as a confusing 404.
      */}
      <p className="jobs-panel__hint">{ingestText("referenceHint")}</p>

      {ingest.listNotice && (
        <p className="jobs-panel__notice jobs-panel__notice--warn" role="status">
          {ingest.listNotice.message}
        </p>
      )}

      {ingest.pollNotice && (
        <div className="jobs-panel__notice jobs-panel__notice--warn" role="alert">
          <span>{ingest.pollNotice.message}</span>
          <button
            type="button"
            className="button button--small"
            onClick={ingest.clearPollNotice}
          >
            {ingestText("dismiss")}
          </button>
        </div>
      )}

      <div className="jobs-panel__body">
        <section className="jobs-panel__list" aria-label={ingestText("recentJobsLabel")}>
          <h3 className="jobs-panel__subtitle">
            {ingestText("recentHeading")}
            <button
              type="button"
              className="button button--small"
              onClick={() => void ingest.refreshList()}
            >
              {ingestText("refresh")}
            </button>
          </h3>

          {ingest.loadingList ? (
            <p className="jobs-panel__empty">{ingestText("loading")}</p>
          ) : jobList.length === 0 ? (
            // The empty state is decided on the MERGED list, not on `ingest.jobs`: a local entry
            // on its own is still a row, so the list is not empty while it is on screen.
            <p className="jobs-panel__empty">{ingestText("noJobs")}</p>
          ) : (
            <ul className="job-list">
              {jobList.map((entry) => (
                <JobListRow
                  key={
                    entry.kind === "job"
                      ? entry.job.id
                      : entry.kind === "compileJob"
                        ? entry.job.jobId
                        : entry.entry.key
                  }
                  entry={entry}
                  activeId={ingest.activeId}
                  selectedCompileJobId={selectedCompileJobId}
                  onFollow={(id) => {
                    // Selecting an ingest job is the other exclusive detail branch: the compile
                    // selection ends here so IngestJobView is the one on screen.
                    setSelectedCompileJobId(null);
                    ingest.follow(id);
                  }}
                  onFollowCompileJob={openCompileJob}
                />
              ))}
            </ul>
          )}
        </section>

        <section className="jobs-panel__detail" aria-label={ingestText("jobDetailLabel")}>
          {selectedCompileJob !== undefined ? (
            <CompileJobView job={selectedCompileJob} />
          ) : active ? (
            <>
              {/*
                The operator controls, for the job ON SCREEN and no other.

                Three rules live here, and all three are about not guessing:

                 - They are never disabled from the job's own status. Whether a job may
                   be deleted is the host's answer; a working job is REFUSED with
                   `409 job_still_working`, and that refusal is what the operator has to
                   read. Pre-judging it would hide the answer and invent a policy.
                 - There is no cancel and no stop. The upstream service cannot interrupt
                   a job, so a control promising that would be a promise this product
                   cannot keep.
                 - Each one is disabled while ITS request is out, so a second click is
                   not a second request.
              */}
              <div className="jobs-panel__controls">
                <button
                  type="button"
                  className="button button--small"
                  aria-label={ingestText("deleteJobLabel")(active.id)}
                  disabled={ingest.deletingIds.has(active.id) || ingest.retryingIds.has(active.id)}
                  onClick={() => void ingest.deleteJob(active.id)}
                >
                  {ingest.deletingIds.has(active.id)
                    ? ingestText("deleting")
                    : ingestText("delete")}
                </button>
                <button
                  type="button"
                  className="button button--small"
                  aria-label={ingestText("retryJobLabel")(active.id)}
                  disabled={ingest.deletingIds.has(active.id) || ingest.retryingIds.has(active.id)}
                  onClick={() => void ingest.retryJob(active.id)}
                >
                  {ingest.retryingIds.has(active.id)
                    ? ingestText("retrying")
                    : ingestText("retry")}
                </button>
                <span className="jobs-panel__hint">{ingestText("jobControlHint")}</span>
              </div>
              {ingest.following && (
                <p className="jobs-panel__following" role="status">
                  <span className="spinner" aria-hidden="true" />
                  {ingestText("updatingAutomatically")}
                </p>
              )}
              {/*
                THE EFFECTIVE ONTOLOGY CONTRACT, from the 202 for a freshly accepted job and
                from the snapshot afterwards — never the value requested here. A legacy row
                whose payload omits the key states the absence in words and invents nothing.
              */}
              <p className="jobs-panel__hint" data-testid="job-ontology-contract">
                {active.ontologyContract
                  ? ingestText("jobOntologyContract")(active.ontologyContract)
                  : ingestText("jobOntologyContractAbsent")}
              </p>
              {/*
                The job that is working NOW, when it is not this one. Same rule the re-attach
                uses (`mostRecentlyUpdatedRunning`), never a comparison of two clocks made here:
                "this detail is stale" is a claim about which job is running, and only the list
                knows that. Absent while the list is empty or settled, and then no banner is drawn.
              */}
              <IngestJobView job={active} runningJob={mostRecentlyUpdatedRunning(ingest.jobs)} />
            </>
          ) : (
            <p className="jobs-panel__empty">{ingestText("emptyDetail")}</p>
          )}
        </section>
      </div>

      {/*
        THE CORPUS LINT, last on the surface and behind its OWN trigger.

        It is mounted here so a person thinking about this Stack can reach it, and it is mounted
        UNCONDITIONALLY — never on an ingest, never on this panel opening. Its measurement is
        post-hoc and covers the whole corpus, which is precisely why it is not this ingest's lint
        and why nothing on this page may start it on the user's behalf. `stackId` is the link's
        tenant, the same one every read on this panel is scoped by.

        THE CLIENT IS THE HOOK'S OWN, not a new one: it carries `onUnauthorized`, so a 401 here
        signs the user out exactly like every other surface. The panel requires it as a prop, so
        this mount cannot forget it and a future one cannot either.
      */}
      <CorpusLintPanel client={ingest.client} stackId={ingest.stackId} />

      {/*
        THE CONTRADICTION ACTIONS, a sibling of the panels above and NOT a part of any job's view.

        Acting on a finding is Stack-scoped (R1-R3 name the Stack in the path), so it receives the
        same `client` the rest of this surface uses — which carries `onUnauthorized` — and the
        link's own `stackId`, exactly like the corpus lint panel above it.

        UNMOUNTED while the link names no Stack: there is no path segment to list or act on, and a
        request invented for a Stack nobody named is the one thing this product does not do.
      */}
      {ingest.stackId !== null && (
        <ContradictionActions
          client={ingest.client}
          stackId={ingest.stackId}
          // Two monotonic counters summed: a settled sequence (the hook's) and a source update
          // whose assessment succeeded (this panel's). Either one moving re-lists the findings.
          refreshToken={ingest.recompileSettled + findingsRefresh}
        />
      )}

      {/*
        THE ENTITY OVERRIDE ACTIONS, a sibling of the contradiction actions and NOT a part of any
        job's view.

        Retiring or superseding a relationship, and superseding a document, are Stack-scoped acts:
        this receives the same `client` the rest of this surface uses — which carries
        `onUnauthorized` — and the link's own `stackId`, exactly like the panels above it.

        UNMOUNTED while the link names no Stack: with no path segment to list or act on, a request
        invented for a Stack nobody named is the one thing this product does not do.
      */}
      {ingest.stackId !== null && (
        <EntityOverrides client={ingest.client} stackId={ingest.stackId} />
      )}
    </main>
  );
}
