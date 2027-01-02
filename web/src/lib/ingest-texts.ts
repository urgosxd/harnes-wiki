/**
 * @file src/lib/ingest-texts.ts
 * @description Every sentence the ingest surface shows, in ONE module, in ONE locale.
 *
 * ## Why a texts module and not literals at the call sites
 *
 * The ingest surface grew across five files and four phases, and its copy ended up in exactly
 * the places it was first needed: a `switch` in `ingest.ts`, a `Record` in `IngestJobView.tsx`,
 * a template in `use-ingest.ts`, a `title` attribute in `IngestJobsPanel.tsx`. That is fine
 * until the sentences have to change together, and then it is a search: the same fact is
 * spelled once per nesting level and the copies drift.
 *
 * So this file is the ONE place a reader looks for what the surface says. Structure is the
 * point, not brevity: the map is keyed by locale, `es` is the only entry today, and a key that
 * is missing here is a COMPILE ERROR where it is read (see `ingestText`), never `undefined`
 * rendered into a panel.
 *
 * ## Sentences with data are FUNCTIONS in the map, not concatenation at the call site
 *
 * `describeJob` composes "Source saved · compiling · finalizing" out of a state word and a
 * stage label. Doing that with `+` in `ingest.ts` would leave the glue — a `·`, a spacing, a
 * comma — outside this file, which is exactly where a translation breaks first. So the whole
 * sentence is a function here and the caller passes the data: `ingestText("describeCompiling")(
 * ingestDone, stageLabel(stage))`.
 *
 * ## What this module is NOT
 *
 *  - It imports NOTHING, from `ingest.ts`, from a component or from a library: copy is data,
 *    and a format module that depends on the reader it formats for is a cycle waiting to
 *    happen. The one function it imports is the vocabulary of a stage, and even that is asked
 *    for by the caller as an argument instead (`describeIngesting(stageLabel(...))`).
 *  - It decides no state. `lintStateBody` and friends were `switch`es over a state in a
 *    component; the STATE is still `jobLintPresence`'s and `readDimensionLint`'s, and this
 *    module only answers "what does this state read as". The ONE thing it takes from another
 *    module is the TYPE of the source update's tri-state, imported with `import type` so it is
 *    erased at run time and copy stays data with no runtime dependency at all.
 *  - It carries no markup, no class names and no test ids. A sentence is text.
 *
 * ## Neutral Spanish, and why the wire's own words are left alone
 *
 * The copy is neutral Spanish: no regional address, no second person singular, no local verb.
 * Where a sentence names a value from the wire — a `Stack`, a `payload`, the `HIGH`/`MEDIUM`/
 * `LOW` threat buckets, `blocked: true`, a stage word — it quotes it exactly, because those are
 * the producer's identifiers and translating them would hide what the payload said. The same
 * rule the components already follow for a status word applies here to the copy about it.
 *
 * ## The glossary: PROSE is translated, VOCABULARY is not
 *
 * One rule decides every sentence below, and it is the owner's:
 *
 *  - TRANSLATED — everything this surface says in its own voice: section titles, row and control
 *    labels, verbs, and every explanatory sentence.
 *  - NEVER TRANSLATED — `findings` / `finding`, `lint`, `HIGH` / `MEDIUM` / `LOW`, `error` /
 *    `warning` / `info`, `wiki`, `kg`, `corpus`, `chunks`, `entities`, `embeddings`, every rule id
 *    (`broken-citation`), every field name, and ANY value that came from the wire.
 *
 * A translated dimension name or count word is not a translation, it is a lost identifier: a reader
 * who sees `advertencias` cannot match it against the payload, the server's log or any other
 * surface, because `warnings` is the only name that value has. So `informó 171 hallazgos` is
 * `informó 171 findings`, `errores: 769` is `errors: 769`, and the Spanish sentence around those
 * words stays Spanish. A `warning` on the wire never reaches the screen as `advertencia`.
 */

/**
 * TYPE-ONLY, and erased before a line of this module runs.
 *
 * The source update's tri-state is a CLOSED union declared where the wire keys are isolated
 * (`relationships.ts`), and the dispatch table below is keyed by it so the compiler - not a test -
 * is what catches a state with no sentence. Copy still imports no runtime value from anywhere.
 */
import type { DocumentSourceAssessment, DocumentSourceWikiState } from "./relationships.ts";

/**
 * TYPE-ONLY as well, and erased for the same reason: the settled summary dispatches on the CLOSED
 * union the hook publishes, so a step kind with no summary part is a compile error here rather than
 * a step that silently disappears from the sentence. `use-ingest.ts` imports this module at run
 * time and this file imports only its TYPE, so there is no runtime cycle.
 */
import type { RecompileStepOutcome } from "./use-ingest.ts";

/**
 * A COUNT AND THE WORD IT COUNTS, in both shapes.
 *
 * ENGLISH HAS A SINGULAR, and plural-only copy is a bug at the FIRST number a human reads: `1
 * findings` is what a payload with one finding renders, and nothing about it looks like a defect
 * until someone reads it. The two shapes live HERE, in one function per counted noun, so a call
 * site cannot pick the wrong one and a new sentence inherits the rule by calling it - the same
 * reason the sentences themselves live in this module instead of at seven call sites.
 *
 * The counted words are vocabulary and stay English (`finding`, `chunk`, `request`), exactly as the
 * glossary below requires: the Spanish sentence around them is what gets translated.
 */
function findingCountWord(count: number): string {
  return count === 1 ? "1 finding" : `${count} findings`;
}

function chunkCountWord(count: number): string {
  return count === 1 ? "1 chunk" : `${count} chunks`;
}

function requestCountWord(count: number): string {
  return count === 1 ? "1 request" : `${count} requests`;
}

/**
 * How many DOCUMENTS a KG compile skipped, in both shapes, for the same reason as the counted nouns
 * above.
 *
 * `documento` is prose and is translated (the Spec quotes «N documentos skipped (reason)» verbatim);
 * `skipped` and the reason beside it are the payload's own vocabulary and stay as the wire spells
 * them.
 */
function documentCountWord(count: number): string {
  return count === 1 ? "1 documento" : `${count} documentos`;
}

/**
 * How many RULES a run executed, in both shapes and for the same reason as the counted nouns above.
 *
 * `regla` is prose and is translated; the rule IDENTIFIERS a run names (`broken-citation`) are the
 * payload's vocabulary and stay exactly as the payload spells them.
 */
function ruleCountWord(count: number): string {
  return count === 1 ? "1 regla" : `${count} reglas`;
}

/**
 * The one locale this build ships.
 *
 * `IngestLocale` is derived from the map below, so adding a locale is adding a key to
 * `INGEST_TEXTS` and nothing else; every reader already asks for the active locale.
 */
