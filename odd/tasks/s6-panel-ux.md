# Feature: s6-panel-ux

Reordenar, compactar y simplificar el panel de entity-overrides: documentos primero con «Actualizar fuente» visible, y el resto (relaciones del stack, superseder documento, retirar/superseder relación) detrás de «Acciones avanzadas» cerrado por defecto.

Status: in progress
Branch: feat/s6-panel-ux
Created: 2026-12-23
Requester: Manager

## Specs

S1 (PROBLEMA — verbatim). "PROBLEMA (reportado por el usuario real): con ~500 relaciones (retiradas incluidas) y DOS formularios inline por fila el panel es inviable, y NO ENCUENTRA el boton "Actualizar fuente" porque la lista de documentos esta enterrada debajo de la de relaciones."

S2 (HACER 1 — verbatim). "1. DOCUMENTOS PRIMERO (arriba del panel, apenas debajo del heading), RELACIONES DESPUES."

S3 (HACER 2 — verbatim). "2. LISTA DE RELACIONES:
 · default include_retired=false (hoy pide con retiradas): checkbox para incluir retiradas + contador de activas/retiradas.
 · buscador por texto (fromLabel/toLabel/type/relationshipId), filtro por type y filtro por estado.
 · paginado: 25 o 50 por pagina, o boton "Mostrar mas"."

S4 (HACER 3 — verbatim). "3. FILA DE RELACION COMPACTA: UNA linea (from -> to · type · polarity · modality · badge de estado; relationshipId mono copiable). SIN formularios inline. Botones "Retirar" / "Superseder" en la fila abren UN SOLO formulario compartido (fuera de las filas), prefijado con la relacion elegida (from->to/type/estado), con reason+actor / supersededBy+reason+actor, confirmar/cancelar, resultado y error. El selector de supersededBy NO puede ser un desplegable de 500 entradas: input de relationshipId o select filtrable."

S5 (HACER 4 — verbatim). "4. LISTA DE DOCUMENTOS compacta igual (filename + id; botones por fila con UN solo formulario compartido) y "Actualizar fuente" VISIBLE sin tildar ni buscar nada (que este en la fila del documento, a la vista)."

S6 (HACER 5 — verbatim). "5. MANTENER: los labels literales de los actos (ingest-texts.ts), los data-testid existentes (entity-overrides-update-submit, entity-overrides-update-confirm-button, entity-overrides-supersede-document-submit, entity-overrides-retire-submit, entity-overrides-retire-confirm-button, entity-overrides-supersede-relationship-submit, entity-overrides-update-file, etc.) y todos los asserts de comportamiento. Actualizar SOLO los asserts que cambien por el layout (orden en el DOM, formularios que ya no estan por fila, paginado/filtros). Nada de aflojar asserts de path/metodo/body."

S7 (HACER 6 — verbatim). "6. TESTS: nuevos para default include_retired=false, filtros (texto/type/estado), paginado, formulario unico compartido (abre con la relacion elegida, manda el body exacto con el relationshipId correcto), y que "Actualizar fuente" es visible en la fila del documento sin interaccion previa. RED antes / GREEN despues. Esperas deterministas."

S8 (GATES — verbatim). "GATES: cd web && npm test x2 (baseline 33 files / 1088 pass / 0 fail) + npm run typecheck; cd server && npm run typecheck + feature-doc (los 4 fallos preexistentes). Si falta node_modules, copia scratch con los del clon primario y declaralo."

S9 (ODD — verbatim). "ODD: nueva feature doc odd/tasks/<slug>.md + linea del censo en server/test/feature-doc.test.ts en el MISMO commit."

S10 (cerco — verbatim). "Base: main cb48c36aa79fb3c08bb3df9f3da7f0a31e2fa93a (tu worktree ya esta ahi). Sin push, sin amend, checkout primario intacto, nada en llm-wiki-compiler ni core/par/evidence. NO cambies contratos de red ni la logica de los actos (mismos endpoints, mismos bodies, mismas validaciones); es reordenamiento + compactacion + filtros."

S11 (reporte — verbatim). "Reporta: commits 40-char, diff stat, RED/GREEN crudo, counts, lista de asserts cambiados (antes/despues), y confirmacion de que endpoints/bodies/validaciones no cambiaron."

