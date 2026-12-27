# Feature: auto-retired-non-actionable

The backend now returns findings with literal `status: "auto_retired"`; the web surface must stop offering actions on them and stop drawing the empty quarantine for them.
Status: in progress
Branch: feat/auto-retired-non-actionable
Created: 2026-12-27
Requester: Manager (UNIT fix chica en AgentDocumentor).

## Specs

S1. **B1 — actions on a non-actionable finding.** "helper in web/src/lib/contradictions.ts next to CONTRADICTION_RESOLVE_STATUSES (~:54-71), e.g. isNonActionableStatus(status) recognizing "auto_retired"; use it to HIDE the resolve/refute/accept controls of a non-actionable finding; add its own state badge next to the status === "refuted" badge (~:566) so the user sees it was auto-retired without breaking render." "Do NOT add "auto_retired" to CONTRADICTION_RESOLVE_STATUSES (that array is the POST resolve body enum and its order is pinned by tests)." "Findings with normal status (open and all existing resolved statuses) must behave EXACTLY as today (do not break existing tests); only 'auto_retired' changes." "Copy goes through web/src/lib/ingest-texts.ts keys + ingestText (no literal sentences in call sites); new key e.g. lintContradictionsActionsAutoRetiredBadge, read via ingestText in the test." "New badge data-testid must NOT reuse the existing contradiction-actions-refuted-badge testid (tests assert that testid's absence for non-refuted findings)." "Extension point: extend the existing single MEDIUM conditional gate at :670 with && !isNonActionableStatus(finding.status) (it also wraps the refute form/states); do not wrap individual controls."

S2. **B2 — false quarantine.** "hasHigh must ignore findings 'auto_retired' (e.g. f.threat === "HIGH" && !isNonActionableStatus(f.status))." "Note hasHigh also gates the useEffect that requests GET /contradiction-blocks; the HIGH auto_retired test should assert that only the contradictions GET was issued."

S3. **Tests (jsdom/vitest, RED before GREEN, deterministic waits, request-recording transport helper, never mock client methods).** "a MEDIUM auto_retired finding shows no resolve/refute buttons and no "Aceptar el finding";" "a MEDIUM open finding DOES show them (regression pin);" "a HIGH auto_retired with empty blocks does NOT light the quarantine section/notice (and no blocks GET);" "a HIGH open DOES (regression pin), asserting the existing quarantine/notice testids;" "the badge/row shows the auto_retired state;" "unit test for isNonActionableStatus next to existing contract-enum tests in web/src/lib/contradictions.test.ts." "Reuse the existing request-recording transport. Every new test asserts the observable effects of the rule it covers."

S4. **Feature doc, census and close-out.** The feature document `odd/tasks/auto-retired-non-actionable.md` exists, the census line in `server/test/feature-doc.test.ts` declares it in alphabetical position ("Add "auto-retired-non-actionable.md" in alphabetical position (first entry, before "capability-path-id-resolution.md"). Edit ONLY that census line in the server test; do not touch server source or LEGACY lists."), the `## Pair` section below records the provider, and the close-out fills the real SHAs.

## Pair

- Consumer only: this repository consumes the contradiction contract over HTTP and writes no backend code.
- Backend provider: `llm-wiki-compiler`, commit `e4ae36f7`, which closed `fix/contradiction-force-rejected-autoretire` and already emits the literal status `'auto_retired'` (outside `CONTRADICTION_RESOLVE_STATUSES`); HIGH `auto_retired` findings no longer appear in open blocks or questions.
- `GET /stacks/:id/contradictions` can return findings with `status: 'auto_retired'`; the web surface adapts to that wire fact (`web/src/lib/contradictions.ts`, `web/src/components/contradiction-actions.tsx`).
- No file under `backend/llm-wiki-compiler` is read or written by this feature.

## Tasks

| ID | Task | Spec | Route | Commit |
| --- | --- | --- | --- | --- |
| T1 | Implement B1/B2 fix, tests, feature doc and census entry | S1, S2, S3, S4 | gentle-ai-worker | pending close-out |
| T2 | Close-out: fill real SHAs and verifier verdict | S4 | gentle-ai-worker | pending close-out |

## Log

L1 (request):

UNIT de fix chica en AgentDocumentor, rama nueva desde main 4ce12038c961df203233fb64f1445792f86a667b (tu worktree ya ahi). SOLO web (server/src solo si hiciera falta el censo del feature doc). Sin tocar backend/llm-wiki-compiler. Sin push, sin amend.

CONTEXTO: el backend cerro fix/contradiction-force-rejected-autoretire (e4ae36f7) y ahora GET /stacks/:id/contradictions puede devolver findings con status literal 'auto_retired' (fuera de RESOLUTION_STATUSES); los HIGH auto_retired ya no salen de blocks open ni de questions. El cruce read-only dio NO COINCIDE con 2 roturas:

