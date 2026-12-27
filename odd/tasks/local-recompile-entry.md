# Feature: local-recompile-entry

«Recompilar todo» must show up as ONE local, ephemeral entry inside the same list that renders the server's ingest jobs: there while its four steps run, still there after the 5 s list refresh, and settled with the honest per-step outcome already implemented — reusing that logic, inventing no server job id and changing no wire.

Status: in progress
Branch: feat/local-recompile-entry
Base: main = f647708026a0fd86246df5e0df39f4b1d21d3afd
Created: 2026-12-27
Requester: Manager (project assignment)

## Specs

S1 (entry in the same list, verbatim). "1) En IngestJobsPanel/use-ingest: al disparar «Recompilar todo», insertar UNA entrada local en la MISMA lista que los jobs del server: (a) aparece de inmediato mientras corre con estado por paso (wiki / compile-kg / lint-kg / lint corpus) y (b) al terminar queda con el estado/resumen honesto ya implementado (ok/warning/skipped/unknown/failed/busy, counts reales, reasons) — REUSAR recompileOutcomes/recompileSummaryText, no duplicar logica."

S2 (polling survival, verbatim). "2) Que sobreviva al polling de 5 s de refreshList: la lista viene del server, asi que mergear la entrada local FUERA de setJobs (derivada, no pisada por el refresh). Clave estable p.ej. local:recompile:<stackId>; una por stack; si se clickea de nuevo -> actualizar la misma entrada (no duplicar)."

S3 (ephemeral + visual mark, verbatim). "3) Efimera en memoria: no persiste tras reload, no inventa contrato ni job id de servidor; marcar visualmente que es local («Recompilar todo», sin id de job o con indicador discreto) y que no es un job de ingesta. Sin ruido extra: una fila; no agregar toast nuevo si ya hay resumen en la fila del documento."

S4 (tests, verbatim). "4) TESTS jsdom que violan el bug: la entrada aparece al iniciar; se mantiene tras un refresh de lista del server (simular GET /ingest/jobs que no la trae); se actualiza al terminar con ok y con skipped/failed; no se duplica con doble click; no se persiste (reload natural la pierde); con busy tambien se refleja. RED antes / GREEN despues, esperas deterministas, sin mockear metodos del client (transporte que registra requests)."

S5 (gates, verbatim). "GATES: cd web && npm test x2 (baseline actual 35 files / 1206 pass / 0 fail) + npm run typecheck; cd server && npm run typecheck + focales + suite completa con PARIDAD de nombres de fallo vs f6477080. Si falta node_modules, symlinks/copia ignorada y declaralo."

S6 (ODD, verbatim). "ODD: nueva feature doc odd/tasks/<slug>.md + linea del censo en server/test/feature-doc.test.ts en el MISMO commit + seccion "## Pair" (nota: solo consumidor, sin cambio de contrato) + close-out con Status done y SHAs reales."

S7 (constraints, verbatim from the assignment). "Base: AgentDocumentor main f647708026a0fd86246df5e0df39f4b1d21d3afd (tu worktree ya esta ahi). Sin push, sin amend, checkout primario intacto, nada en llm-wiki-compiler/test-wiki-agent/core/par/evidence."

S8 (Lead technical decision resolving the "p.ej." of S2; NOT a new user requirement). "Clave exacta de la entrada local: local:recompile:<stackId>. El stackId es el stack objetivo capturado en el momento del click (el mismo valor que recompileDocument ya calcula), no el resolvedStackId del render, de modo que cambiar de stack no reetiqueta una corrida. La entrada local NO es un IngestJob: es una union local discriminada (fila de servidor vs entrada local de recompilacion) para que no sea seguible con follow() ni muestre id de job de servidor; el estado vacio (noJobs) se decide por la longitud de la lista fusionada; mostRecentlyUpdatedRunning sigue recibiendo solo los jobs del server; la entrada se deriva en el hook (fuera de setJobs) y el panel la renderiza reutilizando DocumentRecompileOutcome, documentRecompileStepText y recompileSummaryText, con los mismos data-recompile-* y la regla de role status solo para ok limpio. Una entrada por stack en un mapa en memoria; nuevo click actualiza la misma entrada; ningun almacenamiento persistente."

## Pair

Consumer-only note. This repository is the consumer (the AgentDocumentor UI) and nothing here crosses repositories: no contract change, no new endpoint, no new field on the wire, and no change to what the ingest service is asked for. The local entry is a purely derived view over the already-shipped 4-step «Recompilar todo» sequence.

