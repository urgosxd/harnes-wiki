# Feature: refute-claim-ui

UI for refuting a claim (case 4): a new "refuted" contradiction-resolve status with a
reason/actor form, an optional refutedBy subset selector over the finding's affected
relationships, a refuted badge plus evidence in the finding listing, and tolerant readers
for the new provisional backend fields. The backend contract is PROVISIONAL (branch
feat/refute-claim, base 3dca1bd3): names may change, so the reading of the new fields is
isolated in web/src/lib/contradictions.ts (tolerant readers) as the single adjustment point.

Status: in progress
Branch: feat/refute-claim-ui
Created: 2026-12-23
Requester: manager

## Specs

S1 (contrato provisional y aislamiento, verbatim). "CONTRATO PROVISIONAL del backend (rama feat/refute-claim, base 3dca1bd3): los nombres pueden cambiar; AISLAR la lectura de los campos nuevos en web/src/lib/contradictions.ts (readers tolerantes) para que el ajuste sea un solo lugar. Tests con stub; la ruta backend puede no existir todavia."

S2 (resolve refuted, verbatim). "POST /stacks/:stackId/contradictions/:findingId/resolve: body {status, reason?, actor?, refutedBy?}. RESOLUTION_STATUSES suma el literal nuevo "refuted" (los otros 5 no cambian). Con status=refuted: reason y actor OBLIGATORIOS no-blank; refutedBy = array de relationshipId, opcional si el finding tiene UNA arista afectada (default = esa), OBLIGATORIO (subset de las afectadas) si tiene 2+. 200 = shape actual + refutedRelationshipIds + status. Refusals 422/409: reason/actor faltante; finding sin aristas afectadas; refutedBy ausente con 2 aristas o ajeno a las afectadas."

S3 (listado, verbatim). "GET /stacks/:stackId/contradictions: cada finding gana documentId, affectedRelationshipIds (todas), refutedRelationshipIds (subconjunto retirado)."

S4 (efecto, verbatim). "Efecto: misma tx status='refuted' + resolved_at + EdgeRetired por arista + ResolutionRecorded; el HIGH block NO se autocierra."

S5 (tipos/readers, verbatim). "1) TIPOS/READERS: en web/src/lib/contradictions.ts agregar "refuted" a los estados y los tres campos nuevos (documentId, affectedRelationshipIds, refutedRelationshipIds) de forma tolerante (si faltan -> array vacio/undefined, sin inventar)."

S6 (acciones, verbatim). "2) ACCIONES (web/src/components/contradiction-actions.tsx): ofrecer status "refuted" junto a las 6 opciones MEDIUM, con label claro en castellano (p.ej. "Refutar la afirmación") en ingest-texts.ts. Al elegirlo se abre un formulario con reason y actor (obligatorios no-blank, VALIDACION LOCAL: si faltan, CERO requests) y, SOLO si affectedRelationshipIds.length >= 2, un selector/checkboxes para elegir refutedBy (subset de affectedRelationshipIds, al menos 1). Confirmacion + resultado: mostrar que las aristas quedaron retiradas (refutedRelationshipIds) y recordar que el HIGH block, si existe, sigue pendiente hasta responderlo. Errores 409/422 mostrados con el detail del backend."

S7 (listado de findings, verbatim). "3) LISTADO DE FINDINGS (DimensionContradictions en IngestJobView.tsx y/o donde se muestren): badge "refutada" cuando status === "refuted"; mostrar documentId, aristas afectadas y retiradas como evidencia."

S8 (tests, verbatim). "4) TESTS jsdom/testing-library con stub: path/metodo/body EXACTOS (incluido refutedBy ausente cuando hay 1 arista y presente cuando hay 2+), validaciones no-blank con CERO requests, estado refutada renderizado con badge + evidencia, 409/422 mostrados, estado pendiente. RED antes / GREEN despues, esperas deterministas."

S9 (gates, verbatim). "GATES: cd web && npm test x2 (baseline actual 33 files / 1098 pass / 0 fail) + npm run typecheck; cd server && npm run typecheck + focales; feature-doc (los 4 fallos preexistentes). Si falta node_modules, copia scratch con los del clon primario y declaralo."

S10 (ODD, verbatim). "ODD: nueva feature doc odd/tasks/<slug>.md + linea del censo en server/test/feature-doc.test.ts en el MISMO commit. Documentar que el contrato es provisional y donde estan aislados los nombres."

S11 (cerco, verbatim). "Sin push, sin amend, checkout primario intacto, nada en llm-wiki-compiler ni core/par/evidence."

S12 (reporte, verbatim). "Reporta: commits 40-char, diff stat, RED/GREEN crudo, counts, FAILED/SKIPPED/UNPROVEN, y los textos exactos nuevos."

## Tasks

| ID | Task | Spec | Route | Commit |
| --- | --- | --- | --- | --- |
| T1 | Create this feature document and register it in the feature-doc census; seed ignored node_modules from the primary clone for the gates | S10, S11 | gentle-ai-worker | pending close-out |
| T2 | Types and tolerant readers for the provisional refuted contract plus the refuted ApiClient resolve body | S1, S2, S3, S4, S5, S8 | gentle-ai-worker | pending close-out |
| T3 | Refuted action form in ContradictionActions with local non-blank validation, refutedBy subset selector, result notice and texts | S6, S8, S9 | gentle-ai-worker | pending close-out |
| T4 | Refuted badge and evidence (documentId, affected and refuted relationships) in the finding listing | S7, S8, S9 | gentle-ai-worker | pending close-out |
| T5 | Verification of the whole unit | S9, S11, S12 | gentle-ai-verify | pending close-out |
| T6 | Close-out: fill real commit SHAs and record the verifier verdict | S10 | gentle-ai-worker | pending close-out |