export const INGEST_TEXTS = {
  es: {
    // -----------------------------------------------------------------------
    // The panel: header, the document list, the form and its controls
    // -----------------------------------------------------------------------

    /** The panel's own title, in the window's header. */
    panelTitle: "Trabajos de ingestión",
    backToChat: "Volver al chat",
    /** The accessible name of the blocked surface, when the link names no Stack. */
    stackRequiredLabel: "Stack obligatorio",
    noStackHeading: "Este enlace no tiene Stack",
    /** The Stack control's label, its accessible name and the heading of one option. */
    stackControl: "Stack",
    chooseStack: "Elegir un Stack…",
    sourceLabel: "Fuente",
    /**
     * The placeholder names the TWO shapes a source may have, because a path is resolved on the
     * machine running the ingest service and not in this container. The double spaces are
     * deliberate: they are the visual break between the two examples.
     */
    sourcePlaceholder: "https://example.com/article  o  una ruta en el host de origen",
    compileAfterIngesting: "Compilar después de la ingestión",
    startIngest: "Iniciar ingestión",
    starting: "Iniciando…",
    /**
     * THE ONTOLOGY CONTRACT CHOICE. One panel-level control decides the contract for the
     * ingest form and the document-ingest action. The default option states NOTHING (absent),
     * which is how the service's effective default applies; it deliberately offers no explicit
     * `persist` value, because absent already is it. The two explicit values are quoted as
     * the wire spells them: vocabulary is never translated. «Recompilar todo» takes NO body on
     * any of its four steps, so it carries no contract.
     */
    ontologyContractControl: "Contrato de ontología",
    ontologyContractAbsent: "Sin indicar",
    ontologyContractOptionStrict: "strict",
    ontologyContractOptionOpen: "open",
    /**
     * THE EFFECTIVE CONTRACT THE PAYLOAD REPORTED, never the one requested. A legacy row
     * whose payload omits the key states the absence in words and invents no value.
     */
    jobOntologyContract: (contract: string) => `Contrato de ontología: ${contract}`,
    jobOntologyContractAbsent: "Contrato de ontología: el payload no informa este campo.",
    uploadSectionLabel: "Subir un documento",
    chooseDocument: "Elegir un documento",
    uploading: "Subiendo…",
    uploadHint:
      "El archivo se guarda aquí y después se entrega al servicio de ingestión por URL. Su extensión decide cómo se analiza, así que conviene conservarla.",
    documentsSectionLabel: "Documentos subidos",
    uploadedHeading: "Subidos",
    noDocuments: "Todavía no hay documentos subidos.",
    ingestDocument: "Ingestar",
    /** A row's accessible name keeps the historical "Eliminar <file>" key, per the owner. */
    deleteDocumentLabel: (filename: string) => `Eliminar ${filename}`,
    removeFromWiki: "Quitar del wiki",
    removing: "Quitando…",
    /**
     * The per-document re-compile control: the verb, its accessible name (which carries the
     * file so two rows are never addressed by the same name) and the in-flight word.
     *
     * The verb says «todo» because ONE click now runs the whole sequence (recompile-todo S6): the
     * wiki compile, the stack-wide KG compile, the KG lint and the corpus lint. The accessible
     * name keeps the file in it, so two rows are still never addressed by the same name.
     */
    recompileDocument: "Recompilar todo",
    recompileDocumentLabel: (filename: string) => `Recompilar todo (${filename})`,
    /**
     * THE FORCE-FULL RECOMPILE CONTROL (recompile-mode S1): a checkbox, default OFF. ON passes
     * `mode=all` to the compile-job create and to the wiki and KG compile steps; OFF sends no
     * `mode` at all, so the service's incremental default applies. The parenthesized `all` is
     * the wire value the request will carry, quoted as the engine contract spells it; the
     * Spanish prose around it is what a reader acts on.
     */
    forceFullRecompile: "Forzar recompilación completa (all)",
    /**
     * THE IN-FLIGHT WORD, on the row's control and in its running state: the synchronous stack
     * compile answers 200 (or a refusal) in one request, so there is no accepted job to name.
     */
    recompiling: "Recompilando…",
    /**
     * THE SYNC COMPILE'S OWN DIMENSIONS (update-source-in-doc-row S12/S14), quoted inside the
     * «Recompilar todo» sequence's wiki step (recompile-todo S6).
     *
     * The host's `POST /api/compile?stackId=` answers 200 `{...CompileResult, dimensions}`
     * synchronously — never a job, never a contract. `dimensions`, `source`, `status` and `chunks`
     * are the payload's own vocabulary and stay as the wire spells them; an omitted field is left
     * out, never filled in.
     */
    documentRecompileDimensions: (source: {
      readonly status: string | undefined;
      readonly chunks: number | undefined;
    }) => {
      const parts: string[] = [];
      if (source.status !== undefined) parts.push(`source ${source.status}`);
      if (source.chunks !== undefined) parts.push(chunkCountWord(source.chunks));
      return parts.length === 0 ? "" : `dimensions: ${parts.join(", ")}`;
    },
    /**
     * THE FOUR STEPS OF ONE «RECOMPILAR TODO» CLICK (recompile-todo S6), in the order they run.
     *
     * `wiki`, `kg`, `lint` and `corpus` are the wire's own vocabulary and stay as they are; what is
     * translated is the verb that names what each step does. One key per step, read through an
     * exhaustive table in `use-ingest.ts`, so a step this module never named does not compile.
     */
    recompileStepWiki: "Compilar wiki",
    recompileStepKg: "Compilar kg",
    recompileStepLintKg: "Lint kg",
    recompileStepLintCorpus: "Lint corpus",
    /** A step that answered 2xx. `label` is the step's own name, read from the table below. */
    recompileStepOk: (label: string) => `${label}: ok`,
    /** The same step when it published a detail worth quoting, like the compile's dimensions. */
    recompileStepOkDetail: (label: string, summary: string) => `${label}: ok · ${summary}`,
    /**
     * A step that failed for a reason other than the lock: the backend's own sentence, verbatim.
     * The step's name comes first so a partial result can be read step by step.
     */
    recompileStepFailed: (label: string, message: string) => `${label}: falló — ${message}`,
    /**
     * A step refused with `409 busy` — the lock is held by another compile, which is the ONE
     * refusal that stops the sequence. `busy` is the code the answer carried and `message` is the
     * host's own sentence (`another compile is in progress`), both quoted as they arrived.
     */
    recompileStepBusy: (label: string, message: string) => `${label}: busy — ${message}`,
    /**
     * THE WIKI COMPILE'S REAL COUNTS (recompile-todo-honest-status S2/S3).
     *
     * Only the numbers the payload published are printed, and `compiled` is printed only when the
     * answer carried a NUMBER: the legacy producer sent a boolean and a boolean is not a count, so
     * the sentence then stays silent about counts instead of inventing a 0. An empty string means
     * "nothing readable here" and the caller appends no detail at all.
     */
    recompileWikiCounts: (counts: {
      readonly compiled: number | undefined;
      readonly skipped: number | undefined;
      readonly deleted: number | undefined;
    }) => {
      const parts: string[] = [];
      if (counts.compiled !== undefined) parts.push(`compiled ${counts.compiled}`);
      if (counts.skipped !== undefined) parts.push(`skipped ${counts.skipped}`);
      if (counts.deleted !== undefined) parts.push(`deleted ${counts.deleted}`);
      return parts.join(", ");
    },
    /**
     * THE KG COMPILE'S REAL COUNTS, same rule as the wiki ones: only what the payload published,
     * never a fabricated zero.
     */
    recompileStepKgCounts: (counts: {
      readonly compiled: number | undefined;
      readonly skipped: number | undefined;
      readonly failed: number | undefined;
      readonly documents: number | undefined;
    }) => {
      const parts: string[] = [];
      if (counts.compiled !== undefined) parts.push(`compiled ${counts.compiled}`);
      if (counts.skipped !== undefined) parts.push(`skipped ${counts.skipped}`);
      if (counts.failed !== undefined) parts.push(`failed ${counts.failed}`);
      if (counts.documents !== undefined) parts.push(`documents ${counts.documents}`);
      return parts.join(", ");
    },
    /**
     * «N documentos skipped (reason)»: the grouped count and the payload's own reason, quoted
     * verbatim. An unreadable reason leaves the count alone: nothing is invented for it.
     */
    recompileStepKgSkippedGroup: (count: number, reason: string | undefined) =>
      reason === undefined
        ? `${documentCountWord(count)} skipped`
        : `${documentCountWord(count)} skipped (${reason})`,
    /** A KG compile with 0 documents had nothing to compile; that is a complete, honest zero. */
    recompileKgNothingToCompile: "nada para compilar",
    /** One failed document's own account: its name and the error the payload published. */
    recompileKgFailedNote: (name: string | undefined, said: string) =>
      name === undefined ? said : `${name}: ${said}`,
    /** The failed documents' accounts, separated by semicolons inside one step sentence. */
    recompileKgFailedDocuments: (notes: readonly string[]) => notes.join("; "),
    /** The separator this surface puts between the facts of one step. */
    recompileDetailJoin: (parts: readonly string[]) =>
      parts.filter((part) => part !== "").join(" · "),
    /**
     * THE WIKI COMPILE ANSWERED 200 WITH `errors[]` NON-EMPTY (S3): «con errores (N)», never a
     * clean ok. `N` is the number of readable errors the payload carried.
     */
    recompileStepWarning: (label: string, errors: number) => `${label}: con errores (${errors})`,
    /** The same warning with the real counts beside it. */
    recompileStepWarningDetail: (label: string, errors: number, detail: string) =>
      `${label}: con errores (${errors}) · ${detail}`,
    /**
     * THE KG COMPILE COMPILED NOTHING WHILE THERE WERE DOCUMENTS TO COMPILE (S3): an ATTENTION
     * state, never ok. The detail beside it is the skipped groups.
     */
    recompileStepSkipped: (label: string) => `${label}: sin compilar`,
    recompileStepSkippedDetail: (label: string, detail: string) =>
      `${label}: sin compilar · ${detail}`,
    /**
     * A 200 WHOSE BODY COULD NOT BE READ (S1/S3): the outcome is unknown. It says what happened —
     * the answer reported no result — and invents no count.
     */
    recompileStepUnknown: (label: string) =>
      `${label}: estado desconocido — la respuesta no informó el resultado`,
    /**
     * THE SETTLED SUMMARY OF ONE «RECOMPILAR TODO» CLICK (S4).
     *
     * `wiki`, `kg` and `lints` are the wire's own names and stay as the Spec quotes them; only the
     * state words around them are prose. The summary is ONE sentence, so its pieces are joined with
     * the same `·` this surface already uses between facts.
     */
    recompileSummaryWikiName: "wiki",
    recompileSummaryKgName: "kg",
    recompileSummaryLintKgName: "lint kg",
    recompileSummaryLintCorpusName: "lint corpus",
    recompileSummaryPart: (name: string, state: string) => `${name} ${state}`,
    recompileSummaryJoin: (parts: readonly string[]) => parts.join(" · "),
    recompileSummaryStateOk: "ok",
    recompileSummaryStateWarning: (errors: number) => `con errores (${errors})`,
    recompileSummaryStateFailed: "falló",
    recompileSummaryStateBusy: "busy",
    recompileSummaryStateSkipped: "sin compilar",
    recompileSummaryStateUnknown: "estado desconocido",
    /** «kg sin compilar (N skipped)»: the skipped count when it is readable, and nothing invented. */
    recompileSummaryKgSkipped: (skipped: number | undefined) =>
      skipped === undefined ? "sin compilar" : `sin compilar (${skipped} skipped)`,
    /** Both lints answered ok: one grouped part instead of two. */
    recompileSummaryLintsOk: "lints ok",
    referenceHint:
      "Para usar una referencia en lugar de una subida: una URL la descarga el servicio de ingestión, y una ruta se resuelve en la máquina que lo ejecuta, no dentro de esta aplicación.",
    recentJobsLabel: "Trabajos recientes",
    recentHeading: "Recientes",
    refresh: "Actualizar",
    loading: "Cargando…",
    noJobs: "Todavía no hay trabajos.",
    /**
     * THE LOCAL, EPHEMERAL «Recompilar todo» ENTRY INSIDE THE RECENT LIST (local-recompile-entry
     * S1/S3/S8).
     *
     * «Recompilar todo» is four synchronous POSTs and creates no job, so this row is NOT an ingest
     * job: it belongs to the browser session, has no job id, and cannot be followed. The row's own
     * name is the existing `recompileDocument` verb, the state words are the existing `recompiling`
     * and the per-step/summary sentences, and only the discrete mark and the sentence explaining
     * what «local» means are new. `local` is the mark as it reads on screen; the hint is the
     * `title`, so what the mark means is one hover away and is never a second visible notice.
     */
    localRecompileMark: "local",
    localRecompileHint:
      "Entrada local de esta sesión: no es un trabajo de ingestión, no tiene id de trabajo y no se conserva al recargar la página.",
    /** A closed job is a fact about the FOLLOW, not a status of the job, so it is its own word. */
    live: "en vivo",
    jobDetailLabel: "Detalle del trabajo",
    deleteJobLabel: (id: string) => `Eliminar el trabajo ${id}`,
    delete: "Eliminar",
    deleting: "Eliminando…",
    retryJobLabel: (id: string) => `Reintentar el trabajo ${id}`,
    retry: "Reintentar",
    retrying: "Reintentando…",
    /** There is no cancel in this product: a working job is refused, not interrupted. */
    jobControlHint: "Un trabajo que sigue en marcha se rechaza, no se detiene.",
    updatingAutomatically: "Actualizando automáticamente…",
    emptyDetail: "Iniciar una ingestión, o elegir un trabajo de la lista para seguirlo.",
    dismiss: "Descartar",

    /**
     * The document mark, in its three states.
     *
     * `documentNoData` and `documentNoDataTitle` are the third state — the wiki could not be
     * read — and the title is part of the contract rather than decoration: it is the only place
     * the reason is stated, and it says out loud that unknown is NOT "not ingested", because the
     * user would act on the difference.
     */
    documentNoDataMark: "sin datos",
    documentNoDataTitle:
      "Sin datos: no se pudo leer el wiki, así que se desconoce si este documento está ingestado en este Stack. Eso no es lo mismo que no ingestado.",
    documentIngestedMark: "✓",
    documentIngestedTitle: "Ingestado: el wiki tiene estos mismos bytes en este Stack ahora mismo.",

    // -----------------------------------------------------------------------
    // One job: the two fixed phases, the attempts, the payload's dimensions
    // -----------------------------------------------------------------------

    /** The job's own accessible name. The id is data, so it is an argument. */
    jobSectionLabel: (id: string) => `Trabajo de ingestión ${id}`,
    /**
     * THE PANEL IS SHOWING A JOB THAT IS NOT THE ONE RUNNING.
     *
     * It states the subject of the screen and nothing else: no completion, no progress, no
     * percentage. Both statuses are quoted as the wire publishes them (`ingest`, `compile`, and
     * the status word itself are identifiers), and the sentence names which data the reader is
     * looking at instead of implying that the job below is the new one. Nothing here claims the
     * previous job failed, or that the running one will finish: those are facts nobody measured.
     */
    staleJobBanner: (id: string, ingestStatus: string, compileStatus: string) =>
      `Estás viendo un trabajo anterior: el trabajo que corre ahora es ${id} ` +
      `(ingest: ${ingestStatus}, compile: ${compileStatus}). Lo que se muestra abajo es del ` +
      "trabajo anterior, no de este.",
    /**
     * WHICH DIMENSIONS THE WIRE REPORTED AS `failed`, in one line.
     *
     * It exists because the job's headline badge stops reading `succeeded` when a dimension's own
     * status is `failed`, and a badge that changed word without saying why would be a verdict with
     * no evidence beside it. So this line names the dimensions and stops there.
     *
     * WHAT IT MAY NOT SAY, and why each omission is deliberate:
     *
     *   - NOT that the ingest failed. It did not: this line is drawn precisely because the ingest
     *     and the dimensions disagree, so a sentence about the ingest failing would be the same lie
     *     the badge used to tell, in the other direction.
     *   - NOT that the graph was written, nor that it was not. `kg failed` says the producer's
     *     report about that output is a failure; what survived in the graph is a compile-side fact
     *     nobody measured here, and it is frozen until the compiler's spec lands.
     *
     * `names` is the wire's own names, already joined: `kg` is `kg` in the payload, in the service's
     * log and here, so translating one would hide which output failed. The prose is Spanish and the
     * identifiers stay English - the same split as `staleJobBanner`.
     */
    jobFailedDimensions: (names: string) => `Dimensiones falladas: ${names}`,
    /** `Ingest` and `Compile` are the two state machines, and each is a heading and a label. */
    ingestTitle: "Ingestión",
    compileTitle: "Compilación",
    ingestStagesLabel: "Etapas de la ingestión",
    compileStagesLabel: "Etapas de la compilación",
    compileBlockedHint:
      "La compilación nunca comenzó: la ingestión de la que depende falló. Volver a guardar la fuente es lo que lo resuelve, no esperar.",
    compileRetryBusyHint: "La fuente está guardada. Solo la compilación necesita un reintento.",
    compileRetryFailedHint:
      "La fuente está guardada. Volver a ejecutar la compilación para terminar el wiki.",
    closedAtLabel: "Cerrado",
    compilerDimensions: "Dimensiones del compilador",
    stageRowLabel: "Etapa",
    /** Not a stage name: the run closed, so there is no stage it is in. */
    noCurrentStage: "sin etapa actual",
    stageSeparator: " · ",
    stageNotReported: "La etapa no se informa para este trabajo.",
    /**
     * Chunks and requests, as the compile's own `detail`. `undefined` and `0` are different
     * facts and the caller drops the line entirely for the first; a zero stated here is a
     * measurement.
     */
    /**
     * The counted nouns, exposed so a caller (or a test) can read the SHAPE without composing a
     * sentence. `toBe` on these is what makes a plural-only template fail instead of shipping.
     */
    findingCountWord,
    chunkCountWord,
    requestCountWord,
    /** `chunks` and `requests` are the payload's own field names, so they are quoted, not translated. */
    detailChunks: chunkCountWord,
    detailRequests: requestCountWord,
    /** The two counts joined into one line, so the separator lives here and not at the call site. */
    detailEmbedded: (parts: readonly string[]) => `Incrustado ${parts.join(" en ")}`,
    /** Indeterminate: the pipeline knows a total only on `page_generation` and `finalize`. */
    workingIndeterminate: "Trabajando: esta etapa no informa un total",
    progressCount: (completed: number, total: number) => `${completed} de ${total}`,
    /**
     * The trailing marker that stops "109 de 109" reading as a frozen "=": the counters reach
     * the total while the stage is still closing, and without this word a complete-looking pair
     * on a RUNNING stage reads as stuck.
     */
    stillWorking: " — sigue trabajando",
    compileProgressLabel: "Progreso de la compilación",
    attemptsLabel: "Intentos",
    noAttempts: "Todavía no hay intentos.",
    /** An attempt with no `endedAt` is in flight; one with an `error` rolled back. */
    attemptInFlight: "en curso",
    attemptRolledBack: "revertido",
    attemptDone: "hecho",

    /**
     * The label of a DIMENSION's summary, and the reason it exists at all.
     *
     * The compiler FORMATS `summary` as `<dimension>:<detail>` — `wiki:created`,
     * `kg:1 chunks, 1 entities` — and the prefix is the producer's format, not something this
     * surface may read. Rendered bare and inline the string reads like an error message
     * (`wiki:created` beside a green badge looks like a failure nobody explained); preceded by a
     * label the same bytes read like the datum they are. So the fix is PRESENTATION, and it is one
     * word here: nothing on this surface splits, strips, trims or re-joins the value.
     *
     * A word and not a sentence, because it is a ROW LABEL: it names what the value is, exactly
     * like `stageRowLabel` names the stage beside it. It carries no punctuation — the separator
     * belongs to `SpacedParts`, which owns "label and value on one row" for this whole panel.
     */
    dimensionSummaryLabel: "Resumen",

    /**
     * Why a DIMENSION did not run, from the payload's `dimensions[]`.
     *
     * Four different facts and each sends a reader somewhere else: `not-in-route` is a
     * configuration answer, `disabled` is the service's, `declined` is the caller's, and
     * `not-attempted` is the pipeline admitting it never got there. Never one shared word.
     */
    dimensionSkipNotInRoute: "Esta dimensión no participa en el flujo de esta ingestión.",
    dimensionSkipDisabled: "La dimensión está deshabilitada en este despliegue.",
    dimensionSkipDeclined: "El servicio eligió no ejecutarla.",
    dimensionSkipNotAttempted: "Nunca se alcanzó.",

    // -----------------------------------------------------------------------
    // The list's one-line summary, and the pipeline's stage vocabulary
    // -----------------------------------------------------------------------

    /**
     * `describeJob`'s line. Deliberately not a status: it names which HALF is still moving,
     * because "Ingestando", "Compilando" and "Compilación fallida" lead to different actions.
     */
    describeIngestFailed: "La ingestión falló",
    describeWaitingToStart: "Esperando para comenzar",
    describeIngesting: (stage: string) => `Ingestando · ${stage}`,
    describeUnchanged: "Sin cambios",
    describeSourceSaved: "Fuente guardada",
    describeCompileQueued: (ingestDone: string) => `${ingestDone} · compilación en cola`,
    describeCompiling: (ingestDone: string, stage: string) =>
      `${ingestDone} · compilando · ${stage}`,
    describeCompiled: (ingestDone: string) => `${ingestDone} · compilado`,
    /** `busy` is NOT a failure: the source is on disk, only the compile needs a retry. */
    describeCompileBusy: (ingestDone: string) =>
      `${ingestDone} · compilación ocupada — reintentar la compilación`,
    describeCompileSkipped: (ingestDone: string) => `${ingestDone} · compilación omitida`,
    describeCompileFailed: (ingestDone: string) => `${ingestDone} · compilación fallida`,

    /**
     * One sentence per stage, because the stages are the pipeline's own boundaries: a stage
     * that is not measured can never be displayed, so an unlisted word is shown as itself.
     */
    stageDetecting: "detectando el tipo de fuente",
    stageFetching: "descargando",
    stageExtracting: "extrayendo contenido",
    stagePreparing: "preparando",
    stageCommitting: "confirmando",
    stageProjecting: "proyectando",
    stageJournaling: "registrando",
    stageDetectChanges: "detectando cambios",
    stageExtraction: "extracción",
    stagePageGeneration: "generando páginas",
    stageFinalize: "finalizando",
    /** The wire's own word, kept: it names the output, not an action. */
    stageEmbeddings: "embeddings",
    stageQueued: "en cola",
    stageWaiting: "esperando",

    // -----------------------------------------------------------------------
    // The lint strip: the DECISION over one job's findings, after the compile
    // -----------------------------------------------------------------------

    /**
     * The strip's title, and the concept it names.
     *
     * IT IS NOT A SECOND SYSTEM. The old label read like a gate standing beside the lint instead of
     * the verdict the lint reaches over the findings this job reported. So the title names the
     * DECISION, and the sentence below it says what that decision is over: this job's findings.
     *
     * Two keys and not one: a title is read as the section's name and its `aria-label`, while the
     * scope line is a sentence a reader has to be able to quote. Merging them would put the scope
     * back inside the heading, which is where the previous wording hid it.
     */
    lintDecisionTitle: "Decisión de lint",
    /**
     * WHAT THE DECISION IS OVER, stated plainly, and the half of it a reader would otherwise have
     * to infer from a box further down.
     *
     * Two facts, and the second one exists because it is the OPPOSITE of the wiki's: only the KG is
     * eligible to block a run, so a HIGH finding in the wiki can never reject a job. That is the
     * same declared coupling `wikiGateParticipation` states from the wiki's side, and the two
     * sentences have to agree - the wiki's line is the one a reader meets at the box, and this one
     * must not contradict it by implying that any dimension can block.
     */
    lintDecisionScope:
      "Esta decisión se toma sobre los findings de este trabajo, y solo el KG es elegible para " +
      "bloquear: cualquier otra dimensión no puede rechazar el trabajo.",
    /** The five state badges, and each one is a distinct word on purpose. */
    lintBadgePending: "pendiente",
    lintBadgeNotRun: "no ejecutado",
    lintBadgeClean: "limpio",
    lintBadgeReported: "findings",
    lintBadgeUnreadable: "ilegible",
    /** Three verdicts, three sentences: none may borrow another's words. */
    lintVerdictProceed: "El lint autorizó este trabajo a continuar.",
    lintVerdictReview: "El lint pidió que una persona revise este trabajo antes de darlo por bueno.",
    lintVerdictDismiss: "El lint descartó este trabajo, así que sus resultados no deberían tomarse como válidos.",
    /**
     * The five states, in words that cannot be mistaken for one another. `pending` and
     * `not-run` are the two absences and they mean OPPOSITE things, so they never share text.
     */
    lintPending:
      "El lint todavía no se ejecutó. Es un veredicto posterior al hecho, así que llega cuando la ingestión termina.",
    lintNotRun:
      "El lint no se ejecutó para este trabajo, así que nada aquí dice si el contenido lo aprobaría.",
    lintClean: "El lint se ejecutó y no encontró nada que informar.",
    lintUnreadable:
      "El resultado de lint de este trabajo no se pudo leer, así que nada aquí dice si el contenido lo aprobaría.",
    lintReported: (count: number) =>
      `El lint se ejecutó e informó ${findingCountWord(count)}.`,
    lintBlocked: "El lint bloqueó esta ingestión: el trabajo se detuvo por lo que encontró.",
    /**
     * One threat bucket, as the strip and the per-dimension boxes both draw it. It is a row and
     * not a sentence, which is why it is here: the separator and the order are format, and the
     * threat name is the payload's identifier, quoted.
     */
    threatRow: (threat: string, count: number) => `${threat}: ${count}`,
    /**
     * THE FOURTH HEADING: the findings whose `threat` the wire did not give at all.
     *
     * `sin tier` is Spanish prose around English wire vocabulary, and it is LOWERCASE exactly as
     * written: it is the name of a declared bucket, not a threat the payload published. It keeps the
     * `name: count` shape of `threatRow` above, so a reader compares the four headings as one family.
     *
     * IT DOES NOT INFLECT: one row and many rows both say `sin tier`, because the bucket's name is
     * not a counted noun. That is why this factory takes the count and owns the whole heading - the
     * call site cannot pick a shape, and no plural-only template can ship `1 sin tiers`.
     *
     * NOTHING HERE IS EVER `LOW`: the wire said nothing about this row's tier, and filling that
     * silence with the mildest known tier would be a claim nobody made.
     */
    untieredRow: (count: number) => `sin tier: ${count}`,
    /**
     * THE SAME BUCKET WHEN THE WIRE DID NAME A TIER THIS BUILD CANNOT PLACE (`CRITICAL`, say).
     *
     * The token is KEPT AND QUOTED, never translated, lowercased or merged into the plain bucket:
     * merging two unknown tokens would delete one of them, and the token is the only thing the
     * producer said about that row's tier. It sits in parentheses so the heading still reads as the
     * family above - `sin tier (CRITICAL): 2` - and the number is the bucket's own count.
     */
    untieredTokenRow: (token: string, count: number) => `sin tier (${token}): ${count}`,
    /**
     * The per-rule note, REPLACED: this sentence used to say the per-rule detail was not exposed
     * per job, and that stopped being true the moment the findings list reached this surface.
     *
     * ITS OWN KEY is what made the replacement one edit: nothing else in the strip depends on it.
     * What it says now is the truth a reader needs beside a list they are about to trust - where
     * the detail is, that the producer CAPS each dimension at 200 findings and declares what it
     * omitted, and that an entry locates itself with `file` and `line` and nothing more. The two
     * field names are the payload's own vocabulary and reach the sentence quoted, never translated.
     */
    lintPerRuleDetail: "El detalle por regla se ve por dimensión, más abajo: el productor limita cada lista a 200 findings y declara cuántos omitió, y cada entrada no lleva más ubicación que file y line.",

    // -----------------------------------------------------------------------
    // Each dimension's contribution to that verdict
    // -----------------------------------------------------------------------

    /** The section's heading and its accessible name: it is one block, not a second strip. */
    lintPerDimension: "Lint por dimensión",
    lintDimensionUnreadable:
      "El lint por dimensión de este payload no se pudo leer, así que nada aquí dice qué encontró cada dimensión.",
    /** `{}` with a zero total: nothing was MEASURED. Not "did not run", and no boxes. */
    lintDimensionNothingMeasured:
      "No se informó ninguna medición por dimensión para este trabajo.",
    /**
     * The same fact once the job total makes it consequential, as ONE sentence.
     *
     * `{}` beside a non-zero total used to be said twice — this statement AND a reconciliation
     * declaration about the same numbers — which is one fact wearing two voices. So the
     * sentence carries its own consequence and no second line is drawn. `N` is the job's own
     * `findingCount`, which is the number the reader came for; the `(s)` is deliberate, because
     * the payload reports a count and singular/plural agreement is a guess this sentence does
     * not need to make.
     */
    lintDimensionUnattributed: (jobTotal: number) =>
      "No se informó ninguna medición por dimensión para este trabajo; el trabajo informa " +
      `${findingCountWord(jobTotal)}, así que la atribución por dimensión no está disponible.`,
    /** It RAN and found nothing: a measurement, and it is stated as one. */
    lintDimensionFoundNothing: "Se ejecutó y no encontró nada.",
    lintDimensionFound: (count: number) => `Se ejecutó y encontró ${findingCountWord(count)}.`,
    /**
     * THE SAME TOTAL WHEN THE COUNT IS A FLOOR, with the number kept and its standing stated.
     *
     * The exact total is inside the floor's blast radius: `Se ejecutó y encontró 42 findings.` under a
     * cut run is the `complete` sentence, and one of it and the `≥` above it has to be a lie. Deleting
     * the number would be worse - the reader came for it - so the count stays and the FLOOR goes into
     * the words: `al menos` is not exact even for a reader who skips every mark above it.
     */
    lintDimensionFoundFloor: (count: number) =>
      `Se ejecutó y encontró al menos ${findingCountWord(count)}.`,
    /**
     * A FLOOR OF ZERO, which is `0 or more` and therefore no assertion at all.
     *
     * This is the clearest form of the lie the floor exists to stop: `Se ejecutó y no encontró nada.`
     * claims a measured nothing directly below a sentence that declares the recount was cut before it
     * finished. So this form names the zero as what it is - the minimum counted - and refuses to
     * conclude in either direction. It says nothing conclusive, and it never says `nada`.
     */
    lintDimensionFoundNothingFloor:
      "Se ejecutó, pero el recuento quedó cortado antes de terminar: 0 findings es solo el mínimo " +
      "contado, así que no se puede descartar que el lint haya encontrado más.",
    /**
     * THE SAME TOTAL WHEN THE MEASUREMENT IS UNKNOWN, and the claim it may NOT make.
     *
     * `measurement` absent is not `complete`: the payload does not say whether the count is complete or a
     * floor, so a sentence stating what the lint FOUND asserts an exactness nobody measured - and that is
     * exactly what this box used to draw, the `complete` form byte for byte, under `no se sabe si el
     * recuento está completo ni si es un piso`. So unknown changes the VERB and only the verb: the job
     * informs. The number stays, because the reader came for it and it is what the payload reports; what
     * changes is who is making the claim.
     */
    lintDimensionReports: (count: number) =>
      `El trabajo informa ${findingCountWord(count)}, y no se sabe si el recuento está completo.`,
    /**
     * UNKNOWN AT ZERO, which is the form that would otherwise read as cleanliness.
     *
     * `El trabajo informa 0 findings` is what the payload says; `no encontró nada` is what only a
     * MEASURED zero may say, and unknown is not one. So the zero is stated here AND refused as a
     * measurement in the same sentence: this form draws no conclusion in either direction, and it never
     * uses the conclusive `no encontró nada` it would be inventing.
     */
    /**
     * THE SAME TOTAL WHEN `not-run`: a reported count that nothing measured.
     *
     * It joins `informa` (the job reports, it did not find) with the reason the number is not a
     * measurement at all: the lint never ran for this dimension. It is not a floor - nothing was cut
     * short, so `al menos` would overstate it - and it is not `no encontró nada`, which is what only
     * a measured zero may say.
     */
    lintDimensionReportsNotRun: (count: number) =>
      `El trabajo informa ${findingCountWord(count)}, pero el lint no corrió para esta dimensión, ` +
      "así que ese número no es una medición.",
    /**
     * `not-run` AT ZERO, the form that would otherwise read as cleanliness.
     *
     * The zero is what the payload reports and nothing measured it, so concluding that there is
     * nothing would be the claim this state cannot make in either direction.
     */
    lintDimensionReportsNothingNotRun:
      "El trabajo informa 0 findings, pero el lint no corrió para esta dimensión, así que no se " +
      "puede concluir que no haya nada.",
    lintDimensionReportsNothing:
      "El trabajo informa 0 findings, y no se sabe si el recuento está completo, así que no se " +
      "puede afirmar que el lint haya medido un cero.",
    /** A dimension with no entry while others have one: declared, never painted as a state. */
    lintDimensionNoEntry:
      "No hay entrada para esta dimensión, aunque el payload informa otras.",
    /**
     * The four reasons a dimension's LINT did not run, each in the operator's own terms.
     *
     * `not-in-route` comes FIRST and is not like the other three: it says the dimension is not on
     * this job's route, which is a fact about how the job is wired, not a decision anybody took. The
     * other three are answers — the deployment's, the caller's, the pipeline's own admission — so the
     * fourth must not borrow their wording, or a reader would go looking for someone to unblock.
     */
    lintReasonNotInRoute: "esta dimensión no forma parte de la ruta de esta corrida",
    lintReasonDisabled: "está deshabilitada en este despliegue",
    lintReasonDeclined: "el servicio eligió no ejecutarla",
    lintReasonNotAttempted: "nunca se intentó",
    /**
     * A reason this build does not know is spelled out RAW rather than dropped: deleting a
     * reported reason over its vocabulary would hide the one thing the payload was explaining.
     */
    lintDimensionUnknownReason: (reason: string) =>
      `el payload da una razón que esta compilación no conoce (${reason})`,
    lintDimensionDidNotRun: (reason: string) => `No se ejecutó: ${reason}.`,
    /**
     * The TITLE of each box, named by the PRODUCER and never by the dimension it belongs to.
     *
     * A box titled `wiki` claims the wiki LINTER, and nothing here runs it: the ingest-time wiki
     * check is ONE rule — malformed citations — while the 26 wiki-linter rules run over the whole
     * corpus and never during an ingest. So the wiki's box says what it actually is, and the KG's
     * box says whose linter it is, because that one does run at ingest.
     */
    dimensionBoxTitleKg: "Linter de KG",
    dimensionBoxTitleWiki: "Comprobación de citas malformadas (wiki)",
    /**
     * The title of one box, dispatched HERE so no component decides a wording.
     *
     * A name this build cannot describe is rendered as the WIRE NAMES IT, verbatim: inventing a
     * label for a dimension nobody explained would be a claim about what it does, and the raw name
     * at least sends the reader to the producer's own vocabulary. Names are matched exactly, like
     * every other dimension comparison on this surface; anything else falls through untouched.
     */
    dimensionBoxTitle: (name: string): string => DIMENSION_BOX_TITLES[name] ?? name,
    /**
     * WHAT THIS BOX IS NOT, in one line INSIDE it. Load-bearing, not decoration: without it a box
     * that speaks about citations reads as the wiki linter's verdict, which is coverage the ingest
     * does not have.
     *
     * ITS OWN KEY so it can be edited alone: it is the sentence that stops the box claiming that
     * coverage, and it changes the moment the compiler's ingest-time wiki checks change.
     */
    wikiIngestScope:
      "Las 26 reglas de lint de wiki no se ejecutan durante la ingesta: se ejecutan sobre el corpus completo.",
    /** The block's own fact, beside the state rather than instead of it. */
    lintDimensionBlocked: "Los findings de esta dimensión bloquearon el trabajo.",
    /** Findings the payload could not attribute; only drawn when there are some. */
    lintDimensionUnstamped: (count: number) =>
      `${findingCountWord(count)} sin procedencia: ` + "el payload no dice qué dimensión los produjo.",

    // -----------------------------------------------------------------------
    // The run record: what ran, over what, and how it ended
    // -----------------------------------------------------------------------

    /*
      ONE LINT, THREE INVOCATIONS. A job can carry 0 to 3 runs - the threat classifier over one
      document, the KG stack lint inside the transaction, and the wiki corpus lint after the
      compile - and every one of them is a RUN of the same lint. The words here are the run's, and
      the DECISION stays the strip's: a run reports what it did and never a verdict, so no key
      below has a verdict or a blocking flag in it.
    */
    /**
     * THE BLOCK'S TITLE, and the concept it names: the RUNS of the job's lint.
     *
     * It is a JOB-level block because "what ran" is information about the job: the runs name their
     * own dimension, and one of them covers the whole corpus, so filing them under a per-dimension
     * box would have to guess an owner for a run that has none.
     */
    lintRunsTitle: "Corridas de lint",
    /**
     * WHAT THE BLOCK IS SAYING, including the one distinction a reader would otherwise merge: a
     * run's `findings` is what THAT RUN reported, not the dimension's total over possibly several
     * runs. The two answer different questions and are deliberately NOT reconciled - so the
     * sentence fixes which number is which instead of warning when they differ.
     */
    lintRunsScope:
      "Cada corrida informa lo que ejecutó sobre su propio alcance y los findings que esa corrida " +
      "encontró: ese recuento NO es el total de la dimensión, que puede sumar varias corridas. La " +
      "dimensión se nombra tal como la manda el productor.",
    /** The row labels of one run. Short words, because they qualify values on a row. */
    runDimensionLabel: "Dimensión",
    /** The run's OWN report, labelled so it cannot be read as the dimension's aggregate. */
    runFindingsLabel: "Findings de esta corrida",
    /** `findings`, in both shapes: one finding is `1 finding`. */
    runFindingCount: findingCountWord,
    runScopeLabel: "Alcance",
    runStartedLabel: "Inicio",
    /** Drawn only when the run published an end and no duration to stand for it. */
    runEndedLabel: "Fin",
    runDurationLabel: "Duración",
    runRulesLabel: "Reglas",
    /**
     * The three scopes, as the surface says them.
     *
     * `page-local`, `corpus` and `threat-classifier` are the wire's tokens, and the words below are
     * the shortest honest rendering of each - `corpus` is already vocabulary and stays. Dispatch is
     * through `runScopeWord`, so no component decides a wording, and a scope this build cannot name
     * is rendered AS THE WIRE SENT IT rather than parsed into one of the three: nothing here splits
     * a string to find out what a run covered.
     */
    runScopePageLocal: "local",
    runScopeCorpus: "corpus",
    runScopeThreatClassifier: "classifier",
    runScopeWord: (scope: string): string => RUN_SCOPE_WORDS[scope] ?? scope,
    /** A duration the producer measured, in the unit it published. Never derived from two stamps. */
    runDurationMs: (milliseconds: number) => `${milliseconds} ms`,
    /** `rulesRun`, in both shapes: one rule is `1 regla`. */
    runRuleCount: ruleCountWord,
    /**
     * THE ONE RUN THIS LIST LEAVES OUT, and only the count of it.
     *
     * The threat classifier's pass over a single document is not a lint of the corpus: one rule,
     * zero findings, one millisecond, drawn beside the corpus lint as if the two weighed the same.
     * So the list excludes that run by SCOPE - and says how many it left out, once, here, because a
     * run that happened and is not drawn must not be invisible either.
     */
    runClassifierOmitted: (count: number) =>
      count === 1
        ? "1 corrida del clasificador de amenazas quedó fuera de esta lista: mide un documento, " +
          "no el corpus."
        : `${count} corridas del clasificador de amenazas quedaron fuera de esta lista: miden un ` +
          "documento, no el corpus.",
    /**
     * The three outcomes, three sentences. None may borrow another's, because they answer different
     * questions: a completed run MEASURED, a run skipped for budget was CUT, and a failed run did
     * not finish. A skipped run drawn as a completed one with nothing found is the lie here.
     */
    runOutcomeCompleted: "La corrida completó sus reglas.",
    runOutcomeSkippedBudget:
      "Omitida por presupuesto: la corrida se cortó antes de completar sus reglas, así que no llegó a medir.",
    /** A failure carries its REASON, verbatim: a silent zero would read as a clean measurement. */
    runOutcomeFailed: (reason: string) => `La corrida falló: ${reason}`,
    runOutcomeFailedNoReason: "La corrida falló y el payload no informa la razón.",
    /**
     * An outcome this build cannot translate is DECLARED, never read as `completed`: calling an
     * unknown ending a finished measurement is the silent-zero trap with a different word.
     */
    runOutcomeUnknown: (outcome: string) =>
      `La corrida informa un desenlace que esta compilación no conoce (${outcome}), así que aquí ` +
      "no se afirma si llegó a medir.",
    /**
     * A run list this build cannot read. SILENCE WOULD BE A CLAIM: with no records drawn, a reader
     * would conclude the job ran no lint - the exact absence this surface refuses to invent.
     */
    runUnreadable:
      "Los registros de corrida de este lint no se pudieron leer, así que aquí no se dibuja ninguna corrida. Eso no significa que no haya corrido.",
    /**
     * A record that does not carry `lintRuns` AT ALL: omission is a claim too.
     *
     * The producer states that `[]` asserts "a ledger exists and is empty", and an ABSENT member
     * means "this record does not say". Drawing both as nothing discarded a distinction the wire
     * pays to carry, so an omitted member gets this ONE line - and never a zero, a "ninguna" or any
     * other wording a reader could take as "there were none". `lintRuns` stays in English because
     * it is the payload's own field name, quoted and not translated.
     */
    lintRunsNotReported:
      "Las corridas de lint no se informan para este trabajo: el payload no trae lintRuns, así que " +
      "aquí no se sabe qué corrió. Un campo omitido no es lo mismo que una lista vacía.",

    // -----------------------------------------------------------------------
    // How a dimension's counts were MEASURED: complete, a floor, or unknown
    // -----------------------------------------------------------------------

    /*
      THE FOURTH MEMBER OF THE FAMILY: absent / empty / zero / FLOOR.

      A count can be an exact measurement, a FLOOR (the run was cut, so the numbers are a minimum),
      NOTHING MEASURED (the measurement never ran), or UNKNOWN (the payload does not say how it was
      measured). The floor is the dangerous one: `HIGH 2 · LOW 40` with nothing beside it reads as
      exact, and a reader acts on it. So a floor gets a visible mark on every count AND its own
      sentence, and the other two get sentences of their own - because "no sé qué pasó en ese job",
      "me cortaron" and "no se midió" are three different facts, not one.

      THE WIRE SHAPE IS A RECORD, three statuses: `complete`, `not-measured` (with `reason`, and an
      optional free-text `detail` this build CARRIES and never draws) and `not-run`. There is no
      sibling reason field: it lived here once, was ours and not the producer's, and is deleted.
    */
    /** `complete`: it measured, and the counts are values. */
    measurementComplete: "Medición completa: la dimensión informó todos sus findings.",
    /**
     * `not-run`: the measurement never ran, so the counts are neither a value nor a floor.
     *
     * A sentence of its own, and it says the one thing that must not be confusable with the other
     * two: nothing was measured here. It does not say `piso` (nothing was cut) and it does not say
     * the dimension found nothing (nobody counted), which is why it cannot borrow either wording.
     */
    measurementNotRun:
      "Medición no ejecutada: el lint no llegó a correr para esta dimensión, así que estos números " +
      "no son una medición.",
    /** A floor with no published reason is spelled out from above; its `detail` is never drawn. */
    /** Absent: this payload does not say how the dimension was measured. NOT a floor, NOT a value. */
    measurementUnknown:
      "El payload de este trabajo no informa cómo se midió esta dimensión, así que no se sabe si " +
      "el recuento está completo ni si es un piso.",
    /**
     * `not-measured`: the run was cut, so these numbers are a MINIMUM. The form is the owner's -
     * incomplete measurement, these numbers are a floor - and the `porque` clause carries the reason
     * in prose, in Spanish, with the domain words left alone.
     */
    measurementFloor: (reason: string) =>
      `Medición incompleta: estos números son un piso, porque ${reason}.`,
    /** A floor that states the cut and not why: still a floor, and it says which half is missing. */
    measurementFloorUnstated:
      "Medición incompleta: estos números son un piso, y el payload no informa la razón.",
    /** The two reasons the wire publishes, each as the prose that explains the floor. */
    measurementReasonLintFailed: "el lint falló antes de terminar el recuento",
    measurementReasonLintTimeout: "el lint se cortó por tiempo antes de terminar el recuento",
    /** A reason this build cannot translate is spelled out rather than dropped or guessed at. */
    measurementUnknownReason: (reason: string) =>
      `el payload da una razón que esta compilación no conoce (${reason})`,
    /**
     * The floor's visible MARK, on the numbers themselves.
     *
     * Separate from `threatRow` on purpose: a floor is not the same row with a footnote below it,
     * and `≥2` cannot be read as `2` even by a reader who skips the sentence. The threat name stays
     * the payload's own.
     */
    threatRowFloor: (threat: string, count: number) => `${threat}: ≥${count}`,

    // -----------------------------------------------------------------------
    // The findings list under each box: the producer's page, and its declarations
    // -----------------------------------------------------------------------

    /*
      FIVE SENTENCES, AND EACH ONE IS A DIFFERENT FACT ABOUT THE LIST ITSELF.

      The list is the producer's page: it caps it (200 per dimension), it DECLARES what it left
      out, and this client caps nothing. So these sentences never count anything of their own -
      they repeat the declaration, and they name the numbers that made a reader ask.
    */
    /**
     * THE ONE CONTROL that opens a dimension's findings, collapsed by default.
     *
     * It is a label, not a sentence: the count it carries is the dimension's TOTAL (`889` on a real
     * job), because that is what decides whether the reader wants to open it. The page's own 200
     * lives inside, declared by the truncation line - putting the shown count here would advertise
     * a page and hide the fact that it is a fifth of the list.
     *
     * No verb agreement to get wrong: the number sits in parentheses, the way a count beside a
     * control reads, and `ver` is what the person is about to do.
     */
    dimensionFindingsToggle: (count: number) => `ver findings (${count})`,
    /**
     * The truncation line, drawn when the page DECLARES omissions (`omittedCount > 0`).
     *
     * Both numbers are here in digits and the sentence is prose, so the reader gets the fact twice
     * over: `mostrando 2 de 200 findings` is not a summary of the list, it is the list declaring
     * that it is not the whole one. The counted noun uses the shape `total` calls for, so a page of
     * one never reads `de 1 findings`.
     *
     * `omittedCount` is the only trigger because `truncated` says the same thing: the producer's
     * definition makes `truncated === (omittedCount > 0)`, so a page where they disagree is
     * inconsistent and its section declares it unreadable instead of drawing this line. That is why
     * `mostrando 3 de 3` cannot reach a reader: a notice about a list nobody truncated teaches a
     * reader to skip the line that matters.
     */
    dimensionFindingsTruncated: (shown: number, total: number) =>
      `El productor declara esta lista incompleta: mostrando ${shown} de ${findingCountWord(total)}.`,
    /**
     * `findingCount > 0` and no page in the payload.
     *
     * NOT an empty list: an empty one under "it found 3" reads as three findings nobody thought
     * worth listing. This says the payload carries no list, with the count the dimension reported.
     */
    dimensionFindingsNotInPayload: (reported: number) =>
      `Esta dimensión informa ${findingCountWord(reported)}, pero la lista de findings no viene en este payload.`,
    /**
     * One entry this build cannot read. The LIST is unreadable, not the row: the remaining rows
     * would be a subset presented as the payload's, and the missing one looks like a finding the
     * producer never reported. The totals above the list are untouched by this sentence.
     */
    /**
     * THE MAP ITSELF IS ABSENT: `lint.findingsByDimension` is not in this payload at all.
     *
     * The member was read through a `?.` chain, so its absence reached the drawer as the same
     * `undefined` a page-less dimension produces - and the panel said nothing that was the map's
     * own fact. This sentence is that fact and only that fact: the producer DOES NOT PUBLISH the
     * page. It therefore may not read as "there are no findings", "0 findings" or "nothing was
     * found" - nobody said so - and it does not restate the counts, which the boxes above already
     * publish. `findingsByDimension` stays in English because it is the payload's own field name,
     * quoted and not translated.
     */
    lintFindingsPagesNotPublished:
      "Este trabajo no publica las listas de findings por dimensión: el payload no trae " +
      "findingsByDimension, así que la lista de cada dimensión no está aquí. Eso no significa que " +
      "alguna dimensión no haya encontrado findings: los recuentos de arriba son los que el " +
      "productor informó.",
    /**
     * THE MAP IS THERE AND CANNOT BE READ, which is neither an absence nor an empty list.
     *
     * A page that is not a page object, or a key for a dimension this build cannot name, makes the
     * WHOLE map unreadable: drawing the rest would present a subset as the producer's. The sentence
     * says what the reader loses and leaves the counts above untouched, because those are the
     * payload's validated numbers and not this member's.
     */
    lintFindingsPagesUnreadable:
      "Las listas de findings por dimensión no se pudieron leer, así que aquí no se dibuja ninguna: " +
      "un mapa ilegible no es un mapa vacío, y los recuentos de arriba no cambian.",
    dimensionFindingsUnreadable:
      "La lista de findings de esta dimensión no se pudo leer, así que aquí no se dibuja ninguna fila: los totales de arriba no cambian.",
    /**
     * THE CLIENT'S OWN INVARIANT, with BOTH numbers.
     *
     * `findings.length + omittedCount` is what the page accounts for and `reported` is what the
     * dimension says it found. When they differ the list contradicts the count directly above it,
     * so nothing is drawn and both numbers are named - the same policy the per-dimension counts
     * already follow, because a wrong list is worse than a declared gap.
     */
    dimensionFindingsMismatch: (listed: number, reported: number) =>
      "La lista de findings de esta dimensión no cuadra con su recuento: la lista y lo que el " +
      `productor declara omitido suman ${listed}, mientras que la dimensión informa ${reported}.`,
    /**
     * STATE 1 OF A FINDING'S QUESTIONS: this finding publishes no `questions` member at all.
     *
     * THIS IS UNKNOWN, AND IT IS NOT AN EMPTY LIST. Nothing was said about this finding's questions,
     * so the sentence says nothing on its behalf: no `ninguna`, no `0`, no "sin preguntas" - every
     * one of those would be a claim, and the payload made none. It also covers the file's own
     * renamed-field case by construction: a member this build does not read is a member it cannot
     * see, so the words chosen here must be true of a wire that never carried the field.
     *
     * AND IT IS NOT A FAULT. `questions` is legitimately absent on some HIGH findings
     * (`kg.relationship-required-missing` is one), so the sentence reports the state and blames
     * nobody: no producer, no build, no "no publica". A silence is a state, not a failure.
     */
    dimensionFindingQuestionsNotPublished:
      "Este finding no viene con questions: no consta si necesita alguna respuesta.",
    /**
     * STATE 2 OF A FINDING'S QUESTIONS: the member is there, and it is empty. A MEASURED ZERO.
     *
     * The producer looked at this finding and asks nothing, which is the one questions state that may
     * read as "nothing is needed" - and it says so in words of its own, never in the words above. Two
     * states, two sentences: an empty list and a silent field are byte-identical on screen the moment
     * they share a wording, and the difference is the entire point of reading them apart.
     */
    dimensionFindingQuestionsEmpty:
      "questions viene presente y vacío para este finding: no necesita ninguna respuesta.",
    // -----------------------------------------------------------------------
    // The SEMANTIC CONTRADICTIONS: a separate origin, beside the findings
    // -----------------------------------------------------------------------

    /*
      A SECOND ORIGIN ON THE SAME BOX, and the copy says so.

      `byDimension.kg.contradictions` is not a finding: a contradiction is a QUESTION about two
      assertions, it carries no tier, and it enters no count and no reconciliation. So this block
      has its own title, its own strips and its own list labels, and no `findings` wording here is
      reused for a question - the four sentences below are pairwise distinct, because they claim
      four different things about whether the evaluation even ran.
    */

    /** The block's own label, the one the owner fixed: Spanish prose, and exactly these words. */
    lintContradictionsTitle: "Contradicciones semánticas",
    /**
     * THE MEMBER IS ABSENT: the payload says nothing, which is UNKNOWN and never "clean".
     *
     * It is the whole strip including its own label, because this is the state that draws no list
     * above it - so the sentence has to say what it is about without a heading to lean on.
     */
    lintContradictionsAbsent:
      "Contradicciones semánticas: desconocido — no se sabe si la evaluación corrió para este trabajo.",
    /**
     * `status: "evaluated"` with empty lists: the ONLY place emptiness is a verified answer.
     *
     * The parenthesis is the claim's whole weight: `verificado` says the producer JUDGED, which is
     * exactly the fact an arm with no `status` cannot supply.
     */
    lintContradictionsClear: "Sin contradicciones (verificado).",
    /**
     * `status: "failed"`: nothing was judged, and the strip says what happened before the reason.
     *
     * The reason is the producer's own bytes and is drawn verbatim beside this label, never
     * summarized here: a cause class this build does not know is still the cause it was given.
     */
    lintContradictionsFailed: "No se pudo evaluar",
    /**
     * NO `status`: the DURABILITY arm, and this word is all the verdict it gets.
     *
     * It is deliberately not a sentence about a run: what was read is drawn below (the payload
     * published those lists), and only the ASSERTION degrades - degrade the assertion, never the
     * data. `desconocido` keeps `verificado` and `sin contradicciones` off a record nobody judged.
     */
    lintContradictionsUnknown: "desconocido",
    /**
     * One list's own count, in the `name: count` shape the tier headings already use, with the
     * wire's member names quoted: `questions` and `reported` are two different lists, each capped
     * by the producer and each declaring its own omissions, so a reader has to be able to tell
     * which list a number belongs to.
     */
    lintContradictionsQuestionsHeading: (count: number) => `questions: ${count}`,
    lintContradictionsReportedHeading: (count: number) => `reported: ${count}`,
    /**
     * THE CAP, DECLARED - and it counts `reported` ONLY.
     *
     * `omittedCount` is the producer's declaration about its `reported` page. `questions` carries
     * a cap of its own and declares it in `omittedQuestions`, which has its own sentence below:
     * two caps, two numbers, two sentences, and neither total absorbs the other list's entries.
     * `shown + omitted` is the total only because the two numbers describe the same page.
     */
    lintContradictionsReportedTruncated: (shown: number, omitted: number) =>
      `mostrando ${shown} de ${shown + omitted} en reported: el productor declara ${omitted} omitidas`,
    /**
     * THE SECOND CAP, ITS OWN SENTENCE: the questions list the producer cut, and how much of it.
     *
     * `omittedQuestions` is a member of its own - how many MEDIUM questions the questions cap
     * withheld - so it may never ride on the `reported` sentence above nor reuse its node: one
     * sentence counting two lists would report a total no producer measured. Both numbers are
     * drawn, `shown` from the page and `omitted` from the declaration, and the counted noun is the
     * payload's own `questions`.
     */
    lintContradictionsQuestionsTruncated: (shown: number, omitted: number) =>
      `La lista de preguntas también viene recortada: mostrando ${shown} de ${shown + omitted} en ` +
      `questions, porque el productor declara ${omitted} retenidas por el tope`,
    /**
     * AN ABSENT `omittedQuestions` IS UNKNOWN, NEVER ZERO.
     *
     * A payload written before the questions cap existed does not say how many questions it
     * withheld, and drawing that silence as a complete list is the defect this block exists to
     * refuse. So the omission gets ONE line - never a `0`, a `ninguna` or any wording a reader
     * could take as "nothing was withheld" - and `omittedQuestions` stays in English because it is
     * the payload's own field name, quoted and not translated.
     */
    lintContradictionsQuestionsNotReported:
      "El tope de preguntas no se informa para esta dimensión: el payload no trae omittedQuestions, " +
      "así que aquí no se sabe cuántas preguntas retuvo. Un campo omitido no es lo mismo que una " +
      "lista completa.",
    /**
     * ONE RECORD CONTRADICTING ITSELF ABOUT ITS OWN QUESTIONS CAP, and the conclusion it may not draw.
     *
     * `questions: []` beside `omittedQuestions > 0` says, in the same breath, that the list is empty
     * AND that the cap withheld questions from it. Those two fields cannot both be true, so this
     * record has not told us it is clean: the empty list is not evidence of nothing when the record
     * itself declares it withheld questions. So the questions member is drawn as UNKNOWN - the field
     * and the list disagree, and the disagreement is named - and `verificado` stays off it.
     *
     * IT IS A GUARD AND NOT A MIGRATION: while the producer's cap exceeds zero, an empty `questions`
     * page cannot be produced (a page over a non-zero cap keeps its entries and declares the rest in
     * `omittedQuestions`), so NO existing record renders differently. The branch exists for the record
     * whose own fields disagree - `A + U = T` with `T > 0` and `A = 0` forces `U > 0`, which is the
     * arithmetic that makes this a guard rather than a hedge about wording.
     *
     * `omittedQuestions` stays in English because it is the payload's own field name, quoted.
     */
    lintContradictionsQuestionsSelfContradiction:
      "Este registro se contradice sobre el tope de preguntas: su propio campo omittedQuestions " +
      "informa preguntas retenidas, mientras que la lista de questions viene vacía, así que aquí no " +
      "se sabe si hubo preguntas.",
    /**
     * THE DIMENSION'S OWN `untieredCount`, as a DECLARED COUNT beside the rows.
     *
     * The rows are paginated and may not carry the untiered ones at all, so this line is where the
     * number stays visible: `${count} sin tier` reuses the bucket's own name, in the order the owner
     * wrote it, so it is comparable with the headings above without being one of them.
     */
    lintDimensionUntieredDeclared: (count: number) => `${count} sin tier`,
    /**
     * `blocked: false` on the wiki, in words, because the flag alone reads as "passed".
     *
     * DECLARED COUPLING, NOT AN ASSUMPTION: this sentence is TRUE ONLY while the compiler's gate
     * admits the KG alone. Its source is the `llm-wiki-compiler` repository — NOT this one — at
     * `packages/wiki/src/dimensions/blocking-eligibility.ts:40`:
     *
     *     const BLOCKING_DIMENSIONS: readonly DimensionName[] = ["kg"];
     *
     * That file exists nowhere in this repository, so NOTHING HERE CAN TEST THIS CITATION: a
     * test asserting that path would assert a file only a developer's laptop has. What this
     * repository can do is keep the coupling findable, which is why the repository and the path
     * inside it are written out: the next reader opens the file that decides this sentence.
     *
     * IF THAT LIST CHANGES, THIS SENTENCE BECOMES A LIE. The moment `wiki` joins it, a HIGH
     * finding in the wiki can reject a run and this line would keep telling an operator the
     * opposite — which is why whoever edits that line in the compiler has to change this
     * sentence with it.
     *
     * WHERE IT IS DRAWN: outside the per-dimension boxes, once, at the level of the section that
     * carries the job's runs - a property of the decision and not of the wiki's box, and a box
     * whose only sentence is an admonition about what its dimension does not do reads as a broken
     * box.
     *
     * ONE CONCEPT, ONE WORD: this sentence used to say `compuerta` while the strip above it said
     * `decisión`. Two words for one concept on one screen ask a reader to decide whether they are
     * two things, so the sentence speaks of `la decisión de lint` too, with its claim intact - a
     * wiki HIGH cannot reject a job.
     */
    wikiGateParticipation:
      "El wiki no participa en la decisión de lint: un finding HIGH aquí no puede rechazar un trabajo.",
    /** The same coupling from the other side: a blocked wiki is a payload nothing explains. */
    wikiBlockedUnexpected:
      "Payload inesperado: este wiki informa blocked: true, pero el contrato de esta compilación dice que solo el KG puede bloquear un trabajo, así que nada aquí explica qué significa ese bloqueo.",
    /**
     * The arithmetic the CLIENT enforces, with BOTH numbers - and, when the failing leg is ONE
     * DIMENSION's, with the body they belong to.
     *
     * "Inconsistente" alone leaves a reader nothing to report to whoever produced the payload:
     * `computed` is what the client added up and `reported` is what the payload claims. `scope` is
     * the third piece: a dimension's own sum can fail while the job's total closes, so a sentence
     * that says "el trabajo informa 5" beside a dimension's 5 names the wrong body and sends the
     * report to the wrong place. Absent `scope` is the JOB's aggregate, and it keeps its words.
     */
    lintMismatchTotal: (computed: number, reported: number, scope?: string) =>
      scope === undefined
        ? "Los recuentos por dimensión no cuadran con el total del trabajo: las dimensiones más " +
            `los findings sin procedencia suman ${computed}, mientras que el trabajo informa ${reported}.`
        : `Los recuentos de la dimensión ${scope} no cuadran con su propio total: los buckets que ` +
            `publicó suman ${computed}, mientras que esa dimensión informa ${reported}.`,
    lintMismatchBucket: (component: string, computed: number, reported: number, scope?: string) =>
      scope === undefined
        ? `Los recuentos de ${component} no cuadran con el total del trabajo: los recuentos por ` +
            `dimensión suman ${computed}, mientras que el trabajo informa ${reported}.`
        : `Los recuentos de ${component} no cuadran en la dimensión ${scope}: sus buckets ` +
            `publican ${computed}, mientras que esa dimensión informa ${reported}.`,
    /**
     * THE THIRD ANSWER: the arithmetic was never checkable, so it is not a verdict either way.
     *
     * `untieredCount` absent is UNKNOWN and never `0`, so `HIGH + MEDIUM + LOW + untieredCount` cannot be
     * closed at that scope. Neither of the two sentences above is true of that payload - it does not
     * contradict itself (`mismatch`) and nothing was checked (`ok`) - so it gets its own sentence, and
     * that sentence REPLACES the per-dimension picture: a job that could not be measured must not be
     * drawn as one, which is why the boxes are withheld rather than annotated.
     *
     * `tier` is the wire's own vocabulary and stays English, exactly as in `untieredRow` and
     * `threatRowFloor`; the Spanish prose around it is what gets translated. Lowercase as the owner
     * wrote it: this is a statement, not a badge.
     */
    lintIncompleteTiers: "información de tier incompleta para este trabajo",
    /**
     * THE LIST'S OWN NAME, and the distinction it has to keep: the SCOPE is known, its DATUM is not.
     *
     * `missing` names the job and/or several dimensions, and this sentence may not choose which one - so
     * the label says what is unknown, and each row below says whose it is.
     */
    lintIncompleteScopesLabel: "Alcance del dato desconocido",
    /** The job's own scope, the one word this surface gives the aggregate when it has to name it. */
    lintIncompleteScopeJob: "trabajo",
    /**
     * ONE ROW OF THE COMPACT LIST, and the reason the whole row is a factory: the separator, the
     * position of the scope and the words for the missing datum are format, and format belongs here.
     *
     * `sin tier` is the declared bucket's name (`untieredRow`), so a reader can match this row against
     * the strip's own heading; `desconocido` says the COUNT is what the payload never published. A
     * scope this build cannot name keeps the wire's token instead of an invented label.
     *
     * `field` DECIDES THE SECOND HALF, because the datum that is missing decides what the reader has
     * to go and ask for: an untiered count, an unattributed count, or a dimension's whole breakdown.
     * One sentence for all three would name the wrong field - "recuento sin tier" beside a missing
     * `unstampedCount` is a claim about which number is unknown.
     */
    lintIncompleteScopeRow: (scope: string, field: string): string =>
      `${INCOMPLETE_SCOPE_WORDS[scope] ?? scope}: ${INCOMPLETE_FIELD_WORDS[field] ?? field}`,

    // -----------------------------------------------------------------------
    // The CORPUS lint: whole-corpus, on demand, stamped
    // -----------------------------------------------------------------------

    /*
      A DIFFERENT AXIS FROM THE THREAT TIERS ABOVE, and the words say so.

      The strip and the boxes speak about HIGH / MEDIUM / LOW `threat`. This panel speaks about a
      corpus-wide run whose counts are keyed `errors` / `warnings` / `info`, which is a different
      measurement by a different producer. The two NEVER share a label, a colour or a hook, so no
      reader can carry a reading from one to the other.
    */

    /** The panel's own heading, and its accessible name. */
    corpusLintTitle: "Lint del corpus",
    /** The trigger, in the imperative: the user asks for this, it never asks for itself. */
    corpusLintRun: "Ejecutar el lint del corpus",
    corpusLintRunning: "Ejecutando el lint del corpus…",
    /**
     * THE SCOPE LINE, permanently on screen — not a tooltip, not a footnote after the numbers.
     *
     * Its own sentence, written for this panel rather than borrowed from the wiki box: that one
     * says the 26 wiki rules do not run at ingest, and this one says the result is the whole
     * corpus, taken AFTER the fact, and is not the lint of the ingest happening on this page.
     * Without it, a corpus-wide count sitting under a job reads as that job's verdict.
     */
    corpusLintScope:
      "Este resultado es del corpus completo y se toma después del hecho: no es el lint de esta ingestión.",
    /**
     * WHEN it ran, in two channels at once: the absolute instant and its age.
     *
     * Two keys and not one template, because the absolute is a `<time>` element carrying the ISO
     * instant in `dateTime` and the human rendering as its text — the template cannot hold that
     * element, and inserting markup here would put a component's shape into a copy module.
     */
    corpusLintRanAtLabel: "Se ejecutó el",
    corpusLintAge: (age: string) => `· hace ${age}`,
    /**
     * One severity's own name, in the payload's own spelling: `errors`, `warnings` and `info` ARE
     * the summary's keys, so the screen never says `errores` or `advertencias`. The wire's key also
     * stays the row's `data-severity` hook.
     */
    corpusLintSeverityErrors: "errors",
    corpusLintSeverityWarnings: "warnings",
    corpusLintSeverityInfo: "info",
    /** The row, so the NUMBER IS ALWAYS IN TEXT and the colour is only a second channel. */
    corpusLintSeverityRow: (label: string, count: string) => `${label}: ${count}`,
    /**
     * A count the payload did not publish as a number. NOT a zero: this build measured nothing
     * there, and a `0` would be a claim from a field that was never read.
     */
    corpusLintCountUnknown: "sin dato",
    /** The grouped findings' heading. */
    corpusLintRulesHeading: "Findings por regla",
    /** One rule group: the payload's own rule id, quoted, and how many findings it accounts for. */
    corpusLintRuleRow: (rule: string, count: number) =>
      `${rule}: ${findingCountWord(count)}`,
    /**
     * THE CAPS, SAID WITH BOTH NUMBERS.
     *
     * These lines exist ONLY when something was cut: "mostrando 3 de 3" would be a truncation
     * notice about a list nobody truncated, which teaches a reader to ignore the line that
     * matters.
     */
    corpusLintTruncationRules: (shown: number, total: number) =>
      `mostrando ${shown} de ${total} reglas`,
    corpusLintTruncationMessages: (shown: number, total: number) =>
      `mostrando ${shown} de ${total} mensajes`,
    /** Present and empty: the run happened and found nothing. That is an ANSWER, not a silence. */
    corpusLintFoundNothing: "Se ejecutó y no encontró nada que informar en el corpus.",
    /**
     * A summary this build cannot read, declared instead of drawn.
     *
     * The absence that matters is `results`: a flat list that is missing is not an empty one, and
     * drawing three zeros beside it would report a corpus nobody measured. The sentence says what
     * the reader loses, so they can ask again instead of believing a clean corpus.
     */
    corpusLintUnreadable:
      "El resumen de este lint no se pudo leer, así que aquí no se dibuja ningún finding: un resultado ilegible no es un resultado vacío.",
    /**
     * A refusal, in the SERVER'S OWN WORDS: `said` is its message, verbatim.
     *
     * The prefix only scopes it — which action failed — because replacing the sentence would
     * throw away the one part that tells an operator what to fix.
     */
    corpusLintError: (said: string) =>
      `No se pudo ejecutar el lint del corpus. El servidor dijo: ${said}`,

    // -----------------------------------------------------------------------
    // The poll loop's own sentences
    // -----------------------------------------------------------------------

    /** A host without job tracking is a deployment fact, not a job that vanished. */
    pollUnavailable:
      "Este host no rastrea trabajos de ingestión, así que el estado no se puede leer.",
    /** 404 is retention: the window is named, because it explains what happened. */
    pollUnknown:
      "Este trabajo ya no es conocido por el host. Los trabajos cerrados se conservan durante una hora y como máximo 200 por host, así que puede haber expirado.",
    pollServerAnswered: (status: number) => `El servidor respondió ${status}.`,
    /**
     * Not `unknown`: the job IS known and its last state is on screen. What stopped is
     * progress, and the honest word is the difference between a user waiting and a user acting.
     */
    pollStalled:
      "Este trabajo no avanzó durante un rato, lo que suele significar que el proceso que lo ejecutaba se detuvo a mitad de camino. Su último estado se muestra abajo; no va a avanzar.",
    /**
     * The bounded retry, stated as evidence: how long nothing answered, and what the last
     * attempt said. Exact rather than rounded up to something reassuring.
     */
    pollNoReadSucceeded: (waited: string, lastFailure: string) =>
      `Ninguna lectura de este trabajo funcionó durante ${waited}, así que se dejó de seguirlo. ` +
      "El último estado que informó se muestra abajo; si sigue en marcha es algo que se " +
      `desconoce. El último intento dijo: ${lastFailure}`,
    /** The wait, in the units a person reads. `s` and `min` are what those units are called. */
    durationSeconds: (seconds: number) => `${seconds} s`,
    durationMinutes: (minutes: number) => `${minutes} min`,
    durationMinutesSeconds: (minutes: number, seconds: number) => `${minutes} min ${seconds} s`,

    // -----------------------------------------------------------------------
    // The notices the hook raises, and the refusals they carry
    // -----------------------------------------------------------------------

    /**
     * What a poll that ended without a server sentence says, by reason. Four different facts and
     * four different pieces of advice: `503` may change, `404` is retention, and a stalled job
     * is known but dead.
     */
    noticeUnavailable:
      "Este host no rastrea trabajos de ingestión. El trabajo puede seguir en marcha; simplemente no se puede leer.",
    noticeUnknown: "Este trabajo ya no es conocido por el host.",
    noticeStalled:
      "Este trabajo dejó de avanzar. Se muestra su último estado; no va a terminar.",
    noticeUnreadable: "No se pudo leer el estado del trabajo.",
    /** A `503` with no code is "not configured" or "not tracked", and they are not the same. */
    noticeNotConfigured:
      "Este despliegue no tiene configurado ningún servicio de ingestión, así que el estado de los trabajos no se puede leer.",
    noticeNotTracking: "El servicio de ingestión no rastrea trabajos.",
    /**
     * The concurrency lock. Kept as its own fact and its own sentence: the host's own body for
     * that lock says less than this, and the operator has to read "reintentar", not "falló".
     */
    noticeAlreadyRunning: "Hay otra ingestión en marcha. Eso es una señal para reintentar, no un fallo.",
    /**
     * A job-control refusal. The CODE is the fact, so it is the subject of the sentence when the
     * body said nothing usable — `request failed with 409` reads like a transient network fault
     * and invites exactly the retry loop this surface refuses.
     */
    refusalHostSaid: (code: string) => `El host rechazó esta petición: ${code}.`,
    refusalServiceSaid: (status: number) =>
      `El servicio de ingestión rechazó esta petición (${status}).`,
    /**
     * The host DID say something: its sentence reaches the screen with the code in front of it,
     * because the operator has to tell a job that MOVED from one that is WORKING.
     */
    refusalCodePrefix: (code: string, said: string) => `${code}: ${said}`,
    /**
     * A document refusal's OWN fallback, used only when the answer said nothing at all.
     *
     * The two document refusals are OPPOSITES, so one shared sentence would state the opposite
     * of one of them: "this document is ingested; retract it before it can be deleted" is the
     * delete guard's fact, and "there is no ingest in that Stack" is the retraction's. Stated as
     * a fact and never as an instruction, because a refusal with no body is not something these
     * sentences can tell the operator to go and do.
     */
    documentRefusalIngested:
      "Este documento está ingestado; hay que retirarlo antes de poder eliminarlo.",
    documentRefusalNotIngested:
      "No hay ninguna ingestión de este documento en este Stack, así que no hay nada que retirar.",
    /**
     * A document row's OUTCOME. Two verbs, two sentences, and neither may be drawn as the
     * other — a retraction leaves a tombstone that re-ingesting clears, a file deletion never
     * will, so one sentence for both would be a false statement about one of them.
     *
     * This one is the RETRACTION's: the compiled source went and the wiki recompiled without
     * it, while the file is still here. The last clause is the rule that separates it from a
     * deletion.
     */
    documentRetracted: (filename: string) =>
      `Retirada del wiki: se borró el contenido compilado de ${filename} y el wiki recompiló sin él; el archivo sigue aquí. ` +
      "Volver a ingerir el mismo archivo la deshace: la retirada deja una marca que la próxima ingestión borra.",
    /**
     * The FILE DELETION's outcome, and it says the three things a retraction's sentence must
     * never be borrowed for: nothing was removed from the wiki, the file is gone from this
     * service, and re-ingesting does not bring it back. This build draws no control for it yet
     * — the second verb is held — but the sentence exists so the day it lands it cannot render
     * as a retraction.
     */
    documentDeleted: (filename: string) =>
      `Archivo borrado: ${filename} ya no está en este servicio. No se tocó el wiki, y esto no se deshace: ` +
      "volver a ingerir no lo devuelve.",
    /**
     * A deployment gap, stated as the deployment fact it is: it names what the operator can act
     * on, and it must not read as "nothing was there" — nothing was REMOVED.
     */
    retractionUnavailable:
      "Este despliegue no ofrece la retirada de fuentes, así que no se quitó nada del wiki.",
    /**
     * The selector's failure, and the sentence is about OUR SEARCH — never about what the wiki
     * holds. The hash chooses the ROW and `storage_path` is the argument, and two producers
     * wrote two preimages into that one column, so a row we cannot tie to this document is no
     * evidence that no source exists: saying "el wiki no lista ninguna fuente" here would be a
     * claim about another service's inventory that nothing established. The sentence is
     * cause-neutral on purpose — a capability URL, a filename-only handle and a listing with
     * nothing we hold all reach it, and it may not hint at which one it was — and it states the
     * non-conclusion instead of leaving the reader to draw it.
     */
    retractionIdentityUnresolved:
      "Nuestra búsqueda en el listado de fuentes del wiki no encontró ninguna fuente que se pueda vincular a este documento, así que no hay identidad que borrar. Eso no establece que el wiki no tenga una fuente para este contenido; no se quitó nada.",
    /**
     * The listing could not be reached or could not be read. It says what happened and stops
     * there: absence of a source is NOT established, which is a different fact from absent, and
     * this sentence exists so a missing body never becomes a claim about the wiki's contents.
     */
    retractionListingUnread:
      "No se pudo leer el listado de fuentes del wiki, así que no está establecido que no haya una fuente para este contenido; no se quitó nada.",
    /**
     * Not a failure and not a refusal: the run WAS started. It names the consequence the reader
     * needs — this panel cannot follow it, so the detail is empty rather than showing the
     * previous run — and the one place the new job can be found.
     */
    retryNamedNoJob:
      "El reintento se aceptó pero no nombró ningún trabajo, así que este panel no puede seguir la nueva ejecución. Hay que buscarla en la lista de recientes.",
    /**
     * A read that failed while the follow KEEPS GOING. Both halves are load-bearing: what the
     * read said, and that the job is still being followed. Without the second it reads like the
     * failure the loop used to end on.
     */
    reconnecting: (said: string) =>
      `El estado del trabajo no se pudo leer en este momento: ${said} ` +
      "Se sigue intentando, y el último estado permanece en pantalla.",
    /** The `reconnecting` half for an attempt that never got an answer at all. */
    noAnswer: "sin respuesta.",
    /**
     * The link names no `stackId`, and a READ is blocked.
     *
     * It names the parameter AND the shape of a working link, because the link is the only fix
     * available: there is nothing to type here and no default to fall back on.
     */
    missingStackIdProblem:
      "Esta página necesita un stackId en el enlace. Las lecturas y escrituras de ingestión " +
      "pertenecen a un solo Stack, así que sin él no hay nada que sea seguro leer. Abrir el " +
      "enlace que se recibió, que termina en ?stackId=<stack-id>.",
    /**
     * A WRITE names no Stack: absent from the link AND never chosen here.
     *
     * `missingStackIdProblem` is the copy for a blocked read, where the link is the only fix. A
     * write has two sources now, so its copy has to name both — a caller that could have passed
     * a Stack must not be told the link was its only option — and then say the two things that
     * actually work.
     */
    unresolvedStackIdNotice:
      "Esta ingestión no nombra ningún Stack: no se eligió uno para ella y el enlace tampoco " +
      "nombra ninguno. Elegir un Stack, o abrir un enlace que termine en ?stackId=<stack-id>.",

    // -----------------------------------------------------------------------
    // THE CONTRADICTION ACTIONS: the R1 listing and the R2/R3 controls beside it

    /** The section's own heading, and the accessible name of the region it draws. */
    lintContradictionsActionsTitle: "Acciones sobre contradicciones",
    /** The listing is on its way. Nothing is drawn as a finding until the payload answers. */
    lintContradictionsActionsLoading: "Cargando las contradicciones de este Stack…",
    /**
     * R1 answered with an empty array: the Stack reports no findings, and that is an ANSWER.
     *
     * The noun stays `contradicciones` here because the sentence is about the listing the route
     * returned; `finding` is the payload's own word and appears wherever a row is described.
     */
    lintContradictionsActionsEmpty: "Este Stack no informa contradicciones.",
    /**
     * The R1 listing could not be read. `said` is the server's own sentence, verbatim — for a 404
     * that is `Stack '<id>' not found`, and replacing it with a status code would throw away the
     * one part a person can act on.
     */
    lintContradictionsActionsLoadError: (said: string) =>
      `No se pudieron cargar las contradicciones. El servidor dijo: ${said}`,
    /**
     * ONE FIELD OF A FINDING, named the way the payload names it.
     *
     * `findingId`, `subject`, `threat`, `status` and the PROVISIONAL evidence keys `documentId`,
     * `affectedRelationshipIds` and `refutedRelationshipIds` are the wire's field names and stay
     * exactly as written; `value` is the wire's value, verbatim. A field the payload did not
     * publish has no row at all — absence is drawn as absence, never as an invented word.
     */
    lintContradictionsActionsFieldRow: (field: string, value: string) => `${field}: ${value}`,
    /**
     * THE PROSE PROVENANCE CHIP, drawn on the provenance block a prose-contradiction finding wears.
     * `wiki` is glossary vocabulary and stays untranslated.
     */
    lintContradictionsActionsProseChip: "wiki",
    /**
     * THE PROSE LOCATION: the wire's `page` and `line`, composed by the caller as `page:line` when
     * both arrived (a lone page or lone line stands alone). `ubicación` is our own label and is
     * translated; the locator itself is the payload's values verbatim.
     */
    lintContradictionsActionsProseLocation: (location: string) => `ubicación: ${location}`,
    /**
     * THE PROSE CLAIM, verbatim from the payload. `claim` is the wire field name and stays
     * untranslated.
     */
    lintContradictionsActionsProseClaim: (claim: string) => `claim: ${claim}`,
    /**
     * THE PROSE CITATION, verbatim from the payload. `citation` is the wire field name and stays
     * untranslated.
     */
    lintContradictionsActionsProseCitation: (citation: string) => `citation: ${citation}`,
    /**
     * THE PROSE FRAGMENT, verbatim from the payload. `fragment` is the wire field name and stays
     * untranslated.
     */
    lintContradictionsActionsProseFragment: (fragment: string) => `fragment: ${fragment}`,
    /** The R3 trigger. `finding` is vocabulary and stays English. */
    lintContradictionsActionsAccept: "Aceptar el finding",
    /** While one request of the row is out: its buttons are disabled and this says why. */
    lintContradictionsActionsPending: "Acción en curso…",
    /**
     * A failed action, in the server's own words: a 409 or a 404 arrives as `{detail: "<msg>"}`,
     * and `said` is that sentence verbatim.
     */
    lintContradictionsActionsError: (said: string) =>
      `La acción no se pudo completar. El servidor dijo: ${said}`,

    // -----------------------------------------------------------------------
    // THE REFUTED ACTION: the PROVISIONAL seventh status and its own form (S1/S2/S6)

    /**
     * THE REFUTED BADGE of a listing row, drawn ONLY when the payload's `status` is `refuted`.
     *
     * One word, lowercase, no punctuation: it is the marking `status: refuted` earns on a listing
     * row, and a finding with any other or no status wears nothing.
     */
    lintContradictionsActionsRefutedBadge: "refutada",

    /**
     * THE AUTO-RETIRED BADGE of a listing row, drawn ONLY when the payload's `status` is
     * `auto_retired` (the backend retired the finding on its own, so it is not actionable).
     *
     * One word, lowercase, no punctuation, beside where `refutada` sits: the finding is already
     * retired by the backend and carries no resolve, refute or accept control.
     */
    lintContradictionsActionsAutoRetiredBadge: "auto-retirada",

    /**
     * THE REFUTED TRIGGER, and the ONE R2 status button that is NOT labelled with its wire token.
     *
     * `refuted` is the status the request sends; the button says what it DOES, because a reader who
     * has never seen the enum cannot tell `refuted` from `reject_claim`. The six older statuses keep
     * their raw token labels exactly as before.
     */
    lintContradictionsActionsRefute: "Refutar la afirmación",
    /**
     * THE SUBSET SELECTOR'S LEGEND, drawn ONLY when the finding affects TWO OR MORE relationships.
     * `refutedBy` is the body's own key and stays spelled as the wire spells it.
     */
    lintContradictionsActionsRefutedByLegend: "refutedBy (seleccione al menos una arista afectada)",
    /** The refuted form's submit. */
    lintContradictionsActionsRefuteSubmit: "Confirmar refutación",
    /** While the refuted request is out: the submit is disabled and its label says so. */
    lintContradictionsActionsRefuteSubmitting: "Refutación en curso…",
    /**
     * THE LOCAL REFUSAL for the two required fields, before any request leaves the browser.
     * `reason` and `actor` are the body's own keys and are neither translated nor paraphrased.
     */
    lintContradictionsActionsRefuteValidation:
      "Complete reason y actor: ninguno puede quedar vacío.",
    /**
     * THE LOCAL REFUSAL for the subset selector: with two or more affected relationships the
     * backend requires at least one of them, so an empty selection never reaches the wire.
     */
    lintContradictionsActionsRefuteSelectionValidation:
      "Seleccione al menos una arista afectada en refutedBy.",
    /**
     * THE RESULT: the relationships the answer reported as retired, verbatim. `ids` is that
     * published list, written the way the payload published each id.
     */
    lintContradictionsActionsRefuteRetired: (ids: string) => `Aristas retiradas: ${ids}`,
    /**
     * THE REMINDER beside the result: refuting the claim retires edges, it does NOT close the HIGH
     * block. `HIGH block` is wire vocabulary and stays spelled as the payload spells it.
     */
    lintContradictionsActionsRefuteHighReminder:
      "Si esta contradicción tiene un HIGH block, sigue pendiente hasta que lo responda.",

    // -----------------------------------------------------------------------
    // THE QUARANTINE: the HIGH half — R4 blocks and the R5 answer form

    /** The quarantine section's own heading, and its accessible name. `HIGH` is wire vocabulary. */
    lintContradictionsActionsQuarantineTitle: "Cuarentena de contradicciones HIGH",
    /**
     * THE NOTICE, and it has to carry three facts before any control is read:
     *
     *  1. these contradictions are QUARANTINED;
     *  2. the quarantine is what BLOCKS progress;
     *  3. each listed block carries the `token` the answer is sent with.
     *
     * `block` and `token` stay in English: they are the payload's own names for the record and
     * the identity, and a reader who saw `ficha` here could not match it against anything.
     */
    lintContradictionsActionsQuarantineNotice:
      "Estas contradicciones HIGH están en cuarentena: la cuarentena es lo que bloquea el avance " +
      "de este Stack. Cada block listado trae el token con el que se responde.",
    /** The R4 listing is on its way. */
    lintContradictionsActionsBlocksLoading: "Cargando los blocks en cuarentena…",
    /** R4 answered with an empty array: no block is quarantined, which is an answer. */
    lintContradictionsActionsBlocksEmpty: "Este Stack no informa blocks en cuarentena.",
    /** The R4 listing could not be read; `said` is the server's sentence, verbatim. */
    lintContradictionsActionsBlocksError: (said: string) =>
      `No se pudieron cargar los blocks en cuarentena. El servidor dijo: ${said}`,
    /** The R5 resolution control's legend. `resolution` is the body's own key. */
    lintContradictionsActionsResolutionLegend: "resolution",
    /**
     * The `reason` field's label of the R2 refute form: the wire's own key name, quoted and not
     * translated. Shared by the R2 refute form only; the R5 block form has its own keys below.
     */
    lintContradictionsActionsReasonLabel: "reason",
    /**
     * The `actor` field's label of the R2 refute form: the wire's own key name, quoted and not
     * translated. Shared by the R2 refute form only; the R5 block form has its own keys below.
     */
    lintContradictionsActionsActorLabel: "actor",
    /**
     * The R5 block form's `reason` label: the wire's own key name in parentheses, with our Spanish
     * label in front so a reader knows what the field asks for without a glossary.
     */
    lintContradictionsActionsBlockReasonLabel: "Motivo (reason)",
    /**
     * The R5 block form's `actor` label: the wire's own key name in parentheses, with our Spanish
     * label in front so a reader knows what the field asks for without a glossary.
     */
    lintContradictionsActionsBlockActorLabel: "Quien responde (actor)",
    /** The visible marker beside every required field of the form (resolution, reason, actor). */
    lintContradictionsActionsRequiredMark: "obligatorio",
    /** The R5 submit. `block` is wire vocabulary. */
    lintContradictionsActionsBlockSubmit: "Responder el block",
    /** While the R5 answer is out: the submit is disabled and its label says so. */
    lintContradictionsActionsBlockSubmitting: "Enviando la respuesta…",
    /**
     * THE EFFECT OF EACH RESOLUTION, beside the control that causes it.
     *
     * The two tokens are the contract's and stay verbatim: `justified` LIFTS the quarantine and
     * `rejected` KEEPS it. Two symmetric words with opposite effects are exactly what a reader
     * must not have to guess.
     */
    lintContradictionsActionsEffect:
      "justified levanta la cuarentena; rejected la sostiene.",
    /**
     * THE GUIDANCE beside the form: what each resolution does AND what answering does NOT do.
     *
     * The two tokens are the contract's and stay verbatim: `justified` LIFTS the quarantine and
     * `rejected` KEEPS it. Resolving the block does not resume a compile the quarantine withheld —
     * the job stays `failed` and a new compile job has to be created.
     */
    lintContradictionsActionsBlockGuidance:
      "justified levanta la cuarentena y rejected la sostiene; responder el block no reanuda el " +
      "compile: el job withheld queda failed y hay que crear un compile job nuevo.",
    /**
     * THE LOCAL REFUSAL, before any request leaves the browser: names EXACTLY the fields that are
     * missing (resolution, reason, actor — the body's own keys) and says they are required.
     */
    lintContradictionsActionsBlockValidation: (missing: string) =>
      `Faltan datos obligatorios: complete ${missing}.`,
    /** A refused R5 answer, in the server's own words (404 block_not_found, 409 already_resolved, 409 unanswerable). */
    lintContradictionsActionsBlockError: (said: string) =>
      `La respuesta no se pudo completar. El servidor dijo: ${said}`,

    // -----------------------------------------------------------------------
    // THE ENTITY OVERRIDE ACTIONS: the relationship listing (S6)

    /** The section's own heading, and the accessible name of the region it draws. */
    entityOverridesTitle: "Acciones sobre relaciones",
    /** The relationship listing's own heading, and its accessible name. */
    entityOverridesRelationshipsTitle: "Relaciones de este Stack",
    /** The document listing's own heading, and its accessible name. */
    entityOverridesDocumentsTitle: "Documentos de este Stack",
    /**
     * THE DISCLOSURE'S OWN LABEL (S19/S22): everything beyond the documents list lives behind it,
     * and it starts CLOSED, so the default panel is the documents list and nothing else.
     */
    entityOverridesAdvancedToggle: "Acciones avanzadas",
    /** The relationship listing is on its way. Nothing is drawn as a row until it answers. */
    entityOverridesRelationshipsLoading: "Cargando las relaciones de este Stack…",
    /** The document listing is on its way. */
    entityOverridesDocumentsLoading: "Cargando los documentos de este Stack…",
    /** The relationship listing answered with an empty list: that is an ANSWER, not a failure. */
    entityOverridesRelationshipsEmpty: "Este Stack no informa relaciones.",
    /** The document listing answered with an empty list: that is an ANSWER, not a failure. */
    entityOverridesDocumentsEmpty: "Este Stack no informa documentos.",
    /** The relationship listing could not be read; `said` is the server's sentence, verbatim. */
    entityOverridesRelationshipsLoadError: (said: string) =>
      `No se pudieron cargar las relaciones. El servidor dijo: ${said}`,
    /** The document listing could not be read; `said` is the server's sentence, verbatim. */
    entityOverridesDocumentsLoadError: (said: string) =>
      `No se pudieron cargar los documentos. El servidor dijo: ${said}`,
    /**
     * ONE FIELD OF A ROW, named the way the payload names it.
     *
     * `relationshipId`, `type`, `polarity`, `modality`, `filename` and `id` are the wire's field
     * names and stay exactly as written; `value` is the wire's value, verbatim — including a
     * token this build does not know, which is drawn as it arrived instead of being swallowed.
     */
    entityOverridesFieldRow: (field: string, value: string) => `${field}: ${value}`,
    /**
     * THE LABEL HALF of a field row: `field: `, used where the value is its own element (the
     * monospace `relationshipId`), so the label and the id still read as one field.
     */
    entityOverridesFieldLabel: (field: string) => `${field}: `,
    /** The `type` column label: the wire's own key, quoted and not translated. */
    entityOverridesTypeLabel: "type",
    /** The `polarity` column label: the wire's own key, quoted and not translated. */
    entityOverridesPolarityLabel: "polarity",
    /** The `modality` column label: the wire's own key, quoted and not translated. */
    entityOverridesModalityLabel: "modality",
    /** The derived state's own label. It names no wire key: the state is derived, not read. */
    entityOverridesStateLabel: "estado",
    /** Neither `retiredAt` nor `supersededBy`: the relationship is served as it stands. */
    entityOverridesStateActive: "active",
    /** `retiredAt` on the row: retiring REMOVED it from what is served. */
    entityOverridesStateRetired: "retired",
    /** `supersededBy` on the row: superseded, and still served. */
    entityOverridesStateSuperseded: "superseded",
    /** The `from` side's label: the retire acknowledgement's own key. */
    entityOverridesFromLabel: "from",
    /** The `to` side's label: the retire acknowledgement's own key. */
    entityOverridesToLabel: "to",
    /** The `relationshipId` field's label: the wire's own key, the identity an action travels by. */
    entityOverridesRelationshipIdLabel: "relationshipId",
    /** The `filename` field's label: the wire's own key. */
    entityOverridesFilenameLabel: "filename",
    /** The `id` field's label: the wire's own key. */
    entityOverridesDocumentIdLabel: "id",
    /** The retire action: the row button, the form's heading and its submit button. */
    entityOverridesRetireRelationship: "Retirar la relación",
    /**
     * THE MICRO-EXPLANATION BESIDE «Retirar la relación» (S20/S26), visible and one line: the act
     * REMOVES the relationship from what is served, which the verb alone does not say.
     */
    entityOverridesRetireHint: "la saca de lo servido",
    /** The `reason` field's label: the body's own key, quoted and not translated. */
    entityOverridesReasonLabel: "reason",
    /** The `actor` field's label: the body's own key, quoted and not translated. */
    entityOverridesActorLabel: "actor",
    /**
     * THE LOCAL REFUSAL OF THE RETIRE FORM, before any request leaves the browser: both fields
     * are required and must be non-blank after trimming, and the names are the body's own keys.
     */
    entityOverridesRetireValidation:
      "Faltan datos: reason y actor son obligatorios y no pueden quedar en blanco.",
    /**
     * THE SHARED RETIRE FORM'S PREFILL LINE (S15): the relationship the row button chose,
     * written from -> to · type · estado. The separators are copy, so they live here and not in
     * the component.
     */
    entityOverridesSharedRelationshipTarget: (
      from: string,
      to: string,
      type: string,
      state: string,
    ) => `${from} -> ${to} · ${type} · ${state}`,
    /**
     * THE SHARED DOCUMENT FORM'S PREFILL LINE (S15): the document the row button chose,
     * written filename · id.
     */
    entityOverridesSharedDocumentTarget: (filename: string, id: string) =>
      `${filename} · ${id}`,
    /**
     * THE CONFIRMATION STEP before a retire is sent: retiring is the act that REMOVES the
     * relationship from what is served, and the reader is asked once before it happens.
     */
    entityOverridesRetireConfirmPrompt:
      "¿Confirmar la retirada de esta relación? Al retirar, la relación se quita de lo que se sirve.",
    /** The confirmation step's confirming button. */
    entityOverridesRetireConfirm: "Confirmar la retirada",
    /** The confirmation step's way back: no request is sent and the form stays as it was. */
    entityOverridesRetireCancel: "Cancelar",
    /** While one request of the row is out: its controls are disabled and this says why. */
    entityOverridesPending: "Acción en curso…",
    /** The retire submit's working label while its request is out. */
    entityOverridesRetiring: "Retirando la relación…",

    /**
     * The `include_retired` toggle: the query parameter's own name stays English, because that
     * is the only name the request and the server's log know it by.
     */
    entityOverridesIncludeRetiredLabel: "Incluir las relaciones retiradas (include_retired)",
    /**
     * THE RELATIONSHIPS COUNTER (S14): how many loaded rows are active and how many retired,
     * derived from the listing through `relationshipState` — the superseded rows count as neither.
     */
    entityOverridesRelationshipsCounter: (active: string, retired: string) =>
      `activas: ${active} · retiradas: ${retired}`,
    /** The text search field's label (S14). */
    entityOverridesRelationshipsSearchLabel: "Buscar",
    /**
     * The text search field's placeholder (S14): the four fields it matches, named with the
     * wire's own keys, so a reader knows what the box looks at.
     */
    entityOverridesRelationshipsSearchPlaceholder:
      "Buscar por fromLabel, toLabel, type o relationshipId",
    /** The type filter's label (S14): `type` is the wire's own key, quoted and not translated. */
    entityOverridesRelationshipsTypeFilterLabel: "Filtrar por type",
    /** The state filter's label (S14): the state is derived, not a wire key. */
    entityOverridesRelationshipsStateFilterLabel: "Filtrar por estado",
    /**
     * THE "ALL" OPTION of both filters (S14): the literal the spec names, and the option that
     * applies no restriction of its own.
     */
    entityOverridesRelationshipsFilterAll: "todos",
    /**
     * THE EMPTY-FILTER ANSWER (S14): the listing returned rows and none of them matches the
     * active filters. Distinct from `entityOverridesRelationshipsEmpty`, which is the listing's
     * own answer when the Stack reports no relationship at all.
     */
    entityOverridesRelationshipsNoMatches: "Ninguna relación coincide con los filtros.",
    /** The show-more button of the relationships pagination (S13). */
    entityOverridesRelationshipsShowMore: "Mostrar más",
    /**
     * THE SHOWN/TOTAL COUNTER of the pagination (S13/S29): how many filtered rows are on screen
     * and how many the filters kept in total, written `shown/total`.
     */
    entityOverridesRelationshipsShownCount: (shown: string, total: string) =>
      `${shown}/${total}`,
    /**
     * A failed action, in the server's own words: a 409 or a 404 arrives as `{detail: "<msg>"}`,
     * and `said` is that sentence verbatim.
     */
    entityOverridesActionError: (said: string) =>
      `La acción no se pudo completar. El servidor dijo: ${said}`,

    // -----------------------------------------------------------------------
    // THE DOCUMENT SOURCE UPDATE ACTION (S6/S7): «Actualizar fuente» por documento
    // -----------------------------------------------------------------------

    /** The per-document action: the row button, the form's heading and its submit button. */
    entityOverridesUpdateSource: "Actualizar fuente",
    /**
     * THE ROW ACTION'S ACCESSIBLE NAME (update-source-in-doc-row S1): the visible word plus the
     * file this row is about, the way the sibling row actions name their own row.
     */
    entityOverridesUpdateSourceLabel: (filename: string) => `Actualizar fuente ${filename}`,
    /**
     * THE MICRO-EXPLANATION BESIDE «Actualizar fuente» (S20/S26), visible and one line with
     * nothing opened: the act REPLACES the document's content and RETIRES the edges the new
     * content no longer supports, neither of which the verb alone says.
     */
    entityOverridesUpdateSourceHint:
      "reemplaza el contenido de este documento y retira las relaciones que ya no se sostienen",
    /** The file input's label: `file` is the multipart field's own name, so it stays quoted. */
    entityOverridesUpdateFileLabel: "Archivo (campo file)",
    /** While the PUT is in flight: the submit is disabled and its label says so. */
    entityOverridesUpdating: "Actualizando la fuente…",
    /**
     * THE LOCAL REFUSAL, before any request leaves the browser: a source update without a file
     * has nothing to send, and the field's own name is the multipart body's `file`.
     */
    entityOverridesUpdateFileRequired:
      "Falta el archivo: hay que elegir un archivo para el campo file antes de actualizar la fuente.",
    /**
     * THE CONFIRMATION STEP: the act REPLACES the document's bytes at the SAME id and RETIRES the
     * edges the new content no longer supports, and neither is undoable, so it is asked first.
     */
    entityOverridesUpdateConfirmPrompt:
      "¿Confirmar la actualización de la fuente? La acción REEMPLAZA los bytes de este documento " +
      "en el mismo id y RETIRA las aristas que el contenido nuevo ya no soporta. Es irreversible: " +
      "graph_events es append-only.",
    /** The confirmation step's confirming button. */
    entityOverridesUpdateConfirm: "Confirmar la actualización",
    /** The confirmation step's way back: no request is sent and the form stays as it was. */
    entityOverridesUpdateCancel: "Cancelar",
    /**
     * THE SURVIVING CLAUSE OF THE SOURCE UPDATE NOTICE (S14), visible and always on: the retired
     * edge stops being served in the graph, whatever the result's own state says afterwards.
     *
     * REPLACES the S7 key `entityOverridesUpdateHonestNotice`, whose full wording was exactly:
     * "la arista retirada deja de servirse en el grafo; la prosa de la pagina se corrige por la via
     * wiki". S7 is SUPERSEDED by S12-S14 of this document (`## Supersedes`): the second clause is
     * no longer one sentence for every outcome, because whether the prose regenerates depends on
     * the state the 200 reports. This clause is what survives unchanged, and the per-state
     * sentences below say the rest — one key each, so `unchanged` can never borrow the
     * `not_linked` wording.
     */
    entityOverridesUpdateRetiredEdgesNotice:
      "la arista retirada deja de servirse en el grafo",
    /**
     * THE PER-STATE COPY OF A SUCCESSFUL SOURCE UPDATE (S14), one key per state the 200 reports.
     *
     * `updated`: the replacement landed and the wiki's prose is now stale, so it names the existing
     * per-document control whose visible word is `Recompilar todo` (it lives in `IngestJobsPanel`,
     * which mounts this surface). Nothing here triggers a compile: the sentence sends the reader
     * to the button, and the surface itself sends no second request. The assessment the update
     * runs afterwards is reported separately, by the two keys below: it either re-lists the
     * findings or draws its own notice.
     */
    entityOverridesUpdateWikiStateUpdated:
      "actualizado; recompilá la página para regenerar la prosa con el botón «Recompilar todo»",
    /** `not_linked`: the document feeds no wiki page, so there is no prose here to regenerate. */
    entityOverridesUpdateWikiStateNotLinked:
      "este documento no alimenta una página wiki; la prosa no se regenera desde acá",
    /** `unchanged`: the same content was already the source — a measurement, not a refusal. */
    entityOverridesUpdateWikiStateUnchanged:
      "sin cambios: el contenido es idéntico al actual",
    /**
     * NEITHER appended field was readable: the payload did not report a state, and this says so
     * instead of borrowing one of the three above - an invented state would be a claim nobody made.
     */
    entityOverridesUpdateWikiStateUnknown:
      "sin estado informado: la respuesta no dice si el documento alimenta una página wiki",
    /**
     * THE ASSESSMENT AFTER A SOURCE UPDATE THAT ITSELF SUCCEEDED (recompile-todo S7).
     *
     * The class-II `PUT` answers 200 even when the assessment that follows it fails, so this
     * notice states the two facts in order: the source WAS updated, and what failed is the
     * assessment. `assessment` is the field's own name on the wire and stays as it is spelled;
     * `error` is the sentence the response itself published, quoted verbatim.
     */
    entityOverridesAssessmentFailed: (error: string) =>
      `La fuente se actualizó, pero el assessment falló: ${error}`,
    /** The same notice for a failed assessment whose answer published no readable `error`. */
    entityOverridesAssessmentFailedNoDetail:
      "La fuente se actualizó, pero el assessment falló y la respuesta no informa el error.",
    /** The `sourceHash` field's label: the wire's own key, quoted and not translated. */
    entityOverridesUpdateSourceHashLabel: "sourceHash",
    /** The `chunks` field's label: the wire's own key, quoted and not translated. */
    entityOverridesUpdateChunksLabel: "chunks",
    /** The retired edges list's heading. */
    entityOverridesUpdateRetiredEdgesLabel: "Aristas retiradas",
    /** The answer for `retiredEdges: []`: a measurement, and the literal S6 asks for. */
    entityOverridesUpdateNoRetiredEdges: "sin aristas retiradas",
    /**
     * THE EXPLICIT EMPTY VALUE for a nullable `polarity` or `modality` (`null` on the wire): a
     * word, never the sentence `null` and never a blank that reads as a missing field.
     */
    entityOverridesUpdateEmptyValue: "sin valor",
    /**
     * THE ERROR COPY OF THE SOURCE UPDATE, one sentence per code the contract names plus the
     * auth, validation and unknown cases. The code tokens (`extension_mismatch`, `hash_conflict`,
     * `payload_too_large`, `document_not_found`, `stack_not_found`, `already_superseded`,
     * `invalid_file`, `ingest_service_error`) and `existingDocumentId` are the wire's vocabulary
     * and stay quoted, never translated.
     */
    entityOverridesUpdateErrorExtensionMismatch:
      "La extensión del archivo no sirve para este documento: el archivo debe tener la MISMA " +
      "extensión que el documento (extension_mismatch).",
    entityOverridesUpdateErrorHashConflict: (existingDocumentId: string) =>
      `Ese contenido ya existe en otro documento existente (existingDocumentId: ${existingDocumentId}); no se reemplazó nada.`,
    entityOverridesUpdateErrorPayloadTooLarge:
      "El archivo supera el tamaño máximo permitido por el servidor (payload_too_large): no se reemplazó nada.",
    entityOverridesUpdateErrorDocumentNotFound:
      "El documento no existe en este Stack o fue olvidado (document_not_found).",
    entityOverridesUpdateErrorStackNotFound:
      "El Stack del enlace no existe (stack_not_found).",
    entityOverridesUpdateErrorAlreadySuperseded:
      "El documento ya fue superseded (already_superseded), así que su fuente no se puede actualizar.",
    entityOverridesUpdateErrorInvalidFile:
      "El cuerpo enviado no es un archivo válido: falta el campo file o sus bytes no se pudieron " +
      "decodificar (invalid_file).",
    /** A 422 that is FastAPI's validation array rather than an `invalid_file` code. */
    entityOverridesUpdateErrorValidation: (said: string) =>
      `El servidor rechazó la petición porque un dato no es válido (422): ${said}`,
    entityOverridesUpdateErrorIngestService:
      "El servicio de ingestión no respondió o falló (ingest_service_error): no se reemplazó nada.",
    entityOverridesUpdateErrorUnauthorized:
      "La sesión no está autenticada o expiró: hay que iniciar sesión de nuevo (401).",
    /** A code this build does not map keeps the server's own sentence, never a status code. */
    entityOverridesUpdateErrorUnknown: (said: string) =>
      `La fuente no se pudo actualizar. El servidor dijo: ${said}`,
    /**
     * WHICH SENTENCE A FAILED SOURCE UPDATE SHOWS, dispatched HERE so no component decides a
     * wording. The code decides first; the unambiguous statuses are the fallback; anything else
     * keeps the server's own message through `entityOverridesUpdateErrorUnknown`.
     */
    entityOverridesUpdateError: (
      status: number,
      code: string | undefined,
      existingDocumentId: string | undefined,
      said: string,
    ): string => {
      if (code === "extension_mismatch") {
        return ingestText("entityOverridesUpdateErrorExtensionMismatch");
      }
      if (code === "hash_conflict") {
        return existingDocumentId === undefined
          ? ingestText("entityOverridesUpdateErrorUnknown")(said)
          : ingestText("entityOverridesUpdateErrorHashConflict")(existingDocumentId);
      }
      if (code === "payload_too_large" || status === 413) {
        return ingestText("entityOverridesUpdateErrorPayloadTooLarge");
      }
      if (code === "document_not_found") {
        return ingestText("entityOverridesUpdateErrorDocumentNotFound");
      }
      if (code === "stack_not_found") {
        return ingestText("entityOverridesUpdateErrorStackNotFound");
      }
      if (code === "already_superseded") {
        return ingestText("entityOverridesUpdateErrorAlreadySuperseded");
      }
      if (code === "invalid_file") {
        return ingestText("entityOverridesUpdateErrorInvalidFile");
      }
      if (code === "ingest_service_error" || status === 502) {
        return ingestText("entityOverridesUpdateErrorIngestService");
      }
      if (status === 401) return ingestText("entityOverridesUpdateErrorUnauthorized");
      if (status === 422) return ingestText("entityOverridesUpdateErrorValidation")(said);
      return ingestText("entityOverridesUpdateErrorUnknown")(said);
    },

    // -----------------------------------------------------------------------
    // THE COMPILE JOB: the five-step compile-job view (compile-job-consumer S6)
    //
    // The step NAMES (`wiki`, `kg`, `lintKg`, `lintCorpus`, `prose`), the step and job STATUS
    // tokens (`ok`, `skipped`, `running`, ...), the counter keys and the dimension names are the
    // producer's vocabulary and stay untranslated wherever they are drawn. What lives here is the
    // sentences AROUND them: the labels, the absence statements, and the reminder about where the
    // prose findings stay.

    /** The view's own heading. */
    compileJobTitle: "Trabajo de compilación",
    /** The job identity row's label; the id itself is the payload's value, verbatim. */
    compileJobIdLabel: "Job",
    compileJobStatusLabel: "Estado",
    /**
     * The status word when the payload carried none this build can read. Never `ok`, never a
     * guessed token: absence is stated in words and never drawn as a state.
     */
    compileJobStatusNotReported: "no informado",
    compileJobStatusReasonLabel: "Motivo del estado",
    compileJobStalledSinceLabel: "Estancado desde",
    /** The label of the live job row when the parent passes a job that is still running. */
    compileJobRunningLabel: "Job en curso",
    compileJobStepsHeading: "Pasos",
    /** A step row's two labels; the step NAME and STATE are the payload's own tokens. */
    compileJobStepLabel: "Paso",
    compileJobStepStateLabel: "Estado",
    compileJobStepStateNotReported: "no informado",
    /** The heading of the skipped-reason block: it is drawn only when the step is `skipped`. */
    compileJobStepSkipReasonLabel: "Motivo",
    compileJobStepSkipReasonNotReported: "motivo no informado",
    /**
     * ONE COUNTER, label and number on one row. The key is the producer's own counter name and
     * stays verbatim (`pages`, `findingsCreated`, `pairsSkippedByCeiling`, ...): the glossary
     * never translates wire vocabulary, and a counter the payload omitted has no row at all.
     */
    compileJobCountRow: (key: string, value: number) => `${key}: ${value}`,
    compileJobLintHeading: "Lint",
    /**
     * THE REMINDER THAT THE PROSE FINDINGS LIVE ELSEWHERE. The section title is passed in from
     * `lintContradictionsActionsTitle`, so the literal «Acciones sobre contradicciones» has ONE
     * declaration in this file and the sentence can never drift from the section it names.
     */
    compileJobProseFindingsNotice: (actionsTitle: string) =>
      `Los findings de prosa siguen en «${actionsTitle}».`,
    /**
     * THE QUARANTINE NOTICE beside a withheld compile job's statusReason. The section title is
     * passed in from `lintContradictionsActionsQuarantineTitle`, so the literal lives in ONE key
     * and the notice can never drift from the section it names.
     */
    compileJobQuarantineNotice: (quarantineTitle: string) =>
      `Esta compilación quedó en cuarentena: revisá la sección «${quarantineTitle}».`,
    /** The notice's link label, naming the same section from its one key. */
    compileJobQuarantineLinkLabel: (quarantineTitle: string) => `Ir a «${quarantineTitle}»`,
  },
} as const;

