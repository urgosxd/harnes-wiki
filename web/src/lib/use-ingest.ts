import { useCallback, useEffect, useRef, useState } from "react";
import { ApiClient, ApiError, type ListedDocument, type UploadedDocument } from "./api.ts";
import {
  compileBlockedByIngestFailure,
  isJobSettled,
  type CompileStatus,
  type IngestJob,
  type IngestStatus,
  type OntologyContract,
  type PollOutcome,
  type PollStopReason,
  type PollTransientFailure,
} from "./ingest.ts";
import { ingestText } from "./ingest-texts.ts";

/**
 * Owns the ingest-jobs view: the list, the polled job, and the stop notice.
 *
 * ## Reads take the link's tenant; writes take the caller's choice, then the link's
 *
 * `stackId` arrives already resolved from the link (see `tenant.ts`). Every READ — the
 * list, the poll — and the document resources carry it verbatim, because the service
 * scopes reads by Stack.
 *
 * A write (`start`, `ingestDocument`) resolves its Stack in one place, `effectiveStackId`:
 * the Stack chosen for that call wins, and the link's value is the fallback. Before that
 * helper existed the link's value was spread AFTER the caller's options, so a chosen
 * Stack was discarded with no error and the job went to the other tenant.
 *
 * When NEITHER source names a Stack, this hook is BLOCKED: it performs no request at all,
 * not a listing, not a poll, not a create. The honest reason is not performance —
 * a list read with no Stack is not an empty list, it is a read of whatever tenant the
 * endpoint happens to be bound to, which is exactly the coupling this product is
 * removing. `blockedProblem` is what the panel shows instead, and an ingest attempt in
 * that state reports the unresolved-Stack notice (`ingestText("unresolvedStackIdNotice")`)
 * rather than returning silently.
 *
 * ## The panel's choice is a source of its own, and it stops at the job it started
 *
 * `chooseStackId` records the Stack the user picked on this surface, and
 * `resolvedStackId` is that choice with the link as its fallback, so the panel never
 * derives the order itself. The choice scopes the WRITES it starts plus the poll for
 * the job they created — a job in Stack C has to be watched in Stack C, or the panel
 * shows nothing for it — and it deliberately does NOT scope the list, document or
 * upload reads, which stay the link's tenant. A choice that leaked into those would
 * relabel one Stack's jobs as another's.
 *
 * ## Three things this hook deliberately does NOT do
 *
 *  - It does not merge the two dimensions into one state. The job object is
 *    passed through exactly as the server returned it.
 *  - It does not invent progress. `progress` reaches the component untouched,
 *    `null` included.
 *  - It does not retry a 404 or a 503. Both are stated outcomes the user must
 *    see; a silent retry would turn "this job expired" into an endless spinner.
 *    The same applies to a Stack the service rejects: the answer is shown once.
 */

export type IngestNotice = {
  /**
   * `unavailable` is 503, `unknown` is 404, `not_configured` is our own 503, and
   * `stalled` is none of them: the job is known and its state is on screen, but it
   * will not advance. Four different facts, four different pieces of advice.
   *
   * `reconnecting` is a fifth and deliberately not a failure: the last read did not
   * answer, the follow is STILL RUNNING, and the last snapshot is still on screen. It is
   * reported by the loop itself, through `onTransient`, so it states what happened rather
   * than guessing from a timer that nothing has arrived.
   */
  kind: "unavailable" | "unknown" | "error" | "not_configured" | "stalled" | "reconnecting";
  message: string;
} | null;

/**
 * How often the Recent list is re-read while the panel is open.
 *
 * Five seconds, for a reason rather than a taste: the job on screen already polls at 250 ms
 * → 2 s, so this interval is only about the ROWS nobody is following — a job someone else
 * started, or one that finished a moment ago. Fast enough that the list is not visibly
 * stale when the panel opens, slow enough that a background tab does not read the list
 * every couple of seconds, and longer than the poll's own ceiling so the two never land in
 * lockstep.
 */
export const LIST_REFRESH_MS = 5_000;

/**
 * The copy for the two blocked cases is the texts module's, and this file only picks which
 * one applies:
 *
 *  - the link names no Stack and a READ is blocked -> `missingStackIdProblem`;
 *  - a WRITE names no Stack from either source -> `unresolvedStackIdNotice`.
 *
 * Two keys and not one, because the read's only fix is the link while a write also has the
 * choice on this surface. Neither sentence lives here any more: the rationale is in the
 * texts module beside the words, so changing one is a one-line diff.
 */

/**
 * Per-call options for the two ingest paths that write into a Stack.
 *
 * `stackId` is the caller's choice for this one call; the hook's link-derived Stack
 * remains the fallback, so a caller that passes nothing keeps exactly the old behavior.
 */
export interface IngestWriteOptions {
  compile?: boolean;
  /** The Stack this call belongs to. Wins over the link's. Blank means "not chosen". */
  stackId?: string | undefined;
  /**
   * The ontology contract the caller chose for this write. Absent means absent: the
   * request body carries no `ontologyContract` key at all, and the service's effective
   * default applies. Explicitly threaded through `recompileDocument`, which does NOT
   * spread `options` into its client call.
   */
  ontologyContract?: OntologyContract | undefined;
}

/**
 * Which Stack a write belongs to.
 *
 * ONE implementation on purpose. Two call sites each deciding their own argument order
 * is exactly how the bug this replaces survived: the link's value was spread last and
 * silently overwrote the choice. The order is the product rule — the Stack chosen for
 * this call wins, the link is the fallback — and `null` means neither answered.
 *
 * Blank counts as "not chosen" on both levels: an empty string would name a Stack
 * called "", and a request into a tenant nobody named is worse than no request.
 */
function effectiveStackId(chosen: string | undefined, fromLink: string | null): string | null {
  const chosenTrimmed = chosen?.trim();
  if (chosenTrimmed) return chosenTrimmed;
  const linkTrimmed = fromLink?.trim();
  return linkTrimmed ? linkTrimmed : null;
}

/** The single notice for "neither source named a Stack", on the channel 202s and rejections already use. */
function unresolvedStackIdNotice(): IngestNotice {
  return { kind: "error", message: ingestText("unresolvedStackIdNotice") };
}

/**
 * The options the Stack control offers.
 *
 * The host's list is the source of truth for what EXISTS, but not for what this page may
 * name: the link already named a Stack, and a list read that omits it — a stale cache, a
 * host that does not list every Stack — must not turn the current tenant into an
 * unselected blank. So the resolved id joins the front of the list and nothing a person
 * is working in gets dropped.
 */
function mergeStackIds(known: string[], resolved: string | null): string[] {
  const ids = known.map((id) => id.trim()).filter((id) => id !== "");
  if (resolved && !ids.includes(resolved)) ids.unshift(resolved);
  return ids;
}

/**
 * What happened to a document row, as the panel draws it.
 *
 * TWO outcomes, and they must never be drawn as one: a RETRACTION removes the wiki's compiled
 * source and leaves a tombstone that re-ingesting the same file clears, while a FILE DELETION
 * removes the stored bytes here, touches no wiki source, and is not reversible by re-ingesting.
 * One shared "removed" sentence would be false about one of them, and the reader would act on
 * it (re-ingest expecting the content back, or assume the wiki still compiles it).
 *
 * The `kind` is the ONLY thing the two sentences are selected by, so a caller that lands the
 * second verb cannot pick a wording: it declares which outcome it got and the table below
 * answers. This build's panel exposes ONE verb (the retraction), so nothing produces a
 * `deleted` outcome yet — the type and the rendering are ready for the day it does, and
 * `DOCUMENT_OUTCOME_TEXT` is exhaustive, so a new kind without a sentence is a compile error.
 */