## Log

L1 (the requester's original request, verbatim):

Project assignment for branch feat/refute-claim-ui:

UNIDAD UI CASO 4 («refutar una afirmación»). Base: main 84ca01af9b32c15a439a56c90089be53cfdc194b (tu worktree ya esta ahi). Sin push, sin amend, checkout primario intacto, nada en llm-wiki-compiler ni core/par/evidence. CONTRATO PROVISIONAL del backend (rama feat/refute-claim, base 3dca1bd3): los nombres pueden cambiar; AISLAR la lectura de los campos nuevos en web/src/lib/contradictions.ts (readers tolerantes) para que el ajuste sea un solo lugar. Tests con stub; la ruta backend puede no existir todavia.

CONTRATO:
· POST /stacks/:stackId/contradictions/:findingId/resolve: body {status, reason?, actor?, refutedBy?}. RESOLUTION_STATUSES suma el literal nuevo "refuted" (los otros 5 no cambian). Con status=refuted: reason y actor OBLIGATORIOS no-blank; refutedBy = array de relationshipId, opcional si el finding tiene UNA arista afectada (default = esa), OBLIGATORIO (subset de las afectadas) si tiene 2+. 200 = shape actual + refutedRelationshipIds + status. Refusals 422/409: reason/actor faltante; finding sin aristas afectadas; refutedBy ausente con 2 aristas o ajeno a las afectadas.
· GET /stacks/:stackId/contradictions: cada finding gana documentId, affectedRelationshipIds (todas), refutedRelationshipIds (subconjunto retirado).
· Efecto: misma tx status='refuted' + resolved_at + EdgeRetired por arista + ResolutionRecorded; el HIGH block NO se autocierra.

TAREA:
1) TIPOS/READERS: en web/src/lib/contradictions.ts agregar "refuted" a los estados y los tres campos nuevos (documentId, affectedRelationshipIds, refutedRelationshipIds) de forma tolerante (si faltan -> array vacio/undefined, sin inventar).
2) ACCIONES (web/src/components/contradiction-actions.tsx): ofrecer status "refuted" junto a las 6 opciones MEDIUM, con label claro en castellano (p.ej. "Refutar la afirmación") en ingest-texts.ts. Al elegirlo se abre un formulario con reason y actor (obligatorios no-blank, VALIDACION LOCAL: si faltan, CERO requests) y, SOLO si affectedRelationshipIds.length >= 2, un selector/checkboxes para elegir refutedBy (subset de affectedRelationshipIds, al menos 1). Confirmacion + resultado: mostrar que las aristas quedaron retiradas (refutedRelationshipIds) y recordar que el HIGH block, si existe, sigue pendiente hasta responderlo. Errores 409/422 mostrados con el detail del backend.
3) LISTADO DE FINDINGS (DimensionContradictions en IngestJobView.tsx y/o donde se muestren): badge "refutada" cuando status === "refuted"; mostrar documentId, aristas afectadas y retiradas como evidencia.
4) TESTS jsdom/testing-library con stub: path/metodo/body EXACTOS (incluido refutedBy ausente cuando hay 1 arista y presente cuando hay 2+), validaciones no-blank con CERO requests, estado refutada renderizado con badge + evidencia, 409/422 mostrados, estado pendiente. RED antes / GREEN despues, esperas deterministas.
GATES: cd web && npm test x2 (baseline actual 33 files / 1098 pass / 0 fail) + npm run typecheck; cd server && npm run typecheck + focales; feature-doc (los 4 fallos preexistentes). Si falta node_modules, copia scratch con los del clon primario y declaralo.
ODD: nueva feature doc odd/tasks/<slug>.md + linea del censo en server/test/feature-doc.test.ts en el MISMO commit. Documentar que el contrato es provisional y donde estan aislados los nombres.
Reporta: commits 40-char, diff stat, RED/GREEN crudo, counts, FAILED/SKIPPED/UNPROVEN, y los textos exactos nuevos.

L2 (T1 close-out, observed evidence). T1 created this feature document and registered
`refute-claim-ui.md` in the census array of `server/test/feature-doc.test.ts` (between
`prod-hardening.md` and `role-by-volume.md`), and seeded the ignored `web/node_modules` and
`server/node_modules` by `cp -a` from the primary clone after sha256 confirmed
`web/package.json`, `web/package-lock.json`, `server/package.json` and
`server/package-lock.json` byte-identical. RED (`cd server && node
--experimental-strip-types --test test/feature-doc.test.ts`, document present, census line
absent): 76 tests, 72 pass, 4 fail; the census assertion named `refute-claim-ui.md` as an
undeclared task-table document. GREEN after the census line: 76 tests, 72 pass, 4 fail, the
only failures being the 4 pre-existing ones (chat-mermaid-codeblocks.md pending
disagreement, its missing census entry, three legacy documents without header/Tasks, legacy
exemption array mismatch); this document's two sentinel tests pass. Slice boundary: T1 only
(feature document + census line, same work unit for commit); T2-T6 untouched and still
pending. Follow-up doc-only fix inside T1 scope: the literal backslash-escaped double quotes
inherited in S2, S5, S6 and S7 were unescaped to plain double quotes, with no other line of
this document touched. Commit: pending close-out.
