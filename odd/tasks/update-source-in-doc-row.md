# Feature: update-source-in-doc-row

Mover «Actualizar fuente» del panel S6 a la fila del documento en el panel de ingesta, y cambiar «Recompilar» para que use la ruta compile-only del backend en vez de re-ingestar.

Status: in progress
Branch: feat/update-source-in-doc-row
Created: 2026-12-23
Requester: Manager

## Specs

S1 (ubicacion, verbatim). «Mover «Actualizar fuente» de entity-overrides.tsx a la fila de cada documento en IngestJobsPanel.tsx: mismo flujo (boton -> input file -> boton «Confirmar la actualización» -> resultado con wikiSource/retiredEdges/errores, con los textos por estado que ya existen) adaptado al estilo de la fila.»

S2 (preservacion, verbatim). «Mantene los labels literales, los data-testid existentes (entity-overrides-update-submit, entity-overrides-update-confirm-button, entity-overrides-update-file, entity-overrides-update-cancel, y los testids del resultado/errores) y TODOS los asserts de comportamiento (path, metodo, body multipart, validacion de archivo requerido con CERO requests, mapeo de errores, textos por wikiSource); actualiza SOLO los asserts que cambien por el layout/ubicacion.»

S3 (panel S6, verbatim). «El panel S6 (entity-overrides.tsx) queda SIN lista de documentos (si ya no aporta, retirala): «Acciones avanzadas» (cerrado por defecto) queda solo con la lista de relaciones + «Retirar la relación» (como ya quedo), sin supersede. Si el panel S6 queda vacio del todo, decisilo: podes dejar un componente minimo o montar las relaciones directo desde IngestJobsPanel, pero no dejes un heading vacio.»

S4 (Recompilar, verbatim). «OJO: hay un BUG abierto del flujo «Actualizar fuente» -> «Recompilar» (el re-ingest re-lee la fuente vieja). El fix de «Recompilar» (compile-only) puede cambiar el handler de ese boton. NO dupliques handlers ni lo toques ahora: hace el movimiento del boton; el wiring de «Recompilar» se ajusta cuando llegue ese fix.»

S5 (tests jsdom, verbatim). «Tests jsdom/testing-library con stub: boton «Actualizar fuente» PRESENTE en la fila del documento y AUSENTE del panel S6; flujo completo desde la fila (input file -> confirmar -> PUT con path/metodo/multipart exactos y body file -> resultado con wikiSource/retiredEdges); validacion de archivo requerido con CERO requests; errores (409 extension_mismatch, hash_conflict con existingDocumentId, 413) mostrados; «Acciones avanzadas» cerrado por defecto y abrir muestra relaciones. RED antes / GREEN despues, esperas deterministas.»

S6 (Stack del acto, decision Lead). El PUT de «Actualizar fuente» usa el Stack efectivo que la fila ya usa para sus acciones hermanas (choice-first, el mismo valor que pasan ingestDocument/recompileDocument); sin eleccion es el Stack del link, de modo que el path queda byte-identico al del panel S6 de hoy.

S7 (un solo formulario abierto, decision Lead). Un solo formulario de actualizacion abierto a la vez, renderizado dentro del <li> de ese documento; la fila del documento suma de forma aditiva data-testid="document-list-row"; ningun data-testid existente se elimina ni se duplica en el DOM.

S8 (estado local, decision Lead). El estado de la actualizacion de fuente queda local al componente de la fila (no se muda a use-ingest.ts) y el handler de «Recompilar» no se toca en T1.

S9 (supersedes). Reubica la accion y la lista de documentos: supersede odd/tasks/document-source-update.md S6, S14 y S16, y odd/tasks/s6-panel-ux.md S2, S5, S15, S18, S20, S22, S26 y S28 en lo relativo a la fila de documentos del panel S6 y a la ubicacion de «Actualizar fuente».

S10 (GETs del panel S6). El panel S6 ya no pide GET /stacks/:stackId/documents; los asserts existentes que contaban ese GET se reconcilian (solo conteo), sin tocar el resto del comportamiento.