export type DocumentRemovalOutcome =
  | { kind: "retracted"; documentId: string; filename: string }
  | { kind: "deleted"; documentId: string; filename: string };

/**
 * One sentence per outcome kind, in the texts module and nowhere else.
 *
 * `Record<DocumentRemovalOutcome["kind"], …>` is the guard, not a convenience: adding a kind
 * without adding its sentence does not typecheck, and no branch here can answer with another
 * kind's words.
 */
const DOCUMENT_OUTCOME_TEXT: Readonly<
  Record<DocumentRemovalOutcome["kind"], (filename: string) => string>
> = {
  retracted: ingestText("documentRetracted"),
  deleted: ingestText("documentDeleted"),
};

/** What the panel says about one document row's outcome. The kind decides, and only the kind. */
export function documentOutcomeText(outcome: DocumentRemovalOutcome): string {
  return DOCUMENT_OUTCOME_TEXT[outcome.kind](outcome.filename);
}

/**
 * What happened to one document's RE-COMPILE, as the row draws it.
 *
 * A SEPARATE union from `DocumentRemovalOutcome`, never an overload of it: removing a document
 * and re-compiling one are two different verbs with different results, and one shape shared by
 * both would let a retraction's sentence be handed a compile's result. Like the removal
 * outcome, the `kind` is the ONLY thing the sentence is selected by — a caller that lands
 * `done` cannot pick a failure's wording.
 *
 * `done` carries the job's own result: its id, both dimensions' status words exactly as the
 * wire published them, and the two counts when the payload carried them. `failed` carries the
 * backend's error text and the job id when a job existed at all — a refused POST has none, and
 * that difference is stated, never rendered as an empty id.
 */
export type DocumentRecompileOutcome =
  | {
      kind: "done";
      documentId: string;
      jobId: string;
      ingestStatus: IngestStatus;
      compileStatus: CompileStatus;
      /** `undefined` when the payload published no count: absent is never zero. */
      chunks?: number;
      requests?: number;
      /**
       * The EFFECTIVE contract the followed snapshot reported. Absent when the payload
       * omitted the key (a legacy row) or when no snapshot existed at all: the sentence
       * then states the absence instead of inventing a value.
       */
      ontologyContract?: OntologyContract;
    }
  | {
      kind: "failed";
      documentId: string;
      /** The job that failed, or `null` when the request itself was refused. */
      jobId: string | null;
      message: string;
      /** Same rule as `done`: the followed snapshot's effective value, when it reported one. */
      ontologyContract?: OntologyContract;
    };

/**
 * One sentence per re-compile outcome kind, in the texts module and nowhere else.
 *
 * `Record<DocumentRecompileOutcome["kind"], …>` is the guard: a new kind without a sentence
 * does not typecheck, and no branch here can answer with another kind's words.
 */
const DOCUMENT_RECOMPILE_TEXT: Readonly<{
  [K in DocumentRecompileOutcome["kind"]]: (
    outcome: Extract<DocumentRecompileOutcome, { kind: K }>,
  ) => string;
}> = {
  done: (outcome) =>
    ingestText("documentRecompileDone")(
      outcome.jobId,
      outcome.compileStatus,
      {
        chunks: outcome.chunks,
        requests: outcome.requests,
      },
      outcome.ontologyContract,
    ),
  failed: (outcome) =>
    ingestText("documentRecompileFailed")(
      outcome.jobId,
      outcome.message,
      outcome.ontologyContract,
    ),
};

/** What the panel says about one document's re-compile result. The kind decides, and only it. */
export function documentRecompileText(outcome: DocumentRecompileOutcome): string {
  switch (outcome.kind) {
    case "done":
      return DOCUMENT_RECOMPILE_TEXT.done(outcome);
    case "failed":
      return DOCUMENT_RECOMPILE_TEXT.failed(outcome);
  }
}

export interface UseIngestResult {
  /**
   * The tenant Stack, read once from the link and never defaulted or remembered.
   *
   * `null` means the link named none, which blocks every read and write below.
   */
  stackId: string | null;
  /**
   * The Stack this surface's writes belong to: the one chosen here, else the link's.
   *
   * `null` means neither answered, which is the S4 case. The panel says so and offers
   * no way to send a request into a tenant nobody named.
   */
  resolvedStackId: string | null;
  /**
   * The Stack ids the host offered, with the resolved id added when the host did not
   * list it. Never empty while a Stack is resolved, so the link's own value stays
   * selectable offline.
   */
  stackIds: string[];
  /** Choose the Stack for this surface's writes. `null` clears back to the link's. */
  chooseStackId(id: string | null): void;
  /** Why the surface is blocked, or `null` once the link named a Stack. */
  blockedProblem: string | null;
  /**
   * The transport this surface was built with, ALREADY carrying its 401 handler.
   *
   * Exposed rather than kept private because a surface mounted beside this panel is part of
   * the same session and has to fail the same way: a client built locally, with no
   * `onUnauthorized`, turns a dead session into an error sentence ("request failed with
   * 401") while every other surface asks for the password again. Handing out this exact
   * client is the only way a neighbouring mount can stay on that path, and the corpus lint
   * panel takes it as a REQUIRED prop for the same reason — so the next mount cannot
   * silently reintroduce the gap.
   */
  client: ApiClient;

  /** Files this user has uploaded, newest first. Each is a resource, not a job. */
  documents: ListedDocument[];
  uploading: boolean;
  listDocuments(): Promise<void>;
  upload(file: File): Promise<UploadedDocument | null>;
  removeDocument(id: string): Promise<void>;
  /**
   * Remove a document from the WIKI: the compiled source is deleted and the Stack is
   * recompiled without it.
   *
   * The action behind the panel's `Remove from wiki`, and deliberately NOT the delete: the
   * stored file stays here. It decides nothing about the document's state — the wiki owns
   * that, so a file that changed since its compile is exactly the one an owner retracts
   * (L2) — and a refusal reaches the operator through `documentsNotice` in the service's
   * own words, with the row left listed because nothing was removed.
   */
  retractDocument(id: string): Promise<void>;
  /** Start an ingest for an uploaded document, by reference. */
  ingestDocument(id: string, options?: IngestWriteOptions): Promise<void>;
  /**
   * Re-compile one uploaded document: a NEW job for that document with `compile: true`, then
   * the existing follow of the accepted job.
   *
   * One verb and one request: it does not mint an endpoint of its own, and it does not promise
   * a compile-only run — this route re-ingests the document's source upstream and compiles it,
   * which is why the copy names a re-compile and never "only the compile".
   */
  recompileDocument(id: string, options?: IngestWriteOptions): Promise<void>;
  /** Ids with a re-compile in flight, so ONE row disables its own control and nothing else. */
  recompilingIds: ReadonlySet<string>;
  /** The accepted job each in-flight re-compile is following, by document id. */
  recompileJobIds: Readonly<Record<string, string>>;
  /** The settled outcome of each document's last re-compile, by document id. */
  recompileOutcomes: Readonly<Record<string, DocumentRecompileOutcome>>;
  /** Set when an upload or listing failed. Distinct from a poll notice. */
  documentsNotice: IngestNotice;
  /**
   * The outcome of the last document removal that SUCCEEDED, or `null`.
   *
   * Separate from `documentsNotice` on purpose: a notice is a refusal (nothing happened), this
   * is what did happen. Optional only so a hand-built result object written before the second
   * outcome existed still satisfies the type; the hook always sets it, to `null` until one
   * succeeds.
   */
  documentsOutcome?: DocumentRemovalOutcome | null;

