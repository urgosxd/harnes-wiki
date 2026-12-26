# Feature: recompile-todo

A single «Recompilar todo» action in the web client that re-compiles the whole stack step by step with per-step state and result, plus the BFF proxies for the stack-wide `compile-kg` and `lint-kg` routes the KG service now offers.

Status: complete
Branch: feat/recompile-todo
Base: main = 0312ccd57bd749b5787d94b1312a4a39ec5a59f4
Created: 2026-12-26
Requester: Manager (project assignment)

## Specs

S1 (backend contract, verbatim from the assignment; agreed between Managers, implemented in parallel by the backend Manager). "BACKEND (KG service):
· NUEVO POST /stacks/:stackId/compile-kg -> sincronico: fase de compile KG para CADA documento vivo del stack (no superseded, no forgotten), secuencial. 200 {stackId, documents:[{documentId, filename, status:'compiled'|'skipped'|'failed', findingsCreated?, edgesRetired?, concepts?, durationMs?, error?}], totals:{documents, compiled, skipped, failed, findingsCreated, durationMs}}. 409 {error:{code:'busy',message:'another compile is in progress'}} si lock tomado; 400 invalid_request; 404 unknown_stack/stack_inactive; 503 stack_lookup_failed; 503 provider_unavailable; 500 internal_error solo inesperado. Sin body; sin content-type; origin policy como la ruta de compile de documento (Host literal).
· NUEVO (o existente): POST /stacks/:stackId/lint del KG service (lint-kg).
· PUT «Actualizar fuente» clase II: agrega campo aditivo a su 200: assessment:{status:'succeeded'|'failed', findingsCreated?:n, error?:string} (si falla, el PUT sigue 200; el 200 unchanged no corre assessment)."

S2 (verbatim). "1) POST /stacks/:stackId/compile-kg -> proxy al KG service con el MISMO patron de deps/baseUrl que las rutas KG existentes (documents/contradictions/relationships, deps.ingest). Timeout configurable propio RECOMPILE_KG_TIMEOUT_MS, default >= 300000 (300000), parseado en server/src/config.ts como los demas y documentado en docker-compose.yml / docker-compose.prod.yml / README."

S3 (verbatim). "2) POST /stacks/:stackId/lint-kg -> proxy a POST /stacks/:id/lint del KG service."

S4 (verbatim). "3) YA EXISTEN: POST /stacks/:stackId/compile (wiki, -> /api/compile?stackId=) y POST /lint/corpus."

S5 (verbatim). "4) Passthrough de la convencion del repo (<500 y 503 tal cual; otro 5xx -> 502 ingest_service_error con el log [ingest-upstream-502]); 409 busy se propaga tal cual. Tests server con stub que registra requests: path/metodo exactos, sin body, passthrough de 200 y de cada codigo, timeout propio usado."

S6 (verbatim). "5) El boton «Recompilar» de la fila del documento pasa a ser «Recompilar todo» (label/aria nuevos en ingest-texts.ts; mantener testid/label donde se pueda o actualizar asserts). Al click, en SECUENCIA y con estado/resultado POR PASO visible: (1) compile wiki, (2) compile-kg stack-wide, (3) lint-kg, (4) lint corpus. Si un paso falla NO abortar los siguientes (salvo 409 busy: ahi si se puede abortar) y mostrar resultado parcial (el usuario debe ver wiki ok / kg fallo / lints ok). Un solo click, sin confirmacion extra."

S7 (verbatim). "6) Al terminar la secuencia, el panel de contradicciones debe refrescar findings (re-fetch de GET /stacks/:stackId/contradictions) — y tambien cuando el PUT «Actualizar fuente» devuelve 200 con assessment.status === 'failed' (mostrar aviso) o succeeded (refrescar). Textos/estados en ingest-texts.ts en castellano neutro."

S8 (verbatim). "7) Tests jsdom/testing-library con stub: secuencia completa exitosa (los 4 pasos en orden, requests exactos), fallo parcial (p.ej. compile-kg 500 y el resto sigue; resultado por paso visible), 409 busy (paso marcado busy y comportamiento definido), refresco de findings al terminar, aviso del PUT con assessment failed. RED antes / GREEN despues, esperas deterministas."

S9 (verbatim). "GATES: cd web && npm test x2 (baseline actual 35 files / 1165 pass / 0 fail) + npm run typecheck; cd server && npm run typecheck + focales + suite completa con PARIDAD de nombres de fallo contra 0312ccd5. Si falta node_modules, symlinks/copia ignorada y decláralo."