S11 (BFF compile-only, verbatim). «BFF: ruta nueva POST /stacks/:stackId/documents/:documentId/compile (registrada donde estan las demas; el prefijo /api lo pone nginx/vite como siempre) -> upstream POST /stacks/:stackId/documents/:documentId/compile usando el MISMO deps.ingest (mismo base URL/timeout); passthrough de la convencion (4xx y 503 tal cual con su body; 5xx != 503 -> 502 ingest_service_error, que ya loguea el 5xx upstream). Sin body.»

S12 (web Recompilar, verbatim). «WEB: «Recompilar» en la fila del documento debe llamar a esa ruta compile-only EN VEZ de POST /ingest/jobs {documentId, compile:true}. Estados: en vuelo «Recompilando…», resultado (compilado/dimensiones) o error; mantener label, aria-label y testids; NO re-ingestar (ningun request a /ingest/jobs desde «Recompilar»).»

S13 (tests compile-only, verbatim). «TESTS: server con stub que registra requests (path/metodo exactos del compile-only, SIN body, passthrough 200/409/404/422, 5xx->502) y web jsdom (resultado renderizado, 409/404/422 mostrados, y assert de que «Recompilar» NO llama a /ingest/jobs). Actualizar el/los tests que pinneaban el path viejo (use-ingest / api / IngestionPanel).»

S14 (shape asumido, decision Lead). La respuesta 200 del compile-only se asume CompileResult + dimensions{source}; el lector web tolera campos ausentes y muestra dimensions.source cuando viene. Un compile-only sin body no manda ontologyContract: supersede la mitad Recompilar de odd/tasks/ontology-contract-strict-r2.md S7 y S8(b) y de odd/tasks/ui-recompile.md S3, L3 y L4.

S15 (riesgo residual, decision Lead). El adapter aplica su timeout configurado (INGEST_API_TIMEOUT_MS, 10 s por defecto) al compile sincronico; se acepta como riesgo residual documentado.

## Tasks

| ID | Task | Spec | Route | Commit |
| --- | --- | --- | --- | --- |
| T1 | Mover «Actualizar fuente» del panel S6 a la fila del documento en IngestJobsPanel, con tests jsdom y la feature doc + censo | S1-S10 | gentle-ai-worker | pending close-out |
| T2 | Ruta BFF compile-only POST /stacks/:stackId/documents/:documentId/compile con tests de stub | S11, S13 | gentle-ai-worker | pending |
| T3 | «Recompilar» de la fila llama al compile-only y no a /ingest/jobs, con tests | S12-S14 | gentle-ai-worker | pending |

## Supersedes

| Documento | Spec | Que cambia |
| --- | --- | --- |
| odd/tasks/document-source-update.md | S6, S14, S16 | la accion «Actualizar fuente» y su formulario viven en la fila del documento de IngestJobsPanel, no en entity-overrides.tsx |
| odd/tasks/s6-panel-ux.md | S2, S5, S15, S18, S20, S22, S26, S28 | el panel S6 ya no lista documentos; solo conserva «Acciones avanzadas» con relaciones y «Retirar la relación» |
| odd/tasks/ui-recompile.md | S3, L3, L4 | «Recompilar» deja de crear un job POST /ingest/jobs y pasa a la ruta compile-only sincronica |
| odd/tasks/ontology-contract-strict-r2.md | S7, S8(b) | el compile-only no lleva body, asi que «Recompilar» ya no manda ni muestra ontologyContract; el selector queda para Ingestar |

## Log

L1 (pedido original del Manager, verbatim). «UNIT DE UI: mover «Actualizar fuente» a la FILA DEL DOCUMENTO en IngestJobsPanel (al lado de «Ingestar», «Recompilar», «Quitar del wiki»). Base: main f45f4ae4f9d6eef2e0d42337c903fa6a7fc023eb (tu worktree ya esta ahi). Sin push, sin amend, checkout primario intacto, nada en llm-wiki-compiler ni core/par/evidence. SIN cambios de contrato, endpoints, bodies ni validaciones de los actos.

CONTEXTO: hoy «Actualizar fuente» vive en el panel S6 (web/src/components/entity-overrides.tsx, lista de documentos compacta arriba) y el usuario lo quiere en la fila del documento del panel de ingesta (web/src/components/IngestJobsPanel.tsx:342-448), junto a los 3 botones existentes.

