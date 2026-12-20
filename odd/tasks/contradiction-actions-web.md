# Feature: contradiction-actions-web

Web UI for contradiction resolution: the ingest surface lists contradiction findings
(GET /api/stacks/:stackId/contradictions), offers the R2 resolve actions and the R3
accept action for MEDIUM-threat findings, and for HIGH-threat findings lists the
contradiction-blocks (R4) with a quarantine notice plus the R5 resolve form. Texts live
in web/src/lib/ingest-texts.ts.

Status: done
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
| T1 | Create this feature document and register it in the feature-doc census | S13 | gentle-ai-worker | b062e8ab03e55970a694c1d1223edfabb54a9671 |
| T2 | Web client layer: contradictions wire types and readers, ApiClient methods for R1-R5, detail-aware error mapper | S1, S2, S3, S4, S5, S15, S17, S18 | gentle-ai-worker | 1a998251fe122cd564f3c755d5868dc1ce65b227 |
| T3 | MEDIUM UI: new ContradictionActions component with the R2 resolve actions and the R3 accept action, visible pending and error states, texts | S7, S8, S10, S11, S16 | gentle-ai-worker | 34bcb1cd3ccfd7ec06e2a9d4a86803d59ff55f24 |
| T4 | HIGH UI: contradiction-blocks list with quarantine notice and the R5 resolve form with local non-blank validation, texts | S9, S10, S11, S16 | gentle-ai-worker | 12204e2caf9da33dccdbd3fa85f7a7a5a16c85b0 |
| T5 | Verification of the whole unit | S12, S14 | gentle-ai-verify | verification-only: verdict S1-S18 MET at 12204e2caf9da33dccdbd3fa85f7a7a5a16c85b0; close-out doc edit in this commit. |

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

L4 (evidence, T3 closed; slice boundary: T3 of 5 only — the MEDIUM half (R1 listing, R2 resolve, R3 accept, texts, styles), no HIGH half and no contradiction-blocks work, which stay in T4):

