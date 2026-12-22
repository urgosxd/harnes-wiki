# Feature: S6 — entity override actions (relationships + documents)

Expose the entity-override surface of the consumer: two read-only BFF listings (the
Stack's relationships and its documents) behind the existing passthrough proxy, a web
client layer with tolerant readers, and a new sibling component with the retire and
supersede actions. Texts live in web/src/lib/ingest-texts.ts.

Status: in progress
Branch: feat/s6-entity-override-actions
Created: 2026-12-22
Requester: Chief (unidad camino 3 / S6)

## Specs

S1 (contrato, verbatim). NUEVO read-only: GET /stacks/:stackId/relationships?include_retired=true|false -> 200 { relationships: [ { relationshipId, fromEntityId, toEntityId, fromLabel, toLabel, type, polarity, modality, retiredAt, supersededBy } ] }; 404 stack_not_found. (Si el backend aun no lo expone, el proxy igual se implementa; los tests van con stub.)

S2 (contrato, verbatim). EXISTENTE: GET /stacks/:stackId/documents -> 200 lista de DocumentResponse { id, stack_id, filename, size_bytes, content_type, source_hash, truncated, original_length, ingested_at, audit }. Solo documentos que siguen siendo fuente.

S3 (contrato, verbatim). ACTOS ya proxeados en server/src/api/contradiction-routes.ts:305 (relationships/:relationshipId/supersede, body {supersededBy, reason, actor}), :317 (relationships/:relationshipId/retire, body {reason, actor}), :332 (documents/:documentId/supersede, body {supersededBy, reason, actor}) — TODOS los campos obligatorios no-blank.

S4 (BFF, verbatim TAREA item 1). 1) BFF: en server/src/ingest/client.ts agregar el metodo para GET /stacks/:stackId/relationships (pasar query include_retired) si no existe, y en server/src/api/contradiction-routes.ts (o el modulo que corresponda) las DOS rutas BFF de listado: GET /stacks/:stackId/relationships y GET /stacks/:stackId/documents (esta ya envuelta en client.ts:313-314 listStackDocuments). Respetar la convencion de passthrough del repo (menor a 500 y 503 pasan tal cual; otro 5xx -> 502 ingest_service_error). Validacion local del query include_retired si la hay. Tests server con stub upstream que registra requests: assert de path, metodo, query y passthrough de codigos.

S5 (web lib, verbatim TAREA item 2). 2) WEB lib: web/src/lib/ api.ts + modulo nuevo de tipos/readers tolerantes (p.ej. relationships.ts): listRelationships(stackId, includeRetired?), listDocuments(stackId), retireRelationship, supersedeRelationship, supersedeDocument; mapper de error detail-aware como contradictionErrorFrom.

S6 (UI lists + actions, verbatim TAREA item 3 bullets 1-3).
   · LISTA DE RELACIONES: por fila fromLabel/toLabel (si vienen null, mostrar los ids fromEntityId/toEntityId), type, polarity, modality, estado (active / retired si retiredAt / superseded si supersededBy) y relationshipId visible. Filtro/toggle include_retired si ayuda (opcional).
   · Acciones por fila (ocultas o deshabilitadas si ya esta retired/superseded): "Retirar la relación" con form visible reason + actor (obligatorios no-blank, validados en cliente -> no se emite request si falta), confirmacion; "Superseder la relación" con supersededBy (elegido de la misma lista de relaciones, por relationshipId) + reason + actor. Resultado/estado por fila y error (404/409) mostrado con el detail del servidor.
   · LISTA DE DOCUMENTOS: filename + id, accion "Superseder el documento" con supersededBy elegido de la misma lista de documentos + reason + actor; resultado/estado/error.

S7 (aviso honesto, verbatim TAREA item 3 bullet 4).
   · AVISO HONESTO visible (textos en web/src/lib/ingest-texts.ts, castellano neutro): retirar SACA la relacion de lo servido; superseder una relacion NO la saca; superseder un documento hoy solo marca el documento.

S8 (web tests, verbatim TAREA item 4). 4) Tests web jsdom/testing-library con stub de fetch/rutas: assert de que el click manda path/metodo/body EXACTOS (incluido include_retired), validacion no-blank local con CERO requests, estados pendiente/error/exito. RED antes / GREEN despues. Cuidado con races: esperas deterministas (no repetir el flaky que ya arreglamos).