- **No contract change**: `GET /ingest/jobs?stackId=` keeps returning server jobs only; the local entry is never sent to the server and never stored, and no endpoint or payload field is added.
- **Not an ingest job**: the local entry is a local discriminated union (server row vs local recompile entry), not an `IngestJob` — it is not followable through `follow()` and carries no server job id.
- **Key and identity**: `local:recompile:<stackId>`, with the `stackId` captured at click time (the one `recompileDocument` already computes), so switching stack in the panel does not relabel a run already in flight. One entry per stack in an in-memory map; a second click updates the same entry.
- **Derived, never stored**: merged outside `setJobs`, so the 5 s `refreshList` polling cannot overwrite it; it is ephemeral — a reload loses it by construction.
- **Reuse, not duplication**: the row renders `DocumentRecompileOutcome`, `documentRecompileStepText` and `recompileSummaryText` with the same `data-recompile-*` attributes and the `role="status"` rule for a clean `ok` only.

## Tasks

| ID | Task | Spec | Route | Commit |
| --- | --- | --- | --- | --- |
| T1 | Feature document `odd/tasks/local-recompile-entry.md` with its `## Pair` note and its census entry in `server/test/feature-doc.test.ts`, in the same commit | S6, S7 | gentle-ai-worker | pending close-out |
| T2 | Derived local ephemeral «Recompilar todo» entry in `use-ingest`/`IngestJobsPanel`, reuse of `recompileOutcomes`/`recompileSummaryText`, copy in `ingest-texts.ts` and jsdom tests | S1, S2, S3, S4, S8 | gentle-ai-worker | pending |
| T3 | Verification gates: web `npm test` twice plus typecheck, server typecheck, focal tests and the full suite with failure-name parity against f6477080 | S5 | gentle-ai-verify | pending |
| T4 | Docs-only close-out: header `Status done`, real Commit SHAs, Log evidence | S6 | gentle-ai-worker | pending |

## Log

L1 (requester's original request, verbatim):

Project assignment for branch feat/local-recompile-entry:

UNIT: ENTRADA LOCAL/EFIMERA de «Recompilar todo» en la lista de jobs/compilaciones — SOLO UI, sin tocar backend. Base: AgentDocumentor main f647708026a0fd86246df5e0df39f4b1d21d3afd (tu worktree ya esta ahi). Sin push, sin amend, checkout primario intacto, nada en llm-wiki-compiler/test-wiki-agent/core/par/evidence.

CONTEXTO MEDIDO: la lista de IngestJobsPanel.tsx lee GET /ingest/jobs?stackId= (use-ingest.ts refreshList :909-923, polling 5 s :937-944, listLive default false :761) y solo trae jobs del server. «Recompilar todo» (use-ingest.ts:1182-1268 recompileDocument) hace 4 POST sincronicos sin crear job; su resultado vive en la fila del documento (data-recompile-state, data-recompile-step/-state, data-recompile-summary; estado en recompilingIds :805 / recompileOutcomes :806; resumen con recompileSummaryText en ingest-texts.ts).

HACER:
1) En IngestJobsPanel/use-ingest: al disparar «Recompilar todo», insertar UNA entrada local en la MISMA lista que los jobs del server: (a) aparece de inmediato mientras corre con estado por paso (wiki / compile-kg / lint-kg / lint corpus) y (b) al terminar queda con el estado/resumen honesto ya implementado (ok/warning/skipped/unknown/failed/busy, counts reales, reasons) — REUSAR recompileOutcomes/recompileSummaryText, no duplicar logica.
2) Que sobreviva al polling de 5 s de refreshList: la lista viene del server, asi que mergear la entrada local FUERA de setJobs (derivada, no pisada por el refresh). Clave estable p.ej. local:recompile:<stackId>; una por stack; si se clickea de nuevo -> actualizar la misma entrada (no duplicar).
3) Efimera en memoria: no persiste tras reload, no inventa contrato ni job id de servidor; marcar visualmente que es local («Recompilar todo», sin id de job o con indicador discreto) y que no es un job de ingesta. Sin ruido extra: una fila; no agregar toast nuevo si ya hay resumen en la fila del documento.
4) TESTS jsdom que violan el bug: la entrada aparece al iniciar; se mantiene tras un refresh de lista del server (simular GET /ingest/jobs que no la trae); se actualiza al terminar con ok y con skipped/failed; no se duplica con doble click; no se persiste (reload natural la pierde); con busy tambien se refleja. RED antes / GREEN despues, esperas deterministas, sin mockear metodos del client (transporte que registra requests).
GATES: cd web && npm test x2 (baseline actual 35 files / 1206 pass / 0 fail) + npm run typecheck; cd server && npm run typecheck + focales + suite completa con PARIDAD de nombres de fallo vs f6477080. Si falta node_modules, symlinks/copia ignorada y declaralo.
ODD: nueva feature doc odd/tasks/<slug>.md + linea del censo en server/test/feature-doc.test.ts en el MISMO commit + seccion "## Pair" (nota: solo consumidor, sin cambio de contrato) + close-out con Status done y SHAs reales.
Reporta: commits 40-char, diff stat, RED/GREEN crudo, counts, la clave/semantica exacta de la entrada local y los textos nuevos.