/**
 * The boxes this build can DESCRIBE, by the name the wire sends.
 *
 * A separate table rather than a `switch` inside the template, so each title is its own sentence
 * and the fallback rule — an undescribed name is its own raw label — is stated once, beside it.
 * Read from the map above so there is still exactly ONE place a title is written.
 */
const DIMENSION_BOX_TITLES: Readonly<Record<string, string>> = {
  kg: INGEST_TEXTS.es.dimensionBoxTitleKg,
  wiki: INGEST_TEXTS.es.dimensionBoxTitleWiki,
};

/**
 * The scopes this build can NAME, by the token the wire sends.
 *
 * Same shape and same rule as `DIMENSION_BOX_TITLES`: a token nobody described renders as itself, so
 * a fourth scope the producer adds is visible on screen instead of being swallowed by a fallback
 * that guessed which of the three it was.
 */
const RUN_SCOPE_WORDS: Readonly<Record<string, string>> = {
  "page-local": INGEST_TEXTS.es.runScopePageLocal,
  corpus: INGEST_TEXTS.es.runScopeCorpus,
  "threat-classifier": INGEST_TEXTS.es.runScopeThreatClassifier,
};

/**
 * The scopes a reconciliation answer can name, by the token `LintMissingDatum.scope` carries.
 *
 * Same shape and same rule as the two tables around it: `job` is the one name this surface has to
 * translate, and a DIMENSION keeps the producer's own name - `wiki` is `wiki` in the payload, in the
 * server's log and here, so translating it would hide which scope the datum is missing from.
 */
