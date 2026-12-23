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

L3 (T2 evidence and bound decisions). T2 landed the provisional refuted contract in the data
layer only: types and tolerant readers in `web/src/lib/contradictions.ts`, the refuted resolve
body in `web/src/lib/api.ts`, and their tests. Slice boundary: T2 ends at the transport — the
refuted form, labels and listing badge (T3, T4) and the close-out (T6) are untouched and still
pending. Contract: PROVISIONAL (S1); every reading of the three new finding keys and of the new
resolve-result key lives in `web/src/lib/contradictions.ts` and nowhere else.

Convention: the new identifiers are `ContradictionResolveInput` (`{status, reason?, actor?,
refutedBy?}`, readonly, exported from `contradictions.ts`), the tolerant helper
`stringListField(fields, key)` in the same module, and the appended enum literal `"refuted"`.
`resolveContradiction(stackId, findingId, statusOrInput)` now takes a bare status string OR a
`ContradictionResolveInput`, so every existing caller is unchanged; the body is built in the
order `status, reason, actor, refutedBy` with conditional spreads, so `refutedBy` is an ABSENT
key when not supplied.

D2 (S5 tolerance): a payload that omits or mistypes `documentId` / `affectedRelationshipIds` /
`refutedRelationshipIds` leaves the key ABSENT on the reader output — never invented, never
coerced; a published array keeps only its string entries (readonly) and an empty array stays
`[]` rather than becoming absent. D3 (S2 enum): `"refuted"` is APPENDED at the end of
`CONTRADICTION_RESOLVE_STATUSES`; the six existing statuses keep their values and their order,
and `ContradictionFinding.status` stays an optional `string`, compared as `"refuted"`. D4 (test
pins widened by D3): the two loops in `web/src/components/contradiction-actions.test.tsx` that
iterate the enum (the label-is-the-wire-token loop and the body-keys-are-only-status loop) are
scoped to a local `EXISTING_RESOLVE_STATUSES` list of the six pre-refuted statuses, with every
assertion for them kept byte-equivalent in intent and nothing else in that file changed. D6 (422
detail): no test pins a 422 string `detail` to the generic message, so `contradictionErrorFrom`
now surfaces a 422 `{detail: "<string>"}` verbatim for the contradiction routes, while the shared
`detailErrorFrom` stays byte-identical for the entity-override routes that also call it; a 422
`{detail: [...]}` array still takes `detailErrorFrom`, and the 409 string `detail` already
surfaced there.

Observed evidence. RED (`cd web && npx vitest run src/lib/contradictions.test.ts
src/lib/api.test.ts`, tests written first): 2 failed files, 9 failed | 114 passed (123) — enum
order pin, the three finding-field reads, the mistyped-value drop, the empty-list case and both
`refutedRelationshipIds` resolve-result reads in `contradictions.test.ts`, plus the single-edge
body, the two-edge body and the 422 string detail in `api.test.ts`. GREEN after implementation:
`cd web && npx vitest run src/lib/contradictions.test.ts src/lib/api.test.ts
src/components/contradiction-actions.test.tsx` 3 files, 157 passed. Gates: `cd web && npm test`
33 files / 1109 passed / 0 failed (baseline 1098 + 11 new tests); `cd web && npm run typecheck`
clean; `cd server && npm run typecheck` clean. Commit: pending close-out.

L4 (T3 evidence, bound decision D5 and the new texts). T3 landed the refuted action in
`web/src/components/contradiction-actions.tsx`, its eight new `ingest-texts.ts` keys and one new
`styles.css` class, plus the refuted-action test block. Slice boundary: T3 only — the finding
listing badge and evidence (T4), verification (T5) and close-out (T6) are untouched and still
pending. The T3 row keeps `pending close-out` in its Commit cell because this document's task
table has no status column; the done verdict for T3 is this entry and the observed evidence
below.