TAREA:
1) Mover «Actualizar fuente» de entity-overrides.tsx a la fila de cada documento en IngestJobsPanel.tsx: mismo flujo (boton -> input file -> boton «Confirmar la actualización» -> resultado con wikiSource/retiredEdges/errores, con los textos por estado que ya existen) adaptado al estilo de la fila. Mantene los labels literales, los data-testid existentes (entity-overrides-update-submit, entity-overrides-update-confirm-button, entity-overrides-update-file, entity-overrides-update-cancel, y los testids del resultado/errores) y TODOS los asserts de comportamiento (path, metodo, body multipart, validacion de archivo requerido con CERO requests, mapeo de errores, textos por wikiSource); actualiza SOLO los asserts que cambien por el layout/ubicacion.
2) El panel S6 (entity-overrides.tsx) queda SIN lista de documentos (si ya no aporta, retirala): «Acciones avanzadas» (cerrado por defecto) queda solo con la lista de relaciones + «Retirar la relación» (como ya quedo), sin supersede. Si el panel S6 queda vacio del todo, decisilo: podes dejar un componente minimo o montar las relaciones directo desde IngestJobsPanel, pero no dejes un heading vacio.
3) OJO: hay un BUG abierto del flujo «Actualizar fuente» -> «Recompilar» (el re-ingest re-lee la fuente vieja). El fix de «Recompilar» (compile-only) puede cambiar el handler de ese boton. NO dupliques handlers ni lo toques ahora: hace el movimiento del boton; el wiring de «Recompilar» se ajusta cuando llegue ese fix.
4) Tests jsdom/testing-library con stub: boton «Actualizar fuente» PRESENTE en la fila del documento y AUSENTE del panel S6; flujo completo desde la fila (input file -> confirmar -> PUT con path/metodo/multipart exactos y body file -> resultado con wikiSource/retiredEdges); validacion de archivo requerido con CERO requests; errores (409 extension_mismatch, hash_conflict con existingDocumentId, 413) mostrados; «Acciones avanzadas» cerrado por defecto y abrir muestra relaciones. RED antes / GREEN despues, esperas deterministas.
GATES: cd web && npm test x2 (baseline actual 34 files / 1144 pass / 0 fail) + npm run typecheck; cd server && npm run typecheck + focales; feature-doc (los 4 fallos preexistentes). Si falta node_modules, copia scratch con los del clon primario y declaralo.
ODD: nueva feature doc odd/tasks/<slug>.md + linea del censo en server/test/feature-doc.test.ts en el MISMO commit.
Reporta: commits 40-char, diff stat, RED/GREEN crudo, counts, lista de asserts cambiados y que quedo del panel S6.»

L2 (ampliacion del Manager en la misma rama, verbatim). «AMPLIACION EN LA MISMA RAMA (feat/update-source-in-doc-row): unit del COMPILE-ONLY. Causa raiz del bug confirmada por el backend:
· POST /api/ingest {source, async, compile} (lo que hoy llama «Recompilar») RE-LEE el source y RE-INGESTA antes de compilar -> sobrescribe wiki.source_documents con los bytes viejos -> la prosa volvia a la vieja.
· COMPILE-ONLY EXISTE en el backend: POST /stacks/:stackId/documents/:documentId/compile (routes/ingest/router.ts:44 en llm-wiki-compiler): lee SOLO los chunks almacenados / contenido actual, SIN re-fetch del source, body NINGUNO, sync, respuesta CompileResult + dimensions{source}, 409 si ocupado. (POST /api/compile compila desde wiki.source_documents.) El shape exacto lo confirmara el Manager backend; arranca con CompileResult + dimensions{source} y 409 ocupado.
· hash_conflict: lo arregla el backend en fix/class2-source-hash-sync (source_hash huerfano); NO intentes arreglar los doc duplicados desde la UI.
HACER (commits encima en esta misma rama):
1) BFF: ruta nueva POST /stacks/:stackId/documents/:documentId/compile (registrada donde estan las demas; el prefijo /api lo pone nginx/vite como siempre) -> upstream POST /stacks/:stackId/documents/:documentId/compile usando el MISMO deps.ingest (mismo base URL/timeout); passthrough de la convencion (4xx y 503 tal cual con su body; 5xx != 503 -> 502 ingest_service_error, que ya loguea el 5xx upstream). Sin body.
2) WEB: «Recompilar» en la fila del documento debe llamar a esa ruta compile-only EN VEZ de POST /ingest/jobs {documentId, compile:true}. Estados: en vuelo «Recompilando…», resultado (compilado/dimensiones) o error; mantener label, aria-label y testids; NO re-ingestar (ningun request a /ingest/jobs desde «Recompilar»).
3) TESTS: server con stub que registra requests (path/metodo exactos del compile-only, SIN body, passthrough 200/409/404/422, 5xx->502) y web jsdom (resultado renderizado, 409/404/422 mostrados, y assert de que «Recompilar» NO llama a /ingest/jobs). Actualizar el/los tests que pinneaban el path viejo (use-ingest / api / IngestionPanel).
GATES: cd web && npm test x2 + npm run typecheck; cd server && npm run typecheck + focales; feature-doc (los 4 preexistentes). ODD: nueva feature doc (o S/Log nuevos si preferis extender la del boton en la fila) + censo en el mismo commit.
Reporta todo junto cuando cierres: commits 40-char, diff stat, RED/GREEN crudo, counts, y el shape de respuesta que asumiste. Sin push.»

