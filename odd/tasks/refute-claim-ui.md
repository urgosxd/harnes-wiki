# Feature: refute-claim-ui

UI for refuting a claim (case 4): a new "refuted" contradiction-resolve status with a
reason/actor form, an optional refutedBy subset selector over the finding's affected
relationships, a refuted badge plus evidence in the finding listing, and tolerant readers
for the new provisional backend fields. The backend contract is PROVISIONAL (branch
feat/refute-claim, base 3dca1bd3): names may change, so the reading of the new fields is
isolated in web/src/lib/contradictions.ts (tolerant readers) as the single adjustment point.

Status: done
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

S13 (contrato final del backend, verbatim). "VERIFICACION Y AJUSTE FINAL de la UI de refutar contra el CONTRATO FINAL del backend (feat/refute-claim, rama 3f17eeb2). Base de tu worktree: 85b37488b98ebaafd08d2f801134c653e6d43f07 (tip de feat/refute-claim-ui, que se integra por fast-forward a main 84ca01af). Sin push, sin amend, checkout primario intacto, nada en llm-wiki-compiler ni core/par/evidence. CONTRATO FINAL (NO hay renames vs el provisional): literales refuted, reason, actor, refutedBy, documentId, affectedRelationshipIds, refutedRelationshipIds. 1) Body del resolve: { status, reason?, actor?, refutedBy? } con status enum de 7 (los 6 + "refuted"). reason/actor obligatorios non-blank SOLO si status === "refuted" (en los otros 6 opcionales/ignorados: verificar que la UI NO los manda en los otros 6). refutedBy: string[] opcional, deduplicado, subset exacto de las afectadas; omitido con 1 arista (el backend usa esa); con 2+ obligatorio; [] tras dedup -> refusal. 2) Errores que la UI debe mostrar con su detail: 422 validacion body {detail:[...]}; 422 de dominio not_an_affected_relationship (id ajeno o no-uuid) y refuted_by_required (2+ aristas sin refutedBy o vacio tras dedup) — el mensaje de dominio contiene el codigo verbatim y el body HTTP es {detail: message}; 409 no_refutable_claim (finding sin aristas de relacion afectadas); 404 stack_not_found / finding_not_found; 409 already_resolved (incluye finding ya refuted); 200 ok. 3) RESPUESTA DEL RESOLVE (TODAS las respuestas, mismas claves en este orden): { outcome: "resolved"|"refused", findingId, status: string|null, reason, resolvedAt: string|null, message, refutedRelationshipIds: string[] } — refutedRelationshipIds ULTIMO, [] sin fila. VERIFICAR que el reader de la respuesta del resolve (el que usan los 7 estados) coincide con ese shape; adaptarlo si hace falta y pinearlo con test (incluido el caso refused con status null y resolvedAt null, y refutedRelationshipIds [] para los otros 6 estados). 4) DTO de GET /stacks/:stackId/contradictions: claves existentes intactas + al final documentId (string|null, NUNCA ""), affectedRelationshipIds (todas), refutedRelationshipIds (subset retirado); [] si no hay. Verificar que el reader tolera documentId null (no lo renderiza como "null" ni como vacio raro). 5) Efecto: refutar deja status "refuted" + retira aristas + ResolutionRecorded; el HIGH block abierto QUEDA abierto y la UI ya lo recuerda (verificar que el recordatorio sigue presente). TAREA: revisar los 3 puntos de lectura/escritura de la UI (body builder, reader de respuesta, reader del DTO) contra el contrato final y DEMOSTRARLO con tests; si algo difiere, ajustar SOLO lo necesario (web/src/lib/contradictions.ts y, si aplica, los literales de display de contradiction-actions.tsx) y agregar el test que lo pinea. RED antes / GREEN despues cuando toques codigo. GATES: cd web && npm test x2 (baseline 34 files / 1133 pass / 0 fail) + npm run typecheck; cd server && npm run typecheck + focales; feature-doc (los 4 fallos preexistentes). Si falta node_modules, copia scratch con los del clon primario y declaralo. ODD: registrar la verificacion en odd/tasks/refute-claim-ui.md con una entrada de Log NUEVA (append-only) y, si tocas codigo, el S correspondiente. Censo sin cambios."

## Tasks