  jobs: IngestJob[];
  activeJob: IngestJob | null;
  activeId: string | null;
  loadingList: boolean;
  listNotice: IngestNotice;
  pollNotice: IngestNotice;
  starting: boolean;
  /** True while the active job is being polled. */
  following: boolean;
  /**
   * Tell the hook the jobs panel is on screen, and that it is gone again.
   *
   * The interval refresh is scoped to the panel being OPEN, and this hook is created above
   * the view switch — deliberately, so a follow survives a trip to the chat — so the panel
   * is the only thing that knows. `true` while mounted, `false` on the way out.
   */
  setListLive(live: boolean): void;
  /** Start an ingest from a source. A chosen `stackId` wins over the link's Stack. */
  start(source: string, options?: IngestWriteOptions): Promise<void>;
  /**
   * Watch a job. `stackId` is the Stack THAT job belongs to; without it the link's
   * Stack is used, so a row picked from the link's list is read in the link's tenant.
   */
  follow(id: string, options?: { stackId?: string | undefined }): void;
  stopFollowing(): void;
  refreshList(): Promise<void>;
  /**
   * Delete one job. A chosen `stackId` wins over the link's, like every other write.
   *
   * The service's refusal is the answer: a working job is not interrupted, it is
   * refused with `409 job_still_working`, and that is what the user reads. Nothing
   * repeats a rejected request.
   */
  deleteJob(id: string, options?: { stackId?: string | undefined }): Promise<void>;
  /**
   * Ask the service to ingest the same source again, as a NEW job, and follow it.
   *
   * Refusals travel the same way a delete's do; a retry that is refused leaves the
   * job on screen exactly as it was. An ACCEPTED retry that names no job is the one
   * case where the old view is cleared instead of kept: see `retryJob`.
   */
  retryJob(id: string, options?: { stackId?: string | undefined }): Promise<void>;
  /** Ids with a DELETE in flight, so a row disables its own button and nothing else. */
  deletingIds: ReadonlySet<string>;
  /** Ids with a retry POST in flight, kept apart from `deletingIds` for the same reason. */
  retryingIds: ReadonlySet<string>;
  /** Ids with a retraction POST in flight, kept apart from the other two for the same reason. */
  retractingIds: ReadonlySet<string>;
  clearPollNotice(): void;
}

