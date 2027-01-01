# Feature: visible-compile-job

Make recompilations leave a visible compile job in the web UI: refresh the job list on create
and on terminal, keep the list poll always running while the panel is mounted, and auto-select
or render `CompileJobView` for the active compile job. Expose the read-only engine job-state MCP
tools (`compile_jobs_list`, `compile_job_status`) to the chat under the read-only grant. No
served-contract change.

Status: in progress
Branch: fix/visible-compile-job
Base: main = a3f8c09d76dc1d8d547e21f61cd2b6f9bb01c11b
Created: 2027-01-01
Requester: Manager (project assignment)

## Specs

S1 (pedido humano, verbatim): "las recompilaciones no disparan un job visible en la UI, y tampoco el MCP de job state dice (debe decir)".

S2 (refresco de lista, verbatim): 1) REFRESCO DE LISTA: en recompileDocument (rama aceptada, web/src/lib/use-ingest.ts:1663-1669) y startCompileJob (:1536-1568): refrescar la lista inmediatamente (o insercion optimista del accepted queued + refreshCompileJobs()); en la rama terminal de followCompileJob (:1449-1533): refreshCompileJobs().

S3 (poll de lista, verbatim): 2) POLL DE LISTA: cambiar el poll condicional (:1219-1232, gateado por compileListPending) para que corra SIEMPRE mientras el panel este montado/vivo cada LIST_REFRESH_MS (~5000 ms, :97), con guard compileListInFlight; asi aparecen tambien jobs creados por chat/MCP con el panel abierto.

S4 (visibilidad/auto-select, verbatim): 3) VISIBILIDAD/AUTO-SELECT: en IngestJobsPanel auto-seleccionar activeCompileJob.jobId (effect -> setSelectedCompileJobId) o renderizar CompileJobView para activeCompileJob cuando no hay seleccion; opcional mostrar step/progreso en la fila de la lista. LocalRecompileRow sigue solo para fallback/refusal (camino no-aceptado).

S5 (MCP job state en el chat, verbatim): 4) MCP JOB STATE EN EL CHAT: agregar compile_jobs_list y compile_job_status a MCP_STACK_TOOLS (server/src/pi/mcp-tools.ts, READ-ONLY) con los nombres exactos coordinados con el motor (Fase 1-B los crea en el motor); sin exponer writes; replace_document crudo sigue fuera de todas las allowlists. Tests de allowlist/paridad (actualizar los pins de counts/listas que cambien: hoy 13 read/6 write/19 all; revisa mcp-tool-grants.test.ts y provision-mcp.test.ts). Si el provisioning falla por tools que el motor aun no expone, hacelo tolerante / documentado y reportalo.

S6 (tests nuevos test-first, verbatim): 5) TESTS nuevos test-first (RED -> GREEN): use-ingest-compile-job (aceptado -> la lista contiene el job; terminal -> refresh), ingest-jobs (al recompilar aparece fila + CompileJobView con steps; fallback sigue con LocalRecompileRow; poll de lista trae un job externo sin interaccion), compile-job-view, allowlist/paridad. Sin cambio de contrato servido.

S7 (gates, verbatim): 6) GATES: web typecheck + npm test x2 (base REAL verificada en este entorno: 40 files / 1349 pass / 0 fail tras feat/recompile-mode — confirmala) y server typecheck + focales + suite completa con PARIDAD de nombres de fallo vs a3f8c09d (base server REAL: el Lead de chat-contradictions reporto 1013 tests / 917 pass / 5 fail / 91 skip; verificala, no la asumas).

S8 (ODD, verbatim): 7) ODD: odd/tasks/visible-compile-job.md con ## Specs (S# con este pedido verbatim), ## Tasks (SHAs reales), ## Pair (consumidor; provider en curso) y ## Log; censo en server/test/feature-doc.test.ts en el MISMO commit que el doc. Commits por slice revisable (~400 lineas), Conventional Commits, Risk line por commit, verificador independiente si toca superficies compartidas (use-ingest.ts/api.ts se comparten con otras features).

S9 (UNIT, verbatim): UNIT: fix/visible-compile-job en AgentDocumentor, rama nueva off main a3f8c09d76dc1d8d547e21f61cd2b6f9bb01c11b. TDD, sin push, sin amend, checkout primario intacto, nada escrito en llm-wiki-compiler (solo lectura).

## Pair