S12 (include_retired default — Lead decision). La lista de relaciones, al montar, pide GET /stacks/:stackId/relationships?include_retired=false (parametro existente con valor explicito "false", porque el default upstream es true). El checkbox entity-overrides-include-retired arranca destildado; tildarlo pide include_retired=true; destildarlo pide include_retired=false. Solo cambia el valor del query param existente include_retired; ningun otro endpoint, body ni validacion cambia. El assert existente que esperaba que el primer GET omitiera el query es el unico assert de default que se actualiza.

S13 (paginado — Lead decision). Boton "Mostrar mas": la lista de relaciones renderiza las primeras 25 filas filtradas; el boton entity-overrides-relationships-show-more agrega las siguientes 25; un contador visible indica mostradas/total. Cualquier cambio de busqueda, filtro, include_retired o recarga reinicia el paginado a 25.

S14 (filtros — Lead decision). Busqueda por texto case-insensitive por substring sobre fromLabel, toLabel, type y relationshipId (campo null/ausente no coincide). El filtro por type se deriva de los types presentes en las filas cargadas (nunca de KNOWN_RELATIONSHIP_TYPES) con opcion "todos". El filtro por estado usa RelationshipState (active/retired/superseded) con opcion "todos". Contador visible de activas y retiradas.

S15 (formulario compartido — Lead decision). Un solo formulario compartido por lista, renderizado fuera de las filas: relaciones (Retirar | Superseder segun el boton de la fila, prefijado con la relacion elegida: from->to, type, estado) y documentos (Superseder | Actualizar fuente segun el boton de la fila, prefijado con el documento elegido). Los botones de fila solo abren el formulario; el formulario se renderiza una sola vez en el DOM y ningun data-testid existente se elimina ni se duplica. Todos los data-testid existentes de los formularios por fila (retire-*, supersede-relationship-*, supersede-document-*, update-*) pasan al formulario compartido con el mismo nombre. El supersededBy de relacion es un input de texto de relationshipId con el data-testid existente entity-overrides-relationship-superseded-by; el de documento conserva su select existente con entity-overrides-document-superseded-by. Botones nuevos y contenedores nuevos usan data-testid kebab-case con prefijo entity-overrides-: entity-overrides-retire-open, entity-overrides-supersede-relationship-open, entity-overrides-supersede-document-open, entity-overrides-update-source-open, entity-overrides-relationship-shared-form, entity-overrides-document-shared-form, entity-overrides-shared-form-target, entity-overrides-relationships-search, entity-overrides-relationships-type-filter, entity-overrides-relationships-state-filter, entity-overrides-relationships-counter, entity-overrides-relationships-show-more, entity-overrides-advanced-toggle, entity-overrides-advanced-content.

S16 (copy — Lead decision). Todo texto visible nuevo vive en web/src/lib/ingest-texts.ts en la familia entityOverrides* y se lee via ingestText; cero strings visibles hardcodeados en el componente.

S17 (supersede de s6-entity-override-actions.md S11 — Lead decision). Esta feature supersede S11 de odd/tasks/s6-entity-override-actions.md solo en que la vista «Actualizar fuente» pasa al formulario compartido de documentos y documentos se renderiza antes que relaciones; todos los labels de actos, data-testid y asserts de comportamiento de s6-entity-override-actions siguen vigentes salvo lo que cambian S6 y S12-S15 de este documento.

S18 (panel simple por defecto — Manager, verbatim). "1) PANEL POR DEFECTO (simple): arriba la lista de DOCUMENTOS (compacta) con «Actualizar fuente» como accion principal (y «Recompilar» ya vive en la fila de ingesta); nada mas visible a primera vista."

S19 (acciones avanzadas — Manager, verbatim). "2) TODO LO DEMAS DETRAS de un desplegable «Acciones avanzadas» (CERRADO por defecto; <details>/<summary> o similar con aria correcta): la lista «Relaciones del stack» (con buscador, filtros, paginado, fila compacta de una linea, retiradas ocultas por defecto como ya pedimos) y los botones «Retirar la relación», «Superseder la relación», «Superseder el documento» (cada uno con su formulario unico prefijado al seleccionar la fila)."