export function useIngest({
  client,
  stackId,
  listRefreshMs = LIST_REFRESH_MS,
}: {
  client: ApiClient;
  /** The tenant, already resolved from the link. `null` blocks the whole surface. */
  stackId: string | null;
  /** Injection seam for tests: how often the list is re-read while it is live. */
  listRefreshMs?: number;
}): UseIngestResult {
  // Read once and never mutated: the link is the only source, so there is no
  // selection to track and nothing a later render could contradict.
  const blocked = stackId === null;

  const [documents, setDocuments] = useState<ListedDocument[]>([]);
  // The last successful removal, held APART from `documentsNotice`: a refusal and an outcome
  // are two different facts, and one state for both would let a stale outcome sit under the
  // refusal that explains why nothing happened.
  const [documentsOutcome, setDocumentsOutcome] = useState<DocumentRemovalOutcome | null>(null);
  /**
   * The listed rows as they are NOW, for a callback that must not depend on them.
   *
   * A removal has to say WHICH file it was about (`filename`), and re-creating `retractDocument`
   * on every list read would change its identity under the panel. One ref carries the name
   * without adding a dependency that only one of the two facts needs.
   */
  const documentsRef = useRef<ListedDocument[]>([]);
  useEffect(() => {
    documentsRef.current = documents;
  }, [documents]);
  const [uploading, setUploading] = useState(false);
  const [documentsNotice, setDocumentsNotice] = useState<IngestNotice>(null);
  const [jobs, setJobs] = useState<IngestJob[]>([]);
  const [activeJob, setActiveJob] = useState<IngestJob | null>(null);
  const [activeId, setActiveId] = useState<string | null>(null);
  // Not "true then corrected": with no tenant there is no list to load, and a
  // loading state that never resolves would look like a slow server.
  const [loadingList, setLoadingList] = useState(!blocked);
  const [listNotice, setListNotice] = useState<IngestNotice>(null);
  const [pollNotice, setPollNotice] = useState<IngestNotice>(null);
  const [starting, setStarting] = useState(false);
  const [following, setFollowing] = useState(false);
  // Whether the jobs panel is on screen. The interval refresh is scoped to this and not to
  // the hook's lifetime, because the hook outlives the view on purpose.
  const [listLive, setListLive] = useState(false);
  // The user's explicit choice on this surface. `null` until they pick: the link's value
  // is applied as the fallback by `resolvedStackId` rather than copied into state, so a
  // link that changes still decides until someone chooses otherwise.
  const [chosenStackId, setChosenStackId] = useState<string | null>(null);
  // What the host says exists. Empty is a real answer — "no choices to offer" — and it
  // does not erase the link's Stack, which `mergeStackIds` keeps.
  const [knownStackIds, setKnownStackIds] = useState<string[]>([]);
  // Per-id, per-control in-flight markers. Two sets rather than one boolean: the panel
  // disables and labels the button that is actually out, and a retry on one job must
  // not look like a delete on another.
  const [deletingIds, setDeletingIds] = useState<ReadonlySet<string>>(new Set());
  const [retryingIds, setRetryingIds] = useState<ReadonlySet<string>>(new Set());
  // The document rows' own control: a retraction in flight disables THAT row's button and
  // no other, the same per-id rule the job controls follow.
  const [retractingIds, setRetractingIds] = useState<ReadonlySet<string>>(new Set());
  // The re-compile control's own three facts: which documents have a run in flight, the job
  // each accepted run is following, and the settled outcome each document is left holding.
  // Kept apart from `retractingIds` because a retraction and a re-compile are two requests.
  const [recompilingIds, setRecompilingIds] = useState<ReadonlySet<string>>(new Set());
  const [recompileJobIds, setRecompileJobIds] = useState<Readonly<Record<string, string>>>({});
  const [recompileOutcomes, setRecompileOutcomes] = useState<
    Readonly<Record<string, DocumentRecompileOutcome>>
  >({});
  /**
   * The same ids, as a guard rather than as a render input.
   *
   * A second click on a button whose state has not re-rendered yet must not become a
   * second request, and reading the state for that would make every callback depend on
   * it. One key per control, so a delete and a retry of the same job stay independent.
   */
  const inFlight = useRef<Set<string>>(new Set());

  const abortRef = useRef<AbortController | null>(null);

  /**
   * Whether a list read is outstanding.
   *
   * Read by the interval tick and by nothing else: an explicit refresh (mount, and after
   * every action) keeps its old behaviour of simply asking, because dropping it would make
   * the list the user just changed wait for a tick. A timer, on the other hand, must not
   * stack a second read on a host that has not answered the first.
   */
  const listInFlight = useRef(false);

  /**
   * Whether the list has answered at least once on this visit.
   *
   * The re-attach decision below waits for a real answer rather than for a mount: an empty
   * list is a fact, a list that has not arrived is not, and a failed first read must not
   * spend the visit's one chance to adopt a job.
   */
  const listReadOnce = useRef(false);

  /**
   * Whether the re-attach automation has had its chance on this visit.
   *
   * One chance, taken once: the automation adopts a job, or decides there is none to adopt,
   * and then it is over — for the user's explicit choices (a follow of another job, a
   * `stopFollowing`) and for the job it adopted ending, this visit is the user's.
   */
  const autoResumeDone = useRef(false);

  /**
   * The choices the control offers.
   *
   * A failed read is NOT a failed surface: a host that cannot list its Stacks still
   * accepts writes into the one the link names, so this degrades to "no choices beyond
   * the link's" instead of blocking anything. Decided here, once, so no caller has to
   * invent a fallback list of its own.
   */
  const loadStackIds = useCallback(async () => {
    try {
      setKnownStackIds(await client.listStackIds());
    } catch {
      setKnownStackIds([]);
    }
  }, [client]);

  useEffect(() => {
    void loadStackIds();
  }, [loadStackIds]);

  // The one place the order lives for this surface: the choice, then the link.
  const resolvedStackId = effectiveStackId(chosenStackId ?? undefined, stackId);

  const stackIds = mergeStackIds(knownStackIds, resolvedStackId);

  const chooseStackId = useCallback((id: string | null) => {
    const trimmed = id?.trim();
    setChosenStackId(trimmed ? trimmed : null);
  }, []);

  const listDocuments = useCallback(async () => {
    if (!stackId) return;
    try {
      setDocuments(await client.listDocuments());
      setDocumentsNotice(null);
    } catch (error) {
      setDocumentsNotice(noticeFor(error));
    }
  }, [client, stackId]);

  useEffect(() => {
    void listDocuments();
  }, [listDocuments]);

  /**
   * Upload one file.
   *
   * An upload does NOT start an ingest. Keeping them apart is the point of the
   * resource having identity: the same document can be ingested again after a
   * failed compile without being uploaded twice, and a user can store a file now
   * and decide later whether it belongs in the wiki.
   */
  const upload = useCallback(
    async (file: File): Promise<UploadedDocument | null> => {
      if (!stackId) return null;
      setUploading(true);
      setDocumentsNotice(null);
      try {
        const stored = await client.uploadDocument(file);
        await listDocuments();
        return stored;
      } catch (error) {
        setDocumentsNotice(noticeFor(error));
        return null;
      } finally {
        setUploading(false);
      }
    },
    [client, listDocuments, stackId],
  );

  const removeDocument = useCallback(
    async (id: string) => {
      if (!stackId) return;
      try {
        await client.deleteDocument(id);
        await listDocuments();
      } catch (error) {
        setDocumentsNotice(noticeFor(error));
      }
    },
    [client, listDocuments, stackId],
  );

  const refreshList = useCallback(async () => {
    if (!stackId) return;
    listInFlight.current = true;
    try {
      const list = await client.listIngestJobs(stackId);
      setJobs(list);
      listReadOnce.current = true;
      setListNotice(null);
    } catch (error) {
      setListNotice(noticeFor(error));
    } finally {
      listInFlight.current = false;
      setLoadingList(false);
    }
  }, [client, stackId]);

  useEffect(() => {
    void refreshList();
  }, [refreshList]);

  /**
   * Re-read the list on an interval, while the panel says it is open.
   *
   * A tick that lands on an outstanding read is DROPPED rather than queued, which is what
   * keeps a slow host from being asked again before it has answered. With no Stack the
   * timer is not even created: there is nothing safe to read, and `refreshList` refuses
   * anyway.
   */
  useEffect(() => {
    if (!listLive || !stackId) return;
    const timer = setInterval(() => {
      if (listInFlight.current) return;
      void refreshList();
    }, listRefreshMs);
    return () => clearInterval(timer);
  }, [listLive, listRefreshMs, refreshList, stackId]);

  // A poll loop outliving the view would keep calling a component that no longer
  // exists; the abort is what actually ends it.
  useEffect(() => () => abortRef.current?.abort(), []);

  const stopFollowing = useCallback(() => {
    abortRef.current?.abort();
    abortRef.current = null;
    setFollowing(false);
    // The loop that just ended no longer reports its own ending (see `follow`), so the
    // stop states it: a notice about a follow that is over describes nothing.
    setPollNotice(null);
    // Stopping IS an instruction: the automation must not start another follow behind it.
    autoResumeDone.current = true;
  }, []);

  /**
   * Watch a job until it ends, and tell the caller how it ended.
   *
   * ONE loop for every caller: `follow` is the public form (the job list, a retraction, an
   * accepted retry, the re-attach) and it ignores the ending, while a re-compile passes
   * `onEnd` so the row it started from can record what the job it follows settled to. A second
   * poller for the same job would be two readers of one snapshot and two answers.
   *
   * `current` is false when this loop was SUPERSEDED or stopped before it ended: its ending is
   * not the screen's news, so it writes nothing on the shared channels, but the caller that
   * started it still has to hear that it is over — otherwise a row would stay "running"
   * forever behind a loop nobody is watching.
   */
  const followJob = useCallback(
    (
      id: string,
      options: {
        stackId?: string | undefined;
        onEnd?: (outcome: PollOutcome | undefined, current: boolean) => void;
      } = {},
    ) => {
      // Asking to watch something specific is the user taking the screen: whatever the
      // automation might have adopted on this visit, it does not get to do it now.
      autoResumeDone.current = true;
      // A job is watched in the Stack it belongs to: the one chosen for its start, else
      // the link's. Nothing to follow without one — the read would answer for whichever
      // Stack the endpoint is bound to. Only an explicit per-job Stack is honored here:
      // the surface's own choice must not leak onto a row picked from the link's list,
      // which is why this does not fall back to `resolvedStackId`.
      const targetStackId = effectiveStackId(options.stackId, stackId);
      if (!targetStackId) {
        options.onEnd?.(undefined, false);
        return;
      }
      stopFollowing();
      const controller = new AbortController();
      abortRef.current = controller;
      setActiveId(id);
      setFollowing(true);
      setPollNotice(null);

      void client
        .pollIngestJob(id, {
          signal: controller.signal,
          stackId: targetStackId,
          onUpdate: (job) => {
            setActiveJob(job);
            // A read that succeeded ends the reconnect: the notice a blip put on screen is
            // cleared by the recovery itself, not by the user clicking Dismiss.
            setPollNotice((current) => (current?.kind === "reconnecting" ? null : current));
          },
          onTransient: (failure) => setPollNotice(reconnectingNotice(failure)),
        })
        .then((outcome) => {
          // A loop that was SUPERSEDED is not this panel's news any more, so it writes
          // nothing: its ending is `aborted`, and reporting that here would overwrite the
          // notice of whatever ended it — which is exactly how an accepted retry that
          // named no job lost its explanation. `stopFollowing` states the stop itself.
          const current = abortRef.current === controller;
          if (current) {
            abortRef.current = null;
            setFollowing(false);
            setPollNotice(noticeForOutcome(outcome));
            // A settled job changes the list's summary; a failed one may not appear
            // there at all if the list read failed earlier.
            if (outcome.reason === "settled") void refreshList();
          }
          options.onEnd?.(outcome, current);
        })
        .catch(() => {
          const current = abortRef.current === controller;
          if (current) {
            abortRef.current = null;
            setFollowing(false);
          }
          options.onEnd?.(undefined, current);
        });
    },
    [client, refreshList, stackId, stopFollowing],
  );

  const follow = useCallback(
    (id: string, options: { stackId?: string | undefined } = {}) => {
      followJob(id, { stackId: options.stackId });
    },
    [followJob],
  );

  /**
   * The re-attach: on the first list read of a visit, adopt the job that is still working.
   *
   * This is the fix for "I have to press F5 to see the job again". It is AUTOMATIC and has
   * no link parameter (Option A of `odd/tasks/ingest-follow-resilience.md` L3): the whole
   * point is that a plain reload of the same link gets the state back, so making the
   * recovery depend on the user editing the URL would reintroduce the action being removed.
   *
   * It runs at most once per visit, and it yields to the user in every direction: a job
   * already being followed, an explicit `follow` of another job, a `stopFollowing`, and the
   * adopted job ending all end it, because a screen that keeps re-adopting jobs is a screen
   * the user cannot steer.
   */
  useEffect(() => {
    if (autoResumeDone.current || !listReadOnce.current) return;
    // One chance, whatever the answer: adopting nothing is also a decision.
    autoResumeDone.current = true;
    // Something is already on screen (a job started from the form before the list
    // answered, say). Never replace it.
    if (activeId !== null) return;
    const candidate = mostRecentlyUpdatedRunning(jobs);
    if (candidate) follow(candidate.id);
  }, [activeId, follow, jobs]);

  /**
   * Remove one document from the wiki through the retraction endpoint.
   *
   * Declared after `follow` and `listDocuments` for the same reason `ingestDocument` is:
   * it uses both, and dependencies listed before their declarations would throw.
   *
   * Same shape as `removeDocument` — call, surface a refusal on the documents notice,
   * refresh the list — plus the two things a retraction has that a delete does not:
   * a Stack it belongs to (resolved by the one precedence helper, never guessed) and a job
   * id to follow, because the wiki ANSWERS with the deletion-and-recompile it accepted
   * rather than performing it silently.
   *
   * A refusal is not a removal: the notice carries the service's sentence verbatim (it
   * names the variable or the endpoint that would work) and the row stays listed. Nothing
   * repeats a rejected request, and the per-row marker drops a second click on the SAME
   * row while the first is out.
   */
  const retractDocument = useCallback(
    async (id: string) => {
      const targetStackId = effectiveStackId(undefined, resolvedStackId);
      if (!targetStackId) {
        setDocumentsNotice(unresolvedStackIdNotice());
        return;
      }
      const key = `retract:${id}`;
      if (inFlight.current.has(key)) return;
      inFlight.current.add(key);
      setRetractingIds((current) => withId(current, id));
      setDocumentsNotice(null);
      // The previous outcome describes a removal that is no longer the last thing that
      // happened; leaving it up would let it read as the answer to THIS click.
      setDocumentsOutcome(null);
      try {
        const jobId = await client.retractDocument(id, targetStackId);
        // Accepted: the deletion and the recompile that follows it are ONE job upstream,
        // and this panel is the only surface that can watch it.
        if (jobId) follow(jobId, { stackId: targetStackId });
        // The one outcome this build can produce, and it names its own kind: the row was
        // RETRACTED — tombstoned, not deleted — so nothing may draw it as a deletion.
        setDocumentsOutcome({
          kind: "retracted",
          documentId: id,
          filename: documentsRef.current.find((row) => row.id === id)?.filename ?? id,
        });
        await listDocuments();
      } catch (error) {
        setDocumentsNotice(noticeFor(error));
      } finally {
        inFlight.current.delete(key);
        setRetractingIds((current) => withoutId(current, id));
      }
    },
    [client, follow, listDocuments, resolvedStackId],
  );

  /**
   * Start an ingest for an uploaded document, by reference.
   *
   * Declared after `follow` and `refreshList` on purpose: it uses both, and
   * depending on declarations that appear later would make the dependency list a
   * lie told to silence a linter.
   */
  const ingestDocument = useCallback(
    async (id: string, options: IngestWriteOptions = {}) => {
      // Same rule and same helper as `start`: choice first, link as fallback, and a
      // notice instead of a silent no-op when neither names a Stack.
      const targetStackId = effectiveStackId(options.stackId, resolvedStackId);
      if (!targetStackId) {
        setPollNotice(unresolvedStackIdNotice());
        return;
      }
      setPollNotice(null);
      try {
        const accepted = await client.startIngestForDocument(id, {
          ...options,
          stackId: targetStackId,
        });
        // The job is watched in the Stack it was created in, not the link's.
        follow(accepted.jobId, { stackId: targetStackId });
      } catch (error) {
        setPollNotice(noticeFor(error));
        return;
      }
      void refreshList();
    },
    [client, follow, refreshList, resolvedStackId],
  );

  /**
   * Re-compile one uploaded document, in the Stack this surface writes into.
   *
   * The existing consumer route, not a new one: `POST /api/ingest/jobs` with the document and
   * an EXPLICIT `compile: true` produces an upstream job that re-ingests that document's
   * source and compiles it, so this verb promises a re-compile and never a compile-only run.
   *
   * Three facts reach the row, in this order:
   *
   *  - the run is IN FLIGHT from the click (`recompilingIds`), and the previous verdict is
   *    dropped at the same moment: it described the run before this click;
   *  - an accepted job id is recorded as soon as the 202 names it (`recompileJobIds`), so the
   *    row can say which job it is waiting for;
   *  - the accepted job is FOLLOWED by the same loop every other control uses, and its ending
   *    becomes the settled outcome (`recompileOutcomes`). Nothing here starts a second poller.
   *
   * A POST that is refused is not a job: the row records the backend's own words with no job
   * id, the marker drops, and nothing is followed. The in-flight key is held until the
   * followed job ends, not merely until the POST answers, so a second click during the
   * follow cannot become a second job either.
   */
  const recompileDocument = useCallback(
    async (id: string, options: IngestWriteOptions = {}) => {
      // The one precedence rule, the same helper every other write uses.
      const targetStackId = effectiveStackId(options.stackId, resolvedStackId);
      if (!targetStackId) {
        setPollNotice(unresolvedStackIdNotice());
        return;
      }
      const key = `recompile:${id}`;
      if (inFlight.current.has(key)) return;
      inFlight.current.add(key);
      setRecompilingIds((current) => withId(current, id));
      setRecompileJobIds((current) => withoutKey(current, id));
      setRecompileOutcomes((current) => withoutKey(current, id));
      setPollNotice(null);

      let accepted;
      try {
        accepted = await client.startIngestForDocument(id, {
          compile: true,
          stackId: targetStackId,
          // The Recompilar route does not spread `options`, so the chosen contract is
          // threaded explicitly: absent stays absent, never a `null` or `"persist"` key.
          ...(options.ontologyContract ? { ontologyContract: options.ontologyContract } : {}),
        });
      } catch (error) {
        setRecompileOutcomes((current) => ({
          ...current,
          [id]: {
            kind: "failed",
            documentId: id,
            jobId: null,
            // The service's own sentence, as `noticeFor` exposes it: the code-bearing
            // refusals keep their code prefix, and a body that said nothing becomes the
            // refusal sentence rather than `request failed with 400`.
            message: noticeFor(error)?.message ?? ingestText("noticeUnreadable"),
          },
        }));
        inFlight.current.delete(key);
        setRecompilingIds((current) => withoutId(current, id));
        return;
      }

      setRecompileJobIds((current) => ({ ...current, [id]: accepted.jobId }));
      followJob(accepted.jobId, {
        stackId: targetStackId,
        onEnd: (outcome, current) => {
          inFlight.current.delete(key);
          setRecompilingIds((ids) => withoutId(ids, id));
          setRecompileJobIds((ids) => withoutKey(ids, id));
          // Superseded or stopped, or a transport that threw: nothing is recorded, because
          // this loop is not the screen's news any more — and a failed verdict nobody
          // observed would be a verdict this hook invented.
          if (!current || !outcome || outcome.reason === "aborted") return;
          const settled: DocumentRecompileOutcome =
            outcome.reason === "settled" && outcome.job
              ? recompileOutcomeFor(outcome.job, id)
              : {
                  kind: "failed",
                  documentId: id,
                  jobId: accepted.jobId,
                  message:
                    noticeForOutcome(outcome)?.message ??
                    (outcome.job
                      ? recompileFailureText(outcome.job)
                      : ingestText("noticeUnreadable")),
                  ...(outcome.job?.ontologyContract !== undefined
                    ? { ontologyContract: outcome.job.ontologyContract }
                    : {}),
                };
          setRecompileOutcomes((currentOutcomes) => ({
            ...currentOutcomes,
            [id]: settled,
          }));
        },
      });
      void refreshList();
    },
    [client, followJob, refreshList, resolvedStackId],
  );

  const start = useCallback(
    async (source: string, options: IngestWriteOptions = {}) => {
      // The choice wins, the link is the fallback. Neither answering is a fact the user
      // must see: the previous silent `return` made the form look like a dead button.
      const targetStackId = effectiveStackId(options.stackId, resolvedStackId);
      if (!targetStackId) {
        setPollNotice(unresolvedStackIdNotice());
        return;
      }
      const trimmed = source.trim();
      if (!trimmed || starting) return;
      setStarting(true);
      setPollNotice(null);
      try {
        const accepted = await client.startIngest(trimmed, { ...options, stackId: targetStackId });
        // Both dimensions arrive with the 202, so the view has something true to
        // render before the first poll returns.
        setActiveJob({
          id: accepted.jobId,
          source: trimmed,
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
          ingest: accepted.ingest,
          compile: accepted.compile,
          // The EFFECTIVE contract the 202 reported, so the effective value is on screen
          // before the first poll answers. Never the requested value.
          ontologyContract: accepted.ontologyContract,
        });
        // This job belongs to `targetStackId`, so it is polled there even when the link
        // named no Stack: the POST alone would leave the panel with nothing to show.
        follow(accepted.jobId, { stackId: targetStackId });
      } catch (error) {
        // A rejected StackId lands here as the server's answer, shown once. There is
        // no retry loop: the tenant is a fact of the link, not a transient failure.
        setPollNotice(noticeFor(error));
      } finally {
        setStarting(false);
        void refreshList();
      }
    },
    [client, follow, refreshList, resolvedStackId, starting],
  );

  /**
   * Delete one job.
   *
   * ## What the hook does NOT decide
   *
   * Whether a job is deletable. The service owns that: a working job is refused with
   * `409 job_still_working`, and that refusal is the answer to show. Guessing from a
   * status snapshot would refuse jobs the host would accept and accept jobs it will not.
   *
   * ## One click, one request
   *
   * A second click while the first request is out is dropped here rather than sent
   * twice, and a rejection is never repeated. Only a successful delete stops the poll
   * and clears the detail — doing it any earlier would close the view of a job that the
   * host just told us still exists.
   */
  const deleteJob = useCallback(
    async (id: string, options: { stackId?: string | undefined } = {}) => {
      const targetStackId = effectiveStackId(options.stackId, resolvedStackId);
      if (!targetStackId) {
        setPollNotice(unresolvedStackIdNotice());
        return;
      }
      const key = `delete:${id}`;
      if (inFlight.current.has(key)) return;
      inFlight.current.add(key);
      setDeletingIds((current) => withId(current, id));
      setPollNotice(null);
      try {
        await client.deleteIngestJob(id, targetStackId);
      } catch (error) {
        setPollNotice(noticeFor(error));
        return;
      } finally {
        inFlight.current.delete(key);
        setDeletingIds((current) => withoutId(current, id));
      }
      // The job is gone, so watching it is watching nothing: the poll ends and the
      // detail pane is cleared when this was the job on screen. A different job being
      // watched is left exactly as it was.
      if (activeId === id) {
        stopFollowing();
        setActiveJob(null);
        setActiveId(null);
      }
      void refreshList();
    },
    [activeId, client, refreshList, resolvedStackId, stopFollowing],
  );

  /**
   * Retry one job: the service creates a NEW job from the same source.
   *
   * The follow moves to the id the answer carries (`jobId`, else `id`), because that is
   * the job that will make progress — reading the old one would show a job the retry did
   * not restart.
   *
   * ## The accepted retry that names no job
   *
   * This compiler ANSWERS 202 with the new id, so an answer without one is not a refusal:
   * the retry was accepted and there is simply nothing to follow. Leaving the screen as it
   * was would be the silent lie this exists to fix — the OLD job keeps being polled and
   * keeps its own `lint` on screen, so a reader takes the previous run's findings as the
   * new run's. So the old view is cleared exactly as a successful delete clears it, and
   * the panel says why it is empty and where the new job is instead.
   */
  const retryJob = useCallback(
    async (id: string, options: { stackId?: string | undefined } = {}) => {
      const targetStackId = effectiveStackId(options.stackId, resolvedStackId);
      if (!targetStackId) {
        setPollNotice(unresolvedStackIdNotice());
        return;
      }
      const key = `retry:${id}`;
      if (inFlight.current.has(key)) return;
      inFlight.current.add(key);
      setRetryingIds((current) => withId(current, id));
      setPollNotice(null);
      try {
        const newJobId = await client.retryIngestJob(id, targetStackId);
        if (newJobId) {
          follow(newJobId, { stackId: targetStackId });
        } else {
          // Accepted but unnamed: nothing can be followed, and what is on screen describes
          // the run this retry did NOT restart. Same two setters, same order, as a
          // successful delete clearing its own job — the detail must not outlive its job.
          stopFollowing();
          setActiveJob(null);
          setActiveId(null);
          setPollNotice(retryNamedNoJobNotice());
        }
      } catch (error) {
        setPollNotice(noticeFor(error));
        return;
      } finally {
        inFlight.current.delete(key);
        setRetryingIds((current) => withoutId(current, id));
      }
      // The new job exists even when the answer did not name it: the list is where it shows up.
      void refreshList();
    },
    [client, follow, refreshList, resolvedStackId, stopFollowing],
  );

  return {
    stackId,
    resolvedStackId,
    stackIds,
    chooseStackId,
    blockedProblem: blocked ? ingestText("missingStackIdProblem") : null,
    client,
    documents,
    uploading,
    listDocuments,
    upload,
    removeDocument,
    retractDocument,
    ingestDocument,
    recompileDocument,
    recompilingIds,
    recompileJobIds,
    recompileOutcomes,
    documentsNotice,
    documentsOutcome,
    jobs,
    activeJob,
    activeId,
    loadingList,
    listNotice,
    pollNotice,
    starting,
    following,
    setListLive,
    start,
    follow,
    stopFollowing,
    refreshList,
    deleteJob,
    retryJob,
    deletingIds,
    retryingIds,
    retractingIds,
    clearPollNotice: () => setPollNotice(null),
  };
}