| Pair | Party | Contract |
| --- | --- | --- |
| Consumer | AgentDocumentor (this feature, branch `fix/visible-compile-job`) | Web UI compile-job visibility (list refresh on create and terminal, always-on list poll, auto-select/`CompileJobView` for `activeCompileJob`) and chat exposure of the read-only job-state MCP tools `compile_jobs_list` and `compile_job_status`; no change to the served contract. |
| Provider | `llm-wiki-compiler` (engine), Phase 1-B in progress | Creates the exact MCP job-state tools `compile_jobs_list` and `compile_job_status` (read-only) in the engine. Nothing is written in `llm-wiki-compiler` from this repository (read-only). |

## Tasks

| ID | Task | Spec | Route | Commit |
| --- | --- | --- | --- | --- |
| T1 | Create odd/tasks/visible-compile-job.md (Specs, Tasks, Pair, Log) and add visible-compile-job.md to the feature-doc census in server/test/feature-doc.test.ts in the same commit (closed; evidence in L2) | S8 | gentle-ai-worker + ship | pending |
| T2 | UI compile job visibility: refresh job list on create and terminal, always-on list poll while panel mounted, auto-select/CompileJobView for activeCompileJob, tests | S1, S2, S3, S4, S6 | gentle-ai-worker + ship | pending |
| T3 | MCP compile job state allowlist: add read-only compile_jobs_list and compile_job_status to MCP_STACK_TOOLS, tolerant provisioning if engine lacks them, allowlist/parity tests | S1, S5, S6 | gentle-ai-worker + ship | pending |
| T4 | Whole-feature independent verification, gates, and doc close-out with real SHAs and verdict | S6, S7, S8 | gentle-ai-verify + gentle-ai-worker + ship | pending |

## Log

L1 (requester request, verbatim).

Project assignment for branch fix/visible-compile-job:

UNIT: fix/visible-compile-job en AgentDocumentor, rama nueva off main a3f8c09d76dc1d8d547e21f61cd2b6f9bb01c11b. TDD, sin push, sin amend, checkout primario intacto, nada escrito en llm-wiki-compiler (solo lectura).

BUG: "las recompilaciones no disparan un job visible en la UI, y tampoco el MCP de job state dice (debe decir)". Recon previo (medido): el boton SI crea el compile job y lo sigue por polling, pero la lista combinada (jobListEntries use-ingest.ts:696-711) nunca se refresca al crear ni al terminar, y el poll de lista (:1219-1232) solo corre si compileListPending (:1217-1219) -> con el estado vacio nunca hay poll; CompileJobView solo se renderiza si el usuario clickea una fila (IngestJobsPanel.tsx:1227-1229), sin auto-select.

ALCANCE AUTORIZADO:
1) REFRESCO DE LISTA: en recompileDocument (rama aceptada, web/src/lib/use-ingest.ts:1663-1669) y startCompileJob (:1536-1568): refrescar la lista inmediatamente (o insercion optimista del accepted queued + refreshCompileJobs()); en la rama terminal de followCompileJob (:1449-1533): refreshCompileJobs().
2) POLL DE LISTA: cambiar el poll condicional (:1219-1232, gateado por compileListPending) para que corra SIEMPRE mientras el panel este montado/vivo cada LIST_REFRESH_MS (~5000 ms, :97), con guard compileListInFlight; asi aparecen tambien jobs creados por chat/MCP con el panel abierto.
3) VISIBILIDAD/AUTO-SELECT: en IngestJobsPanel auto-seleccionar activeCompileJob.jobId (effect -> setSelectedCompileJobId) o renderizar CompileJobView para activeCompileJob cuando no hay seleccion; opcional mostrar step/progreso en la fila de la lista. LocalRecompileRow sigue solo para fallback/refusal (camino no-aceptado).
4) MCP JOB STATE EN EL CHAT: agregar compile_jobs_list y compile_job_status a MCP_STACK_TOOLS (server/src/pi/mcp-tools.ts, READ-ONLY) con los nombres exactos coordinados con el motor (Fase 1-B los crea en el motor); sin exponer writes; replace_document crudo sigue fuera de todas las allowlists. Tests de allowlist/paridad (actualizar los pins de counts/listas que cambien: hoy 13 read/6 write/19 all; revisa mcp-tool-grants.test.ts y provision-mcp.test.ts). Si el provisioning falla por tools que el motor aun no expone, hacelo tolerante / documentado y reportalo.
5) TESTS nuevos test-first (RED -> GREEN): use-ingest-compile-job (aceptado -> la lista contiene el job; terminal -> refresh), ingest-jobs (al recompilar aparece fila + CompileJobView con steps; fallback sigue con LocalRecompileRow; poll de lista trae un job externo sin interaccion), compile-job-view, allowlist/paridad. Sin cambio de contrato servido.
6) GATES: web typecheck + npm test x2 (base REAL verificada en este entorno: 40 files / 1349 pass / 0 fail tras feat/recompile-mode — confirmala) y server typecheck + focales + suite completa con PARIDAD de nombres de fallo vs a3f8c09d (base server REAL: el Lead de chat-contradictions reporto 1013 tests / 917 pass / 5 fail / 91 skip; verificala, no la asumas).
7) ODD: odd/tasks/visible-compile-job.md con ## Specs (S# con este pedido verbatim), ## Tasks (SHAs reales), ## Pair (consumidor; provider en curso) y ## Log; censo en server/test/feature-doc.test.ts en el MISMO commit que el doc. Commits por slice revisable (~400 lineas), Conventional Commits, Risk line por commit, verificador independiente si toca superficies compartidas (use-ingest.ts/api.ts se comparten con otras features).
REPORTA: branch, commits 40-char, diff stat, RED/GREEN crudo, gates y counts, suite y paridad, FAILED/SKIPPED/UNPROVEN y Risk.