S20 (micro-explicaciones — Manager, verbatim). "3) MICRO-EXPLICACION de una linea junto a cada accion avanzada (tooltip o texto corto):
 · Superseder = "marcar como reemplazado por otro (no borra; la relación vieja sigue sirviéndose)" (para relacion y documento).
 · Retirar = "la saca de lo servido".
 · Actualizar fuente = "reemplaza el contenido de este documento y retira las relaciones que ya no se sostienen"."

S21 (cerco de la ampliacion — Manager, verbatim). "4) NO cambiar contratos/endpoints/validaciones; mantener labels literales de los actos, data-testid y asserts (actualizar solo los de layout). Tests nuevos: desplegable cerrado por defecto (relaciones y acciones avanzadas NO visibles al abrir el panel), abierto muestra las relaciones, y «Actualizar fuente» visible sin abrir nada. RED/GREEN. Gates web npm test x2 + typecheck; server typecheck + feature-doc; ODD/censo.
Reporta commit(s) 40-char, diff stat, RED/GREEN crudo, counts y los textos exactos de las micro-explicaciones. Sin push."

S22 (desplegable — Lead decision). El desplegable es un control accesible: boton entity-overrides-advanced-toggle con aria-expanded y aria-controls, y su contenido (entity-overrides-advanced-content) NO se renderiza mientras esta cerrado. Cerrado por defecto. La carga de relaciones (GET con include_retired) sigue ocurriendo al montar aunque la UI este cerrada; abrir el desplegable no emite requests nuevos. Las micro-explicaciones son texto visible corto junto a cada accion (no solo title), con su propio data-testid.

S23 (AMPLIACION 2 — Manager, verbatim). "AMPLIACION 2 DE LA MISMA UNIT (feat/s6-panel-ux, misma rama, antes de reportar/cerrar; si ya cerraste, commit encima en esta rama): DECISION DEL USUARIO — SACAR las acciones de SUPERSEDE de la UI." followed by the six numbered items quoted verbatim as received:

1) ELIMINAR de la UI TODO lo de supersede: "Superseder la relación", "Superseder el documento", sus formularios, el selector/input supersededBy, sus labels/testids y textos, y las llamadas web supersedeRelationship / supersedeDocument SI QUEDAN SIN USO. Decidi y decilo: preferible quitarlas tambien de la lib web (web/src/lib/api.ts) si nada mas las usa; si las dejas, que sea solo export sin UI y decilo explicitamente.
2) "Acciones avanzadas" (CERRADO por defecto) queda SOLO con: lista de relaciones (buscador/filtros/paginado, retiradas ocultas por defecto, fila compacta de una linea, badge de estado incluyendo retired/superseded si llegan) + "Retirar la relación" (UN solo formulario prefijado al seleccionar la fila, reason+actor, confirmar/cancelar, resultado/error).
3) Panel por defecto: lista de DOCUMENTOS compacta arriba con "Actualizar fuente" como accion principal (y nada mas visible).
4) NO tocar backend/BFF: las rutas BFF y backend de supersede (relationships/:id/supersede y documents/:id/supersede) y el tool MCP SIGUEN existiendo, solo se dejan de exponer en la UI. Si esas rutas BFF quedan sin consumidor NO las borres; sus tests server quedan.
5) Micro-textos: "Retirar la relación" = "la saca de lo servido"; "Actualizar fuente" = "reemplaza el contenido de este documento y retira las relaciones que ya no se sostienen".
6) TESTS: actualizar/eliminar los asserts de los supersede UI; MANTENER los de servidor/BFF; nuevos: assert de AUSENCIA (en la UI no existe ningun boton/form de supersede), acciones avanzadas cerradas por defecto, "Actualizar fuente" visible sin abrir nada. RED/GREEN. Gates web npm test x2 + typecheck; server typecheck + focales; feature-doc; ODD/censo.
Reporta: commits 40-char, diff stat, RED/GREEN crudo, counts, que quedo de la lib web (métodos borrados o conservados), y los textos exactos. Sin push.

S24 (lib web — Manager decision). supersedeRelationship y supersedeDocument y sus tipos/readers se CONSERVAN exportados en web/src/lib/api.ts (y relationships.ts si aplica) con sus tests, aunque ningun componente los use; quedan reservados para una futura UI, documentado con un comentario en el codigo y en este documento. Nada en server/ se toca.

