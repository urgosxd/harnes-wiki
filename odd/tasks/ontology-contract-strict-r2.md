# Feature: ontology-contract-strict-r2

Consumer-side closure of the ontology_contract gap: the server accepts an optional
ontologyContract, validates it, and forwards it to the upstream as a QUERY parameter;
the web surfaces it in the ingest form and in Recompilar, and displays the effective
contract reported by the backend.

Status: in progress
Branch: feat/ontology-contract-strict-r2
Created: 2026-12-19
Requester: manager

## Specs

S1 (upstream parameter). "Parametro upstream: query `ontology_contract` en POST /api/ingest; valores open|strict|persist; repetido -> gana la ultima."

S2 (effective default). "DEFAULT EFECTIVO si falta el param: PERSIST. Para open explicito: ?ontology_contract=open."

S3 (response shape). "202: campo `ontologyContract` REQUERIDO en IngestJobAccepted. Snapshot GET /api/ingest/jobs/:jobId: `ontologyContract` OPCIONAL (fila legacy sin la clave corre/reintenta como persist)."

S4 (invalid value). "Invalido (vacio, OPEN mayusculas, etc.): 422 del backend con cuerpo KG {detail:[{type:literal_error,loc:[query,ontology_contract],msg:"Input should be 'open', 'strict' or 'persist'"}]}, no el envelope {error:{code,message}}; no crea job ni toca filas."

S5 (retry). "Retry (POST /api/ingest/jobs/:jobId/retry): re-corre con el ontologyContract guardado en la fila. Un ontologyContract en el BODY se IGNORA: el consumidor DEBE pasarlo por QUERY al upstream, nunca en el body."

S6 (server scope). "server: campo opcional `ontologyContract` en POST /api/ingest/jobs. Ausente = NO mandar el query param (= persist del backend). Si viene: validar open|strict|persist y refusal 400 nombrado (estilo throw new HttpError(400, "<snake_code>", ...)) si es invalido; NUNCA llegar a mandar invalido al upstream. Forwarded como QUERY param en el adapter (server/src/ingest/client.ts createJob), no en el body. Tipar el 202 (requerido) y el snapshot (opcional) en el contrato web (web/src/lib/ingest.ts)."

S7 (web scope). "web: opcion visible en el formulario de ingest Y en la accion Recompilar: default = no preguntar / ausente (= persist), con opcion explicita strict (y open si queres). Textos en web/src/lib/ingest-texts.ts. El estado done/failed debe mostrar el contrato EFECTIVO que venga en la 202/snapshot, NO el pedido. Si una fila legacy no trae la clave, no inventes: mostra lo que hay."

S8 (tests). "TESTS: (a) server: assert del query param exacto cuando se pide strict; default NO manda el param; invalido no se envia y devuelve 400. (b) UI (vitest/jsdom/testing-library): elegir strict en el form y en Recompilar y ver que se manda; done mostrando el efectivo (hacelo distinto del pedido en el stub para probar que muestra el efectivo). (c) RED antes / GREEN despues con evidencia cruda; despues web npm test completo, typecheck web y server."

S9 (ODD). "ODD: odd/tasks/<slug>.md con S# que citen este contrato verbatim, tabla Tasks y Log; agregar el filename al censo de server/test/feature-doc.test.ts (~:328) en el MISMO commit que el doc."

S10 (cerco). "CERCO: checkout primario /home/urgosxd/Desktop/ofk/AgentDocumentor intacto en eb5a430c (dirty=no, untracked=0); sin push, sin merge, sin make, sin testenv; nada en llm-wiki-compiler, test-wiki-agent, pairs/llmwiki-agentdoc ni evidence/. Stubea el upstream; no toques el backend."

## Tasks

| ID | Task | Spec | Route | Commit |
| --- | --- | --- | --- | --- |
| T1 | Create this feature document and register it in the feature-doc census | S9 | gentle-ai-worker | pending close-out |
| T2 | Server contract: optional ontologyContract on POST /api/ingest/jobs, named 400 refusal, query-param forwarding in client.ts createJob, web contract typing | S1, S2, S5, S6 | gentle-ai-worker | pending |
| T3 | Web UI: ontology contract option in the ingest form and in Recompilar, texts in ingest-texts.ts, done/failed shows the EFFECTIVE contract | S3, S7 | gentle-ai-worker | pending |
| T4 | Verification of the whole unit: RED/GREEN evidence, full web suite, web and server typecheck, cerco check | S4, S8, S10 | gentle-ai-verify | pending |

## Log