S9 (gates, verbatim). GATES: cd web && npm test (debe quedar 30+ files, 951+N pass, 0 fail, dos corridas seguidas estables) + npm run typecheck; cd server && npm run typecheck + node --experimental-strip-types --test test/contradiction-actions.test.ts y el archivo nuevo (paridad de fallos preexistentes con la base).

S10 (ODD doc + census, verbatim). ODD: odd/tasks/<slug>.md nuevo + linea del censo en server/test/feature-doc.test.ts en el MISMO commit (el censo esta ordenado).

S11 (cerco, verbatim). Cerco: sin push, sin amend, checkout primario intacto, nada en llm-wiki-compiler ni core/par/evidence. NO toques la vista de "Actualizar fuente" ni ontologyContract (eso espera otro contrato).

S12 (contract isolation, verbatim). AISLA los nombres de campo en un modulo de tipos/readers tolerantes, como web/src/lib/contradictions.ts, para que adaptar sea un solo lugar.

## Tasks

| ID | Task | Spec | Route | Commit |
| --- | --- | --- | --- | --- |
| T1 | BFF list routes for relationships + documents (+ client method) | S1-S4, S9, S10, S11, S12 | gentle-ai-worker | pending close-out |
| T2 | Web lib: api calls + relationships tolerant readers | S5, S9, S12 | gentle-ai-worker | pending |
| T3 | Web UI: entity-overrides component + texts + jsdom tests | S6, S7, S8, S9 | gentle-ai-worker | pending |
| T4 | Independent feature verification + commit cells | S9, S10 | gentle-ai-verify | pending |

## Log

L1 (the requester's original request, verbatim):

--- BEGIN L1 (verbatim) ---
Project assignment for branch feat/s6-entity-override-actions:

UNIDAD CAMINO 3 (S6) en el consumidor AgentDocumentor. Base: main 2ce2731f08d158dfafc60969d0517b41be5907ab (tu worktree ya esta ahi). Cerco: sin push, sin amend, checkout primario intacto, nada en llm-wiki-compiler ni core/par/evidence. NO toques la vista de "Actualizar fuente" ni ontologyContract (eso espera otro contrato).

CONTRATO DEL BACKEND (pedido por el Chief al Manager del backend; puede fijarse con nombres algo distintos — AISLA los nombres de campo en un modulo de tipos/readers tolerantes, como web/src/lib/contradictions.ts, para que adaptar sea un solo lugar):
· NUEVO read-only: GET /stacks/:stackId/relationships?include_retired=true|false -> 200 { relationships: [ { relationshipId, fromEntityId, toEntityId, fromLabel, toLabel, type, polarity, modality, retiredAt, supersededBy } ] }; 404 stack_not_found. (Si el backend aun no lo expone, el proxy igual se implementa; los tests van con stub.)
· EXISTENTE: GET /stacks/:stackId/documents -> 200 lista de DocumentResponse { id, stack_id, filename, size_bytes, content_type, source_hash, truncated, original_length, ingested_at, audit }. Solo documentos que siguen siendo fuente.
· ACTOS ya proxeados en server/src/api/contradiction-routes.ts:305 (relationships/:relationshipId/supersede, body {supersededBy, reason, actor}), :317 (relationships/:relationshipId/retire, body {reason, actor}), :332 (documents/:documentId/supersede, body {supersededBy, reason, actor}) — TODOS los campos obligatorios no-blank.

TAREA (dos commits o tres, cada uno revisable):
1) BFF: en server/src/ingest/client.ts agregar el metodo para GET /stacks/:stackId/relationships (pasar query include_retired) si no existe, y en server/src/api/contradiction-routes.ts (o el modulo que corresponda) las DOS rutas BFF de listado: GET /stacks/:stackId/relationships y GET /stacks/:stackId/documents (esta ya envuelta en client.ts:313-314 listStackDocuments). Respetar la convencion de passthrough del repo (menor a 500 y 503 pasan tal cual; otro 5xx -> 502 ingest_service_error). Validacion local del query include_retired si la hay. Tests server con stub upstream que registra requests: assert de path, metodo, query y passthrough de codigos.
2) WEB lib: web/src/lib/ api.ts + modulo nuevo de tipos/readers tolerantes (p.ej. relationships.ts): listRelationships(stackId, includeRetired?), listDocuments(stackId), retireRelationship, supersedeRelationship, supersedeDocument; mapper de error detail-aware como contradictionErrorFrom.
3) UI: un componente nuevo (p.ej. web/src/components/entity-overrides.tsx, montado hermano de ContradictionActions en IngestJobsPanel.tsx) con:
   · LISTA DE RELACIONES: por fila fromLabel/toLabel (si vienen null, mostrar los ids fromEntityId/toEntityId), type, polarity, modality, estado (active / retired si retiredAt / superseded si supersededBy) y relationshipId visible. Filtro/toggle include_retired si ayuda (opcional).
   · Acciones por fila (ocultas o deshabilitadas si ya esta retired/superseded): "Retirar la relación" con form visible reason + actor (obligatorios no-blank, validados en cliente -> no se emite request si falta), confirmacion; "Superseder la relación" con supersededBy (elegido de la misma lista de relaciones, por relationshipId) + reason + actor. Resultado/estado por fila y error (404/409) mostrado con el detail del servidor.
   · LISTA DE DOCUMENTOS: filename + id, accion "Superseder el documento" con supersededBy elegido de la misma lista de documentos + reason + actor; resultado/estado/error.
   · AVISO HONESTO visible (textos en web/src/lib/ingest-texts.ts, castellano neutro): retirar SACA la relacion de lo servido; superseder una relacion NO la saca; superseder un documento hoy solo marca el documento.