S25 (acciones avanzadas — Lead decision). El contenido del desplegable contiene SOLO la lista de relaciones y la accion Retirar la relacion con su formulario compartido; no hay boton ni formulario de supersede de documento en ninguna parte.

S26 (micro-textos — Lead decision). Retirar la relacion: "la saca de lo servido"; Actualizar fuente: "reemplaza el contenido de este documento y retira las relaciones que ya no se sostienen". No queda micro-texto de supersede.

S27 (BFF/backend intactos — Lead decision). Las rutas BFF y backend de supersede y el tool MCP siguen existiendo y sus tests server quedan; solo se dejan de exponer en la UI.

S28 (tests — Lead decision). Se eliminan/actualizan los asserts de supersede de la UI y se mantienen los de servidor/BFF; se agregan asserts de ausencia de UI de supersede, de acciones avanzadas cerradas por defecto (relaciones y contenido avanzado no estan en el DOM al abrir el panel), de que abrir muestra las relaciones, y de que «Actualizar fuente» esta en la fila del documento visible sin interaccion previa.

## Tasks

| ID | Task | Spec | Route | Commit |
| --- | --- | --- | --- | --- |
| T1 | Feature document odd/tasks/s6-panel-ux.md + census line in server/test/feature-doc.test.ts | S1-S22 | gentle-ai-worker | pending close-out |
| T2 | UI restructure: documents first with visible «Actualizar fuente», compact one-line rows, single shared form per list, «Acciones avanzadas» closed-by-default disclosure with aria, micro-explanations, no supersede UI, layout asserts + new tests | S2, S4, S5, S6, S7, S15, S16, S17, S18, S19, S20, S21, S22, S23, S24, S25, S26, S27, S28 | gentle-ai-worker | pending close-out |
| T3 | Relationships list: default include_retired=false, active/retired counter, text/type/state filters, «Mostrar mas» pagination, tests | S3, S7, S12, S13, S14, S21 | gentle-ai-worker | pending close-out |
| T4 | Close-out: real commit SHAs, gate evidence, verifier verdict in Log | S8, S9 | gentle-ai-worker | pending close-out |

## Supersedes

| Spec | Superseded by | Why |
| --- | --- | --- |
| odd/tasks/s6-entity-override-actions.md S11 (no toques la vista de «Actualizar fuente») | This document S5, S15, S18 | La vista «Actualizar fuente» ahora vive en el formulario compartido de documentos y los documentos se muestran antes que las relaciones; sus labels y data-testid se conservan. |
| S4 (clause «Botones "Retirar" / "Superseder" en la fila ... supersededBy+reason+actor»), S15 (clause «relaciones (Retirar | Superseder ...)» y «supersededBy de relacion/documento»), S17 (clause «todos los labels ... salvo lo que cambian S6 y S12-S15»), S19 (clause «los botones «Retirar la relación», «Superseder la relación», «Superseder el documento»») | This document S23, S24, S25, S26 | AMPLIACION 2 (Manager, decision del usuario): las acciones de supersede salen de la UI por completo — sin boton, formulario, campo supersededBy ni label; los metodos web quedan exportados y reservados para una futura UI. |
| odd/tasks/s6-entity-override-actions.md S5, S6 (clauses about the supersede UI actions) | This document S23, S25, S26, S27 | AMPLIACION 2: el panel deja de ofrecer las acciones de supersede; las rutas BFF, backend y el tool MCP y sus tests server quedan intactos. |

## Log

L1 (requester, verbatim): Project assignment for branch feat/s6-panel-ux:

UNIDAD DE UX del panel S6 (entity-overrides). Base: main cb48c36aa79fb3c08bb3df9f3da7f0a31e2fa93a (tu worktree ya esta ahi). Sin push, sin amend, checkout primario intacto, nada en llm-wiki-compiler ni core/par/evidence. NO cambies contratos de red ni la logica de los actos (mismos endpoints, mismos bodies, mismas validaciones); es reordenamiento + compactacion + filtros.

PROBLEMA (reportado por el usuario real): con ~500 relaciones (retiradas incluidas) y DOS formularios inline por fila el panel es inviable, y NO ENCUENTRA el boton "Actualizar fuente" porque la lista de documentos esta enterrada debajo de la de relaciones.