L3 (cierre de T1; S1-S10 cubiertos, S11-S15 quedan para T2/T3). «Actualizar fuente» se movio del panel S6 a la fila del documento en `web/src/components/IngestJobsPanel.tsx`: el boton es una accion de fila (`button button--small`, `aria-label` con el filename via la clave aditiva `entityOverridesUpdateSourceLabel` en `web/src/lib/ingest-texts.ts`), abre el formulario DENTRO del `<li>` de ese documento (la fila suma `data-testid="document-list-row"`), y el panel mantiene un solo formulario abierto a la vez (`updateOpenId`); el estado del flujo (archivo elegido, ultimo submit) vive local al componente de fila (`SourceUpdateForm`), no en `use-ingest.ts` (S8), y el handler de «Recompilar» no se toco (S4). El acto es byte-identico: `client.updateDocumentSource(stackId, documentId, file)` con el Stack efectivo de la fila (`ingest.resolvedStackId`, el mismo que pasan `ingestDocument`/`recompileDocument`, S6), `FormData` con un solo campo `file`, labels literales y todos los data-testid de actualizacion conservados (`entity-overrides-update-source-open|-file|-submit|-confirm|-confirm-button|-cancel|-form-close|-validation|-pending|-error|-outcome|-retired-edges-notice|-wiki-state`, `entity-overrides-document-shared-form`, `entity-overrides-shared-form-target`, `entity-overrides-update-result-field`, `entity-overrides-update-retired-edge[-field]`, `entity-overrides-update-retired-edges`, `entity-overrides-update-no-retired-edges`). La micro-explicacion `entity-overrides-update-source-hint` se mudo con la accion al panel de ingesta (una sola vez, junto a la lista de documentos).

Que quedo del panel S6 (`web/src/components/entity-overrides.tsx`): el shell `entity-overrides` con el heading y «Acciones avanzadas» (cerrado por defecto, contenido renderizado solo abierto) con la lista de relaciones + «Retirar la relacion» (GET relations con `include_retired`, contador, filtros, paginacion, formulario compartido de retiro, sin supersede). Se retiraron la lista de documentos, las filas de documento, `DocumentField`, `UpdateResultField`, `RetiredEdgeField`, `sourceUpdateRefusalOf`, `UpdateTarget`, `SourceUpdateFormState`, el estado/handlers de actualizacion y el `useEffect` que pedia `GET /stacks/:stackId/documents` (S10). No quedo ningun heading vacio (S3).

Provision de node_modules: `web/node_modules` y `server/node_modules` NO existen en el worktree y el patron `node_modules/` del `.gitignore` raiz ignora directorios pero no symlinks, asi que un symlink directo dejaba dos entradas `??` en `git status --short`. Se creo cada `node_modules` como directorio real ignorado con un symlink por entrada de paquete hacia el clon primario (`/home/urgosxd/Desktop/ofk/AgentDocumentor/{web,server}/node_modules`), y `git status --short` quedo con solo los archivos editados; nada de node_modules ni scratch se commiteo.