/**
 * The job the re-attach should adopt: the most recently updated one that still has work
 * ahead of it.
 *
 * "Still running" is NOT `!isJobSettled`. A job whose ingest failed while its compile reads
 * `queued` is not settled by the pair, but nothing will ever start that compile
 * (`compileBlockedByIngestFailure`), so adopting it would open the panel on a corpse and
 * then report it stalled. The candidate set is therefore "not settled AND not blocked", and
 * `updatedAt` — which the producer writes on every transition — picks the freshest.
 *
 * A tie keeps the earlier job in the list's order, and an unparsable timestamp cannot win
 * over a real one: neither is worth a second rule.
 *
 * EXPORTED because the panel needs the SAME answer to a different question: not "which job do I
 * adopt" but "is the job on screen that one at all". A second copy of this set-and-order rule at
 * the panel would be a second definition of "still running", and the day one changes the banner
 * would name the wrong job - so the panel imports THIS one.
 */
export function mostRecentlyUpdatedRunning(jobs: IngestJob[]): IngestJob | undefined {
  const updatedAtMs = (job: IngestJob): number => {
    const at = Date.parse(job.updatedAt);
    return Number.isNaN(at) ? Number.NEGATIVE_INFINITY : at;
  };
  return jobs
    .filter((job) => !isJobSettled(job) && !compileBlockedByIngestFailure(job))
    .reduce<IngestJob | undefined>(
      (best, job) => (best === undefined || updatedAtMs(job) > updatedAtMs(best) ? job : best),
      undefined,
    );
}