- `web/src/components/contradiction-actions.tsx` (new): `ContradictionActions` with REQUIRED `client: ApiClient` and `stackId: string` props (S16). Loads the R1 listing with `client.listContradictions(stackId)` on mount and after each successful action, and reads it through `readContradictionFindings`. One row per finding drawn from the wire only: `message` verbatim plus, when the payload published them, `findingId` / `subject` / `threat` / `status` as `field: value` (a field the payload omitted has no row at all). Controls exist only when `threat === "MEDIUM"` AND `findingId` is present: one button per `CONTRADICTION_RESOLVE_STATUSES` value labelled with the wire value verbatim (R2, body `{status}` only — no `reason`, no `actor`) plus the R3 accept button (no body at all); a per-finding in-flight guard disables that row's buttons and shows the pending sentence; a 409/404 shows the `detail` message verbatim through the S17 mapper; a 200 shows the server's `message` as the outcome line for `resolved`/`refused` and `accepted`/`refused`, and invents no sentence when the body published none.
- `web/src/lib/ingest-texts.ts`: eight new keys inside `INGEST_TEXTS.es` (`lintContradictionsActionsTitle`, `…Loading`, `…Empty`, `…LoadError(said)`, `…FieldRow(field, value)`, `…Accept`, `…Pending`, `…Error(said)`), neutral Spanish prose with the wire vocabulary (`finding`, `findingId`, `subject`, `threat`, `status`, `Stack`) left untranslated. No sentence literal at the call site.
- `web/src/styles.css`: new `.contradiction-actions` / `__rows` / `__row` / `__message` / `__fields` / `__field` / `__controls` / `__pending` / `__outcome` / `__notice` classes beside the existing contradiction block. Nothing here wears `data-threat`, so the corpus lint pin on `[data-threat]` is untouched.
- `web/src/components/IngestJobsPanel.tsx` (mount only): imports the component and mounts it as a sibling of `CorpusLintPanel`, handing over `ingest.client` and `ingest.stackId`, and unmounted when `ingest.stackId === null` (the prop is a required `string`; no Stack in the link means no path segment to list). `DimensionContradictions` in `IngestJobView.tsx` was not touched and `web/src/components/ingest-lint-view.test.tsx:3478-3502` stayed green.
- The new notice paragraphs carry `role="status"` rather than `role="alert"`, because the same mount is walked by `getByRole("alert")` / `getAllByRole("alert")` count assertions in `ingest-jobs.test.tsx`.
- RED: `cd web && npx vitest run src/components/contradiction-actions.test.tsx` → `Test Files 1 failed (1)`, `Tests no tests`: `Failed to resolve import "./contradiction-actions.tsx"`.
- GREEN: the same focused command → `Test Files 1 passed (1)`, `Tests 19 passed (19)`. (One mid-run iteration reported `18 passed | 1 failed`: a test-side `findByTestId` on two rows, corrected to `findAllByTestId`.)
- `web/src/components/corpus-lint-panel.test.tsx` (one authorized path added to this task's edit surface by the owner, option 1): CHANGED ONLY the `seen` expectation at line 676 — it now lists the mount's `GET /api/stacks/0f8b1e42-1111-2222-3333-444455556666/contradictions` followed by the existing `POST /api/lint/corpus`, in the order the stub recorded them. WHY: the mandated on-mount R1 listing of the new sibling records that GET first, so the previous single-entry expectation was measuring the old mount. The test's intent is unchanged — the panel still reaches the HOOK's own client, and its 401 still signs the session out exactly once (that assertion was not relaxed).
- Preserve/verify: `cd web && npm test` → `Test Files 30 passed (30)`, `Tests 936 passed (936)` (the 917 base ones + 19 new); `cd web && npm run typecheck` → clean, exit 0, no output.
- Covered: S7, S8, S10, S11, S16. Not covered here (later tasks): S9 (HIGH blocks and R5), S12, S13, S14.
- Commit: pending close-out.

L5 (evidence, T4 closed; slice boundary: T4 of 5 only — the HIGH half (R4 block listing, quarantine notice, R5 resolve form with local non-blank validation, texts, styles) added on top of the T3 MEDIUM half, which stayed intact; T5 (verification) remains):

- `web/src/components/contradiction-actions.tsx`: the R1 effect now also decides `hasHigh` (`findings.some(f => f.threat === "HIGH")`), and a second effect requests R4 with `client.listContradictionBlocks(stackId)` (URL `/api/stacks/<id>/contradiction-blocks?status=open`) ONLY when `hasHigh`; a Stack with no HIGH finding stays in the `idle` phase and draws no quarantine section and issues no R4 request. The listing is re-read after a successful R5 answer (a `blocksReload` counter) and the previous list stays on screen while it reloads. A block listing failure is surfaced through the S17 mapper's message verbatim.
- Quarantine surface: a HIGH section with a permanent notice stating that these contradictions are quarantined, that the quarantine blocks the Stack's progress, and that each listed block carries the `token` the answer is sent with. Each block lists only the fields the payload published — `token`, `findingId`, `status`, `note`, `createdAt` — as `field: value`; a published `note: null` renders as `note: null` and an absent key renders nothing. A block without a `token` renders no form at all (S16).
- R5 form per block with a token: radios offering exactly the two wire resolutions from `CONTRADICTION_BLOCK_RESOLUTIONS`, neither pre-checked; a `reason` and an `actor` text input; the effect sentence beside the control (`justified levanta la cuarentena; rejected la sostiene.`). Local validation runs BEFORE any request: a blank or whitespace-only `reason`/`actor`, or an unchosen resolution, shows the local message and returns without touching the transport. A valid submit sends `client.resolveContradictionBlock(stackId, token, { resolution, reason, actor })` with trimmed values and exactly those three keys. Visible pending state disables the submit; 404 `block_not_found` and both 409s (`already_resolved`, `unanswerable`) show the server's `detail` verbatim and re-enable the form without re-listing; a 200 shows its `message` as the outcome line.
- `web/src/lib/ingest-texts.ts`: thirteen new keys inside `INGEST_TEXTS.es` (`lintContradictionsActionsQuarantineTitle`, `…QuarantineNotice`, `…BlocksLoading`, `…BlocksEmpty`, `…BlocksError(said)`, `…ResolutionLegend`, `…ReasonLabel`, `…ActorLabel`, `…BlockSubmit`, `…BlockSubmitting`, `…Effect`, `…BlockValidation`, `…BlockError(said)`), neutral Spanish prose with `HIGH`, `block`, `token`, `resolution`, `reason`, `actor`, `justified` and `rejected` left in the wire's own spelling.
- `web/src/styles.css`: new `.contradiction-actions__quarantine` / `__heading` / `__blocks` / `__block` / `__form` / `__resolution` / `__legend` classes beside the existing `.contradiction-actions*` family.
- `web/src/components/corpus-lint-panel.test.tsx` was NOT touched this task: its mount carries a MEDIUM-only finding, so no R4 request is issued there and the widened `seen` expectation from L4 still holds.
- RED: `cd web && npx vitest run src/components/contradiction-actions.test.tsx` → `Test Files 1 failed (1)`, `Tests 13 failed | 20 passed (33)` (the 13 new HIGH tests failing: no quarantine section, no block listing, no R5 form).
- GREEN: the same focused command → `Test Files 1 passed (1)`, `Tests 34 passed (34)`. (One mid-run iteration reported `1 failed | 32 passed`: the local-validation test reused a previously chosen radio for its "no resolution" case, so that case submitted instead of refusing; the case was moved into its own fresh-render test, and the two sparse-block fixtures were rewritten as plain literals to satisfy `exactOptionalPropertyTypes`.)
- Preserve/verify: `cd web && npm test` → `Test Files 30 passed (30)`, `Tests 951 passed (951)` (the 936 from T3 + 15 new HIGH tests); `cd web && npm run typecheck` → clean, exit 0, no output.
- Covered: S9, S10, S11, S16. Not covered here (later tasks): S12, S13, S14 (T5).
- Commit: pending close-out.

L6 (evidence, T5 closed and the feature delivered; slice boundary: T5 is verification-only, this close-out doc edit is its own commit):

- Commits per task: T1 `b062e8ab03e55970a694c1d1223edfabb54a9671`, T2 `1a998251fe122cd564f3c755d5868dc1ce65b227`, T3 `34bcb1cd3ccfd7ec06e2a9d4a86803d59ff55f24`, T4 `12204e2caf9da33dccdbd3fa85f7a7a5a16c85b0`; T5 is verification-only at head `12204e2caf9da33dccdbd3fa85f7a7a5a16c85b0` and this close-out document edit is its commit.
- Verifier verdict: an independent `gentle-ai-verify` read the whole document and every in-scope `S#`; verdict S1-S18 ALL MET at `12204e2caf9da33dccdbd3fa85f7a7a5a16c85b0`. Per spec: S1, S2, S3, S4, S5, S6 (recorded out of scope for this UI and consumed by nothing here), S7, S8, S9, S10, S11, S12, S13, S14, S15, S16, S17, S18 — all MET.
- Gates it observed: `cd web && npm test` → 30 files / 951 tests passed, exit 0; `cd web && npm run typecheck` → exit 0 clean.
- Cerco: the primary checkout `/home/urgosxd/Desktop/ofk/AgentDocumentor` stayed clean at `6d71aa40e5b99a4260ae3dc7dfefbef0a5f94dbe`; every changed path lies inside `web/**`, `odd/tasks/contradiction-actions-web.md` and `server/test/feature-doc.test.ts`; no push, no merge, no upstream configured.
- FAILED, pre-existing at base `6d71aa40e5b99a4260ae3dc7dfefbef0a5f94dbe`, outside this feature's first commit and unchanged by it: `cd server && node --experimental-strip-types --test test/feature-doc.test.ts` → 66 tests / 62 pass / 4 fail — `not ok 4` (`chat-mermaid-codeblocks.md` pending disagreement: header reads `in progress` while every row carries a commit), `not ok 60` (the task-shaped table census does not list `chat-mermaid-codeblocks.md`), `not ok 61` (three legacy documents lack the `# Feature: <name>` header and the `## Tasks` section: `ingest-documents-contract-for-wiki.md`, `ingest-verification-design.md`, `ui-wire-evidence.md`), `not ok 62` (the legacy exemption array does not match the measured corpus — the same three documents). Base control at `6d71aa40e5b99a4260ae3dc7dfefbef0a5f94dbe`: 64 tests / 60 pass / the same 4 failures. This document's own two sentinel tests pass (`contradiction-actions-web.md: no task with a commit is still pending`, `contradiction-actions-web.md: the rows and the header agree about what is pending`).
- SKIPPED: none. UNPROVEN: none.
- Residual dependency (S15): the consumer BFF routes `/api/stacks/:stackId/...` were NOT present in this worktree — Track A lands them in `server/`. This track assumed exactly that path shape per S15, so the UI is proven against the assumed consumer path and the documented backend contract, not against a live Track A proxy.
- Commit: close-out doc edit in the T5 commit.