S10 (verbatim). "ODD: nueva feature doc odd/tasks/<slug>.md + linea del censo en server/test/feature-doc.test.ts en el MISMO commit. ADEMAS: agregar una seccion "## Pair" en el doc con el CONTRATO de arriba (lo que el consumidor espera del backend: rutas, shapes, codigos), como acuerdo entre Managers; el Manager del backend escribe el suyo."

## Pair

The contract agreed between Managers: what the CONSUMER (this repository, AgentDocumentor) expects from the BACKEND (KG service, llm-wiki-compiler). The backend Manager implements and records its own side; this is the consumer's half. If the backend answers differently from this contract, the consumer STOPS and proposes the change to the Manager — nothing here crosses repositories.

### Backend route: `POST /stacks/:stackId/compile-kg` (new)

- Request: method `POST`, path `/stacks/:stackId/compile-kg`, no body, no `content-type`.
- Origin policy: the same as the per-document compile route (literal `Host`).
- Behaviour: synchronous KG compile phase for every live document of the stack (not superseded, not forgotten), sequentially, in one request.
- `200` body: `stackId`; `documents`, one entry per document with `documentId`, `filename`, `status` (`compiled` | `skipped` | `failed`) and the optional `findingsCreated`, `edgesRetired`, `concepts`, `durationMs`, `error`; `totals`: `documents`, `compiled`, `skipped`, `failed`, `findingsCreated`, `durationMs`.
- `409` while the lock is taken: `{"error":{"code":"busy","message":"another compile is in progress"}}`.
- `400 invalid_request`; `404 unknown_stack` or `404 stack_inactive`; `503 stack_lookup_failed`; `503 provider_unavailable`; `500 internal_error` only for the unexpected.

### Backend route: `POST /stacks/:stackId/lint` (new or existing)

- The consumer's `POST /stacks/:stackId/lint-kg` is the proxy for the KG service `POST /stacks/:stackId/lint` (the `lint-kg` step).

### Backend field: `assessment` added to the class-II «Actualizar fuente» `PUT` `200` (additive)

- The `200` grows one additive field: `assessment` with `status` (`succeeded` | `failed`), optional `findingsCreated` and optional `error`.
- A failing assessment still answers `200`; the `200 unchanged` path does not run the assessment at all.

### What the consumer exposes (BFF, `server/src/api/`)

- `POST /stacks/:stackId/compile-kg` -> proxy to the backend `POST /stacks/:stackId/compile-kg`, same `deps` / `baseUrl` pattern as the existing KG routes (`documents`, `contradictions`, `relationships`, `deps.ingest`), with its own timeout `RECOMPILE_KG_TIMEOUT_MS` (default `300000`), parsed in `server/src/config.ts` like the others and documented in `docker-compose.yml`, `docker-compose.prod.yml` and `README`.
- `POST /stacks/:stackId/lint-kg` -> proxy to the backend `POST /stacks/:stackId/lint`.
- `409 busy` propagates unchanged; a status below 500 and `503` are forwarded unchanged; any other `5xx` becomes `502 ingest_service_error` and logs `[ingest-upstream-502]`.
- Already existing and unchanged: `POST /stacks/:stackId/compile` (wiki, -> `/api/compile?stackId=`) and `POST /lint/corpus`.
- What the web client then does with it: one «Recompilar todo» click runs wiki compile, stack-wide `compile-kg`, `lint-kg` and `lint corpus` in that order, showing state and result per step, never aborting the later steps on a failure except `409 busy`, and refreshing the contradictions findings when the sequence ends or when the source-update `PUT` answers `assessment.status` `succeeded` (a `failed` assessment shows its own notice and refreshes nothing).

## Tasks

| ID | Task | Spec | Route | Commit |
| --- | --- | --- | --- | --- |
| T1 | Feature document `odd/tasks/recompile-todo.md` with its `## Pair` contract and its census entry in `server/test/feature-doc.test.ts` | S10 | gentle-ai-worker | 35281043ecf87c0651a49600087f2e9a3926b523 |
| T2 | BFF proxies `POST /stacks/:stackId/compile-kg` and `POST /stacks/:stackId/lint-kg`, `RECOMPILE_KG_TIMEOUT_MS` config plus compose/README docs and stub tests | S1, S2, S3, S4, S5 | gentle-ai-worker | b2cbd86d2d1148bac61133ba7347589680385b02 |
| T3 | Web «Recompilar todo» sequence with per-step state and result, findings refresh and `assessment` handling, with jsdom tests | S5, S6, S7, S8 | gentle-ai-worker | 1771de21c996f52e843276cbcb6649081d672fe3 |
| T4 | Final gates: web `npm test` twice plus `npm run typecheck`, server typecheck, focal tests and the full suite with failure-name parity against 0312ccd5 | S9 | gentle-ai-verify | no blockers; verified head 1771de21c996f52e843276cbcb6649081d672fe3 |

