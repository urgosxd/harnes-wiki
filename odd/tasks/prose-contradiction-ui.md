# Feature: prose-contradiction-ui

UI de prosa (consumidor) en AgentDocumentor: el DTO `ContradictionFinding` suma `prose?`, el reader y el espejo del server copian `prose` completo, y la UI muestra la procedencia de prosa (chip + page:line, claim, citation, fragment). Sin botón "auditar prosa" y sin llamar al endpoint de auditoría.

Status: in progress
Branch: feat/prose-contradiction-ui
Base: main = 54687962061f2cfcaf3ce2e01b5df7e50e42337a
Created: 2026-12-28
Requester: Manager (project assignment)

## Specs

S1 (verificacion de contrato, provider). "PASO 0 read-only en /home/urgosxd/Desktop/ofk/llm-wiki-compiler (rama feat/prose-contradiction db2e29ca y/o main): verificar DTO prose en packages/llmwiki-kg/ts/src/core/lint/contradiction-store.ts, docs/kg-mcp.md:803-906, docs/mcp-payload-pins.md:646-669. Confirmar keys de prose (documentId?, page?, line?, claim?, citation?, fragment?), tipos, que viaja al final y solo si no es null, rule "prose-contradiction", class "prose", tier "provider-judgement", threat MEDIUM, classification "contradicted", severityBand "moderate", status "reported", findingId kgf:<16hex>, affectedRelationshipIds [], refutedRelationshipIds []. Copiar sin inventar, reportar divergencias."

S2 (DTO web). "1) web/src/lib/contradictions.ts: agregar prose? al DTO ContradictionFinding (6 campos opcionales con tipos)."

S3 (reader + espejo server). "2) reader readContradictionFinding (contradictions.ts ~:362-414) y tipo espejo server/src/ingest/client.ts ~:123-142: copiar prose COMPLETO (el reader copia solo keys declaradas, no hace spread)."

S4 (render de procedencia). "3) web/src/components/contradiction-actions.tsx (:607-686): render de procedencia cuando rule === "prose-contradiction" o prose != null: chip "wiki"/prosa + page:line, claim, citation, fragment. Sin tocar isNonActionableStatus, hasHigh, cuarentena, forma del GET. Botones actuales (resolve 7 statuses, accept) ya funcionan sobre prosa; refute ya compatible."

S5 (prohibicion). "PROHIBIDO: boton "auditar prosa" o llamar POST /stacks/:id/contradictions/prose-audit."

S6 (tests test-first). "4) TESTS test-first (jsdom, RED->GREEN): reader conserva prose y descarta keys desconocidas; render muestra procedencia SOLO en prosa y no en KG; test de forma con JSON ejemplo del contrato (21 keys + prose al final); pins api.test.ts y contradiction-actions.test.tsx verdes."

S7 (gates). "5) GATES: web npm test x2 (baseline 35/1233/0) + web typecheck; server typecheck + focales + suite completa con paridad de nombres de fallo vs 54687962. node_modules por symlink local ignorado si falta."

S8 (ODD). "6) ODD: feature doc nueva + censo en server/test/feature-doc.test.ts en el mismo commit + "## Pair" (provider db2e29ca) + close-out."

## Pair

Contrato acordado entre Managers: lo que el CONSUMIDOR (este repositorio, AgentDocumentor) espera del BACKEND (KG service, llm-wiki-compiler, provider `db2e29ca`). La mitad del backend vive en su repositorio; nada de aquí cruza repositorios. Si el backend responde distinto de este contrato, el consumidor para y le propone el cambio al Manager.

Verificado read-only contra el provider `db2e29ca` (main de llm-wiki-compiler):

- DTO `prose` (packages/llmwiki-kg/ts/src/core/lint/contradiction-store.ts:195-215, 400-403): objeto opcional con 6 keys opcionales:
  - `documentId?: string | null`
  - `page?: string`
  - `line?: number` (1-based)
  - `claim?: string`
  - `citation?: string`
  - `fragment?: string`
- El campo `prose` viaja al final del finding (después de `refutedRelationshipIds`) y solo cuando el valor guardado no es null (docs/kg-mcp.md:828-835; docs/mcp-payload-pins.md:646-669).
- Keys del finding (21) en orden: stackId, findingId, rule, threat, tier, class, subject, message, confidence, classification, severityBand, explanation, evidenceFingerprint, status, resolvedAt, runs, firstSeenAt, lastSeenAt, documentId, affectedRelationshipIds, refutedRelationshipIds; y luego `prose`.
- Constantes de un finding de prosa: rule "prose-contradiction", class "prose", tier "provider-judgement", threat "MEDIUM", classification "contradicted", severityBand "moderate", status "reported", findingId "kgf:<16hex>", affectedRelationshipIds [], refutedRelationshipIds [].
- Ejemplo de `prose` (t4-probe.test.ts:302-304): {"documentId":null,"page":"policy","line":3,"claim":"La regla se cumple.","citation":"notes.md:4-5","fragment":"linea uno\nlinea dos"}
- PROHIBIDO en el consumidor: botón "auditar prosa" o llamar `POST /stacks/:id/contradictions/prose-audit`.