4) Tests web jsdom/testing-library con stub de fetch/rutas: assert de que el click manda path/metodo/body EXACTOS (incluido include_retired), validacion no-blank local con CERO requests, estados pendiente/error/exito. RED antes / GREEN despues. Cuidado con races: esperas deterministas (no repetir el flaky que ya arreglamos).
GATES: cd web && npm test (debe quedar 30+ files, 951+N pass, 0 fail, dos corridas seguidas estables) + npm run typecheck; cd server && npm run typecheck + node --experimental-strip-types --test test/contradiction-actions.test.ts y el archivo nuevo (paridad de fallos preexistentes con la base). ODD: odd/tasks/<slug>.md nuevo + linea del censo en server/test/feature-doc.test.ts en el MISMO commit (el censo esta ordenado).
Reporta: commits 40-char, diff stat, RED/GREEN crudo, counts, FAILED/SKIPPED/UNPROVEN, y que nombres de campo del contrato quedaron aislados en el modulo de readers.
--- END L1 (verbatim) ---

L2 (convention-gate decisions recorded by the Lead, one bullet each):

- Convention: the brief's proposed listDocuments(stackId) collides with the existing ApiClient.listDocuments() (web/src/lib/api.ts:360); the new stack-scoped method is named listStackDocuments(stackId) and mirrors the server adapter IngestClient.listStackDocuments. Decision, not a spec rewrite.
- Convention: include_retired validation follows the existing query-validation convention (contradiction-routes.ts:253-278): absent or blank omitted upstream, exactly "true"/"false" forwarded raw untrimmed, anything else or more than one occurrence -> 400 invalid_include_retired with ZERO upstream requests.
- Convention: the detail-aware error mapper is extracted as a shared private detailErrorFrom in web/src/lib/api.ts with contradictionErrorFrom delegating to it, keeping the existing api.test.ts pins green (T2).
- Note: odd/tasks/contradiction-actions-web.md S6 recorded R6/R7/R8 as not consumed by that UI; this feature consumes them.
- Open risk (not a blocker): this checkout does not establish that documents[].id from GET /stacks/:stackId/documents is the identity R8 POST .../documents/:documentId/supersede accepts; the brief orders the picker to use the documents listing's id, so T3 does that.