const INCOMPLETE_SCOPE_WORDS: Readonly<Record<string, string>> = {
  job: INGEST_TEXTS.es.lintIncompleteScopeJob,
};

/**
 * The second half of a row, one wording per field `missing` can name.
 *
 * The three addends the wire made optional, and what a reader has to chase for each:
 *
 *  - `untieredCount`: the scope reported findings and its tiers do not close, so its untiered count
 *    is the number nobody published;
 *  - `unstampedCount`: the job ships a per-dimension half and never says how many findings carry no
 *    attribution, so no total can be added up;
 *  - `findingsByThreat`: a dimension published its count and no breakdown at all, so every bucket
 *    sum would be a sum of zeros nobody measured.
 */
const INCOMPLETE_FIELD_WORDS: Readonly<Record<string, string>> = {
  untieredCount: "recuento sin tier desconocido",
  unstampedCount: "recuento sin procedencia desconocido",
  findingsByThreat: "recuento por tier no publicado",
};

/**
 * The copy each state of the source update's tri-state reads as (S14).
 *
 * Keyed by the CLOSED union the tolerant reader answers, so a fourth state is a compile error
 * here instead of a blank sentence on screen — the same shape `RUN_SCOPE_WORDS` and
 * `DIMENSION_BOX_TITLES` use above, with the one difference that the key is a union the compiler
 * enforces rather than a free-form wire token. Each state has its OWN key: `unchanged` can never
 * render the `not_linked` wording, because the two are different constants.
 */
