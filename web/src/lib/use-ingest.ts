import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ApiClient,
  ApiError,
  type CompileMode,
  type ListedDocument,
  type StackCompileKgDocumentStatus,
  type StackCompileKgResult,
  type StackCompileResult,
  type UploadedDocument,
} from "./api.ts";
import { COMPILE_JOB_TERMINAL_STATUSES } from "./compile-job.ts";
import type {
  CompileJob,
  CompileJobAccepted,
} from "./compile-job.ts";
import {
  compileBlockedByIngestFailure,
  isJobSettled,
  type IngestJob,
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
 * THE COMPILE-JOB POLL WINDOW (compile-job-consumer S4): 3 s → 5 s with backoff, no SSE.
 *
 * The first wait is the floor of the window and the ceiling is its top; each wait grows by
 * half its current value and never crosses the ceiling. Exported so a test can prove the curve
 * with an injected sleep instead of waiting three seconds.
 */
export const COMPILE_JOB_POLL_INITIAL_MS = 3_000;
export const COMPILE_JOB_POLL_MAX_MS = 5_000;

/**
 * How many consecutive failed reads a compile-job follow tolerates before it stops.
 *
 * A dead host cannot poll forever: the follow stops after this many consecutive failures (a
 * readable snapshot resets the count) and keeps the last readable snapshot on screen. Nothing
 * is marked settled — only a terminal job status settles.
 */
export const COMPILE_JOB_MAX_CONSECUTIVE_FAILURES = 5;

/**
 * The job statuses that end a compile job — `COMPILE_JOB_TERMINAL_STATUSES` from the shared
 * contract module (done, partial, failed, busy), so the hook and the view can never disagree.
 * Polling stops at the first readable one.
 */

/** The next wait in the 3-5 s curve: grow by half, never above the ceiling. */
function nextCompileJobPollDelay(current: number): number {
  return Math.min(COMPILE_JOB_POLL_MAX_MS, Math.ceil(current * 1.5));
}

/** The real timer behind `pollSleep`, abortable so an unmount ends the wait at once. */
function defaultPollSleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal?.aborted) return resolve();
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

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
   * default applies. Explicitly threaded through `ingestDocument` (which picks the keys
   * it forwards); `recompileDocument` takes no body, so it never carries one.
   */
  ontologyContract?: OntologyContract | undefined;
  /**
   * The compile mode to pass through on a recompile: `all` asks for a forced full
   * recompilation and `changed` for the incremental one. ABSENT means absent: no `mode`
   * query key is sent at all, so the service's own default applies. Read only by
   * `recompileDocument` (the compile-job create and the two sync compile steps); the other
   * writes on this surface carry no compile mode.
   */
  mode?: CompileMode | undefined;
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
 * The FOUR steps one «Recompilar todo» click runs, in the order it runs them (recompile-todo S6).
 *
 * The tokens are internal keys, not wire values: each one names the client call it performs, and
 * the visible name of each step comes from the texts module through `RECOMPILE_STEP_LABEL` below.
 */
export type RecompileStep = "wiki" | "kg" | "lintKg" | "lintCorpus";

/** One reason group of the KG documents that were skipped, as the payload named them. */
export interface RecompileKgSkippedGroup {
  readonly count: number;
  /** The payload's own reason (e.g. `"no_chunks"`), absent when it named none. */
  readonly reason?: string;
}

/**
 * What ONE stack-wide KG compile reported, derived from its 200 body (recompile-todo-honest-status
 * S1/S3).
 *
 * Counts come from `totals` when readable and are counted from `documents[]` otherwise; a count
 * neither source published stays ABSENT rather than becoming a 0 nobody measured. `skippedGroups`
 * carries one entry per reason the payload gave (documents whose reason is unreadable are counted
 * without one), and `failedNotes` is each failed document's own account, in the backend's words.
 */
export interface RecompileKgFacts {
  readonly documents?: number;
  readonly compiled?: number;
  readonly skipped?: number;
  readonly failed?: number;
  readonly skippedGroups: readonly RecompileKgSkippedGroup[];
  readonly failedNotes: readonly string[];
}

/**
 * What ONE step of a «Recompilar todo» run settled as.
 *
 * A discriminated union on `kind`, and `kind` is the ONLY thing a sentence is selected by: a
 * caller that lands `failed` cannot pick a success's wording, and a step whose real outcome was
 * "nothing compiled" or "the answer could not be read" cannot pretend to be `ok`. The six kinds
 * are the six facts a step can report (recompile-todo-honest-status S3):
 *
 *  - `ok` — the call answered 2xx AND what it reported is a success: the wiki compile with no
 *    `errors[]` (its counts and legacy `dimensions.source` ride along in `result`), or the KG
 *    compile with `compiled > 0` and `failed === 0` (or with 0 documents and nothing to compile),
 *    which carries its counts in `kg`. The two lints carry neither;
 *  - `warning` — the wiki compile answered 200 with a NON-EMPTY `errors[]`: attention, never a
 *    clean ok;
 *  - `skipped` — the KG compile answered 200 having compiled nothing while there were documents
 *    to compile: attention, never ok. `kg` carries the counts and the skipped reasons;
 *  - `unknown` — a 200 whose body was absent, unparseable or carried no readable totals or
 *    documents: the outcome is unknown and nothing is invented;
 *  - `failed` — any refusal or transport failure that is not the lock, OR a KG 200 that reported
 *    `failed > 0`, in the backend's own words or with the failed documents' own detail;
 *  - `busy` — the ONE refusal the sequence treats as a stop signal: `409` whose error `code` is in
 *    `RECOMPILE_BUSY_CODES`. It is classified by the CODE allow-list, never by the message text.
 */
export type RecompileStepOutcome =
  | { kind: "ok"; step: RecompileStep; result?: StackCompileResult; kg?: RecompileKgFacts }
  | { kind: "warning"; step: RecompileStep; result: StackCompileResult }
  | { kind: "skipped"; step: RecompileStep; kg: RecompileKgFacts }
  | { kind: "unknown"; step: RecompileStep }
  | { kind: "failed"; step: RecompileStep; message: string }
  | { kind: "busy"; step: RecompileStep; message: string };

/**
 * THE FOUR STEPS' OWN NAMES, read from the texts module through an exhaustive table.
 *
 * `Record<RecompileStep, string>` is the guard: a step added to the union without a name in the
 * texts module does not typecheck.
 */
