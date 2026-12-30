# Feature: recompile-mode

Let the web UI force a full recompilation from the ingest panel with a default-off toggle, pass
`mode=changed|all` through the BFF on both compile routes, and update the chat flow guidance so
`compile_wiki` and `compile_kg` are incremental by default and `mode:"all"` is used only on request.
`mode` is a passthrough of the engine contract agreed in parallel; this repository does not change
the engine contract.

Status: in progress
Branch: feat/recompile-mode
Base: main = 7386fbbfe7b20f231101a73277ee4a17e97e7bc5
Created: 2026-12-30
Requester: Manager (project assignment)

## Specs

S1 (UI control — verbatim). "UI "Recompilar todo" (web/src/components/IngestJobsPanel.tsx y web/src/lib/use-ingest.ts ~1712-1728): agregar control para forzar recompilacion completa (checkbox/toggle, p.ej. label "Force full recompilation (all)"), default OFF = changed. Con OFF: llamar compile wiki y compile-kg SIN mode (o mode=changed, equivalente) -> incremental default; con ON: pasar mode=all a AMBAS llamadas (compileStack -> POST /api/stacks/:stackId/compile?... y compileStackKg -> ruta BFF/motor compile-kg)."

S2 (BFF forwarding — verbatim). "VERIFICAR si el BFF reenvia query params: si NO, agregar forwarding de mode (validado changed|all) en las rutas BFF de compile wiki y compile-kg, con tests. Textos/testids nuevos + i18n si la convencion del repo lo pide."

S3 (Chat — verbatim). "CHAT: actualizar la descripcion de replace_document / guia del flujo: tras replace, compile_wiki y compile_kg van por default en changed (incremental); usar mode:"all" solo si el usuario pide recompilacion completa. compile_kg ya esta en MCP_WRITE_TOOLS, compile_wiki ya; SIN tools nuevas. Actualizar los pins de descripcion existentes (el test P9 de replace-document-tool / equivalente) y sus tests."

S4 (scope boundary — verbatim). "NO tocar el contrato del motor; mode es passthrough. El UI de compile-jobs (CompileJobView) no crea jobs: si no aplica, anotalo en el doc y no lo toques."

S5 (tests — verbatim). "Tests test-first: toggle default off -> sin mode (o changed) en ambas llamadas; on -> mode=all en ambas; forwarding del BFF si aplica (incl. valor invalido -> rechazo); descripcion del chat."

S6 (gates — verbatim). "GATES: server typecheck + focales + suite completa con PARIDAD de nombres de fallo vs 7386fbbf (base server 937 tests / 841 pass / 5 fail / 91 skip); web npm test x2 (base 40 files / 1341 pass / 0 fail) + web typecheck. node_modules por symlink local ignorado si falta."

S7 (ODD — verbatim). "ODD: odd/tasks/recompile-mode.md con ## Specs (S# con el pedido verbatim), ## Tasks (SHAs reales), ## Pair (consumidor; provider en curso) y ## Log; censo en server/test/feature-doc.test.ts en el MISMO commit que el doc. Commits por slice revisable, Conventional Commits, Risk line en cada commit (~400 lineas o menos)."

S8 (unit boundary — verbatim). "UNIT: feat/recompile-mode en AgentDocumentor, rama nueva off main 7386fbbfe7b20f231101a73277ee4a17e97e7bc5. TDD, sin push, sin amend, checkout primario intacto, nada escrito en llm-wiki-compiler (solo lectura)."

S9 (engine contract — verbatim). "CONTRATO ACORDADO CON EL MOTOR (en curso en paralelo): query/arg mode=changed|all, default changed; all = full forzado en wiki y KG. El motor agrega mode a compile_wiki, compile_kg y compile job, y pasa el default de compilacion a changed tambien en wiki."

S10 (report — verbatim). "REPORTA: branch, commits 40-char, diff stat, RED/GREEN crudo, gates y counts, suite y paridad, FAILED/SKIPPED/UNPROVEN y Risk."

## Pair

| Pair | Party | Contract |
| --- | --- | --- |
| Consumer | AgentDocumentor (this feature, branch `feat/recompile-mode`) | Web UI toggle + BFF forwarding + chat description treat `mode` as passthrough: `mode=changed\|all`, default `changed`; `all` is a forced full recompilation in wiki and KG. This repository does NOT touch the engine contract. |
| Provider | `llm-wiki-compiler` branch `feat/compile-mode-defaults` (in progress in parallel) | Agreed contract: query/arg `mode=changed\|all`, default `changed`; `all` = forced full recompilation in wiki and KG; the engine adds `mode` to `compile_wiki`, `compile_kg` and the compile job, and moves the wiki compilation default to `changed`. |