const WIKI_STATE_MESSAGES: Readonly<Record<DocumentSourceWikiState, string>> = {
  updated: INGEST_TEXTS.es.entityOverridesUpdateWikiStateUpdated,
  not_linked: INGEST_TEXTS.es.entityOverridesUpdateWikiStateNotLinked,
  unchanged: INGEST_TEXTS.es.entityOverridesUpdateWikiStateUnchanged,
};

/**
 * WHICH SENTENCE A SUCCESSFUL SOURCE UPDATE SHOWS, dispatched HERE so no component decides a
 * wording and no component branches on a state token.
 *
 * An ABSENT state — neither appended field was readable — resolves to the neutral unknown copy:
 * the surface states that the response did not report the state, and invents none of the three.
 */
export function entityOverridesUpdateWikiStateMessage(
  state: DocumentSourceWikiState | undefined,
): string {
  return state === undefined
    ? INGEST_TEXTS.es.entityOverridesUpdateWikiStateUnknown
    : WIKI_STATE_MESSAGES[state];
}

/**
 * THE NOTICE A FAILED ASSESSMENT SHOWS, or `null` when there is none to show (recompile-todo S7).
 *
 * `null` for `succeeded` and for an absent assessment: the update landed and there is nothing to
 * warn about. Only `failed` draws a sentence, and whether the answer published an `error` decides
 * WHICH of the two keys is read — never the component.
 */