const RECOMPILE_STEP_LABEL: Readonly<Record<RecompileStep, string>> = {
  wiki: ingestText("recompileStepWiki"),
  kg: ingestText("recompileStepKg"),
  lintKg: ingestText("recompileStepLintKg"),
  lintCorpus: ingestText("recompileStepLintCorpus"),
};

/**
 * One sentence per step outcome kind, in the texts module and nowhere else.
 *
 * `Record<RecompileStepOutcome["kind"], …>` is the guard: a new kind without a sentence does not
 * typecheck, and no branch here can answer with another kind's words.
 */
const DOCUMENT_RECOMPILE_STEP_TEXT: Readonly<{
  [K in RecompileStepOutcome["kind"]]: (
    outcome: Extract<RecompileStepOutcome, { kind: K }>,
  ) => string;
}> = {
  ok: (outcome) => {
    const label = RECOMPILE_STEP_LABEL[outcome.step];
    // Only the two compiles publish counts; the lints have nothing to add to their name.
    const summary =
      outcome.step === "kg"
        ? outcome.kg === undefined
          ? ""
          : kgOkDetail(outcome.kg)
        : outcome.step === "wiki"
          ? wikiCountsDetail(outcome.result ?? {})
          : "";
    return summary === ""
      ? ingestText("recompileStepOk")(label)
      : ingestText("recompileStepOkDetail")(label, summary);
  },
  warning: (outcome) => {
    const label = RECOMPILE_STEP_LABEL[outcome.step];
    const errors = outcome.result.errors?.length ?? 0;
    const detail = wikiCountsDetail(outcome.result);
    return detail === ""
      ? ingestText("recompileStepWarning")(label, errors)
      : ingestText("recompileStepWarningDetail")(label, errors, detail);
  },
  skipped: (outcome) => {
    const label = RECOMPILE_STEP_LABEL[outcome.step];
    const detail = kgSkippedDetail(outcome.kg);
    return detail === ""
      ? ingestText("recompileStepSkipped")(label)
      : ingestText("recompileStepSkippedDetail")(label, detail);
  },
  unknown: (outcome) => ingestText("recompileStepUnknown")(RECOMPILE_STEP_LABEL[outcome.step]),
  failed: (outcome) =>
    ingestText("recompileStepFailed")(RECOMPILE_STEP_LABEL[outcome.step], outcome.message),
  busy: (outcome) =>
    ingestText("recompileStepBusy")(RECOMPILE_STEP_LABEL[outcome.step], outcome.message),
};

/** What the panel says about ONE step of a «Recompilar todo» run. The kind decides, and only it. */
export function documentRecompileStepText(outcome: RecompileStepOutcome): string {
  switch (outcome.kind) {
    case "ok":
      return DOCUMENT_RECOMPILE_STEP_TEXT.ok(outcome);
    case "warning":
      return DOCUMENT_RECOMPILE_STEP_TEXT.warning(outcome);
    case "skipped":
      return DOCUMENT_RECOMPILE_STEP_TEXT.skipped(outcome);
    case "unknown":
      return DOCUMENT_RECOMPILE_STEP_TEXT.unknown(outcome);
    case "failed":
      return DOCUMENT_RECOMPILE_STEP_TEXT.failed(outcome);
    case "busy":
      return DOCUMENT_RECOMPILE_STEP_TEXT.busy(outcome);
  }
}

/**
 * THE WIKI COMPILE'S OWN DETAIL: its real counts when readable, else the legacy `dimensions.source`.
 *
 * Both shapes are tolerated, and neither is invented: a legacy boolean `compiled` is not a count, so
 * a payload that carried only the legacy fields prints only the legacy sentence, and one that
 * carried only the real counts prints only the counts.
 */
function wikiCountsDetail(result: StackCompileResult): string {
  const counts = ingestText("recompileWikiCounts")({
    compiled: typeof result.compiled === "number" ? result.compiled : undefined,
    skipped: result.skipped,
    deleted: result.deleted,
  });
  const dimensions =
    result.source === undefined
      ? ""
      : ingestText("documentRecompileDimensions")({
          status: result.source.status,
          chunks: result.source.chunks,
        });
  return ingestText("recompileDetailJoin")([counts, dimensions]);
}

/** The KG compile's readable counts, in one sentence, or `""` when it published none. */
function kgCountsDetail(kg: RecompileKgFacts): string {
  return ingestText("recompileStepKgCounts")({
    compiled: kg.compiled,
    skipped: kg.skipped,
    failed: kg.failed,
    documents: kg.documents,
  });
}

/** «N documentos skipped (reason)» per reason group, or `""` when nothing was skipped. */
function kgSkippedGroupsDetail(groups: readonly RecompileKgSkippedGroup[]): string {
  return ingestText("recompileDetailJoin")(
    groups.map((group) =>
      ingestText("recompileStepKgSkippedGroup")(group.count, group.reason),
    ),
  );
}

/**
 * The detail of a KG step that settled as `skipped` (attention): the skipped groups when the
 * payload named them, else the plain skipped count, else the readable counts — never a fabricated
 * number and never an invented reason.
 */
function kgSkippedDetail(kg: RecompileKgFacts): string {
  const groups = kgSkippedGroupsDetail(kg.skippedGroups);
  if (groups !== "") return groups;
  if (kg.skipped !== undefined && kg.skipped > 0) {
    return ingestText("recompileStepKgSkippedGroup")(kg.skipped, undefined);
  }
  return kgCountsDetail(kg);
}

/**
 * The detail of a KG step that settled as `ok`: its counts, plus what it skipped, plus — when there
 * was nothing to compile at all — the honest 0-documents note. A skipped document is EXPECTED and
 * is not an error, so it is named beside the ok rather than turning it into a warning.
 */
function kgOkDetail(kg: RecompileKgFacts): string {
  const counts = kgCountsDetail(kg);
  if (kg.documents === 0 && kg.compiled === 0 && kg.failed === 0) {
    return ingestText("recompileDetailJoin")([
      counts,
      ingestText("recompileKgNothingToCompile"),
    ]);
  }
  return ingestText("recompileDetailJoin")([counts, kgSkippedGroupsDetail(kg.skippedGroups)]);
}

/** The detail of a KG step that settled as `failed`: the counts and each failed document's account. */
function kgFailureDetail(kg: RecompileKgFacts): string {
  return ingestText("recompileDetailJoin")([
    kgCountsDetail(kg),
    ingestText("recompileKgFailedDocuments")(kg.failedNotes),
  ]);
}