D5 (action availability, as bound by the Lead): the `refuted` option is offered under the SAME
gating as the six MEDIUM options (`threat === "MEDIUM"` AND a published `findingId`). A finding
with zero, one, absent or empty `affectedRelationshipIds` STILL offers the refuted form: the
backend refuses it and the 409/422 `detail` is shown verbatim. No client-side availability rule
was invented. The component never assembles the payload from raw strings beyond handing the
trimmed form fields to `ApiClient.resolveContradiction`; local validation guards the call
(blank/whitespace `reason` or `actor` → `lintContradictionsActionsRefuteValidation`, an empty
subset selection when the selector is rendered → `lintContradictionsActionsRefuteSelectionValidation`,
both with ZERO requests). The `refutedBy` selector is rendered ONLY when `affectedRelationshipIds`
is present with length >= 2; `refutedBy` travels only when that selector was rendered and at least
one box was ticked, in the finding's own `affectedRelationshipIds` order. A successful refuted
resolve re-lists the findings like every other action; the outcome keeps the server `message`,
adds `lintContradictionsActionsRefuteRetired(ids)` only when `refutedRelationshipIds` is non-empty
(joined with ", "), and always shows `lintContradictionsActionsRefuteHighReminder`.

New `INGEST_TEXTS.es` keys, exact texts (neutral Spanish, wire vocabulary kept as spelled):

- `lintContradictionsActionsRefute`: "Refutar la afirmación"
- `lintContradictionsActionsRefutedByLegend`: "refutedBy (seleccione al menos una arista afectada)"
- `lintContradictionsActionsRefuteSubmit`: "Confirmar refutación"
- `lintContradictionsActionsRefuteSubmitting`: "Refutación en curso…"
- `lintContradictionsActionsRefuteValidation`: "Complete reason y actor: ninguno puede quedar vacío."
- `lintContradictionsActionsRefuteSelectionValidation`: "Seleccione al menos una arista afectada en refutedBy."
- `lintContradictionsActionsRefuteRetired`: (ids) => `Aristas retiradas: ${ids}`
- `lintContradictionsActionsRefuteHighReminder`: "Si esta contradicción tiene un HIGH block, sigue pendiente hasta que lo responda."

Reused, not duplicated: `lintContradictionsActionsReasonLabel` ("reason"),
`lintContradictionsActionsActorLabel` ("actor"), `lintContradictionsActionsPending`
("Acción en curso…", shown with `role="status"` while the refuted request is in flight, submit
disabled), `lintContradictionsActionsError` (409/422 detail verbatim).

Observed evidence. RED (`cd web && npx vitest run src/components/contradiction-actions.test.tsx`,
tests written first): 1 file failed, 12 failed | 34 passed (46) — all twelve new refuted-action
tests failed (Spanish label, the form opening with no refutedBy control for one edge, the four
local blank-field cases, the two-edge checkbox legend plus empty-selection refusal, both exact
bodies, the pending state, the three 409/422 refusals, the retired line plus HIGH reminder, and
the no-retired-line case). GREEN after implementation: same command, 1 file passed, 46 passed.
Gates: `cd web && npm test` 33 files / 1121 passed / 0 failed (baseline 1109 + 12 new tests);
`cd web && npm run typecheck` clean; `cd server && npm run typecheck` clean. Commit: pending
close-out.

L5 (T4 evidence, bound decision D1 and the new texts). T4 landed the refuted badge and the three
provisional evidence field rows in the STACK FINDING LISTING of
`web/src/components/contradiction-actions.tsx`, one new `ingest-texts.ts` key and one new
`styles.css` class, plus the S7 test block. Slice boundary: T4 only — the whole-unit verification
(T5) and close-out (T6) are untouched and still pending. The T4 row keeps `pending close-out` in
its Commit cell because this document's task table has no status column; the done verdict for T4
is this entry and the observed evidence below.

D1 (S7 resolution, as bound by the Lead): the badge and the evidence render in the STACK FINDING
LISTING rows of `ContradictionActions`, the only surface fed by `GET /stacks/:stackId/contradictions`
where S3 puts the new fields and the place where every new field name is already read only through
`web/src/lib/contradictions.ts` per S1. `DimensionContradictions` in `web/src/components/IngestJobView.tsx`
stays INERT and UNTOUCHED (`ingest-lint-view.test.tsx` forbids any control inside it, and
`readDimensionContradictions` carries no status/documentId/arrays, so extending it would duplicate
the field names outside the S1 isolation point). `IngestJobView.tsx` and `web/src/lib/ingest.ts`
were not edited.