export function entityOverridesAssessmentMessage(
  assessment: DocumentSourceAssessment | undefined,
): string | null {
  if (assessment?.status !== "failed") return null;
  const said = assessment.error?.trim();
  return said
    ? INGEST_TEXTS.es.entityOverridesAssessmentFailed(said)
    : INGEST_TEXTS.es.entityOverridesAssessmentFailedNoDetail;
}

/**
 * THE STATE WORD OF ONE STEP IN THE SETTLED SUMMARY, from its kind alone (S4).
 *
 * A `switch` over the closed union, no `default`: a step kind added without a summary word does not
 * compile, so it can never vanish from the sentence a reader uses to decide whether the click did
 * anything.
 */
function recompileSummaryStateWord(outcome: RecompileStepOutcome): string {
  switch (outcome.kind) {
    case "ok":
      return INGEST_TEXTS.es.recompileSummaryStateOk;
    case "warning":
      return INGEST_TEXTS.es.recompileSummaryStateWarning(outcome.result.errors?.length ?? 0);
    case "skipped":
      return INGEST_TEXTS.es.recompileSummaryStateSkipped;
    case "unknown":
      return INGEST_TEXTS.es.recompileSummaryStateUnknown;
    case "failed":
      return INGEST_TEXTS.es.recompileSummaryStateFailed;
    case "busy":
      return INGEST_TEXTS.es.recompileSummaryStateBusy;
  }
}