/**
 * WHAT A KG 200 ACTUALLY REPORTED, read into counts (recompile-todo-honest-status S1/S3).
 *
 * `totals` first; a count the totals did not publish is counted from `documents[]` when the payload
 * published that array AND at least one of its entries carries a readable `status`. Those are the
 * ONLY two things that publish a count: a body with no readable totals number and no readable
 * document status has nothing to read, and `documents.length` alone would assert a compiled/skipped
 * of 0 nobody measured — so that shape answers `undefined`, which the step reports as `unknown`.
 */
function kgFactsOf(result: StackCompileKgResult): RecompileKgFacts | undefined {
  const totals = result.totals;
  const documents = result.documents;
  /**
   * WHETHER THERE IS ANYTHING TO COUNT FROM, before a single number is derived.
   *
   * Two sources publish a count: the `totals` block (when at least one of its four counts is a
   * readable number) and the `documents[]` array's own `status` tokens. An array whose entries
   * carry NO readable status and no totals publishes no count at all, and counting `documents.length`
   * alone would assert a compiled/skipped of 0 nobody read — so that shape answers `undefined`, and
   * the step reports `unknown`. Deriving the counts from `documents[]` when the statuses are readable
   * and the totals are not stays supported: that is a real body with real per-document facts.
   */
  const totalsReadable = [totals?.documents, totals?.compiled, totals?.skipped, totals?.failed].some(
    (value) => value !== undefined,
  );
  const documentStatusesReadable = (documents ?? []).some(
    (document) => document.status !== undefined,
  );
  if (!totalsReadable && !documentStatusesReadable) return undefined;
  const counted = (status: StackCompileKgDocumentStatus): number | undefined =>
    documents === undefined
      ? undefined
      : documents.filter((document) => document.status === status).length;
  const documentsCount = totals?.documents ?? (documents === undefined ? undefined : documents.length);
  const compiled = totals?.compiled ?? counted("compiled");
  const skipped = totals?.skipped ?? counted("skipped");
  const failed = totals?.failed ?? counted("failed");
  if (
    documentsCount === undefined &&
    compiled === undefined &&
    skipped === undefined &&
    failed === undefined
  ) {
    return undefined;
  }
  // One group per reason the payload named, in the order the payload listed the documents. A
  // document whose reason was absent or unreadable is counted in a group of its own, with no
  // reason: what the payload did not say is never invented.
  const byReason = new Map<string | undefined, number>();
  for (const document of documents ?? []) {
    if (document.status !== "skipped") continue;
    byReason.set(document.reason, (byReason.get(document.reason) ?? 0) + 1);
  }
  const skippedGroups: RecompileKgSkippedGroup[] = [];
  for (const [reason, count] of byReason) {
    skippedGroups.push(reason === undefined ? { count } : { count, reason });
  }
  // The totals can name MORE skipped documents than `documents[]` listed (an entry the reader
  // dropped, or a document the producer did not enumerate): the remainder is stated without a
  // reason rather than silently dropped or attributed to somebody else's.
  const grouped = skippedGroups.reduce((sum, group) => sum + group.count, 0);
  if (skipped !== undefined && skipped > grouped) {
    skippedGroups.push({ count: skipped - grouped });
  }
  const failedNotes: string[] = [];
  for (const document of documents ?? []) {
    if (document.status !== "failed") continue;
    const said = document.error ?? document.reason;
    if (said === undefined) continue;
    failedNotes.push(
      ingestText("recompileKgFailedNote")(document.filename ?? document.documentId, said),
    );
  }
  return {
    ...(documentsCount === undefined ? {} : { documents: documentsCount }),
    ...(compiled === undefined ? {} : { compiled }),
    ...(skipped === undefined ? {} : { skipped }),
    ...(failed === undefined ? {} : { failed }),
    skippedGroups,
    failedNotes,
  };
}

/**
 * THE KG STEP'S OUTCOME (recompile-todo-honest-status S3).
 *
 * `failed > 0` is a failure with detail; `compiled > 0` with `failed === 0` is ok (the skipped
 * documents still named); `compiled === 0` with `documents > 0` is `skipped` — attention, never ok;
 * and 0 documents with 0 compiled and 0 failed is an honest ok. Anything the payload did not say
 * enough about to decide is `unknown`.
 */
function kgStepOutcome(result: StackCompileKgResult): RecompileStepOutcome {
  const kg = kgFactsOf(result);
  if (kg === undefined) return { kind: "unknown", step: "kg" };
  const { documents, compiled, failed } = kg;
  if (failed !== undefined && failed > 0) {
    return { kind: "failed", step: "kg", message: kgFailureDetail(kg) };
  }
  if (compiled !== undefined && compiled > 0 && failed === 0) {
    return { kind: "ok", step: "kg", kg };
  }
  if (compiled === 0 && failed === 0) {
    if (documents === 0) return { kind: "ok", step: "kg", kg };
    if (documents !== undefined && documents > 0) return { kind: "skipped", step: "kg", kg };
  }
  return { kind: "unknown", step: "kg" };
}

/**
 * THE WIKI STEP'S OUTCOME (recompile-todo-honest-status S3): a 200 whose `errors[]` is non-empty is
 * a warning and never a clean ok; a 200 without errors is ok, with whatever counts it published.
 */
function wikiStepOutcome(result: StackCompileResult): RecompileStepOutcome {
  const errors = result.errors ?? [];
  return errors.length > 0
    ? { kind: "warning", step: "wiki", result }
    : { kind: "ok", step: "wiki", result };
}

/**
 * The row-level phase of one «Recompilar todo» run.
 *
 * `running` is the phase while the sequence is in flight (the row then draws the steps that
 * already settled); the other three are its settled verdicts, in the order they dominate:
 * `busy` (a step hit the lock and the sequence stopped — it wins even when an earlier step had
 * failed, which is the precedence this surface has always had), `failed` (a step FAILED — whether it
 * was refused or its 200 body reported failed documents — and the remaining steps still ran), `done`
 * (every step settled on something other than a failure or the lock). A `warning`, `skipped` or
 * `unknown` step is not a failure: the summary sentence (`recompileSummaryText`) is what states it
 * honestly, so the verdict can be `done` while the summary is not green.
 */
export type DocumentRecompileVerdict = "running" | "done" | "failed" | "busy";