L2 (T1 close-out, gentle-ai-worker). T1 closed from observed proof, covering S8 for this slice; slice boundary: `odd/tasks/visible-compile-job.md` (header, `## Specs` S1-S9 verbatim, `## Pair`, four-row `## Tasks` table T1-T4, `## Log` L1-L2) and the census entry `"visible-compile-job.md"` in `server/test/feature-doc.test.ts` only (no source, no other document, no commit; every Commit cell stays `pending` for the Lead's real SHA, T2-T4 stay pending and the header stays `Status: in progress`). Convention gate: read `/home/urgosxd/.pi/agent/skills/agentdocumentor-context/SKILL.md`, `odd/tasks/recompile-mode.md`, `odd/tasks/chat-contradictions.md`, `odd/tasks/compile-job-consumer.md` and `server/test/feature-doc.test.ts`; shape matched to `recompile-mode.md` (header with Base line, `## Pair` table, five-column task table). TDD exception: documentation-and-census-only change with no behavioral code, so the feature-doc sentinel supplies the structural observation. RED: document written before the census entry; `cd server && node --experimental-strip-types --test test/feature-doc.test.ts` exited 1 with `# tests 110 / # pass 106 / # fail 4 / # skipped 0`; the unread-table census assertion rejected the document with `+ 'visible-compile-job.md'` in actual vs expected beside the pre-existing `+ 'chat-mermaid-codeblocks.md'`, while both per-document tests (`visible-compile-job.md: no task with a commit is still pending`, `visible-compile-job.md: the rows and the header agree about what is pending`) already passed; raw log `/tmp/visible-compile-job-t1-red.log`. GREEN: after adding `"visible-compile-job.md"` at the sorted end of the census literal array (after `"users-with-tokens.md"`), the same command exited 1 with `# tests 110 / # pass 106 / # fail 4 / # skipped 0`; the census diff names only the pre-existing `chat-mermaid-codeblocks.md`, `visible-compile-job.md` sits in both expected and actual (positions 39/40), `validateFeatureDoc` reports zero violations for `visible-compile-job.md`, and the four failing names are identical to the pre-change baseline (tests 108 / pass 104 / fail 4: `chat-mermaid-codeblocks.md: the rows and the header agree about what is pending`, `every task-shaped table is evaluated, so a new shape cannot slip in unread`, `every feature document satisfies the structural rules it is subject to`, `the declared legacy exemption is exactly the corpus, in both directions`); raw log `/tmp/visible-compile-job-t1-green.log`. Validation: `cd server && node --experimental-strip-types --test test/feature-doc.test.ts` as above. Risk: none (documentation and census only). The T1 Commit cell stays `pending` until the Lead supplies the real SHA in close-out (no commit, no push, no amend, no SHA invented). Scratch outside the worktree: `/tmp/visible-compile-job-t1-red.log` and `/tmp/visible-compile-job-t1-green.log` (not removed).