L2 (T1 evidence, gentle-ai-worker; slice boundary: T1 only — the new feature document plus its census entry in `server/test/feature-doc.test.ts`; no source, no copy, no tests beyond the census line; no commit, so the T1 cell reads `pending close-out` and T2/T3/T4 stay as they were):

- Created `odd/tasks/local-recompile-entry.md` from the assignment: header (`Status: in progress`, `Branch: feat/local-recompile-entry`, `Base: main = f647708026a0fd86246df5e0df39f4b1d21d3afd`, `Created: 2026-12-27`, `Requester: Manager (project assignment)`), `## Specs` S1-S8 quoted verbatim (S8 is the Lead technical decision resolving the «p.ej.» of S2, labelled as not a new user requirement), the consumer-only `## Pair` note written as bullets (never a table, so the sentinel's task-table detector cannot read a Pair row as a task row), `## Tasks` T1-T4 in the required five-column shape, and `## Log` with L1 verbatim.
- RED before the census edit: `cd server && node --experimental-strip-types --test test/feature-doc.test.ts` -> exit 1, `# tests 92 / # pass 88 / # fail 4`; the census assertion (`every task-shaped table is evaluated, so a new shape cannot slip in unread`) printed `+ 'local-recompile-entry.md',` inside the `actual` sorted set between `ingest-operator-controls.md` and `mcp-list-pages.md`, i.e. the new document carried task rows undeclared.
- GREEN after the census edit: added `"local-recompile-entry.md",` to the literal declared census array in `server/test/feature-doc.test.ts`, alphabetically between `"ingest-operator-controls.md"` and `"mcp-list-pages.md"`; one-line targeted edit, nothing else in the file touched (`git diff --stat` -> `server/test/feature-doc.test.ts | 1 +`). Re-run -> exit 1, `# tests 92 / # pass 88 / # fail 4`; `local-recompile-entry.md` now appears in BOTH the expected and the actual census lists (the only remaining diff is the pre-existing `chat-mermaid-codeblocks.md`), and both per-document checks for the new document pass: `ok 35 - local-recompile-entry.md: no task with a commit is still pending` and `ok 36 - local-recompile-entry.md: the rows and the header agree about what is pending`.
- Failure-name parity against base `f647708026a0fd86246df5e0df39f4b1d21d3afd`: exported `server/package.json`, `server/test/feature-doc.test.ts` and `odd/` with `git archive` into a scratch dir and ran the same command there -> exit 1, `# tests 90 / # pass 86 / # fail 4` with the IDENTICAL four failure names: `chat-mermaid-codeblocks.md: the rows and the header agree about what is pending`, `every task-shaped table is evaluated, so a new shape cannot slip in unread`, `every feature document satisfies the structural rules it is subject to`, `the declared legacy exemption is exactly the corpus, in both directions`. They are pre-existing and were not touched; the two extra tests in the worktree run (92 vs 90) are the two per-document checks for the new document, both green.
- `feature-doc.test.ts` needs none of `node_modules` (node builtins only), so no provision was made or needed; nothing under `web/` or `server/src` was touched. No commit made; no push, no amend, primary checkout untouched, nothing under `llm-wiki-compiler/test-wiki-agent/core/par/evidence`. Skill resolution: `paths-injected` (the mandatory `/home/urgosxd/.pi/agent/skills/agentdocumentor-context/SKILL.md` and its `references/repo-facts.md` were read before repository work; the skill supplied the feature-document structure, the sentinel census rule and the `node --experimental-strip-types --test` runner used here, and its line numbers were verified against this working tree at `f6477080`).
- Scratch paths left outside the worktree: `/tmp/t1-local-base-vNz8` (base export), `/tmp/t1-local-red.log`, `/tmp/t1-local-green.log`, `/tmp/t1-local-base.log`.

Convention: three Lead decisions carried by this task, recorded here as the convention for this feature — (a) a new feature document that carries task rows is added to the literal declared census array in `server/test/feature-doc.test.ts` in its alphabetical position in the same commit as the document (the array is a declaration, never a count); (b) the local recompile entry's key is exactly `local:recompile:<stackId>` with the `stackId` captured at click time, derived outside `setJobs`, and the entry is a local discriminated union rather than an `IngestJob`, so it is not followable and carries no server job id; (c) a feature document's `## Pair` note is written as bullets, never as a table, so the sentinel cannot misread it as task rows.