## Log

L1 (requester's original request, verbatim):

Project assignment for branch feat/recompile-todo:

UNIT: «Recompilar todo» (opcion A del usuario). Base: main 0312ccd57bd749b5787d94b1312a4a39ec5a59f4 (tu worktree ya esta ahi). Sin push, sin amend, checkout primario intacto, nada en llm-wiki-compiler, test-wiki-agent ni core/par/evidence.

CONTRATO (acordado entre Managers; el backend lo implementa en paralelo — el consumidor construye con stub tests; NO te desvies: si ves un problema tecnico concreto, PARA y propone cambio):
BACKEND (KG service):
· NUEVO POST /stacks/:stackId/compile-kg -> sincronico: fase de compile KG para CADA documento vivo del stack (no superseded, no forgotten), secuencial. 200 {stackId, documents:[{documentId, filename, status:'compiled'|'skipped'|'failed', findingsCreated?, edgesRetired?, concepts?, durationMs?, error?}], totals:{documents, compiled, skipped, failed, findingsCreated, durationMs}}. 409 {error:{code:'busy',message:'another compile is in progress'}} si lock tomado; 400 invalid_request; 404 unknown_stack/stack_inactive; 503 stack_lookup_failed; 503 provider_unavailable; 500 internal_error solo inesperado. Sin body; sin content-type; origin policy como la ruta de compile de documento (Host literal).
· NUEVO (o existente): POST /stacks/:stackId/lint del KG service (lint-kg).
· PUT «Actualizar fuente» clase II: agrega campo aditivo a su 200: assessment:{status:'succeeded'|'failed', findingsCreated?:n, error?:string} (si falla, el PUT sigue 200; el 200 unchanged no corre assessment).

CONSUMIDOR — BFF (server/src/api/):
1) POST /stacks/:stackId/compile-kg -> proxy al KG service con el MISMO patron de deps/baseUrl que las rutas KG existentes (documents/contradictions/relationships, deps.ingest). Timeout configurable propio RECOMPILE_KG_TIMEOUT_MS, default >= 300000 (300000), parseado en server/src/config.ts como los demas y documentado en docker-compose.yml / docker-compose.prod.yml / README.
2) POST /stacks/:stackId/lint-kg -> proxy a POST /stacks/:id/lint del KG service.
3) YA EXISTEN: POST /stacks/:stackId/compile (wiki, -> /api/compile?stackId=) y POST /lint/corpus.
4) Passthrough de la convencion del repo (<500 y 503 tal cual; otro 5xx -> 502 ingest_service_error con el log [ingest-upstream-502]); 409 busy se propaga tal cual. Tests server con stub que registra requests: path/metodo exactos, sin body, passthrough de 200 y de cada codigo, timeout propio usado.

CONSUMIDOR — UI (web/src):
5) El boton «Recompilar» de la fila del documento pasa a ser «Recompilar todo» (label/aria nuevos en ingest-texts.ts; mantener testid/label donde se pueda o actualizar asserts). Al click, en SECUENCIA y con estado/resultado POR PASO visible: (1) compile wiki, (2) compile-kg stack-wide, (3) lint-kg, (4) lint corpus. Si un paso falla NO abortar los siguientes (salvo 409 busy: ahi si se puede abortar) y mostrar resultado parcial (el usuario debe ver wiki ok / kg fallo / lints ok). Un solo click, sin confirmacion extra.
6) Al terminar la secuencia, el panel de contradicciones debe refrescar findings (re-fetch de GET /stacks/:stackId/contradictions) — y tambien cuando el PUT «Actualizar fuente» devuelve 200 con assessment.status === 'failed' (mostrar aviso) o succeeded (refrescar). Textos/estados en ingest-texts.ts en castellano neutro.
7) Tests jsdom/testing-library con stub: secuencia completa exitosa (los 4 pasos en orden, requests exactos), fallo parcial (p.ej. compile-kg 500 y el resto sigue; resultado por paso visible), 409 busy (paso marcado busy y comportamiento definido), refresco de findings al terminar, aviso del PUT con assessment failed. RED antes / GREEN despues, esperas deterministas.
GATES: cd web && npm test x2 (baseline actual 35 files / 1165 pass / 0 fail) + npm run typecheck; cd server && npm run typecheck + focales + suite completa con PARIDAD de nombres de fallo contra 0312ccd5. Si falta node_modules, symlinks/copia ignorada y decláralo.
ODD: nueva feature doc odd/tasks/<slug>.md + linea del censo en server/test/feature-doc.test.ts en el MISMO commit. ADEMAS: agregar una seccion "## Pair" en el doc con el CONTRATO de arriba (lo que el consumidor espera del backend: rutas, shapes, codigos), como acuerdo entre Managers; el Manager del backend escribe el suyo.
Reporta: commits 40-char, diff stat, RED/GREEN crudo, counts, y el contrato tal como quedo en ## Pair.