## Tasks

| ID | Task | Spec | Route | Commit |
| --- | --- | --- | --- | --- |
| T1 | Create odd/tasks/recompile-mode.md + feature-doc census entry (closed; evidence in L2) | S7 | gentle-ai-worker | pending close-out |
| T2 | Web UI force-full toggle + mode passthrough in compileStack/compileStackKg calls (tests first) | S1, S5 | gentle-ai-worker | pending close-out |
| T3 | BFF mode query forwarding for compile wiki/compile-kg routes if missing (tests first) | S2, S5 | gentle-ai-worker | pending close-out |
| T4 | Chat replace_document/flow-guide descriptions + pinned tests update (tests first) (closed; evidence in L3) | S3, S5 | gentle-ai-worker | pending close-out |
| T5 | Independent verification, gates evidence, CompileJobView note, and close-out doc with real SHAs | S4, S6, S10 | gentle-ai-worker | pending close-out |

## Log

L1 (requester request, verbatim).

Project assignment for branch feat/recompile-mode:

UNIT: feat/recompile-mode en AgentDocumentor, rama nueva off main 7386fbbfe7b20f231101a73277ee4a17e97e7bc5. TDD, sin push, sin amend, checkout primario intacto, nada escrito en llm-wiki-compiler (solo lectura).

CONTRATO ACORDADO CON EL MOTOR (en curso en paralelo): query/arg mode=changed|all, default changed; all = full forzado en wiki y KG. El motor agrega mode a compile_wiki, compile_kg y compile job, y pasa el default de compilacion a changed tambien en wiki.

ALCANCE AUTORIZADO:
1) UI "Recompilar todo" (web/src/components/IngestJobsPanel.tsx y web/src/lib/use-ingest.ts ~1712-1728): agregar control para forzar recompilacion completa (checkbox/toggle, p.ej. label "Force full recompilation (all)"), default OFF = changed. Con OFF: llamar compile wiki y compile-kg SIN mode (o mode=changed, equivalente) -> incremental default; con ON: pasar mode=all a AMBAS llamadas (compileStack -> POST /api/stacks/:stackId/compile?... y compileStackKg -> ruta BFF/motor compile-kg). VERIFICAR si el BFF reenvia query params: si NO, agregar forwarding de mode (validado changed|all) en las rutas BFF de compile wiki y compile-kg, con tests. Textos/testids nuevos + i18n si la convencion del repo lo pide.
2) CHAT: actualizar la descripcion de replace_document / guia del flujo: tras replace, compile_wiki y compile_kg van por default en changed (incremental); usar mode:"all" solo si el usuario pide recompilacion completa. compile_kg ya esta en MCP_WRITE_TOOLS, compile_wiki ya; SIN tools nuevas. Actualizar los pins de descripcion existentes (el test P9 de replace-document-tool / equivalente) y sus tests.
3) NO tocar el contrato del motor; mode es passthrough. El UI de compile-jobs (CompileJobView) no crea jobs: si no aplica, anotalo en el doc y no lo toques.
4) Tests test-first: toggle default off -> sin mode (o changed) en ambas llamadas; on -> mode=all en ambas; forwarding del BFF si aplica (incl. valor invalido -> rechazo); descripcion del chat.
5) GATES: server typecheck + focales + suite completa con PARIDAD de nombres de fallo vs 7386fbbf (base server 937 tests / 841 pass / 5 fail / 91 skip); web npm test x2 (base 40 files / 1341 pass / 0 fail) + web typecheck. node_modules por symlink local ignorado si falta.
6) ODD: odd/tasks/recompile-mode.md con ## Specs (S# con el pedido verbatim), ## Tasks (SHAs reales), ## Pair (consumidor; provider en curso) y ## Log; censo en server/test/feature-doc.test.ts en el MISMO commit que el doc. Commits por slice revisable, Conventional Commits, Risk line en cada commit (~400 lineas o menos).
REPORTA: branch, commits 40-char, diff stat, RED/GREEN crudo, gates y counts, suite y paridad, FAILED/SKIPPED/UNPROVEN y Risk.