/** The same record with `key` removed, as a new value so React sees the change. */
function withoutKey<T>(
  record: Readonly<Record<string, T>>,
  key: string,
): Readonly<Record<string, T>> {
  if (!(key in record)) return record;
  const next: Record<string, T> = { ...record };
  delete next[key];
  return next;
}

/**
 * The settled verdict of a re-compile whose followed job reached a terminal state.
 *
 * `done` ONLY when the compile succeeded, because a compile was what the operator asked for:
 * a compile that settled `failed`, `busy` or `skipped` is a failure of that request, and it is
 * reported with the backend's own words. The counts travel only when the payload published
 * them — absent is not zero, so an unpublised count is left out rather than filled in.
 */
function recompileOutcomeFor(job: IngestJob, documentId: string): DocumentRecompileOutcome {
  if (job.compile.status === "succeeded") {
    const detail = job.compile.detail;
    return {
      kind: "done",
      documentId,
      jobId: job.id,
      ingestStatus: job.ingest.status,
      compileStatus: job.compile.status,
      ...(detail?.chunks !== undefined ? { chunks: detail.chunks } : {}),
      ...(detail?.requests !== undefined ? { requests: detail.requests } : {}),
      ...(job.ontologyContract !== undefined ? { ontologyContract: job.ontologyContract } : {}),
    };
  }
  return {
    kind: "failed",
    documentId,
    jobId: job.id,
    message: recompileFailureText(job),
    ...(job.ontologyContract !== undefined ? { ontologyContract: job.ontologyContract } : {}),
  };
}