HACER:
1. DOCUMENTOS PRIMERO (arriba del panel, apenas debajo del heading), RELACIONES DESPUES.
2. LISTA DE RELACIONES:
 · default include_retired=false (hoy pide con retiradas): checkbox para incluir retiradas + contador de activas/retiradas.
 · buscador por texto (fromLabel/toLabel/type/relationshipId), filtro por type y filtro por estado.
 · paginado: 25 o 50 por pagina, o boton "Mostrar mas".
3. FILA DE RELACION COMPACTA: UNA linea (from -> to · type · polarity · modality · badge de estado; relationshipId mono copiable). SIN formularios inline. Botones "Retirar" / "Superseder" en la fila abren UN SOLO formulario compartido (fuera de las filas), prefijado con la relacion elegida (from->to/type/estado), con reason+actor / supersededBy+reason+actor, confirmar/cancelar, resultado y error. El selector de supersededBy NO puede ser un desplegable de 500 entradas: input de relationshipId o select filtrable.
4. LISTA DE DOCUMENTOS compacta igual (filename + id; botones por fila con UN solo formulario compartido) y "Actualizar fuente" VISIBLE sin tildar ni buscar nada (que este en la fila del documento, a la vista).
5. MANTENER: los labels literales de los actos (ingest-texts.ts), los data-testid existentes (entity-overrides-update-submit, entity-overrides-update-confirm-button, entity-overrides-supersede-document-submit, entity-overrides-retire-submit, entity-overrides-retire-confirm-button, entity-overrides-supersede-relationship-submit, entity-overrides-update-file, etc.) y todos los asserts de comportamiento. Actualizar SOLO los asserts que cambien por el layout (orden en el DOM, formularios que ya no estan por fila, paginado/filtros). Nada de aflojar asserts de path/metodo/body.
6. TESTS: nuevos para default include_retired=false, filtros (texto/type/estado), paginado, formulario unico compartido (abre con la relacion elegida, manda el body exacto con el relationshipId correcto), y que "Actualizar fuente" es visible en la fila del documento sin interaccion previa. RED antes / GREEN despues. Esperas deterministas.
GATES: cd web && npm test x2 (baseline 33 files / 1088 pass / 0 fail) + npm run typecheck; cd server && npm run typecheck + feature-doc (los 4 fallos preexistentes). Si falta node_modules, copia scratch con los del clon primario y declaralo.
ODD: nueva feature doc odd/tasks/<slug>.md + linea del censo en server/test/feature-doc.test.ts en el MISMO commit.
Reporta: commits 40-char, diff stat, RED/GREEN crudo, counts, lista de asserts cambiados (antes/despues), y confirmacion de que endpoints/bodies/validaciones no cambiaron.

L2 (Manager extension, verbatim):

AMPLIACION DE LA MISMA UNIT (instruccion del usuario via Chief; aplica a esta rama feat/s6-panel-ux, no abras otra): SIMPLIFICAR la UI. Si ya cerraste, agrega un commit encima en ESTA rama antes de reportar (no integramos dos veces).

1) PANEL POR DEFECTO (simple): arriba la lista de DOCUMENTOS (compacta) con «Actualizar fuente» como accion principal (y «Recompilar» ya vive en la fila de ingesta); nada mas visible a primera vista.
2) TODO LO DEMAS DETRAS de un desplegable «Acciones avanzadas» (CERRADO por defecto; <details>/<summary> o similar con aria correcta): la lista «Relaciones del stack» (con buscador, filtros, paginado, fila compacta de una linea, retiradas ocultas por defecto como ya pedimos) y los botones «Retirar la relación», «Superseder la relación», «Superseder el documento» (cada uno con su formulario unico prefijado al seleccionar la fila).
3) MICRO-EXPLICACION de una linea junto a cada accion avanzada (tooltip o texto corto):
 · Superseder = "marcar como reemplazado por otro (no borra; la relación vieja sigue sirviéndose)" (para relacion y documento).
 · Retirar = "la saca de lo servido".
 · Actualizar fuente = "reemplaza el contenido de este documento y retira las relaciones que ya no se sostienen".