/**
 * THE SETTLED SUMMARY OF A «RECOMPILAR TODO» CLICK (recompile-todo-honest-status S4).
 *
 * Pure, and the ONLY place the sentence is composed, so the panel draws what the steps actually
 * settled as instead of inventing a green verdict. It reads the SETTLED sequence:
 *
 *  - `wiki` first, then `kg`, then the lints — the order the sequence runs them;
 *  - a step that never ran (the sequence aborted on the lock) is simply absent from the sentence;
 *  - a KG compile that skipped every document reads «kg sin compilar (N skipped)», never «kg ok»;
 *  - the two lints are grouped as «lints ok» ONLY when both ran and both are ok; otherwise each
 *    settled lint is named with its own state, so a non-ok lint is never swallowed by a group.
 *
 * A green all-ok sentence is therefore produced only when the wiki answered clean, the KG compile
 * compiled something and failed nothing, and both lints are ok.
 */
export function recompileSummaryText(steps: readonly RecompileStepOutcome[]): string {
  const parts: string[] = [];
  const wiki = steps.find((step) => step.step === "wiki");
  if (wiki !== undefined) {
    parts.push(
      INGEST_TEXTS.es.recompileSummaryPart(
        INGEST_TEXTS.es.recompileSummaryWikiName,
        recompileSummaryStateWord(wiki),
      ),
    );
  }
  const kg = steps.find((step) => step.step === "kg");
  if (kg !== undefined) {
    parts.push(
      INGEST_TEXTS.es.recompileSummaryPart(
        INGEST_TEXTS.es.recompileSummaryKgName,
        kg.kind === "skipped"
          ? INGEST_TEXTS.es.recompileSummaryKgSkipped(kg.kg.skipped)
          : recompileSummaryStateWord(kg),
      ),
    );
  }
  const lints = steps.filter((step) => step.step === "lintKg" || step.step === "lintCorpus");
  if (lints.length > 0) {
    if (lints.length === 2 && lints.every((lint) => lint.kind === "ok")) {
      parts.push(INGEST_TEXTS.es.recompileSummaryLintsOk);
    } else {
      for (const lint of lints) {
        parts.push(
          INGEST_TEXTS.es.recompileSummaryPart(
            lint.step === "lintKg"
              ? INGEST_TEXTS.es.recompileSummaryLintKgName
              : INGEST_TEXTS.es.recompileSummaryLintCorpusName,
            recompileSummaryStateWord(lint),
          ),
        );
      }
    }
  }
  return INGEST_TEXTS.es.recompileSummaryJoin(parts);
}