/**
 * Why a followed job did not re-compile, in the backend's own words.
 *
 * Both halves are read, and the compile's error comes first because that is the request the
 * operator made: `compile.error`, then `ingest.error`, then either half's `message`. Only a
 * snapshot that said nothing at all falls back to a sentence of ours, and that sentence states
 * the two status words it read rather than guessing a cause.
 */
function recompileFailureText(job: IngestJob): string {
  const candidates = [job.compile.error, job.ingest.error, job.compile.message, job.ingest.message];
  for (const candidate of candidates) {
    const said = candidate?.trim();
    if (said) return said;
  }
  return ingestText("documentRecompileNotSucceeded")(job.compile.status, job.ingest.status);
}

/** The same set with `id` added, as a new value so React sees the change. */
function withId(ids: ReadonlySet<string>, id: string): ReadonlySet<string> {
  const next = new Set(ids);
  next.add(id);
  return next;
}

/** The same set with `id` removed, as a new value. */
function withoutId(ids: ReadonlySet<string>, id: string): ReadonlySet<string> {
  const next = new Set(ids);
  next.delete(id);
  return next;
}

/**
 * A refusal, in the words the service used.
 *
 * The code is prepended when the message does not already carry it, because
 * `job_still_working` and `job_changed` are the two facts an operator distinguishes and
 * the sentence alone may not name either. A body that said nothing at all is stated as
 * the refusal it is, rather than as `request failed with 409` — that reads like a
 * temporary network fault, and invites exactly the retry loop this surface refuses.
 */
function refusalMessage(error: ApiError): string {
  const said = error.message.trim();
  const heardNothing = said === "" || said === `request failed with ${error.status}`;
  if (heardNothing) {
    return error.code
      ? ingestText("refusalHostSaid")(error.code)
      : ingestText("refusalServiceSaid")(error.status);
  }
  return error.code && !said.includes(error.code)
    ? ingestText("refusalCodePrefix")(error.code, said)
    : said;
}

/**
 * A document refusal, in the service's own words.
 *
 * The sentence is the answer here: it names the retraction endpoint that would allow the
 * delete. So it is NOT prefixed with the code (unlike {@link refusalMessage}, where the
 * code is the fact) and it is not rewritten — a paraphrase could drop the endpoint. Only
 * a body that said nothing at all falls back to a sentence of our own, and that sentence
 * is the refusal's OWN fact (see {@link DOCUMENT_REFUSAL_FALLBACKS}): the two document
 * refusals are opposites, so one shared sentence would state the opposite of one of them.
 */
function documentRefusalMessage(error: ApiError): string {
  // The trailing default is for the type, not a reachable path: the caller only routes
  // codes whose fallback is declared in the table.
  return (
    serviceSaid(error) ??
    DOCUMENT_REFUSAL_FALLBACKS[error.code ?? ""] ??
    ingestText("documentRefusalIngested")
  );
}

/**
 * What the service actually said, or `undefined` when it said nothing at all.
 *
 * "Heard nothing" has exactly two shapes on this client: an empty message, and the
 * client's own `request failed with <status>`. Both mean the CALLER has to supply a
 * sentence, and deciding that in one place is what keeps two refusals of the same status
 * from growing two different ideas of what an empty body means.
 *
 * The `request failed with <status>` literal is NOT copy and stays HERE on purpose: it is
 * a comparison against the shape this repository's own `ApiError` builds, so it has to
 * keep matching that module's string. Moving it into the texts module would hand a
 * translation a constant that must never change.
 */
function serviceSaid(error: ApiError): string | undefined {
  const said = error.message.trim();
  if (said === "" || said === `request failed with ${error.status}`) return undefined;
  return said;
}

/**
 * The notice for a read that failed while the follow keeps going.
 *
 * Two sentences, and both halves are load-bearing: what the read said, and that the job is
 * still being followed. Without the second the message reads like the failure the loop
 * used to end on — which is the bug this replaces.
 */
export function reconnectingNotice(failure: PollTransientFailure): IngestNotice {
  const said = failure.message.trim();
  return {
    kind: "reconnecting",
    message: ingestText("reconnecting")(
      said === "" ? ingestText("noAnswer") : said,
    ),
  };
}