B1 — ACCIONES SOBRE UN FINDING NO ACCIONABLE: contradiction-actions.tsx:670-671 el gate es finding.threat === "MEDIUM" && findingId !== undefined y NO mira status -> un MEDIUM 'auto_retired' sigue ofreciendo los 7 botones de resolve (+ refuted) y "Aceptar el finding" (:701). Fix: helper en web/src/lib/contradictions.ts junto a CONTRADICTION_RESOLVE_STATUSES (:54-71), p.ej. isNonActionableStatus(status) que reconozca "auto_retired"; usarlo para OCULTAR los controles de resolve/refute/accept de un finding no accionable; y badge propio de estado (junto al badge de status === "refuted" en :566) para que el usuario vea que fue auto-retirado sin romper el render. IMPORTANTE: los findings con status normal (open y los ya resueltos existentes) deben seguir comportandose EXACTAMENTE igual que hoy (no romper tests existentes); solo 'auto_retired' cambia.
B2 — BLOQUEO FALSO: contradiction-actions.tsx:337-338 hasHigh = findings.some(f => f.threat === "HIGH") sin mirar status -> como el HIGH auto_retired sigue llegando en R1, la seccion de cuarentena (:920-931, lintContradictionsActionsQuarantineNotice) se enciende con blocks vacio. Fix: hasHigh debe ignorar los findings 'auto_retired' (p.ej. f.threat === "HIGH" && !isNonActionableStatus(f.status)).

TESTS (jsdom, RED antes / GREEN despues, esperas deterministas, sin mockear metodos del client): un finding MEDIUM auto_retired no muestra botones de resolve/refute ni "Aceptar el finding"; un finding MEDIUM open SI los muestra (pin de regresion); un HIGH auto_retired con blocks vacio NO enciende la seccion de cuarentena / aviso; un HIGH open SI (pin de regresion); el badge/fila muestra el estado auto_retired. Reusar transporte que registra requests.
GATES: cd web && npm test x2 (baseline actual 35 files / 1223 pass / 0 fail) + npm run typecheck; cd server && npm run typecheck + focales + suite completa con PARIDAD de nombres de fallo vs 4ce12038. Si falta node_modules, symlink local ignorado y declaralo.
ODD: feature doc nueva odd/tasks/<slug>.md + linea del censo en server/test/feature-doc.test.ts en el MISMO commit + seccion "## Pair" (nota: solo consumidor; el contrato del backend e4ae36f7 ya trae status 'auto_retired') + close-out con SHAs reales.
Reporta: commits 40-char, diff stat, RED/GREEN crudo, counts, textos nuevos, y si el gate de :670/:701/:337 cambio de forma.

L2 (T1 closure, evidence): T1 implements S1-S4 in one slice (web surface + feature doc + census entry); T2 (close-out with real SHAs and verifier verdict) stays pending. RED before GREEN: focused web run showed 4 new tests failing (MEDIUM auto_retired offered the resolve/accept buttons, HIGH auto_retired lit the quarantine section with empty blocks, the auto-retired badge was absent, and `isNonActionableStatus` did not exist) while the two regression pins already passed. GREEN after implementation: focused `npx vitest run src/components/contradiction-actions.test.tsx src/lib/contradictions.test.ts` 2 files / 98 pass / 0 fail; `cd web && npm test` twice 35 files / 1229 pass / 0 fail (baseline 1223 + 6 new); `cd web && npm run typecheck` exit 0; `cd server && npm run typecheck` exit 0; `cd server && node --experimental-strip-types --test test/feature-doc.test.ts` 94 tests / 90 pass / 4 fail, the two new `auto-retired-non-actionable.md` tests pass and the 4 failures are the preexisting ones (`chat-mermaid-codeblocks.md` pending-header, the census diff, the legacy structural violations and the legacy exemption list); `cd server && npm test` 865 tests / 788 pass / 6 fail / 71 skipped with failing test names identical to the 4ce12038 baseline (863 / 786 / 6 / 71). New copy key `lintContradictionsActionsAutoRetiredBadge` ("auto-retirada"); new testid `contradiction-actions-auto-retired-badge` (does not reuse `contradiction-actions-refuted-badge`). Gate at :337 (`hasHigh`) changed from `finding.threat === "HIGH"` to `finding.threat === "HIGH" && !isNonActionableStatus(finding.status)`; gate at :670 extended with `&& !isNonActionableStatus(finding.status)` and still wraps the accept button, row states and the refute form (:701 sits inside the same block, so it inherits the gate). Convention: helper `isNonActionableStatus(status)` lives beside `CONTRADICTION_RESOLVE_STATUSES` in `web/src/lib/contradictions.ts` next to the new `CONTRADICTION_NON_ACTIONABLE_STATUSES` constant; `auto_retired` is NOT added to `CONTRADICTION_RESOLVE_STATUSES` (that array is the POST resolve body enum and its order is pinned); copy goes through an `ingest-texts.ts` key read via `ingestText`, no literal sentence at the call site; `## Pair` is written as bullets, never a table; the census line in `server/test/feature-doc.test.ts` lands in the same commit as the feature document, inserted alphabetically first and leaving every existing entry untouched.