4) NO cambiar contratos/endpoints/validaciones; mantener labels literales de los actos, data-testid y asserts (actualizar solo los de layout). Tests nuevos: desplegable cerrado por defecto (relaciones y acciones avanzadas NO visibles al abrir el panel), abierto muestra las relaciones, y «Actualizar fuente» visible sin abrir nada. RED/GREEN. Gates web npm test x2 + typecheck; server typecheck + feature-doc; ODD/censo.
Reporta commit(s) 40-char, diff stat, RED/GREEN crudo, counts y los textos exactos de las micro-explicaciones. Sin push.

L3 (T2 work unit — AMPLIACION 2 + Lead decisions D-A..D-F, with the Manager correction recorded).

AMPLIACION 2 (Manager, verbatim):

AMPLIACION 2 DE LA MISMA UNIT (feat/s6-panel-ux, misma rama, antes de reportar/cerrar; si ya cerraste, commit encima en esta rama): DECISION DEL USUARIO — SACAR las acciones de SUPERSEDE de la UI.
1) ELIMINAR de la UI TODO lo de supersede: "Superseder la relación", "Superseder el documento", sus formularios, el selector/input supersededBy, sus labels/testids y textos, y las llamadas web supersedeRelationship / supersedeDocument SI QUEDAN SIN USO. Decidi y decilo: preferible quitarlas tambien de la lib web (web/src/lib/api.ts) si nada mas las usa; si las dejas, que sea solo export sin UI y decilo explicitamente.
2) "Acciones avanzadas" (CERRADO por defecto) queda SOLO con: lista de relaciones (buscador/filtros/paginado, retiradas ocultas por defecto, fila compacta de una linea, badge de estado incluyendo retired/superseded si llegan) + "Retirar la relación" (UN solo formulario prefijado al seleccionar la fila, reason+actor, confirmar/cancelar, resultado/error).
3) Panel por defecto: lista de DOCUMENTOS compacta arriba con "Actualizar fuente" como accion principal (y nada mas visible).
4) NO tocar backend/BFF: las rutas BFF y backend de supersede (relationships/:id/supersede y documents/:id/supersede) y el tool MCP SIGUEN existiendo, solo se dejan de exponer en la UI. Si esas rutas BFF quedan sin consumidor NO las borres; sus tests server quedan.
5) Micro-textos: "Retirar la relación" = "la saca de lo servido"; "Actualizar fuente" = "reemplaza el contenido de este documento y retira las relaciones que ya no se sostienen".
6) TESTS: actualizar/eliminar los asserts de los supersede UI; MANTENER los de servidor/BFF; nuevos: assert de AUSENCIA (en la UI no existe ningun boton/form de supersede), acciones avanzadas cerradas por defecto, "Actualizar fuente" visible sin abrir nada. RED/GREEN. Gates web npm test x2 + typecheck; server typecheck + focales; feature-doc; ODD/censo.
Reporta: commits 40-char, diff stat, RED/GREEN crudo, counts, que quedo de la lib web (métodos borrados o conservados), y los textos exactos. Sin push.

MANAGER CORRECTION (applies now, supersedes Lead decision D-A and the first transcribed S24): the UI stays without any supersede button/form/selector/label/testid (unchanged); the WEB LIB keeps `supersedeRelationship` and `supersedeDocument` plus their types/readers in web/src/lib/api.ts (and relationships.ts where applicable), EXPORTED and WITH THEIR TESTS, even though no component uses them; they carry a code comment stating they are reserved for a future UI (no component consumes them today). Deletion was briefly planned under D-A and overridden by the Manager before any write, so nothing had to be reverted. BFF/backend/MCP untouched.

T2 / S# mapping. Covered by this work unit: S2, S4, S5, S6, S7 (the layout/shared-form/absence tests of it), S15, S16, S17, S18, S19, S20, S21 (layout tests + gates), S22, S23, S24, S25, S26, S27, S28. NOT covered here (T3 owns them): S3, S12, S13, S14 and the T3-specific clauses of S7 (first GET with include_retired=false, counter, text/type/state filters, pagination). S1 is the problem statement; S8/S9 close-out evidence belongs to T4. In T2 the relationships listing keeps its current include_retired behavior: the first mount GET still omits the query parameter and the checkbox starts unticked.

