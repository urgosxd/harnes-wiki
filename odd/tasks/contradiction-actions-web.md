# Feature: contradiction-actions-web

Web UI for contradiction resolution: the ingest surface lists contradiction findings
(GET /api/stacks/:stackId/contradictions), offers the R2 resolve actions and the R3
accept action for MEDIUM-threat findings, and for HIGH-threat findings lists the
contradiction-blocks (R4) with a quarantine notice plus the R5 resolve form. Texts live
in web/src/lib/ingest-texts.ts.

Status: in progress
Branch: feat/contradiction-actions-web
Created: 2026-12-20
Requester: manager

## Specs

S1 (R1 listado). "R1 GET /stacks/:stackId/contradictions -> 200 array. Claves por finding: stackId, findingId, rule, threat(HIGH|MEDIUM|LOW), tier, class(entity|relationship), subject, message, confidence, classification, severityBand, explanation, evidenceFingerprint, status, resolvedAt, runs, firstSeenAt, lastSeenAt. NO hay token ni relationshipId. 404 {detail:\"Stack '<id>' not found\"}."

S2 (R2 resolve). "R2 POST /stacks/:stackId/contradictions/:findingId/resolve  body {status} SOLO (NO reason/actor). status ∈ keep_both|mark_disputed|supersede|reject_claim|request_more_evidence|human_review. 422 literal_error; 404 finding; 409 already resolved (solo status='reported' es escribible). 200 {outcome:\"resolved\"|\"refused\", findingId, status, reason, resolvedAt, message}."

S3 (R3 accept). "R3 POST /stacks/:stackId/findings/:findingId/accept  SIN body -> 200 {outcome:\"accepted\"|\"refused\", findingId, rule, reason, findingCount, acceptedCount, message}. Stack inexistente -> 200 refused (no 404)."

S4 (R4 blocks). "R4 GET /stacks/:stackId/contradiction-blocks?status=open|justified|rejected (default open) -> 200 array. Claves por block: stackId, token, findingId, status, note, createdAt, resolvedAt."

S5 (R5 block resolve). "R5 POST /stacks/:stackId/contradiction-blocks/:token/resolve  (param :token) body {resolution:\"justified\"|\"rejected\", reason, actor} LOS TRES required no-blank. 404 block_not_found; 409 already_resolved; 409 unanswerable. 200 {outcome, token, findingId, status, reason, note:null, resolvedAt, message}. EFECTO: justified LEVANTA la cuarentena; rejected la SOSTIENE."

S6 (R6-R8, fuera de alcance de esta UI). "R6 POST /stacks/:stackId/relationships/:relationshipId/supersede  body {supersededBy, reason, actor} los tres required no-blank. 404 stack/edge; 409 already_retired / already_superseded. 200 {outcome:\"superseded\", relationshipId, supersededBy, supersededAt, message}." / "R7 POST /stacks/:stackId/relationships/:relationshipId/retire  body {reason, actor} required no-blank. 404; 409 already_retired. 200 {outcome:\"retired\", relationshipId, from, to, type, polarity, modality, retiredAt, message}." / "R8 POST /stacks/:stackId/documents/:documentId/supersede  body {supersededBy, reason, actor} los tres required no-blank. 404 stack/document; 409 already_superseded. 200 {outcome:\"superseded\", documentId, supersededBy, supersededAt, message}. OJO: documentId NO se decodeURIComponent-ea." — R6/R7/R8 are NOT consumed by this UI: no relationshipId and no documentId appear in the R1 finding keys or in the R4 block keys, so there is no entry point for them here.

S7 (mostrar el par de afirmaciones y los ids). "(1) mostrar el par de afirmaciones (message) y los ids disponibles: findingId, subject, threat, status"

S8 (acciones MEDIUM). "(2) MEDIUM (threat MEDIUM): acciones segun R2 con el enum exacto (keep_both, mark_disputed, supersede, reject_claim, request_more_evidence, human_review) y R3 accept_finding; SIN campos reason/actor (el contrato no los pide para R2/R3); estado pendiente/error (409/404) visible"

S9 (cuarentena HIGH). "(3) HIGH: lista de blocks (R4) con aviso claro de cuarentena, y formulario R5 con resolution justified|rejected + reason + actor (los tres requeridos; validar no-blanco en cliente) y explicar el efecto: justified levanta la cuarentena, rejected la sostiene"

S10 (textos). "(4) textos en web/src/lib/ingest-texts.ts, en espanol neutro"