L3 (evidence, T1 closed; slice boundary: T1 of 4 only — the feature document plus its census line and the two read-only BFF listings with the adapter method behind them. No web/** work, no UI, no component, which stay in T2-T3):

- `odd/tasks/s6-entity-override-actions.md` (new): the header, S1-S12 as declared (S1-S3, S9-S12 verbatim from the requester, S4-S8 verbatim from TAREA items 1-4), the T1-T4 task table, L1 verbatim and L2 with the Lead's convention-gate decisions.
- `server/test/feature-doc.test.ts` (one line, census only): `"s6-entity-override-actions.md"` added between `role-by-volume.md` and `skills-volume-and-role.md`, its sorted position. `LEGACY_WITHOUT_SPECS_OR_LOG` and every other rule untouched.
- `server/src/ingest/client.ts`: `IngestClient.listStackRelationships(stackId, includeRetired?)` added, mirroring `listContradictionBlocks`: absent or blank omits `include_retired` upstream, a non-blank value is `encodeURIComponent`-encoded and never trimmed, the `stackId` is ONE encoded path segment, and the call returns `UpstreamResponse` unreshaped through the existing private `request()`. `listStackDocuments` was NOT duplicated (it already exists at `client.ts:313-314`).
- `server/src/api/contradiction-routes.ts`: `ContradictionClient` now declares `listStackRelationships(stackId, includeRetired?)` and `listStackDocuments(stackId)`; the module header and the seam comment now say ten calls (the eight acts plus the two read-only listings). Two routes registered without an `/api` prefix inside `registerContradictionRoutes`: `GET /stacks/:stackId/relationships` (with `include_retired` validated locally through the existing `requireEnumField` and the new `INCLUDE_RETIRED_VALUES = ["true", "false"]`; absent or a single blank value omitted, exactly `"true"`/`"false"` forwarded raw untrimmed, anything else or more than one occurrence -> `400 invalid_include_retired` with zero upstream requests) and `GET /stacks/:stackId/documents` (no query read, forwarded to `listStackDocuments`). Both go through the existing `forward()` helper; neither `forward()` nor `request()` nor `requireEnumField` was modified.
- `server/test/entity-override-list.test.ts` (new, 16 tests): stub upstream recording `{method, path, rawSearch, body, contentType, host, origin, cookie, x-stack-id}`, real `IngestClient` over its `baseUrl`, real router via `registerContradictionRoutes`, `x-dev-token`/`x-user-id` headers, `host.seen.length` before/after for the zero-request assertions.
- RED (before any source edit): `cd server && node --experimental-strip-types --test test/entity-override-list.test.ts` -> `# tests 16`, `# pass 0`, `# fail 16`, exit 1. Raw excerpts: `/stacks/s1/relationships` -> `404 !== 503`, and `error: 'client.listStackRelationships is not a function'` (`TypeError`).
- GREEN (same command after the two source edits): `# tests 16`, `# pass 16`, `# fail 0`, exit 0 (`ok 1 - the entity override listings proxy`).
- Preserve: `cd server && node --experimental-strip-types --test test/contradiction-actions.test.ts` -> `# tests 35`, `# pass 35`, `# fail 0`, exit 0 — the eight pre-existing acts are untouched and green.
- Census/sentinel: `cd server && node --experimental-strip-types --test test/feature-doc.test.ts` -> `# tests 70`, `# pass 66`, `# fail 4`, exit 1. The 4 failures are the SAME pre-existing ones recorded for the base in `contradiction-actions-web.md` L2/L6 (`not ok 4` `chat-mermaid-codeblocks.md` pending disagreement; `not ok 64` the census listing `chat-mermaid-codeblocks.md` and nothing else; `not ok 65` the three legacy documents lacking the header and `## Tasks` section; `not ok 66` the legacy exemption corpus). This document's own tests pass (`ok 47`/`ok 48` for `s6-entity-override-actions.md`) and the census diff does not name it.
- Typecheck: `cd server && npm run typecheck` cannot run in this worktree — it has no `server/node_modules` (`sh: 1: tsc: not found`, exit 127). Run instead in a scratch copy (`/tmp/s6-t1-typecheck.mbPigH`: this worktree's `server/` copied out, the primary clone's `server/node_modules` copied in, worktree never written to) the exact script `cd server && npm run typecheck` -> exit 0, no output.
- Cerco: only `odd/tasks/s6-entity-override-actions.md`, `server/test/feature-doc.test.ts`, `server/src/ingest/client.ts`, `server/src/api/contradiction-routes.ts` and `server/test/entity-override-list.test.ts` changed; no `web/**`, no `server/src/api/routes.ts`, no `document-routes.ts`, no other `odd/tasks/*` file; nothing staged or committed, no push, no amend.
- Covered: S1, S2, S3, S4, S9, S10, S11, S12. Not covered here (later tasks): S5, S6, S7, S8 (T2-T3).
- Commit: pending close-out.