## Tasks

| ID | Task | Spec | Route | Commit |
| --- | --- | --- | --- | --- |
| T1 | Feature document `odd/tasks/prose-contradiction-ui.md` with `## Pair` and its census entry in `server/test/feature-doc.test.ts` | S8 | gentle-ai-worker | pending close-out |
| T2 | `prose?` in web DTO, full `prose` copy in `readContradictionFinding` and server mirror type, provenance render for prose findings in `contradiction-actions.tsx`, plus test-first tests (reader keeps prose and drops unknown keys; render shows provenance only for prose, not KG; 21-key + prose-last contract shape) | S1, S2, S3, S4, S5, S6 | gentle-ai-worker | pending close-out |
| T3 | Final gates: web `npm test` twice (baseline 35/1233/0), web typecheck, server typecheck, focal tests, full suite with failure-name parity vs 54687962 | S7 | gentle-ai-verify | pending |
| T4 | Close-out: fill every Commit cell and record verifier verdict, checks and final commit in `## Log` | S8 | gentle-ai-worker | pending |

## Log

L1 (requester, verbatim):

    Project assignment for branch feat/prose-contradiction-ui:

    UNIT de UI de prosa (consumidor) en AgentDocumentor, rama nueva off main 54687962061f2cfcaf3ce2e01b5df7e50e42337a. Sin push, sin amend, checkout primario intacto, nada en llm-wiki-compiler/test-wiki-agent/pairs/evidence.

    PASO 0 read-only en /home/urgosxd/Desktop/ofk/llm-wiki-compiler (rama feat/prose-contradiction db2e29ca y/o main): verificar DTO prose en packages/llmwiki-kg/ts/src/core/lint/contradiction-store.ts, docs/kg-mcp.md:803-906, docs/mcp-payload-pins.md:646-669. Confirmar keys de prose (documentId?, page?, line?, claim?, citation?, fragment?), tipos, que viaja al final y solo si no es null, rule "prose-contradiction", class "prose", tier "provider-judgement", threat MEDIUM, classification "contradicted", severityBand "moderate", status "reported", findingId kgf:<16hex>, affectedRelationshipIds [], refutedRelationshipIds []. Copiar sin inventar, reportar divergencias.

    ALCANCE:
    1) web/src/lib/contradictions.ts: agregar prose? al DTO ContradictionFinding (6 campos opcionales con tipos).
    2) reader readContradictionFinding (contradictions.ts ~:362-414) y tipo espejo server/src/ingest/client.ts ~:123-142: copiar prose COMPLETO (el reader copia solo keys declaradas, no hace spread).
    3) web/src/components/contradiction-actions.tsx (:607-686): render de procedencia cuando rule === "prose-contradiction" o prose != null: chip "wiki"/prosa + page:line, claim, citation, fragment. Sin tocar isNonActionableStatus, hasHigh, cuarentena, forma del GET. Botones actuales (resolve 7 statuses, accept) ya funcionan sobre prosa; refute ya compatible.
    PROHIBIDO: boton "auditar prosa" o llamar POST /stacks/:id/contradictions/prose-audit.
    4) TESTS test-first (jsdom, RED->GREEN): reader conserva prose y descarta keys desconocidas; render muestra procedencia SOLO en prosa y no en KG; test de forma con JSON ejemplo del contrato (21 keys + prose al final); pins api.test.ts y contradiction-actions.test.tsx verdes.
    5) GATES: web npm test x2 (baseline 35/1233/0) + web typecheck; server typecheck + focales + suite completa con paridad de nombres de fallo vs 54687962. node_modules por symlink local ignorado si falta.
    6) ODD: feature doc nueva + censo en server/test/feature-doc.test.ts en el mismo commit + "## Pair" (provider db2e29ca) + close-out.

    REPORTA: branch, commits 40-char, diff stat, contrato verificado con archivo:linea, RED/GREEN, gates, textos/testids nuevos.

L2 (Lead, evidence). Step 0 read-only verified against provider `db2e29ca` (llm-wiki-compiler main): no divergence between code and docs. `FindingProse` interface at packages/llmwiki-kg/ts/src/core/lint/contradiction-store.ts:195-215 (6 optional fields, `documentId?: string | null`); serialization appends `prose` last and only when non-null at contradiction-store.ts:400-403 and STORED_COLUMNS:284; docs/kg-mcp.md:828-835 and docs/mcp-payload-pins.md:646-669 confirm order and types; constants at t4-probe.test.ts:297-303. In this worktree: `feat/prose-contradiction-ui` at 54687962061f2cfcaf3ce2e01b5df7e50e42337a, clean, no node_modules (symlinks to the local checkout allowed, gitignored).

