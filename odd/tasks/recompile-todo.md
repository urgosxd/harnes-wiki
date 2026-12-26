# Feature: recompile-todo

A single «Recompilar todo» action in the web client that re-compiles the whole stack step by step with per-step state and result, plus the BFF proxies for the stack-wide `compile-kg` and `lint-kg` routes the KG service now offers.

Status: in progress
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
- What the web client then does with it: one «Recompilar todo» click runs wiki compile, stack-wide `compile-kg`, `lint-kg` and `lint corpus` in that order, showing state and result per step, never aborting the later steps on a failure except `409 busy`, and refreshing the contradictions findings when the sequence ends or when the source-update `PUT` answers `assessment.status` `succeeded` or `failed`.

## Tasks

| ID | Task | Spec | Route | Commit |
| --- | --- | --- | --- | --- |
| T1 | Feature document `odd/tasks/recompile-todo.md` with its `## Pair` contract and its census entry in `server/test/feature-doc.test.ts` | S10 | gentle-ai-worker | pending close-out |
| T2 | BFF proxies `POST /stacks/:stackId/compile-kg` and `POST /stacks/:stackId/lint-kg`, `RECOMPILE_KG_TIMEOUT_MS` config plus compose/README docs and stub tests | S1, S2, S3, S4, S5 | gentle-ai-worker | pending |
| T3 | Web «Recompilar todo» sequence with per-step state and result, findings refresh and `assessment` handling, with jsdom tests | S5, S6, S7, S8 | gentle-ai-worker | pending |
| T4 | Final gates: web `npm test` twice plus `npm run typecheck`, server typecheck, focal tests and the full suite with failure-name parity against 0312ccd5 | S9 | gentle-ai-verify | pending |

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