Changed paths: web/src/components/entity-overrides.tsx (restructured), web/src/lib/ingest-texts.ts (copy keys), web/src/components/entity-overrides.test.tsx (asserts + new tests), web/src/lib/api.ts (reservation comments only, no behavior change), odd/tasks/s6-panel-ux.md (this bookkeeping). No server/ file touched; relationships.ts untouched; api.test.ts untouched (its supersede tests still pass inside the 1088).

Layout delivered: documents section first (right after the panel heading) with one visible `entity-overrides-update-source-hint` line and, in every document row, a visible `entity-overrides-update-source-open` button labelled «Actualizar fuente»; ONE shared document form (`entity-overrides-document-shared-form` wrapping the existing `entity-overrides-update-form`) rendered below the list, outside the rows, only when a row opened it, prefilled through `entity-overrides-shared-form-target` (`filename · id`) and keeping every existing update data-testid; then the «Acciones avanzadas» disclosure (`entity-overrides-advanced-toggle`, aria-expanded/aria-controls, closed by default, content `entity-overrides-advanced-content` NOT rendered while closed) holding only the relationships section (`entity-overrides-relationships`, title `entity-overrides-relationships-title` with the existing literal «Relaciones de este Stack», the include_retired checkbox, the retirar hint and the compact one-line rows: from, to, type, polarity, modality, state badge word active/retired/superseded, and the relationshipId in a `<code>` monospace element); each relationship row carries ONE button `entity-overrides-retire-open` («Retirar la relación»), hidden on retired/superseded rows and on rows without relationshipId; ONE shared retire form (`entity-overrides-relationship-shared-form` wrapping the existing `entity-overrides-retire-form`) rendered outside the rows only when opened, prefilled through `entity-overrides-shared-form-target` (`from -> to · type · estado`), keeping every existing retire data-testid and the exact POST path/body, plus a close control `entity-overrides-retire-form-close` (and `entity-overrides-update-form-close` for the document form). No supersede form/button/select/label remains anywhere. The S7 honest notice paragraph was removed with its key `entityOverridesHonestNotice` because two of its three clauses described supersede; the two micro-explanations replace it.

Copy keys added (all read through `ingestText`, zero hardcoded visible strings in the component): `entityOverridesAdvancedToggle` = "Acciones avanzadas"; `entityOverridesUpdateSourceHint` = "reemplaza el contenido de este documento y retira las relaciones que ya no se sostienen"; `entityOverridesRetireHint` = "la saca de lo servido"; `entityOverridesSharedRelationshipTarget(from, to, type, state)` = "`${from} -> ${to} · ${type} · ${state}`"; `entityOverridesSharedDocumentTarget(filename, id)` = "`${filename} · ${id}`"; `entityOverridesFieldLabel(field)` = "`${field}: `" (label half of the monospace relationshipId field). Copy keys deleted after grep confirmed no other consumer: `entityOverridesSupersedeRelationship`, `entityOverridesSupersedeDocument`, `entityOverridesSupersededByLabel`, `entityOverridesChooseSupersededBy`, `entityOverridesSupersedeValidation`, `entityOverridesSuperseding`, `entityOverridesHonestNotice`. Kept: every act label ("Retirar la relación", "Actualizar fuente", "Cancelar", confirm/pending/error/outcome copy) and `entityOverridesStateSuperseded` / STATE_WORDS for the badge.

Lib web decision: methods CONSERVED. `ApiClient.supersedeRelationship` and `ApiClient.supersedeDocument` stay exported in web/src/lib/api.ts, their result types and readers stay in web/src/lib/relationships.ts, and their tests stay in web/src/lib/api.test.ts (file unmodified). The reservation comment stating "RESERVED FOR A FUTURE UI (s6-panel-ux, S24): no component consumes this method today ..." lives in the doc block of each of the two methods in web/src/lib/api.ts. No server file and no BFF route was touched.

RED (raw, before any source edit): `cd web && npx vitest run src/components/entity-overrides.test.tsx` -> EXIT 1; `Test Files 1 failed (1)`; `Tests 58 failed | 5 passed (63)`. Passing on RED: "draws filename and id for each document row", "shows the server's sentence verbatim when the document listing fails", "names the real per-document Recompilar control in the updated copy", "entityOverridesUpdateWikiStateMessage: ...", "mounts nothing and asks for nothing when the link names no Stack".