/**
 * What one document row holds for its last «Recompilar todo» run.
 *
 * Keyed by the document id the click came from, exactly like the single compile it replaces: the
 * per-document id is the KEY the state is recorded under, never a path parameter, because every
 * step but the corpus lint is Stack-wide. `steps` is the per-step result, in execution order.
 */
export interface DocumentRecompileOutcome {
  readonly documentId: string;
  readonly kind: DocumentRecompileVerdict;
  readonly steps: readonly RecompileStepOutcome[];
}

/**
 * THE STABLE KEY OF THE LOCAL, EPHEMERAL «RECOMPILAR TODO» ENTRY OF ONE STACK
 * (local-recompile-entry S2/S8).
 *
 * The key names the TARGET Stack captured at click time — the same value `recompileDocument`
 * already resolves for that run — and never the render-time `resolvedStackId`, so switching the
 * panel's Stack control does not relabel a run already in flight. One entry per Stack: a second
 * click in the same Stack updates this same key rather than adding another row, and no server job
 * id is ever minted for it.
 */
export function localRecompileKey(stackId: string): string {
  return `local:recompile:${stackId}`;
}

/**
 * ONE LOCAL «Recompilar todo» ENTRY OF THE RECENT LIST (local-recompile-entry S1-S3/S8).
 *
 * It is NOT an `IngestJob`: it has no server id, it is not followable through `follow()`, and it is
 * never passed to `describeJob`, `isJobSettled` or `mostRecentlyUpdatedRunning`, which keep
 * receiving the server's own jobs. It carries the SAME `DocumentRecompileOutcome` the document row
 * already holds — reused, never recomposed — so the row renders the live per-step state while the
 * four steps run and the honest settled outcome afterwards.
 */
export interface LocalRecompileEntry {
  /** `local:recompile:<stackId>`, the row's stable key. */
  readonly key: string;
  /** The Stack captured at click time, which is also the key's suffix. */
  readonly stackId: string;
  /** The run's state: the document row's own record, from the click to the settled verdict. */
  readonly outcome: DocumentRecompileOutcome;
}

/**
 * ONE ROW OF THE LIST THE PANEL RENDERS: a server ingest job, a compile job, or the local
 * recompile entry.
 *
 * A discriminated union on purpose, so the render decider in the panel can never treat the local
 * entry as an `IngestJob`: it has no `id`, no status pair, and nothing to follow. The server's own
 * ingest rows stay `IngestJob` untouched, the compile rows carry the tolerant `CompileJob`, and
 * the empty state is decided on the MERGED list's length.
 */
export type JobListEntry =
  | { readonly kind: "job"; readonly job: IngestJob }
  | { readonly kind: "compileJob"; readonly job: CompileJob }
  | { readonly kind: "localRecompile"; readonly entry: LocalRecompileEntry };

/**
 * THE MERGED LIST: the local entries, the server's ingest jobs, and the Stack's compile jobs, in
 * that order.
 *
 * Derived on every render from three separate sources — the local entry never lives inside
 * `jobs`, and the compile list is its own read — so the 5 s `refreshList` poll, which only ever
 * writes `setJobs`, cannot erase the local entry (local-recompile-entry S2). A hand-built result
 * object that predates the entry passes `undefined`, which merges as no local rows; a caller with
 * no compile list passes `undefined` too, which merges as no compile rows.
 */