/** The locales this build ships. Derived from the map, so it cannot list a locale that is not one. */
export type IngestLocale = keyof typeof INGEST_TEXTS;

/** The locale the surface reads today. Spanish is the only one, and it is not a default: it is the entry. */
export const INGEST_LOCALE: IngestLocale = "es";

/** Every key this build carries, for a caller that has to enumerate the copy (tests included). */
export type IngestTextKey = keyof (typeof INGEST_TEXTS)[IngestLocale];

/**
 * The sentence for `key` in the active locale — the ONE way this surface reads copy.
 *
 * ## Type safety is the whole reason a key can be missing only at compile time
 *
 * The return type is the KEY'S OWN TYPE, not `string`: a key whose value is a plain sentence
 * returns that sentence, and a key whose value is a template returns that FUNCTION, so a
 * component that forgets to pass a datum is a compile error rather than `${undefined}` on
 * screen. Because `IngestLocale` is the map's own key union, a key that does not exist — or a
 * locale that does not exist — cannot be read at all; there is no `undefined` to render and no
 * runtime fallback to invent one.
 *
 * ## One accessor, not three
 *
 * A second helper for templates, or a `t("key", ...args)` that loses the signature, would put
 * the format back at the call site. So there is ONE function: read the key, then call what it
 * returns if it is a function.
 */
export function ingestText<Key extends IngestTextKey>(
  key: Key,
): (typeof INGEST_TEXTS)[IngestLocale][Key] {
  return INGEST_TEXTS[INGEST_LOCALE][key];
}