S11 (tests). "tests vitest/jsdom/testing-library con stub de fetch/rutas: assert de que el click manda path/metodo/body exactos, de la validacion local y de los estados; RED antes/GREEN despues"

S12 (gates). "Gates: cd web && npm test + npm run typecheck (y no rompas los 880 existentes)"

S13 (ODD). "ODD: odd/tasks/<slug>.md + linea del censo en server/test/feature-doc.test.ts en el MISMO commit"

S14 (cerco). "NO toques el checkout primario; sin push/merge/make/testenv; nada en llm-wiki-compiler ni core/par/evidence."

S15 (BFF del consumidor). "consumir las rutas BFF del consumidor (las del Track A; asuma la misma forma: /api/stacks/:stackId/... con los campos exactos del contrato)"

S16 (convencion derivada, ubicacion de los controles). Derived from web/src/components/ingest-lint-view.test.tsx:3478-3502 (negative pin: the dimension contradictions block carries no button/input/select/textarea/form/a/[role=button]) and web/src/components/IngestJobView.tsx:1800-1820 (the block is inert by design). DimensionContradictions stays inert and its pin tests stay untouched: all acting controls live in a NEW sibling component that receives a required ApiClient prop plus stackId. Action availability is gated on wire data presence, never invented: R2/R3 need findingId; R5 needs the block token.

S17 (convencion derivada, errores con detail). Derived from web/src/lib/api.ts (errorFrom, ingestErrorFrom): the existing mappers read {error:{code,message}} only, so a {detail:"<msg>"} 404/409 or a {detail:[{type,loc,msg,input}]} 422 would surface as a generic transport failure. A detail-aware mapper (precedent: ingestErrorFrom) must surface 404/409 detail messages verbatim and the first 422 detail entry msg.

S18 (armazon de datos). New wire types, tolerant readers, and the ApiClient methods for R1-R5 (baseUrl already /api; encode each path segment; R3 sends NO body) in web/src/lib/contradictions.ts and web/src/lib/api.ts.

## Tasks

| ID | Task | Spec | Route | Commit |
| --- | --- | --- | --- | --- |
| T1 | Create this feature document and register it in the feature-doc census | S13 | gentle-ai-worker | done; commit: pending close-out |
| T2 | Web client layer: contradictions wire types and readers, ApiClient methods for R1-R5, detail-aware error mapper | S1, S2, S3, S4, S5, S15, S17, S18 | gentle-ai-worker | done; commit: pending close-out |
| T3 | MEDIUM UI: new ContradictionActions component with the R2 resolve actions and the R3 accept action, visible pending and error states, texts | S7, S8, S10, S11, S16 | gentle-ai-worker | pending |
| T4 | HIGH UI: contradiction-blocks list with quarantine notice and the R5 resolve form with local non-blank validation, texts | S9, S10, S11, S16 | gentle-ai-worker | pending |
| T5 | Verification of the whole unit | S12, S14 | gentle-ai-verify | pending |

## Log