/** Map a stop reason to what the user can act on. */
export function noticeForOutcome(outcome: PollOutcome): IngestNotice {
  const reason: PollStopReason = outcome.reason;
  if (reason === "settled" || reason === "aborted") return null;
  if (reason === "unavailable") {
    return {
      kind: "unavailable",
      message: outcome.message ?? ingestText("noticeUnavailable"),
    };
  }
  if (reason === "unknown") {
    return {
      kind: "unknown",
      message: outcome.message ?? ingestText("noticeUnknown"),
    };
  }
  if (reason === "stalled") {
    // Not `unknown`: the job IS known, and its last state is still on screen. What
    // stopped is progress, and the fix is a new ingest, not a reload.
    return {
      kind: "stalled",
      message: outcome.message ?? ingestText("noticeStalled"),
    };
  }
  return { kind: "error", message: outcome.message ?? ingestText("noticeUnreadable") };
}

/**
 * The upstream job-control refusals: the two codes a delete or a retry can carry.
 *
 * These are an ALLOW-LIST on purpose. A `409` reaching this surface is one of two
 * unrelated facts, and the only thing that separates them is the code the response
 * carries — so the branch below has to name the codes that mean "the host answered
 * about this job" rather than assume any code at all does. The concurrency lock that
 * `start` hits also arrives with a code of its own (`busy`), and that one is not a
 * job-control answer.
 */
const JOB_CONTROL_REFUSAL_CODES: ReadonlySet<string> = new Set(["job_still_working", "job_changed"]);

/**
 * The document refusals: the answers whose SUBJECT is a document, on the same status code.
 *
 * Two of them, and they are opposites on purpose: `DELETE /documents/:id` answers `409
 * document_ingested` while the wiki still compiles these bytes, and `POST
 * /documents/:id/retract` answers `409 document_not_ingested` when we never recorded an
 * ingest for that document in that Stack. Each message names what would work, so both
 * reach the screen VERBATIM.
 *
 * It belongs to a THIRD fact — neither a job that is working nor a lock — so it is
 * classified by name here rather than by status below. One list, one branch: the next
 * document refusal is added here, not as a second `if`.
 *
 * Each code carries its OWN fallback sentence, used only when the answer said nothing at
 * all. Sharing one would be false: "this document is ingested; retract it before it can be
 * deleted" is the delete guard's fact, and a not-ingested refusal means there is no ingest
 * in that Stack at all. Both sentences — and the rationale above — live in the texts
 * module; this table only maps a code to the key it reads.
 */
const DOCUMENT_REFUSAL_FALLBACKS: Readonly<Record<string, string>> = {
  document_ingested: ingestText("documentRefusalIngested"),
  document_not_ingested: ingestText("documentRefusalNotIngested"),
};

const DOCUMENT_REFUSAL_CODES: ReadonlySet<string> = new Set(
  Object.keys(DOCUMENT_REFUSAL_FALLBACKS),
);

/**
 * What a retry that was ACCEPTED without naming a job says.
 *
 * Not a failure and not a refusal: the run was started. The sentence — and why it says what
 * it says — lives in the texts module under `retryNamedNoJob`.
 */
function retryNamedNoJobNotice(): IngestNotice {
  return { kind: "error", message: ingestText("retryNamedNoJob") };
}

/**
 * The `503`s whose subject is a RETRACTION, each with the sentence to show when the answer
 * itself said nothing.
 *
 * The server used to answer one code (`source_retraction_unavailable`) for four different
 * causes; it now answers one code per cause, additively, so this table has to know every
 * one of them or a correct answer reaches the screen as "this host does not track jobs" —
 * a third fact nobody established. The split matters here for exactly the reason it
 * mattered on the server: a CAPABILITY gap is honest advice to an operator, while an
 * unread LISTING says nothing about what the wiki holds and must not read as "there is
 * nothing there".
 *
 * The selector's own failure has ONE code and ONE cause-neutral sentence, and the older name
 * for that cause (`source_retraction_unavailable`) resolves to it too: the sentence that name
 * used to carry claimed the wiki lists no source, which the column behind the selector — two
 * producers, two preimages — stopped establishing.
 */
const RETRACTION_FALLBACKS: Readonly<Record<string, string>> = {
  // The SELECTOR failed: no source we can tie to this document. The sentence is about our
  // search and refuses the conclusion — the column carries two producers' preimages, so this
  // is not a statement about the wiki's inventory (see the texts module's key).
  source_identity_unresolved: ingestText("retractionIdentityUnresolved"),
  // The name this deployment answered BEFORE `source_identity_unresolved` existed. Mapped to
  // the same honest sentence on purpose: the claim it used to carry needed a reliable selector
  // and no longer has one, so inheriting an older server's code must not resurrect it here.
  source_retraction_unavailable: ingestText("retractionIdentityUnresolved"),
  retraction_not_configured: ingestText("retractionUnavailable"),
  retraction_disabled: ingestText("retractionUnavailable"),
  retraction_route_not_served: ingestText("retractionUnavailable"),
  // Neither of these knows anything about the wiki's contents.
  source_listing_unreachable: ingestText("retractionListingUnread"),
  source_listing_unreadable: ingestText("retractionListingUnread"),
};

/**
 * Map an HTTP failure to a notice.
 *
 * The one distinction that matters: 503 means "not configured / not tracked",
 * which is a deployment fact the user cannot fix, while 404 means "this id is
 * gone", which is a job fact with retention behind it.
 */
export function noticeFor(error: unknown): IngestNotice {
  if (error instanceof ApiError) {
    if (error.status === 503) {
      // A retraction this deployment cannot perform is NOT "this host does not track jobs".
      // That sentence reports the wrong deployment gap and drops the fact an operator has to
      // act on, so the service's own words are what reach the screen.
      const retractionFallback = error.code ? RETRACTION_FALLBACKS[error.code] : undefined;
      if (retractionFallback !== undefined) {
        return {
          kind: "unavailable",
          message: serviceSaid(error) ?? retractionFallback,
        };
      }
      return {
        kind: "unavailable",
        message:
          error.code === "ingest_not_configured"
            ? ingestText("noticeNotConfigured")
            : ingestText("noticeNotTracking"),
      };
    }
    if (error.status === 404) {
      return { kind: "unknown", message: ingestText("noticeUnknown") };
    }
    if (error.status === 409) {
      // One status, THREE unrelated facts — and the response is the only thing that tells
      // them apart, so nothing here is branched on that the caller cannot see.
      //
      // A document refusal (`document_ingested`) is the delete guard answering: these
      // bytes are still compiled by the wiki. Its message is passed through VERBATIM,
      // because it is the only part of the answer that names what would work
      // (`POST /documents/<id>/retract`), and paraphrasing it into the concurrency
      // sentence would be a false statement *and* would hide the fix.
      //
      // A job-control refusal (`job_still_working`, `job_changed`) is the host's ANSWER
      // about one job: a working job is refused rather than interrupted, and a job that
      // moved under us is refused too. One friendly sentence for both would erase the
      // difference the user has to act on and would hide the code the service chose, so
      // its own words reach the screen, once.
      //
      // Any other 409 on these routes is the concurrency lock — `start` hitting an ingest
      // that is already running — and that is a retry signal, not a failure. It keeps the
      // sentence this surface has always shown for it, unchanged.
      if (error.code && DOCUMENT_REFUSAL_CODES.has(error.code)) {
        return { kind: "error", message: documentRefusalMessage(error) };
      }
      if (error.code && JOB_CONTROL_REFUSAL_CODES.has(error.code)) {
        return { kind: "error", message: refusalMessage(error) };
      }
      return { kind: "error", message: ingestText("noticeAlreadyRunning") };
    }
    return { kind: "error", message: error.message };
  }
  if (error instanceof Error) return { kind: "error", message: error.message };
  return { kind: "error", message: String(error) };
}
