# Feature: recompile-todo-honest-status

«Recompilar todo» must show the real per-step outcome: parse the real compile-kg and wiki compile 200 bodies tolerantly, derive honest per-step states (ok / warning / skipped / unknown / failed / busy) and a final summary that never paints a skipped-all step as green ok.

Status: in progress
Branch: fix/recompile-todo-honest-status
Base: main = d2d34ad6b1108f1ce9e8e9ab81e74b299776d8b0
Created: 2026-12-27
Requester: Manager (project assignment)

## Specs

S1 (KG body parse, verbatim from the assignment). "el backend agregara documents[].reason?: string cuando status='skipped', p.ej. "no_chunks"; el consumidor va con stub tests" and "· PARSEAR el body real de compile-kg: {stackId, documents:[{documentId, filename, status:'compiled'|'skipped'|'failed', reason?, findingsCreated?, edgesRetired?, concepts?, durationMs?, error?}], totals:{documents, compiled, skipped, failed, findingsCreated, durationMs}}, TOLERANTE (sin body o no parseable -> estado desconocido, no inventar)."

S2 (wiki body parse, verbatim). "· PARSEAR el body real del compile wiki (/stacks/:stackId/compile): CompileResult {compiled, skipped, deleted, concepts, pages, errors, busy?, removedPages?} + dimensions[{wiki,kg}]; mostrar counts reales y errors[]."

S3 (per-step semantics, verbatim). "· SEMANTICA POR PASO: WIKI ok si 200 pero mostrar compiled/skipped/deleted y errors[]; skipped por unchanged es esperado; errors[] no vacio -> warning «con errores (N)», NO ok-limpio. KG ok SOLO si compiled>0 y failed===0; skipped>0 -> mostrar «N documentos skipped (reason)»; compiled===0 con documents>0 -> skipped/atencion (NO ok); failed>0 -> fallo con detalle. LINTS como esten hoy."

S4 (final summary, verbatim). "· RESUMEN FINAL del boton con el estado real: nada de 4 ok verdes si un paso quedo skipped-all (p.ej. «wiki ok · kg sin compilar (N skipped) · lints ok»)."

S5 (copy and continuity, verbatim). "· Textos en web/src/lib/ingest-texts.ts. Mantener 409 busy (aborta y muestra) y refresco de findings."

S6 (tests, verbatim). "· TESTS jsdom: KG todo skipped con reason; KG compila 1; wiki compiled 0/skipped 1; wiki con errors[]; parcial con failed>0; body ausente/no parseable. RED/GREEN, esperas deterministas."

S7 (gates, verbatim). "GATES: cd web && npm test x2 (baseline 35 files / 1173 pass / 0 fail) + typecheck; cd server && npm run typecheck + focales + suite completa con PARIDAD de nombres de fallo vs d2d34ad6. Faltando node_modules: symlinks/copia ignorada y declaralo."

S8 (ODD, verbatim). "ODD: feature doc nueva odd/tasks/<slug>.md + censo en el MISMO commit + "## Pair" con el ADDENDUM del contrato (documents[].reason + semantica de estados que espera el consumidor)."

S9 (repo constraints, verbatim from the assignment). "Sin push, sin amend, checkout primario intacto, nada en llm-wiki-compiler/test-wiki-agent/core/par/evidence."

## Pair

Addendum to the contract agreed between Managers in `odd/tasks/recompile-todo.md` (`## Pair`): the consumer (this repository, AgentDocumentor) half. The backend (KG service, `llm-wiki-compiler`) implements and records its own half; nothing here crosses repositories.