Convention: the badge is a static `<span className="contradiction-actions__badge"
data-testid="contradiction-actions-refuted-badge">` rendered ONLY when `finding.status === "refuted"`
(any other or absent status wears nothing); the CSS class carries no `data-threat` hook and no tier
tone. The three evidence rows reuse the existing field-row helper
`lintContradictionsActionsFieldRow(field, value)` (`${field}: ${value}`) with the same
`data-testid="contradiction-actions-field"` and `data-field` attribute as the older rows, appended
after `status` in this order: `documentId: <value>` when the key is present;
`affectedRelationshipIds: <ids joined ", ">` when the key is present;
`refutedRelationshipIds: <ids joined ", ">` when the key is present. An ABSENT reader key renders
NO row (never an invented list or placeholder); a published EMPTY array renders the row with the
empty value (`affectedRelationshipIds: `). The four pre-existing field rows and the message line are
byte-identical for findings without the new fields.

New `INGEST_TEXTS.es` key, exact text (neutral Spanish, wire vocabulary kept as spelled):

- `lintContradictionsActionsRefutedBadge`: "refutada"

Observed evidence. RED (`cd web && npx vitest run src/components/contradiction-actions.test.tsx`,
tests written first): 1 file failed, 2 failed | 47 passed (49) — the refuted-with-evidence listing
and the refuted-without-new-fields listing both failed on `expected null to be 'refutada'`. GREEN
after implementation: same command, 1 file passed, 49 passed; a fourth boundary test was then added
for the published-empty-array versus absent-key case (a case the RED-covered rule named; it cannot
pass without the new rows, which no earlier code rendered), same command 50 passed. Gates:
`cd web && npm test` 33 files / 1125 passed / 0 failed (baseline 1121 + 4 new tests);
`cd web && npm run typecheck` clean; `cd server && npm run typecheck` clean. Commit: pending
close-out.

L6 (durable verifier probe landed for T5). This follow-up adds the independent verifier's probe test
to the suite: `web/src/components/contradiction-actions-refute-probe.test.tsx`, produced by an
independent `gentle-ai-verify` run at head `09ee73702c67b54f3d41467f4ae83a7e0d65f283`, copied
byte-identical from the verifier's scratch delivery (it carried no header or comment calling itself
a scratch probe, so nothing was adjusted and every assertion is unchanged). Its 8 probes cover S5
(tolerant readers: empty-string documentId kept, empty arrays kept, mistyped values dropped, absent
stays absent, `refuted` appended last with enum length 7), S2 (exact resolve path/method/body,
`refutedBy` absent for one edge and present for two, values trimmed), S6 (form, local non-blank
refusal with zero requests, empty-selection refusal, retired line plus HIGH reminder, 409/422
detail verbatim), S7 (refuted badge and the three evidence rows, nothing on a non-refuted finding,
published empty arrays drawn empty, absent `documentId` with no row), S8 (the wire-exact component
assertions over the stubbed transport) and S12 (the exact new Spanish texts, including
`lintContradictionsActionsRefutedBadge` = "refutada"). No RED phase applies: these are verifier
probes that already pass on the committed code, so they were observed GREEN on arrival rather than
written test-first. Observed: `cd web && npx vitest run
src/components/contradiction-actions-refute-probe.test.tsx` 1 file / 8 passed; `cd web && npm test`
34 files / 1133 passed / 0 failed; `cd web && npm run typecheck` clean; `cd server && npm run
typecheck` clean. Scope: no production code changed, and no T# row was touched (T5 is
verification-only and carries no row edit here). Slice boundary: this follow-up belongs to the T5
verification work unit and closes no new task; the T6 close-out (real SHAs and the verifier verdict)
remains pending. Commit: pending close-out.