Riesgo de identidad del document id (Risk: item 3): la fila toma `document.id` de `GET /api/documents` (el listado del propio panel de ingesta), mientras el panel S6 tomaba el `id` de `GET /stacks/:stackId/documents`. El PUT viaja a `/stacks/<stackId>/documents/<documentId>` con ese id; si ambas vistas devolvieran identificadores distintos para el mismo documento, el acto pegaria en el path equivocado. El contrato asume que ambos listados publican el mismo document id (el `documentId` que el backend usa para source/compile), pero T1 no lo verifica contra el backend vivo: queda como riesgo residual a confirmar cuando T2/T3 toquen el mismo path.

Evidencia observada (T1):
- RED (focal, 5 archivos): `cd web && npx vitest run src/components/entity-overrides.test.tsx src/components/ingest-jobs.test.tsx src/components/contradiction-actions.test.tsx src/components/corpus-lint-panel.test.tsx src/components/ingest-panel-controls.test.tsx` -> 4 files failed | 1 passed (5); 42 failed | 221 passed (263).
- GREEN (focal, mismos 5 archivos): 5 files passed (5); 263 passed (263), 0 failed.
- Suite web completa (`cd web && npm test`): 34 files passed (34); 1140 passed (1140), 0 failed (baseline 1144: -4 por los tests del listado de documentos del panel S6 que desaparecio con S3/S10).
- `cd web && npm run typecheck`: exit 0. `cd server && npm run typecheck`: exit 0. `cd server && node --experimental-strip-types --test test/feature-doc.test.ts`: 80 tests, 76 pass, 4 fail (los 4 preexistentes: chat-mermaid-codeblocks pendiente/header, censo con chat-mermaid-codeblocks, reglas estructurales de los 3 docs legacy, exencion legacy); ninguna falla nueva y ninguna menciona `update-source-in-doc-row.md`.

Asserts cambiados (y por que):
- `entity-overrides.test.tsx`: (1) `lists relationships and documents on mount...` pasa a `lists relationships on mount ... (S12/S10)` con `seen` = solo el GET de relationships (S10); (2) se elimina `draws filename and id for each document row` (la fila de documento del S6 ya no existe, S3); (3) `says so when a listing is empty...` pierde el wait de `entity-overrides-documents-empty` y el assert de document rows, y suma que no hay seccion ni fila de documentos; (4) los tests de 404 y 422 del listado de relaciones pierden `documents: [doc()]` y el `documentRows()).toHaveLength(1)` lateral; (5) se elimina `shows the server's sentence verbatim when the document listing fails` (S10); (6) `expect(before).toBe(2)` -> `toBe(1)` en 4 tests (search, fila sin relationshipId, cancelar retiro, loop de errores de retiro) y `seen.map(method)` `["GET","GET","POST"]` -> `["GET","POST"]`: solo conteo de los GET de montaje (S10); (7) se elimina `shows «Actualizar fuente» inside the document row with NO prior interaction` (movido a la fila) y `puts the documents section before the advanced disclosure...` (no hay seccion de documentos); (8) `renders each micro-explanation once...` pasa a `renders the retire micro-explanation once...` y afirma que el hint de actualizar fuente ya no esta en el S6; los tests de «Acciones avanzadas» cerrado/abierto/cerrado esperan el GET de montaje (1) en vez de una fila de documento y suman la ausencia de seccion/filas de documento; (9) `has no supersede button...` abre solo el formulario de retiro (el de actualizar fuente ya no vive aca); (10) el test de montaje pasa `documents: [listedRow]` (un `ListedDocument`) al `fakeIngest`, afirma el boton/hint en la fila `document-list-row` y que no sale ningun `GET /stacks/:stackId/documents` (S10).
- `contradiction-actions.test.tsx` y `corpus-lint-panel.test.tsx`: se quita la entrada `GET /api/stacks/:stackId/documents` de la secuencia de GETs de montaje (solo conteo, S10).
- `ingest-jobs.test.tsx`: se agrega el bloque `IngestJobsPanel: «Actualizar fuente» on the document row (S1/S2/S5/S6/S7/S8)` con los asserts migrados del flujo (presencia en la fila / ausencia en el S6, formulario dentro del `<li>` y uno a la vez, PUT exacto path/metodo/multipart con el file, validacion sin archivo con CERO requests, 12 casos de error, resultado con sourceHash/chunks/aristas retiradas, textos por `wikiSource` y dispatch tri-state, aviso de aristas retiradas, pending, cancelar y cerrar).

Sin commits (lo hace el Lead). Commit: pending close-out.»