- **Backend field added to `POST /stacks/:stackId/compile-kg` `200`**: every `documents[]` entry MAY carry `reason?: string` when `status` is `skipped`, e.g. `"no_chunks"`. The consumer reads it tolerantly (non-blank string verbatim; an absent or unreadable `reason` is never invented) and shows it as «N documentos skipped (reason)».
- **States the consumer expects from `POST /stacks/:stackId/compile-kg` `200`**:
  - `compiled > 0` and `failed === 0` -> ok; when `skipped > 0` the skipped count and each `reason` are still shown.
  - `skipped > 0` -> shown as «N documentos skipped (reason)» (still ok only when `compiled > 0`).
  - `compiled === 0` with `documents > 0` -> skipped/attention, never ok.
  - `failed > 0` -> failure with detail (counts and the failed documents' `error`/`reason` when readable).
  - `200` whose body is absent, not parseable, or carries no readable `totals`/`documents` -> estado desconocido, never ok, never invented counts.
- **States the consumer expects from the wiki compile `POST /stacks/:stackId/compile` `200`** (`{...CompileResult, dimensions}`): `errors[]` non-empty -> warning «con errores (N)», never clean ok; otherwise ok showing the real `compiled`/`skipped`/`deleted` counts (a `skipped` by unchanged is expected and is not an error). `dimensions` is tolerated both as the array `[{wiki, kg}]` and as the legacy object `{source}`; an unreadable shape is ignored, never invented.
- **What does not change**: `409 busy` still aborts the sequence and is shown; the findings refresh still runs when the sequence settles; the two lint steps keep their current behaviour.

## Tasks

| ID | Task | Spec | Route | Commit |
| --- | --- | --- | --- | --- |
| T1 | Feature document `odd/tasks/recompile-todo-honest-status.md` with its `## Pair` addendum and its census entry in `server/test/feature-doc.test.ts`, in the same commit | S8, S9 | gentle-ai-worker | pending close-out |
| T2 | Tolerant compile-kg and wiki body readers, honest per-step semantics, final summary text and jsdom tests | S1, S2, S3, S4, S5, S6, S9 | gentle-ai-worker | pending |
| T3 | Final gates: web `npm test` twice plus `npm run typecheck`, server typecheck, focal tests and the full suite with failure-name parity against d2d34ad6 | S7 | gentle-ai-verify | pending |

## Log

L1 (requester's original request, verbatim):

Project assignment for branch fix/recompile-todo-honest-status:

UNIT: «Recompilar todo» MIENTE en el estado por paso — confirmar con file:line y arreglar. Base: main d2d34ad6b1108f1ce9e8e9ab81e74b299776d8b0 (tu worktree ya esta ahi). Sin push, sin amend, checkout primario intacto, nada en llm-wiki-compiler/test-wiki-agent/core/par/evidence.

PASO 1 — CONFIRMAR (file:line, antes de tocar):
(1) web/src/lib/api.ts compileStackKg NO lee el cuerpo de la respuesta de compile-kg (hay un comentario que lo declara a proposito) y la UI pinta cualquier 2xx como «ok»: el status 'skipped' de KG se ve como exito;
(2) para el paso wiki la UI solo busca source.status/source.chunks en la respuesta, campos que /api/compile NO trae, y no muestra compiled:0/skipped:1;
(3) resultado: 4 pasos «ok» aunque wiki no compilo nada y KG se salto todo.
Confirmar o desmentir cada punto con :linea y dar veredicto.

PASO 2 — FIX (el backend agregara documents[].reason?: string cuando status='skipped', p.ej. "no_chunks"; el consumidor va con stub tests):
· PARSEAR el body real de compile-kg: {stackId, documents:[{documentId, filename, status:'compiled'|'skipped'|'failed', reason?, findingsCreated?, edgesRetired?, concepts?, durationMs?, error?}], totals:{documents, compiled, skipped, failed, findingsCreated, durationMs}}, TOLERANTE (sin body o no parseable -> estado desconocido, no inventar).
· PARSEAR el body real del compile wiki (/stacks/:stackId/compile): CompileResult {compiled, skipped, deleted, concepts, pages, errors, busy?, removedPages?} + dimensions[{wiki,kg}]; mostrar counts reales y errors[].
· SEMANTICA POR PASO: WIKI ok si 200 pero mostrar compiled/skipped/deleted y errors[]; skipped por unchanged es esperado; errors[] no vacio -> warning «con errores (N)», NO ok-limpio. KG ok SOLO si compiled>0 y failed===0; skipped>0 -> mostrar «N documentos skipped (reason)»; compiled===0 con documents>0 -> skipped/atencion (NO ok); failed>0 -> fallo con detalle. LINTS como esten hoy.
· RESUMEN FINAL del boton con el estado real: nada de 4 ok verdes si un paso quedo skipped-all (p.ej. «wiki ok · kg sin compilar (N skipped) · lints ok»).
· Textos en web/src/lib/ingest-texts.ts. Mantener 409 busy (aborta y muestra) y refresco de findings.
· TESTS jsdom: KG todo skipped con reason; KG compila 1; wiki compiled 0/skipped 1; wiki con errors[]; parcial con failed>0; body ausente/no parseable. RED/GREEN, esperas deterministas.
GATES: cd web && npm test x2 (baseline 35 files / 1173 pass / 0 fail) + typecheck; cd server && npm run typecheck + focales + suite completa con PARIDAD de nombres de fallo vs d2d34ad6. Faltando node_modules: symlinks/copia ignorada y declaralo.
ODD: feature doc nueva odd/tasks/<slug>.md + censo en el MISMO commit + "## Pair" con el ADDENDUM del contrato (documents[].reason + semantica de estados que espera el consumidor).
Reporta: veredicto paso 1 con file:line, commits 40-char, diff stat, RED/GREEN crudo, counts y la semantica exacta por paso.

L2 (T1 evidence, gentle-ai-worker, slice boundary: T1 only — the new feature document plus its census entry in `server/test/feature-doc.test.ts`; no source, no copy, no tests beyond the census line; no commit, so the T1 cell reads `pending close-out` and T2/T3 stay as they were):

- Created `odd/tasks/recompile-todo-honest-status.md` verbatim from the assignment: header (`Status: in progress`, `Branch: fix/recompile-todo-honest-status`, `Base: main = d2d34ad6b1108f1ce9e8e9ab81e74b299776d8b0`), `## Specs` S1-S9, the `## Pair` addendum written as bullets (never a table, so the sentinel's task-table detector does not mistake a Pair row for a task row), `## Tasks` T1-T3, and `## Log` with L1 verbatim.
- RED before the census edit: `cd server && node --experimental-strip-types --test test/feature-doc.test.ts` -> exit 1, `# tests 90 / # pass 86 / # fail 4`; the census assertion (test 84, `every task-shaped table is evaluated, so a new shape cannot slip in unread`) reported `+ 'recompile-todo-honest-status.md'` as an undeclared document carrying task rows, in the `actual` sorted set at index 17.
- GREEN after the census edit: added `"recompile-todo-honest-status.md",` to the declared census array in `server/test/feature-doc.test.ts`, alphabetically between `"prod-hardening.md"` and `"recompile-todo.md"` (`'-'` 0x2D sorts before `'.'` 0x2E); targeted edit, nothing else in the file touched. Re-run -> exit 1, `# tests 90 / # pass 86 / # fail 4`; the census diff no longer lists `recompile-todo-honest-status.md` as undeclared (the only remaining diff is the pre-existing `chat-mermaid-codeblocks.md`), and both per-document checks for the new document pass: test 53 `recompile-todo-honest-status.md: no task with a commit is still pending` ok, test 54 `recompile-todo-honest-status.md: the rows and the header agree about what is pending` ok.
- The 4 remaining failures in that file are pre-existing and untouched, confirmed at base `d2d34ad6b1108f1ce9e8e9ab81e74b299776d8b0` in a scratch `git archive` export into `/tmp/t1-base-1UKm` (`# tests 88 / # pass 84 / # fail 4`) with the identical four test names: `chat-mermaid-codeblocks.md: the rows and the header agree about what is pending`, `every task-shaped table is evaluated, so a new shape cannot slip in unread`, `every feature document satisfies the structural rules it is subject to`, `the declared legacy exemption is exactly the corpus, in both directions`.
- Skill resolution: `paths-injected` — the mandatory `/home/urgosxd/.pi/agent/skills/agentdocumentor-context/SKILL.md` was read before repository work, and it is the source of the feature-document structure, the sentinel census rule and the `node --experimental-strip-types --test` runner used here.
- Scratch dirs left outside the worktree: `/tmp/t1-base-1UKm`, `/tmp/t1-red.log`, `/tmp/t1-green.log`, `/tmp/t1-base.log`. No `node_modules` touched or needed (`feature-doc.test.ts` uses node builtins only). No commit made; no push, no amend, primary checkout untouched, nothing under `llm-wiki-compiler/test-wiki-agent/core/par/evidence`.

Convention: two Lead decisions carried by this task, recorded here as the convention for this and later feature documents in this feature — (a) a new feature document that carries task rows is added to the literal declared census array in `server/test/feature-doc.test.ts` in its alphabetical position in the same commit as the document (the array is a declaration, never a count; `'-'` sorts before `'.'`, so `recompile-todo-honest-status.md` sits between `prod-hardening.md` and `recompile-todo.md`), and (b) a feature document's header says `Status: in progress` exactly while any task row still reads `pending`, so the sentinel's rows-versus-header agreement check stays green at every slice boundary rather than only at close-out.