L1 (the requester's original request, verbatim):

Project assignment for branch feat/contradiction-actions-web:

TRACK B — WEB UI de resolucion. Repo /home/urgosxd/Desktop/ofk/AgentDocumentor, base main 6d71aa40e5b99a4260ae3dc7dfefbef0a5f94dbe, worktree linked propio. NO toques el checkout primario; sin push/merge/make/testenv; nada en llm-wiki-compiler ni core/par/evidence.
CONTRATO HTTP DEL BACKEND (llm-wiki-compiler @ 25641286, KG = packages/llmwiki-kg/ts/src; rutas montadas en KG/routes/stacks.ts:686-728). Todas GET/POST; otro metodo 405. Errores: 422 {detail:[{type,loc,msg,input,ctx?}]} (blank -> type value_error msg "Value error, <campo> must not be blank"; ausente -> type missing; enum -> literal_error); 404/409 {detail:"<msg>"}; 200 payload sin envoltorio.
R1 GET /stacks/:stackId/contradictions -> 200 array. Claves por finding: stackId, findingId, rule, threat(HIGH|MEDIUM|LOW), tier, class(entity|relationship), subject, message, confidence, classification, severityBand, explanation, evidenceFingerprint, status, resolvedAt, runs, firstSeenAt, lastSeenAt. NO hay token ni relationshipId. 404 {detail:"Stack '<id>' not found"}.
R2 POST /stacks/:stackId/contradictions/:findingId/resolve  body {status} SOLO (NO reason/actor). status ∈ keep_both|mark_disputed|supersede|reject_claim|request_more_evidence|human_review. 422 literal_error; 404 finding; 409 already resolved (solo status='reported' es escribible). 200 {outcome:"resolved"|"refused", findingId, status, reason, resolvedAt, message}.
R3 POST /stacks/:stackId/findings/:findingId/accept  SIN body -> 200 {outcome:"accepted"|"refused", findingId, rule, reason, findingCount, acceptedCount, message}. Stack inexistente -> 200 refused (no 404).
R4 GET /stacks/:stackId/contradiction-blocks?status=open|justified|rejected (default open) -> 200 array. Claves por block: stackId, token, findingId, status, note, createdAt, resolvedAt.
R5 POST /stacks/:stackId/contradiction-blocks/:token/resolve  (param :token) body {resolution:"justified"|"rejected", reason, actor} LOS TRES required no-blank. 404 block_not_found; 409 already_resolved; 409 unanswerable. 200 {outcome, token, findingId, status, reason, note:null, resolvedAt, message}. EFECTO: justified LEVANTA la cuarentena; rejected la SOSTIENE.
R6 POST /stacks/:stackId/relationships/:relationshipId/supersede  body {supersededBy, reason, actor} los tres required no-blank. 404 stack/edge; 409 already_retired / already_superseded. 200 {outcome:"superseded", relationshipId, supersededBy, supersededAt, message}.
R7 POST /stacks/:stackId/relationships/:relationshipId/retire  body {reason, actor} required no-blank. 404; 409 already_retired. 200 {outcome:"retired", relationshipId, from, to, type, polarity, modality, retiredAt, message}.
R8 POST /stacks/:stackId/documents/:documentId/supersede  body {supersededBy, reason, actor} los tres required no-blank. 404 stack/document; 409 already_superseded. 200 {outcome:"superseded", documentId, supersededBy, supersededAt, message}. OJO: documentId NO se decodeURIComponent-ea.
CÓMO USAR EL CONTRATO: consumir las rutas BFF del consumidor (las del Track A; asuma la misma forma: /api/stacks/:stackId/... con los campos exactos del contrato). En web/src/components/IngestJobView.tsx:1662 (DimensionContradictions) y la vista de bloqueo: (1) mostrar el par de afirmaciones (message) y los ids disponibles: findingId, subject, threat, status; (2) MEDIUM (threat MEDIUM): acciones segun R2 con el enum exacto (keep_both, mark_disputed, supersede, reject_claim, request_more_evidence, human_review) y R3 accept_finding; SIN campos reason/actor (el contrato no los pide para R2/R3); estado pendiente/error (409/404) visible; (3) HIGH: lista de blocks (R4) con aviso claro de cuarentena, y formulario R5 con resolution justified|rejected + reason + actor (los tres requeridos; validar no-blanco en cliente) y explicar el efecto: justified levanta la cuarentena, rejected la sostiene; (4) textos en web/src/lib/ingest-texts.ts, en espanol neutro; tests vitest/jsdom/testing-library con stub de fetch/rutas: assert de que el click manda path/metodo/body exactos, de la validacion local y de los estados; RED antes/GREEN despues. Gates: cd web && npm test + npm run typecheck (y no rompas los 880 existentes). ODD: odd/tasks/<slug>.md + linea del censo en server/test/feature-doc.test.ts en el MISMO commit. Devolve diff stat, RED/GREEN crudo, counts, commits 40-char, FAILED/SKIPPED/UNPROVEN. Si algo del contrato no alcanza, PARA y reporta el hueco.

L2 (evidence, T1 closed; slice boundary: T1 of 5 only — the feature document and its census line, no source or test code for T2-T5):

- Created `odd/tasks/contradiction-actions-web.md` with the Specs S1-S18 as supplied (S1-S15 quoted verbatim from L1, S16-S18 derived conventions), the T1-T5 task table and L1 verbatim.
- Registered `"contradiction-actions-web.md"` in the census array of `server/test/feature-doc.test.ts`, alphabetically between `chat-jump-to-latest.md` and `ingest-dimensions-array.md` (it sorts after `chat-mermaid-codeblocks.md`, which the array does not list), and NOT added to `LEGACY_WITHOUT_SPECS_OR_LOG`: the document carries `## Specs` and `## Log`.
- RED: with the document present and before the census entry, `cd server && node --experimental-strip-types --test test/feature-doc.test.ts` failed at `every task-shaped table is evaluated, so a new shape cannot slip in unread`, the census diff naming `contradiction-actions-web.md` as an undeclared task-table document; 66 tests, 62 pass, 4 fail.
- GREEN: after the census entry the document's own two tests pass (`contradiction-actions-web.md: no task with a commit is still pending`, `contradiction-actions-web.md: the rows and the header agree about what is pending`) and the census diff no longer names it; 66 tests, 62 pass, 4 fail — the same 4 failures the base already has.
- FAILED, pre-existing at base 6d71aa40e5b99a4260ae3dc7dfefbef0a5f94dbe and outside this task's edit surfaces (measured on a `git archive HEAD` copy in a scratch dir: 64 tests, 60 pass, 4 fail): `chat-mermaid-codeblocks.md: the rows and the header agree about what is pending` (its header reads `in progress` while every row already carries a commit), `every task-shaped table is evaluated` (the census array does not list `chat-mermaid-codeblocks.md`), `every feature document satisfies the structural rules it is subject to` (`ingest-documents-contract-for-wiki.md`, `ingest-verification-design.md` and `ui-wire-evidence.md` have no `# Feature: <name>` header line and no `## Tasks` section), and `the declared legacy exemption is exactly the corpus, in both directions` (the same three documents are absent from `LEGACY_WITHOUT_SPECS_OR_LOG`).
- UNPROVEN: `cd web && npm test` and `cd web && npm run typecheck` cannot run in this worktree — it has no `web/node_modules` (`sh: 1: vitest: not found`), and installing dependencies is out of scope.
- Convention: S16 (all acting controls live in a NEW sibling component with required `ApiClient` plus `stackId`; `DimensionContradictions` stays inert; action availability gated on wire data) and S17 (detail-aware error mapper surfacing 404/409 `detail` verbatim and the first 422 `detail` entry `msg`) are derived conventions, not requester quotes. Loaded skill: `/home/urgosxd/.pi/agent/skills/agentdocumentor-context/SKILL.md`.
- Commit: pending close-out.

L3 (evidence, T2 closed; slice boundary: T2 of 5 only — the data layer (wire types, readers, ApiClient methods, detail-aware error mapper), no UI, no texts, no component changes):

- `web/src/lib/contradictions.ts` (new): `ContradictionThreat`, `ContradictionClass`, the exported const arrays `CONTRADICTION_RESOLVE_STATUSES`, `CONTRADICTION_BLOCK_STATUSES`, `CONTRADICTION_BLOCK_RESOLUTIONS` with their derived union types, the R1 finding shape (18 keys, no `token`, no `relationshipId`), the R4 block shape, the R2/R3/R5 200 shapes, and the tolerant readers `readContradictionFindings`, `readContradictionBlocks`, `readContradictionResolveResult`, `readFindingAcceptResult`, `readContradictionBlockResolveResult`. No transport of its own.
- `web/src/lib/api.ts`: added `listContradictions`, `resolveContradiction` (body exactly `{status}`), `acceptFinding` (no body at all), `listContradictionBlocks` (default `status=open`), `resolveContradictionBlock` (body exactly `{resolution, reason, actor}`), each encoding every path segment with `encodeURIComponent` and reading its payload through the readers; added private `contradictionErrorFrom` (404/409 `{detail:"<msg>"}` verbatim, 422 first `detail[0].msg`, any other shape falls through to `errorFrom`), used only by those five methods.
- Setup: `cd web && npm ci` → `added 368 packages, and audited 369 packages in 4s`.
- RED: `cd web && npx vitest run src/lib/contradictions.test.ts src/lib/api.test.ts` → `Test Files 2 failed (2)`, `Tests 13 failed | 34 passed (47)`; `contradictions.test.ts` failed to resolve `./contradictions.ts` (`Failed to resolve import "./contradictions.ts"`), and every new api test failed with `TypeError: api.listContradictions is not a function` (or the sibling new method).
- GREEN: the same focused command → `Test Files 2 passed (2)`, `Tests 70 passed (70)`.
- Preserve: `cd web && npm test` → `Test Files 29 passed (29)`, `Tests 917 passed (917)` (880 pre-existing + 23 in `contradictions.test.ts` + 14 new in `api.test.ts`); `cd web && npm run typecheck` → clean, no output.
- S17 narrowing pinned: a `listStackIds` 404 `{detail:"Stack 'x' not found"}` still answers `request failed with 404`; fallbacks for blank detail, empty 422 array, non-string detail, `{error:{code,message}}` envelope and non-JSON bodies are asserted on the contradiction calls.
- Covered: S1, S2, S3, S4, S5, S15, S17, S18. Not covered here (later tasks): S6-S14, S16.
- Commit: pending close-out.