L2 (T1 close-out, gentle-ai-worker). T1 closed from observed proof, covering S7 for this slice; slice boundary: feature document `odd/tasks/recompile-mode.md` (header, `## Specs` S1-S10 verbatim, `## Pair`, five-row `## Tasks` table, `## Log` L1) and its census entry in `server/test/feature-doc.test.ts` only (no source, no other document, no commit; all Commit cells stay `pending close-out` for the Lead's real SHA, T2-T5 stay pending and the header stays `Status: in progress`). Convention gate: read `/home/urgosxd/.pi/agent/skills/agentdocumentor-context/SKILL.md` plus recent documents `odd/tasks/chat-compile-kg.md`, `odd/tasks/chat-replace-document.md` and `server/test/feature-doc.test.ts`; shape matched to `chat-compile-kg.md` (header with Base line, `## Pair` table, five-column task table, `(closed; evidence in L2)` status marker in the Task cell while the Commit cell stays `pending close-out`). RED: `cd server && node --experimental-strip-types --test test/feature-doc.test.ts` (document written before the census entry) exited 1 with tests 106 / pass 102 / fail 4; `every task-shaped table is evaluated, so a new shape cannot slip in unread` rejected the new document with `+ 'recompile-mode.md'` in actual vs expected (beside the pre-existing `+ 'chat-mermaid-codeblocks.md'`), and the two per-document tests for `recompile-mode.md` already passed; raw log `/tmp/recompile-mode-t1-red.log`. GREEN: after adding `"recompile-mode.md"` to the sorted census literal array in `server/test/feature-doc.test.ts` (between `"prose-contradiction-ui.md"` and `"recompile-todo-honest-status.md"`), the same command exited 1 with tests 106 / pass 102 / fail 4; the census diff now names only the pre-existing `chat-mermaid-codeblocks.md` (`recompile-mode.md` is in both expected and actual), `recompile-mode.md` contributes zero `validateFeatureDoc` violations, and the four failing names (`chat-mermaid-codeblocks.md: the rows and the header agree about what is pending`, `every task-shaped table is evaluated, so a new shape cannot slip in unread`, `every feature document satisfies the structural rules it is subject to`, `the declared legacy exemption is exactly the corpus, in both directions`) are identical to the pre-change baseline (tests 104 / pass 100 / fail 4); raw log `/tmp/recompile-mode-t1-green.log`. Validation: `cd server && npm run typecheck` exited 0. Local ignored `server/node_modules` and `web/node_modules` symlinks point at `/home/urgosxd/Desktop/ofk/AgentDocumentor`; `git status --short` shows only the new document and the census edit. Next: T2 (web UI) onward; no push, no amend.

L3 (T4 close-out, gentle-ai-worker). T4 closed from observed proof, covering S3 and S5 for this slice; slice boundary: `server/src/pi/replace-document-tool.ts` DESCRIPTION string only (new sentence appended after every existing clause, none reworded), description pins in `server/test/replace-document-tool.test.ts` and `server/test/replace-document-tool.probe.test.ts` (P9), and this T4 row plus this L3 entry; no other file, no new tools, no MCP_WRITE_TOOLS or grant-test change, no commit (Commit stays `pending close-out` for the Lead's real SHA). Convention: append-only clause in the single DESCRIPTION constant (existing flow sentence kept byte-identical; new sentence `Both compile_wiki and compile_kg default to mode "changed" (incremental); pass mode:"all" only when the user asks for a full recompilation.`); one pin per new clause in both test files (4 regexes in `replace-document-tool.test.ts`, 2 exact substrings in probe P9); all existing pins and absence assertions untouched; `MCP_WRITE_TOOLS` untouched. RED (pins added before DESCRIPTION): `cd server && node --experimental-strip-types --test test/replace-document-tool.test.ts test/replace-document-tool.probe.test.ts` exited 1 with tests 18 / pass 16 / fail 2 / skipped 0; failures `not ok 9 - P9 description carries every S17 clause (S3/S17)` (`description missing: default to mode "changed" (incremental)`) and `not ok 18 - the description states the two-step flow, the wikiSource meanings, retiredEdges and the compile_wiki + compile_kg post-replacement flow (S2/S3/S17)` (`says compile_wiki and compile_kg default to mode "changed"`), existing pins passing. GREEN (after DESCRIPTION edit): same command exited 0 with tests 18 / pass 18 / fail 0 / skipped 0. Validation: `cd server && npm run typecheck` exited 0. No push, no amend. Verifier probe P10 was added to `server/test/replace-document-tool.probe.test.ts` (description ends verbatim with the append-only guidance, exact length 1579, `MCP_WRITE_TOOLS` allowlist unchanged and `replace_document` still not an MCP grant), and the focused run `cd server && node --experimental-strip-types --test test/replace-document-tool.test.ts test/replace-document-tool.probe.test.ts` exited 0 with tests 19 / pass 19 / fail 0 / skipped 0.