GREEN (raw, after implementation): `cd web && npx vitest run src/components/entity-overrides.test.tsx` -> EXIT 0; `Test Files 1 passed (1)`; `Tests 63 passed (63)`.

Gates: `cd web && npm test` run 1 -> EXIT 0, `Test Files 33 passed (33)`, `Tests 1088 passed (1088)`, 0 failed; run 2 -> EXIT 0, `Test Files 33 passed (33)`, `Tests 1088 passed (1088)`, 0 failed (same totals as the 33/1088 baseline: 13 old tests removed, 13 added). `cd web && npm run typecheck` -> EXIT 0, no diagnostics. `cd server && npm run typecheck` -> EXIT 0. `cd server && node --experimental-strip-types --test test/feature-doc.test.ts` -> EXIT 1, `tests 74 / pass 70 / fail 4`, the 4 pre-existing failures only (chat-mermaid-codeblocks.md pending rows; tests 68, 69, 70), no new one. Supersede server focals `node --experimental-strip-types --test test/stack-scope-gate.test.ts test/document-source-update.test.ts test/contradiction-actions.test.ts test/entity-override-list.test.ts` -> EXIT 0, `tests 92 / pass 92 / fail 0`.

Changed asserts (before -> after):
- Relationship field order (3 reader tests): before `[["relationshipId", ...], ["from", ...], ["to", ...], ["type", ...], ["polarity", ...], ["modality", ...], ["estado", "estado: active"]]` -> after `[["from", ...], ["to", ...], ["type", ...], ["polarity", ...], ["modality", ...], ["estado", "estado: active"], ["relationshipId", ...]]` (from->to->type->polarity->modality->badge->id, the compact line of S4).
- Active row controls: before `expect(active.querySelectorAll("form")).toHaveLength(2)` -> after `expect(active.querySelectorAll("form")).toHaveLength(0)`, `expect(active.querySelectorAll("button")).toHaveLength(1)` and `within(active).getByTestId("entity-overrides-retire-open")`. Retired/superseded rows keep `querySelectorAll("form, button, input, select, textarea")` = 0 (not weakened).
- Relationship listing tests (mount paths, empty, 404, 422, include_retired toggle) now open the disclosure first; the GET URL/query assertions are unchanged byte for byte.
- Retire action tests: scope moved from the row to the shared form (open advanced + click the row's `entity-overrides-retire-open`); the POST path, the exact `{reason, actor}` body, its key order, the no-request-on-blank cases, the confirmation step and the `GET, GET, POST` refusal sequence are unchanged. The pending test dropped the assert on the deleted `entity-overrides-supersede-relationship-submit`; the added `entity-overrides-retire-form-close` test is new.
- Document source update tests: scope moved from the row to the shared document form opened by the row's `entity-overrides-update-source-open`; the PUT path, the single multipart `file` field, the confirm step, the outcome fields, the per-state copy and every error-case message are unchanged.
- Removed supersede UI asserts/tests: the 6 relationship-supersede tests, the 6 document-supersede tests and the S7 honest-notice test (replaced by the two micro-explanation asserts); the mount-point test's honest-notice assert became `entity-overrides-update-source-hint` plus the row's `entity-overrides-update-source-open`.
- New tests (13): relationshipId monospace element; «Actualizar fuente» visible in the row with no prior interaction; advanced closed by default (toggle aria-expanded=false, aria-controls, content/relationships/checkbox absent from the DOM); opening shows the relationships list with zero new requests; closing removes them with zero new requests; documents section precedes the disclosure and the relationships list; each micro-explanation rendered once with its exact text; absence of every supersede testid/form/select/label with the whole UI open plus the 7 deleted copy keys; superseded state badge kept with no action; shared retire form rendered once outside the rows, prefilled and sending the exact body with the chosen relationshipId; shared retire form close control; shared update form rendered once below the list, prefilled and sending the PUT for the chosen document; shared update form close control.

Endpoints/bodies/validations: unchanged. No server, BFF or MCP route was modified; the panel's only network calls remain `GET /stacks/:id/relationships` (first mount omits `include_retired`), `GET /stacks/:id/documents`, `POST /stacks/:id/relationships/:rid/retire` with `{reason, actor}` and `PUT /stacks/:id/documents/:did` with the single multipart `file` field. This work unit closes T2; Commit stays `pending close-out` until the parent records the real SHA.