L2 (T1 evidence, gentle-ai-worker, slice boundary: T1 only — the feature document plus its census entry; no source code):

- Created `odd/tasks/recompile-todo.md` verbatim from the assignment, including the `## Pair` contract (backend `POST /stacks/:stackId/compile-kg`, backend `POST /stacks/:stackId/lint`, additive `assessment` on the class-II source-update `PUT` 200, and what this consumer's BFF/web expose for them).
- RED before the census edit: `cd server && node --experimental-strip-types --test test/feature-doc.test.ts` -> exit 1, `# tests 88 / # pass 84 / # fail 4`; the census assertion (test 82) failed with `recompile-todo.md` listed as an undeclared document carrying task rows.
- GREEN after the census edit: added `"recompile-todo.md",` to the declared census array in `server/test/feature-doc.test.ts`, alphabetically between `"prod-hardening.md"` and `"refute-claim-ui.md"` (targeted edit, nothing else touched). Re-run -> exit 1, `# tests 88 / # pass 84 / # fail 4`; the census diff no longer names `recompile-todo.md` and both new per-document tests pass (`recompile-todo.md: no task with a commit is still pending` ok 53, `recompile-todo.md: the rows and the header agree about what is pending` ok 54).
- Remaining failures in that file are pre-existing and untouched, verified against base `0312ccd57bd749b5787d94b1312a4a39ec5a59f4` in a scratch export: `chat-mermaid-codeblocks.md: the rows and the header agree about what is pending`, `every task-shaped table is evaluated, so a new shape cannot slip in unread` (base is missing `chat-mermaid-codeblocks.md` from the census), `every feature document satisfies the structural rules it is subject to` (`ingest-documents-contract-for-wiki.md`, `ingest-verification-design.md`, `ui-wire-evidence.md` have no `# Feature:` header and no `## Tasks` section), `the declared legacy exemption is exactly the corpus, in both directions` (same three documents). Base run: `# tests 86 / # pass 82 / # fail 4`, same four test names.
- `cd server && npm run typecheck` -> exit 127, `sh: 1: tsc: not found`: `server/node_modules` is absent and nothing was installed. Declared, not fixed.
- No commit (the assignment forbids committing): the T1 commit cell reads `pending close-out` until the parent supplies the SHA.

L3 (T2 evidence, gentle-ai-worker, slice boundary: T2 only — the two BFF proxies, the `RECOMPILE_KG_TIMEOUT_MS` config and its deployment docs plus the stub tests; no commit, so the T2 cell reads `pending close-out`; T1's document and census, T3's web work and T4's gates stay as they were):

- `server/src/api/contradiction-routes.ts`: both routes register beside the sibling `POST /stacks/:stackId/compile` and reuse the ONE `forward()` closure, so the status rule, the `[ingest-upstream-502]` record and `deps.ingest === undefined -> 503 ingest_not_configured` have a single home. Neither route reads `ctx.body()`: a client body is ignored, never forwarded. The narrow `ContradictionClient` seam gained only `compileStackKg` and `lintStackKg`.
- `server/src/ingest/client.ts`: `IngestClientOptions.recompileKgTimeoutMs` beside `compileTimeoutMs` (fallback `?? this.timeoutMs`) passed as `request()`'s 5th argument by `compileStackKg` alone; `lintStackKg` keeps the general `timeoutMs` (`POST /stacks/:stackId/lint`, no dedicated deadline).
- `server/src/config.ts`: `Config.recompileKgTimeoutMs`, `DEFAULT_RECOMPILE_KG_TIMEOUT_MS = 300_000` and `parseRecompileKgTimeoutMs` with the same rules as `parseCompileApiTimeoutMs` (blank -> default, non-finite/<=0 -> `ConfigError` quoting the name and the offending value), wired in `loadConfig` independently of `INGEST_API_BASE_URL`. `server/src/main.ts` passes `recompileKgTimeoutMs: config.recompileKgTimeoutMs` into `new IngestClient({...})`.
- Docs, four deployment artifacts by the `document-id-space-and-compile-timeout.md` precedent: `docker-compose.yml`, `docker-compose.prod.yml` (the block that warns an unlisted var never reaches the container), `deploy/env.prod.example`, and `README.md` env table (`RECOMPILE_KG_TIMEOUT_MS` beside `COMPILE_API_TIMEOUT_MS`) plus the route table (`compile-kg` and `lint-kg` beside `compile`).

Convention: both KG proxy routes live in `server/src/api/contradiction-routes.ts` and reuse `forward()` (no third copy of the status rule, no new route module); the dedicated deadline is the `IngestClient` option `recompileKgTimeoutMs`, used only by the stack-wide KG compile while `lint-kg` keeps the general timeout; the env var `RECOMPILE_KG_TIMEOUT_MS` (default `300000`) is documented in the four deployment artifacts `docker-compose.yml`, `docker-compose.prod.yml`, `README.md` and `deploy/env.prod.example`.

Evidence observed:
- RED (before implementing, raw output in `/tmp/recompile-red.log`): `cd server && node --experimental-strip-types --test test/compile-kg-route.test.ts test/config.test.ts` -> exit 1, `# tests 20 / # pass 2 / # fail 18`; every `compile-kg`/`lint-kg` case failed with `404 !== 200/409/500/503`, the two deadline cases with `404 !== 502`, and `test/config.test.ts` failed to load (`does not provide an export named 'DEFAULT_RECOMPILE_KG_TIMEOUT_MS'`). The only two passes are the unauthenticated `401` guards, which auth already enforces before routing.
- GREEN (focal, same files): exit 0, `# tests 36 / # pass 36 / # fail 0 / # skipped 0`.
- `cd server && node --experimental-strip-types --test test/compile-kg-route.test.ts test/config.test.ts test/compile-stack-route.test.ts test/upstream-502-log.test.ts` -> exit 0, `# tests 74 / # suites 3 / # pass 74 / # fail 0 / # skipped 0`.
- `cd server && npm run typecheck` -> exit 0.
- `cd server && node --experimental-strip-types --test test/*.test.ts` -> exit 1, `# tests 859 / # suites 47 / # pass 782 / # fail 6 / # skipped 71`. Base parity (`git archive 0312ccd5` into `/tmp/recompile-base-4Dw04j` with the same `node_modules` provisioned, same command) -> exit 1, `# tests 833 / # suites 46 / # pass 752 / # fail 6 / # skipped 75`. The 6 failure names are IDENTICAL on both: `every citation in the feature document resolves to a real, non-empty line`, `chat-mermaid-codeblocks.md: the rows and the header agree about what is pending`, `every task-shaped table is evaluated, so a new shape cannot slip in unread`, `every feature document satisfies the structural rules it is subject to`, `the declared legacy exemption is exactly the corpus, in both directions`, `no AGENTS.md content reaches the system prompt`. The 4 extra base skips are the `needs the git checkout` cases, which skip in the archive export that carries no `.git` and run in the worktree. Skips are not passes.
- Files changed: `server/src/api/contradiction-routes.ts`, `server/src/ingest/client.ts`, `server/src/config.ts`, `server/src/main.ts`, `server/test/config.test.ts`, new `server/test/compile-kg-route.test.ts`, `docker-compose.yml`, `docker-compose.prod.yml`, `README.md`, `deploy/env.prod.example`.
- Provision: `server/node_modules` was absent in this worktree; it was created as a real git-ignored directory with per-entry symlinks into `/home/urgosxd/Desktop/ofk/AgentDocumentor/server/node_modules` (the `document-id-space-and-compile-timeout.md` / `update-source-in-doc-row.md` precedent — a single directory symlink is NOT ignored by the root `.gitignore` rule `node_modules/`, so it was replaced by the per-entry shape), and `git status --short` shows no `node_modules` path. Scratch dirs left outside the worktree: `/tmp/recompile-base-4Dw04j`, `/tmp/recompile-red.log`, `/tmp/recompile-full.log`, `/tmp/recompile-base-full.log`, `/tmp/base-skips*.txt`, `/tmp/branch-skips*.txt`. No commit made.

L4 (T2 follow-up, gentle-ai-worker; slice boundary: the three verifier probe cases folded into the T2 stub tests only — no source, doc, config or Spec change; T2 remains `pending close-out`, still no commit):

- The independent verifier returned NO blockers for T2 and three probe cases to fold in as durable regression tests.
- (a) A sub-500 status the contract does not name is forwarded unchanged with the upstream body: folded into the EXISTING pass-through case in `server/test/compile-kg-route.test.ts` by extending its case table with `418 teapot` (`{"detail":"I am a teapot"}`) and `429 rate_limited` (`{"detail":"slow down","code":"rate_limited"}`), which already asserts the exact status, the byte-for-byte body and exactly one upstream request per case, for both `compile-kg` and `lint-kg`. No new test body, no second stub.
- (b) A `504` becomes `502 ingest_service_error` and logs a line starting `[ingest-upstream-502] status=504`: the existing 500 case already pinned the 502-plus-log rule, so its body was extended into a two-entry table (`500 internal_error`, `504 gateway timeout`) asserting the 502, the `ingest_service_error` code, the message `the ingest service answered <status>`, exactly one upstream request, and a captured `console.error` record matching `^\[ingest-upstream-502\] status=<status> ` and carrying the upstream body — for both routes.
- (c) `RECOMPILE_KG_TIMEOUT_MS` parsed independently of `INGEST_API_BASE_URL`: NOT added — `server/test/config.test.ts` already carries `RECOMPILE_KG_TIMEOUT_MS is parsed even without INGEST_API_BASE_URL` (asserts `cfg.ingestApi === undefined` and `cfg.recompileKgTimeoutMs === 90_000`), so the file was left untouched by this follow-up.

Evidence observed (added assertions on already-implemented behaviour, so no RED phase applies; the new cases run inside the existing test bodies and pass unmodified):
- `cd server && node --experimental-strip-types --test test/compile-kg-route.test.ts test/config.test.ts test/compile-stack-route.test.ts test/upstream-502-log.test.ts` -> exit 0, `# tests 74 / # suites 3 / # pass 74 / # fail 0 / # skipped 0` (unchanged count: the cases live inside existing test bodies).
- `cd server && npm run typecheck` -> exit 0.
- `git status --short`: only the already-known T2 paths (9 modified + the untracked `server/test/compile-kg-route.test.ts`), no new untracked path and no `node_modules`.

L5 (T3 evidence, gentle-ai-worker; slice boundary: T3 only — the web «Recompilar todo» sequence, the two new client methods, the additive `assessment` reader, the findings refresh and the jsdom tests; no commit, so T3 reads `pending close-out`; T1's document, T2's BFF proxies and T4's final gates stay as they were):

Convention: the «Recompilar todo» sequence lives in `use-ingest` (`recompileDocument`), each step's result is a discriminated union (`RecompileStepOutcome`, `kind` = `ok` | `failed` | `busy`) whose sentence is selected by an exhaustive `Record` text table (`DOCUMENT_RECOMPILE_STEP_TEXT` -> `documentRecompileStepText`, with `RECOMPILE_STEP_LABEL` exhaustive over the four steps, so a step or kind without copy does not compile); `busy` is classified by the error CODE allow-list (`RECOMPILE_BUSY_CODES = {"busy"}` on a `409`), never by the message text, and the sequence never goes through `noticeFor`; the findings refresh is an ADDITIVE optional counter prop on `ContradictionActions` (`refreshToken`, the `blocksReload` precedent, consumed by the R1 effect and never a second mount read), fed by the hook's monotonic `recompileSettled` counter plus the panel's own bump; `assessment` is read tolerantly in `readDocumentSourceUpdateResult` (a key is written only when it could be read, an absent key stays off). Decision: `CorpusLintPanel` is left untouched — it owns its own phase and trigger, and S6 only asks for the per-step result to be visible, which the row now draws.

Wiring, in order:
- `web/src/lib/ingest-texts.ts`: `recompileDocument` -> `Recompilar todo`, `recompileDocumentLabel` -> `Recompilar todo (${filename})` (the accessible-name keys stay the handle, no `data-testid` added); the four step names (`recompileStepWiki/Kg/LintKg/LintCorpus`) plus the three per-kind sentences (`recompileStepOk`, `recompileStepOkDetail`, `recompileStepFailed`, `recompileStepBusy`); `entityOverridesUpdateWikiStateUpdated` now names «Recompilar todo»; `entityOverridesAssessmentFailed` / `entityOverridesAssessmentFailedNoDetail` plus the dispatcher `entityOverridesAssessmentMessage` (the component branches on no status token). The now-unused `documentRecompileCompiled` / `documentRecompileDone` / `documentRecompileFailed` keys were removed (`documentRecompileDimensions` stays, quoted inside the wiki step).
- `web/src/lib/api.ts`: `compileStackKg(stackId)` -> `POST /stacks/:stackId/compile-kg` and `lintStackKg(stackId)` -> `POST /stacks/:stackId/lint-kg`, both in the `/stacks/*` path family with `encodeURIComponent`, NO body at all, mapped through `sourceUpdateErrorFrom` (so `409 {"error":{"code":"busy",…}}` becomes an `ApiError` with status 409, code `busy`, message verbatim). `compileStack` and `lintCorpus` are unchanged — `lintCorpus` keeps its `x-stack-id` header.
- `web/src/lib/use-ingest.ts`: `recompileDocument` now runs the four body-less requests in sequence (`compile` -> `compile-kg` -> `lint-kg` -> `lint/corpus`), publishing `recompileOutcomes[id]` as `running` with the steps settled so far and rewriting it after every step; a non-busy failure records its own step outcome and the remaining steps still run, `409 busy` marks that step `busy` and stops the sequence; `recompileSettled` is a monotonic counter bumped once per sequence that actually ran (an unresolved Stack or a dropped second click leaves it alone). `recompileOutcomes` is now keyed per document as `{documentId, kind, steps}`.
- `web/src/components/IngestJobsPanel.tsx`: the row draws one line per step (`data-recompile-step` / `data-recompile-step-state`, `role="status"` for `ok` and `role="alert"` for `failed`/`busy`) inside a state container keeping `data-recompile-state`; a settled sequence carries the verdict there and mid-sequence the settled steps sit beside «Recompilando…». The panel passes `refreshToken={ingest.recompileSettled + findingsRefresh}` to `ContradictionActions` and bumps its own `findingsRefresh` when the source-update form reports a `succeeded` assessment; the form draws the failure notice (`data-testid="entity-overrides-update-assessment"`, `role="status"`) for a `failed` one.
- `web/src/lib/relationships.ts`: `DocumentSourceAssessment` (`status` from the closed `succeeded` | `failed` vocabulary, optional `findingsCreated` and `error`) added additively to `DocumentSourceUpdateResult`, read by `readAssessment` inside `readDocumentSourceUpdateResult`.
- `web/src/components/contradiction-actions.tsx`: additive optional `refreshToken?: number` (default `0`) added to the R1 effect's dependency list; the component keeps owning its own listing, error state, loading state and its single read on mount.
- Tests: `web/src/components/ingest-jobs.test.tsx` (the S8 cases plus the assessment cases and the pinned `WIKI_UPDATED_LITERAL` / `recompileDocument` literal), `web/src/lib/use-ingest.test.ts` and `web/src/lib/use-ingest.test.tsx` (the four-step sequence on the wire, busy by code, `recompileSettled`), `web/src/components/ingest-panel-controls.test.tsx` (the row's per-step rendering), `web/src/components/contradiction-actions.test.tsx` (the token re-lists once and the same token re-lists nothing), and the hand-built `UseIngestResult` literals in `entity-overrides.test.tsx` and `corpus-lint-panel.test.tsx` gained the now-REQUIRED `recompileSettled: 0`.

Evidence observed:
- RED (before implementing, raw output in `/tmp/t3-red.log`): `cd web && npx vitest run src/lib/use-ingest.test.ts src/lib/use-ingest.test.tsx src/components/ingest-jobs.test.tsx src/components/ingest-panel-controls.test.tsx src/components/contradiction-actions.test.tsx src/components/entity-overrides.test.tsx src/components/corpus-lint-panel.test.tsx` -> exit 1, `Test Files 5 failed | 2 passed (7)`, `Tests 32 failed | 298 passed (330)`; the failures are the new sequence cases (`recompileOutcomes` still `{kind:"done",result}` / only one POST after the click / no `data-recompile-step` lines), the new `refreshToken` case, and `documentRecompileStepText` being undefined.
- GREEN (focal, same command, after implementing; raw output in `/tmp/t3-green.log`): exit 0, `Test Files 7 passed (7)`, `Tests 330 passed (330)`. Three more tolerance cases for the additive `assessment` (absent key, unknown status token, wrong-typed status, non-object) were then folded into `ingest-jobs.test.tsx`; they pin the reader rule the Specs do not carry and passed on their first run (no RED applies: they assert behaviour the tolerant reader already had), bringing the focal file to 145 tests and the focal run to `Test Files 7 passed (7)`, `Tests 333 passed (333)`.
- `cd web && npm test` run 1 (`/tmp/t3-full-1.log`): exit 0, `Test Files 35 passed (35)`, `Tests 1173 passed (1173)`.
- `cd web && npm test` run 2 (`/tmp/t3-full-2.log`): exit 0, `Test Files 35 passed (35)`, `Tests 1173 passed (1173)`. Baseline was 35 files / 1165 pass / 0 fail, so the delta is +8 tests and no file added.
- `cd web && npm run typecheck` (`/tmp/t3-typecheck.log`): exit 0.
- `cd server && node --experimental-strip-types --test test/feature-doc.test.ts` (after this closure edit, `/tmp/t3-feature-doc.log`): exit 1, `# tests 88 / # pass 84 / # fail 4`. The 4 failures are the pre-existing ones and none names `recompile-todo.md`: test 6 `chat-mermaid-codeblocks.md: the rows and the header agree about what is pending`, test 82 `every task-shaped table is evaluated, so a new shape cannot slip in unread`, test 83 `every feature document satisfies the structural rules it is subject to`, test 84 `the declared legacy exemption is exactly the corpus, in both directions`. Both per-document recompile-todo checks pass: test 53 `recompile-todo.md: no task with a commit is still pending` and test 54 `recompile-todo.md: the rows and the header agree about what is pending`.
- Provision: `web/node_modules` was absent in this worktree; it was created as a real git-ignored directory with per-entry symlinks into `/home/urgosxd/Desktop/ofk/AgentDocumentor/web/node_modules` (a bare directory symlink is NOT ignored by the root `.gitignore` rule `node_modules/`), the primary checkout was not modified, and `git status --short` lists no `node_modules` path.
- Scratch files left outside the worktree: `/tmp/t3-red.log`, `/tmp/t3-green.log`, `/tmp/t3-full-1.log`, `/tmp/t3-full-2.log`, `/tmp/t3-typecheck.log`, `/tmp/t3-feature-doc.log`.
- Verifier follow-up: the Pair bullet about the findings refresh was reworded to match S7 (refresh on `succeeded`, notice and no refresh on `failed`), and the existing `classifies busy by the error CODE` case in `web/src/lib/use-ingest.test.ts` gained the explicit wire assertions for the non-busy `409` (`writes(seen)` equals the four-step order and the three later steps settled `ok`), pinning that the abort is driven by the code allow-list and not by the status.
- No commit made.

L6 (T4 evidence and feature close-out, gentle-ai-worker; slice boundary: the T4 row closure — its verdict cell — the document header and this entry, nothing else; the branch commits `35281043ecf87c0651a49600087f2e9a3926b523`, `b2cbd86d2d1148bac61133ba7347589680385b02`, `1771de21c996f52e843276cbcb6649081d672fe3` already exist on `feat/recompile-todo` and this close-out itself is a docs-only commit touching `odd/tasks/recompile-todo.md` alone — no source, no tests, no config, no Spec):

The independent feature-close verifier returned NO blockers for the whole feature, verified at head `1771de21c996f52e843276cbcb6649081d672fe3`. Per-S# verdict: S2 MET, S3 MET, S4 MET, S5 MET, S6 MET, S7 MET, S8 MET, S9 MET, S10 MET — and S1 MET on the consumer side only, because S1 specifies the KG service routes in another repository (`llm-wiki-compiler`), so the backend half is unverifiable from this repository; the consumer's against-that-contract side (the two proxies, the additive `assessment` reader, `409 busy` propagation) is what was checked here.

Gates observed by the verifier, verbatim commands and counts:
- `cd web && npm test` run 1 -> exit 0, `Test Files 35 passed (35)`, `Tests 1173 passed (1173)`.
- `cd web && npm test` run 2 -> exit 0, `Test Files 35 passed (35)`, `Tests 1173 passed (1173)` (identical to run 1: no flake, and the baseline was 35 files / 1165 pass / 0 fail so the delta is +8 tests and no new file).
- `cd web && npm run typecheck` -> exit 0.
- `cd server && npm run typecheck` -> exit 0.
- Server focal set (`test/compile-kg-route.test.ts`, `test/config.test.ts`, `test/compile-stack-route.test.ts`, `test/upstream-502-log.test.ts`) -> exit 0, 74 tests / 74 pass / 0 fail.
- `cd server && node --experimental-strip-types --test test/*.test.ts` -> exit 1, `# tests 859 / # pass 759 / # fail 5 / # skipped 95`. The 5 failing test names are the pre-existing ones and are IDENTICAL at base `0312ccd5` (base export: `# tests 833 / # pass 733 / # fail 5 / # skipped 95`): `every citation in the feature document resolves to a real, non-empty line`, `chat-mermaid-codeblocks.md: the rows and the header agree about what is pending`, `every task-shaped table is evaluated, so a new shape cannot slip in unread`, `every feature document satisfies the structural rules it is subject to`, `the declared legacy exemption is exactly the corpus, in both directions`. The 95 skips are gated on a Postgres database, on Pi model credentials and on the git checkout, and a skip is not a pass. Verification only: T4 is therefore recorded with the verdict and the verified head instead of a commit, as a verification-only task.

The branch commits this document cites: `35281043ecf87c0651a49600087f2e9a3926b523` (T1, docs), `b2cbd86d2d1148bac61133ba7347589680385b02` (T2, server), `1771de21c996f52e843276cbcb6649081d672fe3` (T3, web). The T1-T3 cells now carry those SHAs and T4 carries `no blockers; verified head 1771de21c996f52e843276cbcb6649081d672fe3`; the header reads `Status: complete`.

Engram mirror note: `pending` — this worker does not mirror; the Lead owns the Engram mirror of this document, so its state is unconfirmed from here.