| ID | Task | Spec | Route | Commit |
| --- | --- | --- | --- | --- |
| T1 | Create this feature document and register it in the feature-doc census; seed ignored node_modules from the primary clone for the gates | S10, S11 | gentle-ai-worker | 54c593599dcc52dbfcf8af58cabaa988384a1938 |
| T2 | Types and tolerant readers for the provisional refuted contract plus the refuted ApiClient resolve body | S1, S2, S3, S4, S5, S8 | gentle-ai-worker | 97e9d846135a7e5d622095747a405d12697d5e8f |
| T3 | Refuted action form in ContradictionActions with local non-blank validation, refutedBy subset selector, result notice and texts | S6, S8, S9 | gentle-ai-worker | 078514620facad50628ceac7f5be4b010bb63756 |
| T4 | Refuted badge and evidence (documentId, affected and refuted relationships) in the finding listing | S7, S8, S9 | gentle-ai-worker | 09ee73702c67b54f3d41467f4ae83a7e0d65f283 |
| T5 | Verification of the whole unit | S9, S11, S12 | gentle-ai-verify | verification-only: verdict S1-S12 MET (S4 out of scope, backend) at 09ee73702c67b54f3d41467f4ae83a7e0d65f283; probe commit 875da7cd068fdfe9f2316e992c0c86b24c8cc0d0 |
| T6 | Close-out: fill real commit SHAs and record the verifier verdict | S10 | gentle-ai-worker | this close-out commit |
| T7 | Verify the three UI read/write points against the FINAL backend contract, pin them with tests and adjust only the resolve-result status nullability | S13 | gentle-ai-worker | f3c078079dbde05a542bdb43ded77a667772fcb8 |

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