L1 (the requester's original request, verbatim):

UNIDAD FRESCA — cierre de la brecha ontology_contract en el consumidor. Rama base: 242c93e9b521fb6fcbdc6822daac73565444b9dd. Antes de escribir: git -C <tu worktree> log -1 y git status --short (debe ser 242c93e9 limpio).

CONTRATO DEL BACKEND (exacto, ya entregado por el backend, rama feat/ingest-ontology-contract-impl = 67f51ebc):
- Parametro upstream: query `ontology_contract` en POST /api/ingest; valores open|strict|persist; repetido -> gana la ultima.
- DEFAULT EFECTIVO si falta el param: PERSIST. Para open explicito: ?ontology_contract=open.
- 202: campo `ontologyContract` REQUERIDO en IngestJobAccepted. Snapshot GET /api/ingest/jobs/:jobId: `ontologyContract` OPCIONAL (fila legacy sin la clave corre/reintenta como persist).
- Invalido (vacio, OPEN mayusculas, etc.): 422 del backend con cuerpo KG {detail:[{type:literal_error,loc:[query,ontology_contract],msg:"Input should be 'open', 'strict' or 'persist'"}]}, no el envelope {error:{code,message}}; no crea job ni toca filas.
- Retry (POST /api/ingest/jobs/:jobId/retry): re-corre con el ontologyContract guardado en la fila. Un ontologyContract en el BODY se IGNORA: el consumidor DEBE pasarlo por QUERY al upstream, nunca en el body.

ALCANCE:
1. server: campo opcional `ontologyContract` en POST /api/ingest/jobs. Ausente = NO mandar el query param (= persist del backend). Si viene: validar open|strict|persist y refusal 400 nombrado (estilo throw new HttpError(400, "<snake_code>", ...)) si es invalido; NUNCA llegar a mandar invalido al upstream. Forwarded como QUERY param en el adapter (server/src/ingest/client.ts createJob), no en el body. Tipar el 202 (requerido) y el snapshot (opcional) en el contrato web (web/src/lib/ingest.ts).
2. web: opcion visible en el formulario de ingest Y en la accion Recompilar: default = no preguntar / ausente (= persist), con opcion explicita strict (y open si queres). Textos en web/src/lib/ingest-texts.ts. El estado done/failed debe mostrar el contrato EFECTIVO que venga en la 202/snapshot, NO el pedido. Si una fila legacy no trae la clave, no inventes: mostra lo que hay.
3. TESTS: (a) server: assert del query param exacto cuando se pide strict; default NO manda el param; invalido no se envia y devuelve 400. (b) UI (vitest/jsdom/testing-library): elegir strict en el form y en Recompilar y ver que se manda; done mostrando el efectivo (hacelo distinto del pedido en el stub para probar que muestra el efectivo). (c) RED antes / GREEN despues con evidencia cruda; despues web npm test completo, typecheck web y server.
4. ODD: odd/tasks/<slug>.md con S# que citen este contrato verbatim, tabla Tasks y Log; agregar el filename al censo de server/test/feature-doc.test.ts (~:328) en el MISMO commit que el doc.
5. CERCO: checkout primario /home/urgosxd/Desktop/ofk/AgentDocumentor intacto en eb5a430c (dirty=no, untracked=0); sin push, sin merge, sin make, sin testenv; nada en llm-wiki-compiler, test-wiki-agent, pairs/llmwiki-agentdoc ni evidence/. Stubea el upstream; no toques el backend.

Si algo del contrato no cierra, PARA y decilo antes de implementar. Devolve: diff stat, RED/GREEN crudo, checks con pass/fail/skip, commits con SHA completo, y FAILED/SKIPPED/UNPROVEN.

L2 (worker T1 evidence, 2026-12-19): Closed T1 (feature document + census entry; no slice boundary beyond T1 — T1 holds the document and its census registration, T2 holds the server contract, T3 the web UI, T4 the verification). Created `odd/tasks/ontology-contract-strict-r2.md` and inserted `"ontology-contract-strict-r2.md"` between `"multitenant-stackId.md"` and `"prod-hardening.md"` in the census array of `server/test/feature-doc.test.ts` (~:328), so the document and its census entry land in the SAME work unit. S1-S10 are verbatim substrings of the L1 brief and L1 itself was diffed against the requester's text with zero differences. Docs-only change: no runnable behaviour, so no RED/GREEN applies. Observed census result: `cd server && node --experimental-strip-types --test test/feature-doc.test.ts` exits 1 with `# tests 64 / # pass 60 / # fail 4 / # skipped 0`. All 4 failures are pre-existing at base 242c93e9, reproduced on an isolated `git archive 242c93e9` copy (`# tests 62 / # pass 58 / # fail 4 / # skipped 0`): `chat-mermaid-codeblocks.md: the rows and the header agree about what is pending`, `every task-shaped table is evaluated, so a new shape cannot slip in unread` (the census diff names only the undeclared pre-existing `chat-mermaid-codeblocks.md`; `ontology-contract-strict-r2.md` is present in both actual and expected), `every feature document satisfies the structural rules it is subject to` (three legacy documents missing header/Tasks), and `the declared legacy exemption is exactly the corpus, in both directions`. No failure names `ontology-contract-strict-r2.md`; its two per-document tests pass (tests 31 and 32). Commit: pending close-out.