export function jobListEntries(
  jobs: readonly IngestJob[],
  localRecompiles: readonly LocalRecompileEntry[] | undefined,
  compileJobs: readonly CompileJob[] | undefined = undefined,
): JobListEntry[] {
  return [
    ...(localRecompiles ?? []).map(
      (entry): JobListEntry => ({ kind: "localRecompile", entry }),
    ),
    ...jobs.map((job): JobListEntry => ({ kind: "job", job })),
    ...(compileJobs ?? []).map((job): JobListEntry => ({ kind: "compileJob", job })),
  ];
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
   * Re-compile EVERYTHING for this Stack from the content already stored, in FOUR SEQUENTIAL
   * body-less requests (recompile-todo S6): the wiki prose, the stack-wide KG compile, the KG
   * lint and finally the corpus lint.
   *
   * The per-document id is the key the row's state is recorded under, not a path parameter: three
   * of the four steps are Stack-wide. A failing step does NOT abort the ones after it — the reader
   * has to see the partial result — except `409 busy`, which stops the sequence there. Nothing
   * re-ingests, no `POST /ingest/jobs` is made and nothing is followed.
   */
  recompileDocument(id: string, options?: IngestWriteOptions): Promise<void>;
  /**
   * Create a compile job for this Stack and follow it (compile-job-consumer S4). Optional only
   * so hand-built result objects written before this action existed still satisfy the type.
   */
  startCompileJob?(stackId: string): Promise<CompileJobAccepted | undefined>;
  /**
   * Follow one compile job with 3-5 s backoff polling (compile-job-consumer S4). Stops at a
   * terminal status or after a bounded run of consecutive read failures. Optional for the same
   * type-compatibility reason as `startCompileJob`.
   */
  followCompileJob?(jobId: string, stackId: string): Promise<void>;
  /** Ids with a sequence in flight, so ONE row disables its own control and nothing else. */
  recompilingIds: ReadonlySet<string>;
  /**
   * The live state of each document's last «Recompilar todo» run, by document id.
   *
   * Present from the click (`kind: "running"`, with the steps that already settled) until the
   * sequence is over, when the record carries the settled verdict and every step's own result.
   */
  recompileOutcomes: Readonly<Record<string, DocumentRecompileOutcome>>;
  /**
   * HOW MANY «Recompilar todo» SEQUENCES HAVE SETTLED, ever.
   *
   * A monotonic counter and not a flag: the surface threads it into the findings panel as a
   * refresh token, so the panel re-reads the papers the compile just changed without the hook
   * knowing anything about findings. It only moves when a sequence actually RAN: an unresolved
   * Stack or a dropped second click leaves it alone.
   */
  recompileSettled: number;
  /**
   * HOW MANY COMPILE JOBS SETTLED, ever (compile-job-consumer S4).
   *
   * Bumped once per terminal compile-job status together with `recompileSettled`, so a findings
   * surface that watches either token re-lists what the compile changed. Optional only so a
   * hand-built result object written before this counter existed still satisfies the type; the
   * hook always sets it, to 0 until a job settles.
   */
  findingsRefresh?: number;
  /**
   * THE ACTIVE COMPILE JOB (compile-job-consumer S4): the latest readable snapshot, or
   * `undefined` until one arrives. It survives across renders and unrelated actions until a new
   * compile job starts, and is never synthesised: every key comes from the tolerant reader.
   * Optional only so a hand-built result object written before it existed still satisfies the
   * type; the hook always sets it.
   */
  activeCompileJob?: CompileJob | undefined;
  /**
   * THE STACK'S COMPILE-JOB LIST (compile-job-consumer S5; visible-compile-job S3): the latest
   * readable answer to `GET /stacks/:stackId/compile-jobs`, `[]` until one arrives.
   *
   * Read when the panel opens, whenever the Stack changes, immediately on create and on terminal
   * status, and on the list cadence for as long as the panel stays open — regardless of whether a
   * readable job is pending, so a job created externally (chat/MCP) appears on its own. A refusal
   * (404 from a host without the route, or any other failed read) keeps the last readable list
   * standing and never crashes. Optional only so a hand-built result object written before it
   * existed still satisfies the type; the hook always sets it.
   */
  compileJobs?: readonly CompileJob[];
  /**
   * THE LOCAL, EPHEMERAL «Recompilar todo» ENTRIES, ONE PER TARGET STACK
   * (local-recompile-entry S1/S2/S3/S8).
   *
   * Derived in the hook from its own state and OUTSIDE `jobs`, which stays the server's list
   * verbatim: the 5 s `refreshList` poll writes `setJobs` and can never touch these. Ephemeral by
   * construction — nothing is persisted, so a reload loses them. Keyed `local:recompile:<stackId>`
   * with the Stack captured at click time, so a second click in the same Stack updates the same
   * entry.
   *
   * Optional only so a hand-built result object written before the entry existed still satisfies
   * the type; the hook always sets it, to `[]` until a click.
   */
  localRecompiles?: readonly LocalRecompileEntry[];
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
  pollSleep = defaultPollSleep,
}: {
  client: ApiClient;
  /** The tenant, already resolved from the link. `null` blocks the whole surface. */
  stackId: string | null;
  /** Injection seam for tests: how often the list is re-read while it is live. */
  listRefreshMs?: number;
  /**
   * Injection seam for tests: the wait between two compile-job polls. Defaults to a real
   * timer; a test injects a deterministic sleep and never uses fake timers (S4/S7).
   */
  pollSleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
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
  const [recompileOutcomes, setRecompileOutcomes] = useState<
    Readonly<Record<string, DocumentRecompileOutcome>>
  >({});
  /**
   * THE LOCAL «Recompilar todo» ENTRIES, BY TARGET STACK (local-recompile-entry S1/S2/S3/S8).
   *
   * A map keyed by the Stack captured at click time — one entry per Stack, so a second click in the
   * same Stack updates it instead of adding a row. Held APART from `jobs` on purpose: the server's
   * list is the only thing `refreshList` writes. In-memory state and nothing else: no
   * `localStorage`, no `sessionStorage`, no wire contract, so a reload loses it by construction.
   */
  const [localRecompiles, setLocalRecompiles] = useState<
    Readonly<Record<string, LocalRecompileEntry>>
  >({});
  /** Monotonic: how many sequences settled, so the findings panel has a token to consume. */
  const [recompileSettled, setRecompileSettled] = useState(0);
  /** The latest readable compile-job snapshot, kept until a new job starts (S4). */
  const [activeCompileJob, setActiveCompileJob] = useState<CompileJob | undefined>(undefined);
  /** The Stack's compile-job list, from its own GET beside the ingest list (S5). */
  const [compileJobs, setCompileJobs] = useState<CompileJob[]>([]);
  /** Whether a compile-list read is outstanding, so a timer tick cannot stack a second one. */
  const compileListInFlight = useRef(false);
  /** Monotonic: how many compile jobs settled, bumped beside `recompileSettled` (S4). */
  const [findingsRefresh, setFindingsRefresh] = useState(0);
  /** The compile-job follow's own abort, independent from the ingest-job follow. */
  const compileAbortRef = useRef<AbortController | null>(null);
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

  /**
   * The local entries as the panel consumes them, derived here and OUTSIDE `setJobs`.
   *
   * `Object.values` of the map built by every `recompileDocument` run: one entry per Stack, in
   * insertion order. The identity only changes when the state does, so the panel's merged list is
   * stable across the 5 s list poll.
   */
  const localRecompileEntries = useMemo(() => Object.values(localRecompiles), [localRecompiles]);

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

  /**
   * The compile-job list read (compile-job-consumer S5): its own GET, its own state.
   *
   * A refusal — a 404 from a host with no compile-jobs route, or any other failed read — and an
   * unreadable body are not a failed panel: the last readable list stands, nothing is invented,
   * and the ingest list beside it is untouched.
   */
  const refreshCompileJobs = useCallback(async () => {
    if (!stackId) return;
    if (compileListInFlight.current) return;
    compileListInFlight.current = true;
    try {
      const list = await client.listCompileJobs(stackId);
      if (list !== undefined) setCompileJobs(list);
    } catch {
      // The last readable list stands: a compile-jobs route the host does not serve (404) leaves
      // the panel working, with whatever compile rows the previous read named and no crash.
    } finally {
      compileListInFlight.current = false;
    }
  }, [client, stackId]);

  /**
   * Read the compile list ONCE when the panel opens and whenever the Stack changes.
   *
   * Scoped to `listLive` for the same reason the ingest list's interval is: the hook outlives the
   * view on purpose, so the panel is the only thing that knows the surface is on screen.
   */
  useEffect(() => {
    if (!listLive || !stackId) return;
    void refreshCompileJobs();
  }, [listLive, refreshCompileJobs, stackId]);

  /**
   * THE COMPILE-LIST POLL RUNS THE WHOLE TIME THE PANEL IS OPEN (visible-compile-job S3).
   *
   * Every `listRefreshMs` while the panel is live and a Stack is resolved — never gated on a
   * pending row — so a job created externally (chat/MCP) shows up with the panel open. The
   * `compileListInFlight` guard drops a tick while a read is still outstanding instead of queuing
   * one: a slow host is never asked again before it has answered.
   */
  useEffect(() => {
    if (!listLive || !stackId) return;
    const timer = setInterval(() => {
      if (compileListInFlight.current) return;
      void refreshCompileJobs();
    }, listRefreshMs);
    return () => clearInterval(timer);
  }, [listLive, listRefreshMs, refreshCompileJobs, stackId]);

  // A poll loop outliving the view would keep calling a component that no longer
  // exists; the abort is what actually ends it.
  useEffect(
    () => () => {
      abortRef.current?.abort();
      compileAbortRef.current?.abort();
    },
    [],
  );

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
   * Watch a job until it ends.
   *
   * ONE loop for every caller: `follow` is the public form (the job list, a retraction, an
   * accepted retry, the re-attach). A second poller for the same job would be two readers of
   * one snapshot and two answers.
   */
  const followJob = useCallback(
    (id: string, options: { stackId?: string | undefined } = {}) => {
      // Asking to watch something specific is the user taking the screen: whatever the
      // automation might have adopted on this visit, it does not get to do it now.
      autoResumeDone.current = true;
      // A job is watched in the Stack it belongs to: the one chosen for its start, else
      // the link's. Nothing to follow without one — the read would answer for whichever
      // Stack the endpoint is bound to. Only an explicit per-job Stack is honored here:
      // the surface's own choice must not leak onto a row picked from the link's list,
      // which is why this does not fall back to `resolvedStackId`.
      const targetStackId = effectiveStackId(options.stackId, stackId);
      if (!targetStackId) return;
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
        })
        .catch(() => {
          const current = abortRef.current === controller;
          if (current) {
            abortRef.current = null;
            setFollowing(false);
          }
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
   * Follow ONE compile job (compile-job-consumer S4).
   *
   * Polling, never SSE: `GET /stacks/:stackId/compile-jobs/:jobId`, waiting 3 s → 5 s with
   * backoff between reads. It updates `activeCompileJob` with every readable snapshot and stops
   * when the tolerant-read job `status` is terminal (`done`, `partial`, `failed`, `busy`),
   * bumping `recompileSettled` and `findingsRefresh` once so the findings surface re-lists what
   * the compile changed, and refreshing the combined compile-job list once the terminal snapshot
   * is readable (visible-compile-job S2).
   *
   * A 404, 409 or 501 read is a stated answer (the job or the route is gone or refused), so the
   * follow stops without throwing and keeps the last readable snapshot. Any other failed read —
   * or an unreadable body — counts toward a bounded consecutive-failure budget so a dead host
   * cannot poll forever. Nothing is published into `recompileOutcomes`: a compile job is not the
   * synchronous sequence.
   */
  const followCompileJob = useCallback(
    async (jobId: string, stackId: string): Promise<void> => {
      const targetStackId = stackId?.trim();
      if (!jobId.trim() || !targetStackId) return;
      compileAbortRef.current?.abort();
      const controller = new AbortController();
      compileAbortRef.current = controller;
      let delay = COMPILE_JOB_POLL_INITIAL_MS;
      let consecutiveFailures = 0;

      for (;;) {
        if (controller.signal.aborted) return;
        let snapshot: CompileJob | undefined;
        let refused = false;
        try {
          snapshot = await client.getCompileJob(jobId, targetStackId);
        } catch (error) {
          if (
            error instanceof ApiError &&
            (error.status === 404 || error.status === 409 || error.status === 501)
          ) {
            refused = true;
          }
        }
        // A superseded or unmounted follow writes nothing.
        if (controller.signal.aborted) return;
        if (refused) {
          if (compileAbortRef.current === controller) compileAbortRef.current = null;
          return;
        }
        if (snapshot === undefined) {
          consecutiveFailures += 1;
        } else {
          consecutiveFailures = 0;
          setActiveCompileJob(snapshot);
          if (
            snapshot.status !== undefined &&
            COMPILE_JOB_TERMINAL_STATUSES.has(snapshot.status)
          ) {
            if (compileAbortRef.current === controller) compileAbortRef.current = null;
            setRecompileSettled((count) => count + 1);
            setFindingsRefresh((count) => count + 1);
            // The list row still says `running` until this read lands (visible-compile-job S2).
            void refreshCompileJobs();
            return;
          }
        }
        if (consecutiveFailures >= COMPILE_JOB_MAX_CONSECUTIVE_FAILURES) {
          if (compileAbortRef.current === controller) compileAbortRef.current = null;
          return;
        }
        await pollSleep(delay, controller.signal);
        delay = nextCompileJobPollDelay(delay);
      }
    },
    [client, pollSleep, refreshCompileJobs],
  );

  /**
   * Create a compile job for one Stack and follow it (compile-job-consumer S4).
   *
   * The create is NOT a sync-flow step: an accepted job (a readable `jobId`) is followed and
   * nothing is published into `recompileOutcomes`, and the combined compile-job list is refreshed
   * immediately so the new job is visible without waiting for a poll tick (visible-compile-job
   * S2). A refusal travels through `noticeFor`, like every other write the hook performs.
   */
  const startCompileJob = useCallback(
    async (stackId: string): Promise<CompileJobAccepted | undefined> => {
      const targetStackId = effectiveStackId(stackId, resolvedStackId);
      if (!targetStackId) {
        setPollNotice(unresolvedStackIdNotice());
        return undefined;
      }
      setPollNotice(null);
      let accepted: CompileJobAccepted | undefined;
      try {
        accepted = await client.createCompileJob(targetStackId);
      } catch (error) {
        setPollNotice(noticeFor(error));
        return undefined;
      }
      if (accepted === undefined) return undefined;
      setActiveCompileJob(accepted);
      void refreshCompileJobs();
      await followCompileJob(accepted.jobId, targetStackId);
      return accepted;
    },
    [client, followCompileJob, refreshCompileJobs, resolvedStackId],
  );

  /**
   * «RECOMPILAR TODO»: the whole Stack, step by step, in ONE click (recompile-todo S6/S7;
   * compile-job-consumer S4).
   *
   * It ATTEMPTS the compile job first: `POST /stacks/:stackId/compile-jobs` (body-less). When the
   * create is accepted with a readable `jobId`, the hook FOLLOWS that job instead of running the
   * four sync POSTs, publishes nothing into `recompileOutcomes`, and bumps `recompileSettled`
   * and `findingsRefresh` once the job settles.
   *
   * FALLBACK to the unchanged synchronous flow — `POST /stacks/:stackId/compile` (wiki),
   * `POST /stacks/:stackId/compile-kg` (stack-wide KG compile), `POST /stacks/:stackId/lint-kg`
   * (KG lint) and `POST /lint/corpus` (the corpus lint, which keeps its `x-stack-id` header) —
   * runs in EXACTLY two cases: the create threw an `ApiError` with status `501` (regardless of
   * its code) or with status `404` carrying NO code at all (the old host without the endpoint: a
   * non-envelope body such as `{detail:"Not Found"}`, or no body), or it answered without a
   * readable `jobId` (a stubbed or route-less BFF answers `200 {jobs: []}`). A `404` that carries
   * ANY code — `unknown_stack`, `job_not_found`, `stack_inactive`, the BFF's own `not_found` — is
   * a real answer from a host that HAS the route: like `409 busy`, `503 jobs_unavailable`, a
   * `500/502` and every other refusal it keeps today's verdict for that status and never triggers
   * the fallback. The classification reads the `ApiError` status and code only, never the message
   * text. It does NOT re-ingest: no `POST /ingest/jobs` is made.
   *
   * ## Failure is per step, and only the lock stops the sequence
   *
   * A step that fails records its own outcome and the sequence goes on — the reader has to see
   * `wiki ok / kg falló / lints ok` instead of one verdict for four different facts. The ONE
   * exception is `409 busy`: another compile holds the lock, so the remaining steps would only
   * collect the same refusal, and the sequence stops there. That classification is made from the
   * error CODE (`RECOMPILE_BUSY_CODES`), never from the message text — an error that merely TALKS
   * about compiling is just a failure, and one that says nothing about it can still be the lock.
   *
   * ## What reaches the row
   *
   *  - the run is IN FLIGHT from the click (`recompilingIds`), and the previous verdict is dropped
   *    at the same moment: it described the run before this click;
   *  - `recompileOutcomes[id]` is `running` while the sequence runs and is rewritten after every
   *    step, so a long sequence shows what already settled;
   *  - the SAME record is published as the local, ephemeral entry of the TARGET Stack in
   *    `localRecompiles`, keyed `local:recompile:<stackId>` (local-recompile-entry S1/S2/S8): the
   *    entry is in memory only, is derived outside `jobs` so the 5 s list refresh cannot erase
   *    it, and a second click in the same Stack updates it instead of adding a row;
   *  - when the last step settles, the record carries the verdict and every step's own result, and
   *    `recompileSettled` moves once so the findings panel re-lists what the compile changed.
   *
   * ## A 2xx is not one fact (recompile-todo-honest-status S1/S2/S3)
   *
   * The wiki compile answered 200 with a non-empty `errors[]` is a `warning`; the KG compile
   * answered 200 having compiled nothing while there were documents is `skipped`; a 200 whose body
   * could not be read (or carried neither readable totals nor documents) is `unknown`, and a KG 200
   * that reported failed documents is `failed`. Only the wiki step without errors and a KG compile
   * that compiled something without failing anything are `ok`. Nothing about those shapes is
   * guessed here: the body readers in `api.ts` publish only what the payload carried.
   *
   * Nothing here goes through `noticeFor`: a refusal is a STEP's result, in the backend's own
   * words, and one global notice would say it once for four steps.
   */
  const recompileDocument = useCallback(
    async (id: string, options: IngestWriteOptions = {}) => {
      // The one precedence rule, the same helper every other write uses.
      const targetStackId = effectiveStackId(options.stackId, resolvedStackId);
      if (!targetStackId) {
        setPollNotice(unresolvedStackIdNotice());
        return;
      }
      // Read once: the same mode travels on the compile-job create and, on the exact sync
      // fallback, on the two compile steps. Absent stays absent (no query key).
      const mode = options.mode;
      const key = `recompile:${id}`;
      if (inFlight.current.has(key)) return;
      inFlight.current.add(key);
      setRecompilingIds((current) => withId(current, id));
      setRecompileOutcomes((current) => withoutKey(current, id));
      setPollNotice(null);

      const steps: RecompileStepOutcome[] = [];
      /**
       * Publish what the row shows NOW, to BOTH readers of the same record: the document row's
       * `recompileOutcomes[id]` and the local entry of the TARGET Stack, under its stable key.
       * The outcome object is the same one, so the two rows can never disagree.
       */
      const publish = (kind: DocumentRecompileVerdict): void => {
        const outcome: DocumentRecompileOutcome = { documentId: id, kind, steps: [...steps] };
        setRecompileOutcomes((current) => ({ ...current, [id]: outcome }));
        setLocalRecompiles((current) => ({
          ...current,
          [targetStackId]: {
            key: localRecompileKey(targetStackId),
            stackId: targetStackId,
            outcome,
          },
        }));
      };

      /**
       * THE CREATE CALL IS NOT A SYNC-FLOW STEP (compile-job-consumer S4).
       *
       * The exact sync fallback below runs ONLY when the create threw an `ApiError` with status
       * `501` (regardless of its code) or with status `404` and `code === undefined` (the old
       * host without the endpoint: a non-envelope body like `{detail:"Not Found"}`, or none), or
       * when it answered without a readable `jobId` (a stubbed or route-less BFF answers
       * `200 {jobs: []}` — the honest signal that the compile-job route is absent). A `404` with
       * ANY code (`unknown_stack`, `job_not_found`, `stack_inactive`, the BFF's own `not_found`),
       * a `409 busy`, a `503 jobs_unavailable`, a `500/502` and every other status keep today's
       * verdict for that status and never run the four sync POSTs.
       */
      let accepted: CompileJobAccepted | undefined;
      let createError: unknown;
      let createThrew = false;
      try {
        accepted = await client.createCompileJob(targetStackId, mode);
      } catch (error) {
        createError = error;
        createThrew = true;
      }
      const useFallback = createThrew
        ? isAbsentRouteRefusal(createError)
        : accepted === undefined;

      if (!useFallback) {
        try {
          if (createThrew) {
            // A non-fallback refusal keeps today's verdict for that STATUS: the lock is
            // `busy`, anything else is a `failed` first step, in the backend's own words, and
            // the four sync POSTs stay unissued.
            const message =
              createError instanceof ApiError
                ? compileRefusalMessage(createError)
                : createError instanceof Error
                  ? createError.message
                  : String(createError);
            const outcome: RecompileStepOutcome = isBusyRefusal(createError)
              ? { kind: "busy", step: "wiki", message }
              : { kind: "failed", step: "wiki", message };
            steps.push(outcome);
            publish(recompileVerdictOf(steps));
            setRecompileSettled((count) => count + 1);
            return;
          }
          // Accepted: follow the job instead of the four sync POSTs, and refresh the combined
          // list immediately so the new job is visible without waiting for a poll tick
          // (visible-compile-job S2). The settle bump happens inside `followCompileJob` once the
          // job reaches a terminal status.
          if (accepted !== undefined) {
            setActiveCompileJob(accepted);
            void refreshCompileJobs();
            await followCompileJob(accepted.jobId, targetStackId);
          }
          return;
        } finally {
          inFlight.current.delete(key);
          setRecompilingIds((current) => withoutId(current, id));
        }
      }

      // Exact sync fallback (unchanged): the local entry is there from the click, with the run
      // in flight and no step settled yet.
      publish("running");

      /**
       * ONE step, from its call to its outcome.
       *
       * The call answers the step's OWN outcome, because a 2xx is not one fact: the wiki compile
       * can be a `warning` (its `errors[]` was non-empty), the KG compile can be `skipped`,
       * `failed` (its body reported failed documents) or `unknown` (its body could not be read).
       * A THROWN error is `busy` when the answer carried the lock's code and `failed` otherwise,
       * always in the backend's own words. The outcome is RECORDED here and never thrown: which
       * steps run next is the caller's decision and depends only on the kind.
       */
      const runStep = async (
        step: RecompileStep,
        call: () => Promise<RecompileStepOutcome>,
      ): Promise<RecompileStepOutcome> => {
        let outcome: RecompileStepOutcome;
        try {
          outcome = await call();
        } catch (error) {
          const message =
            error instanceof ApiError
              ? compileRefusalMessage(error)
              : error instanceof Error
                ? error.message
                : String(error);
          outcome = isBusyRefusal(error)
            ? { kind: "busy", step, message }
            : { kind: "failed", step, message };
        }
        steps.push(outcome);
        publish("running");
        return outcome;
      };

      try {
        const wiki = await runStep("wiki", async () =>
          wikiStepOutcome(await client.compileStack(targetStackId, mode)),
        );
        if (wiki.kind !== "busy") {
          const kg = await runStep("kg", async () =>
            kgStepOutcome(await client.compileStackKg(targetStackId, mode)),
          );
          if (kg.kind !== "busy") {
            const lintKg = await runStep("lintKg", async () => {
              await client.lintStackKg(targetStackId);
              return { kind: "ok", step: "lintKg" };
            });
            if (lintKg.kind !== "busy") {
              await runStep("lintCorpus", async () => {
                await client.lintCorpus(targetStackId);
                return { kind: "ok", step: "lintCorpus" };
              });
            }
          }
        }
      } finally {
        inFlight.current.delete(key);
        setRecompilingIds((current) => withoutId(current, id));
        publish(recompileVerdictOf(steps));
        setRecompileSettled((count) => count + 1);
      }
    },
    [client, followCompileJob, refreshCompileJobs, resolvedStackId],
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
    startCompileJob,
    followCompileJob,
    activeCompileJob,
    compileJobs,
    findingsRefresh,
    recompilingIds,
    recompileOutcomes,
    recompileSettled,
    localRecompiles: localRecompileEntries,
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
 * The sentence a refused compile reaches the row with.
 *
 * The backend's own words, VERBATIM — `409 busy` says "another compile is in progress", a 404 or
 * 422 says the detail it published, and a 502 says what the upstream answered. Only an answer
 * that said nothing at all (empty, or the client's generic `request failed with <status>`) falls
 * back to the refusal sentence, so an empty alert can never ship.
 */
/**
 * The ONE code a recompile step answers when another compile holds the lock.
 *
 * An ALLOW-LIST on purpose, the convention `DOCUMENT_REFUSAL_CODES` and
 * `JOB_CONTROL_REFUSAL_CODES` above already follow: a `409` reaches this surface for unrelated
 * reasons, and the only thing that tells them apart is the code the answer carries. `409 busy`
 * stops the sequence; any other `409` is a step failure like any other. The message text is never
 * read: a host that words its lock refusal differently is still the lock, and one that words some
 * other refusal as "another compile is in progress" is still not.
 */
const RECOMPILE_BUSY_CODES: ReadonlySet<string> = new Set(["busy"]);

/** Whether this failure is the compile lock: a 409 whose code is in the allow-list above. */
function isBusyRefusal(error: unknown): boolean {
  return (
    error instanceof ApiError &&
    error.status === 409 &&
    error.code !== undefined &&
    RECOMPILE_BUSY_CODES.has(error.code)
  );
}

/**
 * Whether this refusal means the compile-job route does not exist on this host.
 *
 * The SAME code-based classification shape as `isBusyRefusal` above: read the `ApiError` status
 * and code, never the message text. A `501` is "not implemented" whatever code it carries; a
 * `404` falls back ONLY when it carries NO code at all (`code === undefined`) — a legacy host
 * answering a non-envelope body such as `{detail:"Not Found"}`, or none at all. A `404` with ANY
 * code (`unknown_stack`, `job_not_found`, `stack_inactive`, the BFF's own `not_found`) is a real
 * answer from a host that HAS the route, so it stays an error and never triggers the fallback.
 */
function isAbsentRouteRefusal(error: unknown): boolean {
  return (
    error instanceof ApiError &&
    (error.status === 501 || (error.status === 404 && error.code === undefined))
  );
}

/**
 * The verdict of a settled sequence, in the precedence this surface has always had: `busy` when a
 * step hit the lock and stopped it, `failed` when another step failed (the rest still ran), `done`
 * otherwise. A scenario that produced BOTH — a step that failed and a later one the lock refused —
 * keeps `busy`, because the lock is the fact that ended the sequence. A `warning`, `skipped` or
 * `unknown` step is NOT a failure — the summary sentence is what states it honestly — so the verdict
 * stays `done` for those, while the summary is not green.
 */
function recompileVerdictOf(
  steps: readonly RecompileStepOutcome[],
): Exclude<DocumentRecompileVerdict, "running"> {
  if (steps.some((step) => step.kind === "busy")) return "busy";
  if (steps.some((step) => step.kind === "failed")) return "failed";
  return "done";
}

function compileRefusalMessage(error: ApiError): string {
  return (
    serviceSaid(error) ??
    (error.code
      ? ingestText("refusalHostSaid")(error.code)
      : ingestText("refusalServiceSaid")(error.status))
  );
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