L7 (T6 close-out: real SHAs, verifier verdict per S# and the unit gates). This entry closes T6
and with it the whole unit; no other T# row, Spec or earlier Log entry was rewritten. The
close-out document edit itself (header Status, the five Commit cells, this entry) is the T6
commit. Slice boundary: T6 only — it records the closed work units below and changes no
production code and no test.

Work units and their commits: T1 `54c593599dcc52dbfcf8af58cabaa988384a1938` (this feature
document plus its census line in `server/test/feature-doc.test.ts`, and the ignored
`node_modules` seeds); T2 `97e9d846135a7e5d622095747a405d12697d5e8f` (types and tolerant
readers in `web/src/lib/contradictions.ts`, the refuted resolve body in `web/src/lib/api.ts`);
T3 `078514620facad50628ceac7f5be4b010bb63756` (the refuted action form in
`web/src/components/contradiction-actions.tsx` plus its `ingest-texts.ts` keys); T4
`09ee73702c67b54f3d41467f4ae83a7e0d65f283` (the refuted badge and the three evidence rows in
the finding listing); T5 probe follow-up `875da7cd068fdfe9f2316e992c0c86b24c8cc0d0` (the
independent verifier's durable probe test).

T5 verdict, from the independent `gentle-ai-verify` run at head
`09ee73702c67b54f3d41467f4ae83a7e0d65f283`: S1 MET, S2 MET, S3 MET, S4 OUT OF SCOPE, S5 MET,
S6 MET, S7 MET, S8 MET, S9 MET, S10 MET, S11 MET, S12 MET. Scope notes attached to that
verdict: S4 ("Efecto: misma tx status='refuted' + resolved_at + EdgeRetired por arista +
ResolutionRecorded; el HIGH block NO se autocierra") is a BACKEND effect and no server code was
changed in this unit, so it is out of scope here rather than unsatisfied; S3 ("GET
/stacks/:stackId/contradictions: cada finding gana documentId, affectedRelationshipIds (todas),
refutedRelationshipIds (subconjunto retirado)") is met on the UI side only — the transport
and the readers that consume those fields — while the backend route that would publish them
belongs to the feat/refute-claim unit. S7 is met under the Spec's own wording "y/o donde se
muestren", per decision D1 recorded in L5: the badge and the evidence live in the STACK FINDING
LISTING rows of `ContradictionActions`, and `DimensionContradictions` in
`web/src/components/IngestJobView.tsx` is untouched.

Observed gates (from the verifier's run at `09ee73702c67b54f3d41467f4ae83a7e0d65f283` and
re-confirmed for the probe follow-up): `cd web && npm test` x2 -> 33 files / 1125 passed / 0
failed both times; after the probe file landed, `cd web && npm test` -> 34 files / 1133 passed
/ 0 failed; `cd web && npm run typecheck` exit 0; `cd server && npm run typecheck` exit 0;
feature-doc (`cd server && node --experimental-strip-types --test test/feature-doc.test.ts`)
76 tests / 72 passed / 4 failed with the baseline 74/70/4's identical failure names (the
document-plus-census-line change moved the totals by two tests, the four pre-existing failures
unchanged); focused server tests `test/contradiction-actions.test.ts` +
`test/ingest-dimensions-passthrough.test.ts` 37/37. FAILED: the 4 pre-existing feature-doc
failures only (chat-mermaid-codeblocks.md pending disagreement, its missing census entry, the
three legacy documents without header/Tasks, the legacy exemption array mismatch) — none of
them caused by this unit. SKIPPED: none. UNPROVEN: none.

Residual dependency and provisional-contract isolation (S1). The backend route described by
the provisional contract did not exist in this worktree (branch feat/refute-claim, base
3dca1bd3, is a separate unit), so every test drives the flow against STUBBED transports and no
end-to-end call was proven here. The names of the three new finding fields (`documentId`,
`affectedRelationshipIds`, `refutedRelationshipIds`), of the status literal `"refuted"` and of
the resolve-result key `refutedRelationshipIds` are isolated in `web/src/lib/contradictions.ts`
(readers tolerant per D2); if the backend renames them, that module is the single adjustment
point for the READING side. The DISPLAY literals — the field names rendered as the evidence
row labels in `web/src/components/contradiction-actions.tsx` — are not read through that
module and would need the same rename by hand. Commit: this close-out commit.

L8 (T7 evidence: final-contract verification against feat/refute-claim 3f17eeb2 at base
85b37488b98ebaafd08d2f801134c653e6d43f07). T7 re-checked the three UI read/write points against
the FINAL backend contract (S13) and pinned the findings with tests; no rename was needed or made.
This entry closes T7 only; T1-T6 are untouched and no other T# row was rewritten. The document
header moved `Status: done` -> `Status: in progress` because T7 is now pending, and S13 was
appended after S12 verbatim; S1-S12, T1-T6 and L1-L7 are unchanged. `server/test/feature-doc.test.ts`
(the census) was not edited.

Recon verdict per point (read-only recon before any write):
- (A) Body builder MATCHES the final contract: `resolveContradiction` in `web/src/lib/api.ts`
  builds `{status, reason?, actor?, refutedBy?}` with conditional spreads, and the component sends
  `refutedBy` only when the selector was offered (>=2 affected edges) and >=1 box was ticked. The
  six non-refuted statuses already have a body pin: `web/src/components/contradiction-actions.test.tsx:265`
  "sends POST resolve with a body of exactly {status} for every R2 status" loops
  `EXISTING_RESOLVE_STATUSES` (the six, declared at line 47) and asserts `Object.keys(body)` equals
  `["status"]` at line 298; both refuted bodies are pinned by the tests at lines 1171 and 1217.
  No new pin was therefore added for point 3c.
- (B) Response reader DIFFERS only on a published `status: null` being dropped:
  `ContradictionResolveResult.status` was typed `string` and read with `textField`, so a refused
  payload's `status: null` was lost while `resolvedAt: null` was preserved via `nullableTextField`.
  This was the ONE production change (below).
- (C) DTO reader MATCHES: `finding.documentId` is read with `textField` (a published `null` is
  dropped -> key absent -> no row), and `affectedRelationshipIds` / `refutedRelationshipIds` are
  read with `stringListField` (an empty `[]` stays `[]`, an absent/mistyped value stays absent).
- (D) Error surfacing MATCHES every code: a 422 `{detail:"<string>"}` returns verbatim from
  `contradictionErrorFrom`, a 422 `{detail:[{msg}]}` first `msg` and a 409/404 `{detail:"<string>"}`
  come through `detailErrorFrom`, and the component renders the refusal through
  `ingestText("lintContradictionsActionsError")`.
- (E) HIGH reminder PRESENT: a successful refuted resolve always renders
  `ingestText("lintContradictionsActionsRefuteHighReminder")`.

Production change (the only one): in `web/src/lib/contradictions.ts`, `ContradictionResolveResult`
now types `readonly status?: string | null` and `readContradictionResolveResult` reads `status`
with `nullableTextField(fields, "status")`, so a published `null` is preserved as `null` exactly
like `resolvedAt`. No rename, no other production edit.

Convention: the resolve-result `status` null is now read with `nullableTextField` and preserved,
mirroring `resolvedAt`.

New pins (tests written before the production change where a RED was meaningful):
- `web/src/lib/contradictions.test.ts`, describe "final backend contract: resolve-result reader
  (S13)": RED pin of a refused payload `{outcome:"refused", findingId:"f", status:null,
  reason:"already refuted", resolvedAt:null, message:"already resolved", refutedRelationshipIds:[]}`
  reading back `toEqual` the payload (status null, resolvedAt null, refutedRelationshipIds []
  preserved); GREEN-on-arrival pin that for each of the six non-refuted statuses a 200 resolved
  payload carrying `refutedRelationshipIds: []` reads back `[]` as a PRESENT key; GREEN-on-arrival
  pin that a string status still reads unchanged.
- `web/src/components/contradiction-actions.test.tsx`, describe "the FINAL backend contract (S13)":
  GREEN-on-arrival pin that a DTO publishing `documentId: null` renders NO `data-field="documentId"`
  row and no field row value is a literal `null`/`undefined`; and a seven-case table-driven pin
  (one per stub) that domain refusals on the refuted resolve path display the exact server detail
  verbatim (422 `not_an_affected_relationship: ...`, 422 `refuted_by_required: ...`, 409
  `no_refutable_claim: ...`, 409 `already_resolved: ...`, 404 `stack_not_found`, 404
  `finding_not_found`, 422 `{detail:[{msg:"reason should not be empty"}]}`), with the exact POST
  path/method/body and with no retired line, HIGH reminder or success notice rendered.

Accepted non-defects:
(i) the `refutedBy` subset derived as `affected.filter(id => selected.includes(id))` can repeat an
id only if the backend's `affectedRelationshipIds` itself repeats one, and the backend dedups and
refuses an empty result;
(ii) the HIGH reminder renders only when the retired list is non-empty, and a successful refuted
resolve always retires at least one edge.

Ignored node_modules seed (declared per S13): `web/node_modules` and `server/node_modules` were
missing in this worktree; after sha256 confirmed `web/package.json`, `web/package-lock.json`,
`server/package.json` and `server/package-lock.json` byte-identical to the primary clone
(`/home/urgosxd/Desktop/ofk/AgentDocumentor`, hashes e59f7078526f50f4bd2355d74ba37c4435b611c41fe40df65c42585e208ae4ff,
5cb6a776b1dc6361ef5a1479eaf196c59a4c06c490fd64759a84bab60ecc9efb,
713d7538b2e59e57c870378909d0367f1098d048df87c48132cd72fcd48b087b,
458c483075d26da4bd27b31c7aa9de715d1af0e8b1f874b53848889abe8155dc), both ignored directories
were seeded by `cp -a` from that clone.

Observed evidence. RED (`cd web && npx vitest run src/lib/contradictions.test.ts`): 1 file failed,
1 failed | 31 passed (32) — "keeps a published status: null, resolvedAt: null and empty
refutedRelationshipIds on a refused answer" failed with `status: null` absent from the read. GREEN
after the production change (`cd web && npx vitest run src/lib/contradictions.test.ts
src/components/contradiction-actions.test.tsx`): 2 files passed, 90 passed (32 + 58; the 11 new
tests are 3 reader pins + 8 component pins, all observed passing). Gates: `cd web && npm test` x2
-> 34 files / 1144 passed / 0 failed both times (baseline 34 / 1133 / 0 plus 11 new tests);
`cd web && npm run typecheck` exit 0; `cd server && npm run typecheck` exit 0; feature-doc
(`cd server && node --experimental-strip-types --test test/feature-doc.test.ts`) 76 tests / 72
passed / 4 failed (the 4 pre-existing failures only); focused server tests (`cd server && node
--experimental-strip-types --test test/contradiction-actions.test.ts
test/ingest-dimensions-passthrough.test.ts`) 37/37. Slice boundary: T7 only — the one production
reader widening, its pins and this S13/L8/T7 record; no other T# touched, no commit made.
Commit: pending close-out.

L9 (T7 close-out: work-unit commit, independent verifier verdict per S13 item and the unit gates).
This entry closes T7 and with it the whole unit; the header moves back to `Status: done` because
no pending row remains, T7's Commit cell now carries the real 40-char SHA, and no other T# row,
S# or earlier Log entry (L1-L8) was rewritten. Slice boundary: docs-only close-out — no production
code and no test changed in this commit.

T7 work-unit commit: `f3c078079dbde05a542bdb43ded77a667772fcb8` (4 files: this feature document
`odd/tasks/refute-claim-ui.md`, `web/src/lib/contradictions.ts`,
`web/src/lib/contradictions.test.ts`, `web/src/components/contradiction-actions.test.tsx`; 265
insertions, 3 deletions). The whole-unit verification confirmed only in-scope paths were touched
(the four above, no untracked files) and that the census file `server/test/feature-doc.test.ts`
is unchanged (`git hash-object` equals `git rev-parse HEAD:server/test/feature-doc.test.ts`).

Independent `gentle-ai-verify` verdict for S13, per item:
- item 1, body builder: MET. The six non-refuted statuses keep their pre-existing pins at
  `web/src/components/contradiction-actions.test.tsx:265` (loop over `EXISTING_RESOLVE_STATUSES`)
  and `:298` (`Object.keys(body)` equals `["status"]`), and the two refuted bodies are pinned at
  `:1171` and `:1217`.
- item 2, error details shown verbatim: MET. Seven refusals are pinned through one table-driven
  loop, each asserting the exact server `detail` rendered as the refusal text.
- item 3, resolve response reader: MET. Was the only real gap — a published `status: null` was
  dropped by `textField`, now read with `nullableTextField` like `resolvedAt`; RED->GREEN is
  reproducible on the committed code (`npx vitest run src/lib/contradictions.test.ts` against the
  restored HEAD reader: 1 failed | 31 passed, `status: null` missing from the read).
- item 4, DTO `documentId: null`: MET. No `documentId` row is rendered and no field value is a
  literal `null` or `undefined`.
- item 5, refute effect plus HIGH reminder: MET on the UI side (the HIGH reminder row is present
  and pinned). The backend effect itself is out of scope for this UI branch, same as S4 in T5.

Gates observed by the independent `gentle-ai-verify` run, in a scratch copy of the worktree (with
`HOME`, `TMPDIR` and `NODE_COMPILE_CACHE` inside the scratch dir): `cd web && npm test` run 2 ->
34 files / 1144 passed / 0 failed (exit 0). Run 1 in that cold scratch copy exited 1 with 6
"Test timed out" failures and one `[vitest-pool]: Timeout starting forks runner.` error caused by
a cold transform cache (`transform 498.17s`) — no assertion failed, and the same command in the
worktree passed 34 files / 1144 passed / 0 failed twice (the writer's runs). `cd web && npm run
typecheck` exit 0; `cd server && npm run typecheck` exit 0; feature-doc (`cd server && node
--experimental-strip-types --test test/feature-doc.test.ts`) 76 tests / 72 passed / 4 failed with
the same four pre-existing failure names at baseline (verified by running the same command on a
`git archive` copy of `HEAD~1`); focused server tests (`test/contradiction-actions.test.ts` +
`test/ingest-dimensions-passthrough.test.ts`) 37/37.

FAILED: only the 4 pre-existing feature-doc failures (chat-mermaid-codeblocks.md pending
disagreement, its missing census entry, the three legacy documents without header/Tasks, the
legacy exemption array mismatch) — none caused by this unit. SKIPPED: none. UNPROVEN: the backend
effect of S13 item 5 (out of scope on this UI branch).

Loose end (outside the repository, not committed): the verifier left scratch dir
`/tmp/verify-refute-final-C6JbOb` and ship left `/tmp/staged.diff`, `/tmp/worktree.diff`,
`/tmp/commitmsg.txt`, `/tmp/rawmsg.txt`. Commit: this close-out commit.
