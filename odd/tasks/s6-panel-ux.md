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

## Tasks

| ID | Task | Spec | Route | Commit |
| --- | --- | --- | --- | --- |
| T1 | Feature document odd/tasks/s6-panel-ux.md + census line in server/test/feature-doc.test.ts | S1-S22 | gentle-ai-worker | pending close-out |
| T2 | UI restructure: documents first with visible «Actualizar fuente», compact one-line rows, single shared form per list, «Acciones avanzadas» closed-by-default disclosure with aria, micro-explanations, layout asserts + new tests | S2, S4, S5, S6, S7, S15, S16, S17, S18, S19, S20, S21, S22 | gentle-ai-worker | pending close-out |
| T3 | Relationships list: default include_retired=false, active/retired counter, text/type/state filters, «Mostrar mas» pagination, tests | S3, S7, S12, S13, S14, S21 | gentle-ai-worker | pending close-out |
| T4 | Close-out: real commit SHAs, gate evidence, verifier verdict in Log | S8, S9 | gentle-ai-worker | pending close-out |

## Supersedes

| Spec | Superseded by | Why |
| --- | --- | --- |
| odd/tasks/s6-entity-override-actions.md S11 (no toques la vista de «Actualizar fuente») | This document S5, S15, S18 | La vista «Actualizar fuente» ahora vive en el formulario compartido de documentos y los documentos se muestran antes que las relaciones; sus labels y data-testid se conservan. |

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