L3 (gentle-ai-worker, T1 evidence). T1 closed: created `odd/tasks/prose-contradiction-ui.md` verbatim with `## Pair` (provider `db2e29ca`) and added `prose-contradiction-ui.md` to the `evaluatedDocuments` census in `server/test/feature-doc.test.ts` between `prod-hardening.md` and `recompile-todo-honest-status.md`. Slice boundary: T1 only (no source changes; T2-T4 remain pending). RED: before the census entry `node --experimental-strip-types --test test/feature-doc.test.ts` failed with `not ok 92 - every task-shaped table is evaluated, so a new shape cannot slip in unread` (exit 1). GREEN: after the census entry the `prose-contradiction-ui.md` entry is accepted and its own subtests pass (`ok 57 - prose-contradiction-ui.md: no task with a commit is still pending`, `ok 58 - prose-contradiction-ui.md: the rows and the header agree about what is pending`; structurally the new document contributes no violation to test 93 and no legacy exemption to test 94). The file still reports 4 failures, identical in name to base `54687962`: test 8 (`chat-mermaid-codeblocks.md: the rows and the header agree about what is pending`), test 92 (`every task-shaped table is evaluated, so a new shape cannot slip in unread`, whose only diff after the census entry is the pre-existing missing `chat-mermaid-codeblocks.md` in the declared census list, not this document), test 93 (`every feature document satisfies the structural rules it is subject to`, violations only in `ingest-documents-contract-for-wiki.md`, `ingest-verification-design.md`, `ui-wire-evidence.md`) and test 94 (`the declared legacy exemption is exactly the corpus, in both directions`, extra legacy entries `ingest-documents-contract-for-wiki.md`, `ingest-verification-design.md`, `ui-wire-evidence.md`). Test-first exception: this unit is documentation/sentinel bookkeeping; the sentinel itself supplied the failing RED. `server/node_modules` was absent, so a gitignored symlink to `/home/urgosxd/Desktop/ofk/AgentDocumentor/server/node_modules` was created for the run.

L4 (gentle-ai-worker, T2 evidence). T2 closed: covers S2-S6 (S1's provider verification is the `## Pair`/L2 record, now pinned by the contract-shape test; no divergence found). Files: `web/src/lib/contradictions.ts` (`prose?` DTO with the six optional keys; `readProse` reads ONLY those six keys via `asFields`/`nullableTextField`/`textField`/`numberField`, assigned LAST in `readContradictionFinding` so the reader's key order is the 21 contract keys then `prose`; `ContradictionClass`/`CLASSES` widened with the Pair's verified literal `prose` so the contract shape round-trips; interface doc-comment updated to the 21 keys + prose), `server/src/ingest/client.ts` (mirror `ContradictionFinding` gains `prose?` and its doc-comment names it as the optional last wire field), `web/src/lib/ingest-texts.ts` (new keys `lintContradictionsActionsProseChip` = "wiki", `lintContradictionsActionsProseLocation` = `ubicación: ${location}`, `lintContradictionsActionsProseClaim` = `claim: ${claim}`, `lintContradictionsActionsProseCitation` = `citation: ${citation}`, `lintContradictionsActionsProseFragment` = `fragment: ${fragment}`), `web/src/components/contradiction-actions.tsx` (provenance block rendered only when `rule === "prose-contradiction" || prose != null`, testids `contradiction-actions-prose`, `-prose-chip`, `-prose-location`, `-prose-claim`, `-prose-citation`, `-prose-fragment`; chip reuses `.contradiction-actions__badge`, container reuses `.contradiction-actions__fields`; location composed `page:line` / page / line; no `contradiction-actions-field` reuse, no prose-audit button/call, `isNonActionableStatus`/`hasHigh`/GET shape untouched), `web/src/lib/contradictions.test.ts` and `web/src/components/contradiction-actions.test.tsx` (additive tests only; `web/src/lib/api.test.ts` untouched). RED: `cd web && npm test -- src/lib/contradictions.test.ts src/components/contradiction-actions.test.tsx` failed with 8 failed / 105 passed before the implementation. GREEN: same focused run passed 113/113; `cd web && npm test -- src/lib/contradictions.test.ts src/components/contradiction-actions.test.tsx src/lib/api.test.ts` passed 224/224 (3 files); `cd web && npm run typecheck` and `cd server && npm run typecheck` both clean. `web/node_modules` was absent and created as a gitignored symlink to `/home/urgosxd/Desktop/ofk/AgentDocumentor/web/node_modules` (already listed in `.git/info/exclude`). Slice boundary: T2 source + tests only (T3 final gates and T4 close-out remain pending; no commit). Pre-existing note: the server mirror `ContradictionFinding` still omits the three refuted-contract keys (`documentId`, `affectedRelationshipIds`, `refutedRelationshipIds`) that the web DTO carries; untouched beyond adding `prose?`.
