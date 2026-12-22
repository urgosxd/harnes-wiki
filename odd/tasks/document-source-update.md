# Feature: document-source-update

Replace a document's source bytes in place through the ingest service (CONTRATO 1),
retiring the graph edges the new content no longer supports. Backend route is not yet
in the backend main: implemented against the contract with stub-upstream tests.

Status: in progress
Branch: feat/document-source-update
Created: 2026-12-22
Requester: Manager

## Specs

S1 (CONTRATO 1 del backend — verbatim). "PUT /stacks/:stackId/documents/:documentId — multipart/form-data con UN campo "file" (mismo parser y MAX_UPLOAD_BYTES). NO lleva reason ni actor (el acto fija reason 'source_replaced', actor 'documents-api')."

S1.1 (200 — verbatim). "200: { documentId (el mismo), sourceHash (sha256 hex), chunks (int), retiredEdges: [{from, to, type, polarity|null, modality|null}] } orden determinista, [] si ninguno. Mismo hash -> 200 no-op idempotente (chunks = count actual, retiredEdges [])."

S1.2 (Errores — verbatim). "Errores con envelope KG extendido aditivamente {detail, code}: 401 auth; 404 code stack_not_found; 404 code document_not_found (missing/otro stack/forgotten); 409 code already_superseded; 409 code extension_mismatch (extension del archivo distinta de la del doc); 409 code hash_conflict (+ existingDocumentId); 400 code invalid_file (form malformado/vacio); 422 code invalid_file (falta file/no-file/bytes indecodificables); 422 array pydantic (UUIDs de path malformados); 413 code payload_too_large."

S1.3 (alcance del backend — verbatim). "la ruta aun NO esta en main del backend: implementar contra contrato, con tests stub, como se hizo con relationships"

S2 (BFF client). server/src/ingest/client.ts expone un metodo nuevo que envia el PUT multipart a /stacks/:stackId/documents/:documentId, con el stackId y el documentId como un unico segmento de path percent-encoded (nunca ?stackId=), cuerpo multipart/form-data con el campo "file" y sin reason ni actor. Devuelve la respuesta upstream sin reformatear (misma forma que el resto de los metodos de acts).

S3 (BFF ruta + passthrough). La ruta BFF PUT /stacks/:stackId/documents/:documentId queda registrada junto a las demas rutas /stacks/:stackId/* (contradiction-routes.ts, cableada en main.ts) y usa el passthrough existente: status < 500 y 503 se reenvian tal cual con el cuerpo del backend; cualquier otro 5xx -> 502 ingest_service_error; IngestServiceUnreachable -> 502 ingest_service_<reason>. El cuerpo del backend (detail + code, y existingDocumentId cuando venga) se conserva para que la UI pueda mapear los codigos. El limite local es MAX_UPLOAD_BYTES y su exceso responde 413 con envelope KG {detail, code:"payload_too_large"}. La ruta no valida extension ni UUIDs localmente: esas respuestas (400/422/404/409) son del backend y se reenvian.

S4 (tests server). Tests node:test con un stub upstream que registra requests: assert de path, metodo PUT, content-type multipart/form-data con boundary y presencia del campo file con el contenido enviado; passthrough byte-for-byte de 200 y de cada codigo: 401, 404 stack_not_found, 404 document_not_found, 409 already_superseded, 409 extension_mismatch, 409 hash_conflict con existingDocumentId, 400 invalid_file, 422 invalid_file, 422 pydantic array, 413 payload_too_large. Un 5xx distinto de 503 se convierte en 502 ingest_service_error.

S5 (WEB lib). web/src/lib/api.ts expone updateDocumentSource(stackId, documentId, file), que arma un FormData con UN campo "file" y lo envia como PUT a /stacks/:stackId/documents/:documentId sin fijar content-type (lo fija el runtime con su boundary). El mapeo de errores lee code y detail del envelope KG y ademas existingDocumentId cuando viene, sin modificar el comportamiento de detailErrorFrom. Los tipos del 200 son { documentId, sourceHash, chunks, retiredEdges[] } con retiredEdges: [{ from, to, type, polarity|null, modality|null }].

S6 (UI). En el panel de documentos existente (web/src/components/entity-overrides.tsx, textos en web/src/lib/ingest-texts.ts) se agrega la accion «Actualizar fuente» por documento: input file requerido (sin archivo: validacion local y cero requests), confirmacion que avisa que REEMPLAZA los bytes del documento en el mismo id y RETIRA las aristas que el contenido nuevo ya no soporta (irreversible, graph_events append-only), y resultado que muestra sourceHash, chunks y la lista de retiredEdges (from/to/type/polarity/modality) o "sin aristas retiradas". Los errores muestran mensaje claro; en especial 409 extension_mismatch (el archivo debe tener la MISMA extension que el documento), 409 hash_conflict mostrando existingDocumentId, 413 y 404.

S7 (aviso honesto, literal — verbatim). En ingest-texts.ts: "la arista retirada deja de servirse en el grafo; la prosa de la pagina se corrige por la via wiki". El PUT no reescribe el body de la pagina wiki; si el usuario decide un puente, se ajusta despues.

S8 (tests web). Tests jsdom/testing-library con stub de rutas: path, metodo y body (que se manda el archivo en el campo file), validacion de archivo requerido con cero requests, cada codigo de error mapeado a su mensaje, estados pendiente/exito/error, esperas deterministas. RED antes / GREEN despues.

S9 (gates). Gates observados: cd web && npm test x2 (baseline 32 files / 1023 pass / 0 fail) y npm run typecheck; cd server && npm run typecheck y test focal; server/test/feature-doc.test.ts conserva solo los 4 fallos preexistentes. Si falta node_modules en el worktree, se usa una copia scratch de los del clon principal y se declara.

S10 (ODD). feature document odd/tasks/document-source-update.md con header, ## Specs, ## Tasks de cinco columnas y ## Log; la linea del censo en server/test/feature-doc.test.ts entra en el MISMO commit que la feature document. Los commits son por unidad revisable y ninguna fila queda con Status: done sin evidencia observada.

S11 (limites). Sin push, sin amend, checkout primario intacto, nada en llm-wiki-compiler ni en core/par/evidence.

## Tasks

| ID | Task | Spec | Route | Commit |
| --- | --- | --- | --- | --- |
| T1 | Feature document + census line in server/test/feature-doc.test.ts | S10 | gentle-ai-worker | pending |
| T2 | BFF: IngestClient multipart PUT method + PUT route registration + server tests against a stub upstream | S1, S1.1, S1.2, S1.3, S2, S3, S4 | gentle-ai-worker | pending |
| T3 | Web lib: updateDocumentSource + KG code/detail error mapping + 200 types/reader + api tests | S5 | gentle-ai-worker | pending |
| T4 | UI: «Actualizar fuente» action with required file, confirmation, result/retiredEdges, error copy, honest notice + jsdom tests | S6, S7, S8 | gentle-ai-worker | pending |
| T5 | Close-out: commit SHAs, gates evidence, verifier verdict in ## Log | S9, S10 | gentle-ai-worker | pending |

## Log

L1 (requester, verbatim): Project assignment for branch feat/document-source-update:

UNIDAD «Actualizar fuente» (CONTRATO 1) en AgentDocumentor. Base: main 3621a4cf0f0c551aa20fe0c237e4b6a100770e14 (tu worktree ya esta ahi). Sin push, sin amend, checkout primario intacto, nada en llm-wiki-compiler ni core/par/evidence.

CONTRATO 1 DEL BACKEND (la ruta aun NO esta en main del backend: implementar contra contrato, con tests stub, como se hizo con relationships):
PUT /stacks/:stackId/documents/:documentId — multipart/form-data con UN campo "file" (mismo parser y MAX_UPLOAD_BYTES). NO lleva reason ni actor (el acto fija reason 'source_replaced', actor 'documents-api').
200: { documentId (el mismo), sourceHash (sha256 hex), chunks (int), retiredEdges: [{from, to, type, polarity|null, modality|null}] } orden determinista, [] si ninguno. Mismo hash -> 200 no-op idempotente (chunks = count actual, retiredEdges []).
Errores con envelope KG extendido aditivamente {detail, code}: 401 auth; 404 code stack_not_found; 404 code document_not_found (missing/otro stack/forgotten); 409 code already_superseded; 409 code extension_mismatch (extension del archivo distinta de la del doc); 409 code hash_conflict (+ existingDocumentId); 400 code invalid_file (form malformado/vacio); 422 code invalid_file (falta file/no-file/bytes indecodificables); 422 array pydantic (UUIDs de path malformados); 413 code payload_too_large.

TAREA (commits revisables):
1) BFF: metodo nuevo en server/src/ingest/client.ts que haga el PUT multipart con el archivo (construir FormData/body multipart; respetar MAX_UPLOAD_BYTES del consumidor si existe una convencion, y no romper la de uploads actual) + ruta BFF PUT /stacks/:stackId/documents/:documentId registrada donde estan las demas (contradiction-routes.ts / main.ts). Passthrough de la convencion del repo (<500 y 503 tal cual; otro 5xx -> 502 ingest_service_error), conservando el cuerpo del backend (detail + code) para que la UI pueda mapear los codigos. Tests server con stub upstream que registra requests: assert de path, metodo, content-type multipart y presencia del campo file; passthrough de 200 y de cada codigo (401, 404 stack_not_found, 404 document_not_found, 409 already_superseded, 409 extension_mismatch, 409 hash_conflict con existingDocumentId, 400 invalid_file, 422 invalid_file, 422 pydantic, 413 payload_too_large).
2) WEB lib: metodo updateDocumentSource(stackId, documentId, file) en web/src/lib/api.ts; error mapping que lea BOTH code y detail del envelope KG (no romper detailErrorFrom existente); tipos del 200 (documentId, sourceHash, chunks, retiredEdges[]).
3) UI: en el panel de documentos existente (el de las acciones de S6: web/src/components/entity-overrides.tsx y sus textos en ingest-texts.ts), accion «Actualizar fuente» por documento: input file (requerido: si no hay archivo, validacion local y CERO requests) + confirmacion con el aviso de que REEMPLAZA los bytes del documento en el mismo id y RETIRA las aristas que el contenido nuevo ya no soporta (irreversible, graph_events append-only). Resultado: mostrar sourceHash, chunks y la lista de retiredEdges (from/to/type/polarity/modality), o "sin aristas retiradas". Errores claros, en especial 409 extension_mismatch (el archivo debe tener la MISMA extension que el documento) y 409 hash_conflict mostrando existingDocumentId, 413, 404.
   AVISO HONESTO obligatorio (texto literal, en ingest-texts.ts): «la arista retirada deja de servirse en el grafo; la prosa de la pagina se corrige por la via wiki». (El PUT no reescribe el body de la pagina wiki; si el usuario decide un puente, se ajusta despues.)
4) Tests web jsdom/testing-library con stub de rutas: path/metodo/body (que se manda el archivo), validacion de archivo requerido con cero requests, cada codigo de error mapeado a su mensaje, estados pendiente/exito/error, esperas deterministas. RED antes / GREEN despues. Gates: cd web && npm test x2 (baseline actual 32 files / 1023 pass / 0 fail; cuidado con asserts de counts que se corran por nuevos GET) + npm run typecheck; cd server && npm run typecheck + test focal; feature-doc con los 4 fallos preexistentes. Si falta node_modules, copia scratch con los del clon principal y declaralo.
ODD: nueva feature doc odd/tasks/<slug>.md + linea del censo en server/test/feature-doc.test.ts en el MISMO commit.
Reporta: commits 40-char, diff stat, RED/GREEN crudo, counts, FAILED/SKIPPED/UNPROVEN, y cualquier punto del contrato que no haya podido implementarse tal cual.

L2 (gentle-ai-worker T1 evidence, S10): Created this feature document and added `document-source-update.md` to the declared census array in `server/test/feature-doc.test.ts` (sorted between `contradiction-actions-web.md` and `ingest-dimensions-array.md`); nothing else in that test file changed. Closes T1 in this work unit (T2-T5 remain pending; T1 Commit cell stays `pending` until the slice commit exists). node_modules arrangement: the worktree has no `server/node_modules` or `web/node_modules`; `.gitignore` carries `node_modules/` with a trailing slash, which matches directories but NOT symlinks, so the two symlinks to the primary clone were created and immediately showed as untracked in `git status --short`; they were removed, and both verification tests run on Node builtins alone with no node_modules present. Observed `cd server && node --experimental-strip-types --test test/feature-doc.test.ts`: 72 tests, 68 pass, 4 fail — the 4 pre-existing failures (`chat-mermaid-codeblocks.md: the rows and the header agree about what is pending`; census task-shaped table expecting `document-source-update.md` while only `chat-mermaid-codeblocks.md` differs; `every feature document satisfies the structural rules it is subject to` — legacy docs without header/Specs/Log; `the declared legacy exemption is exactly the corpus, in both directions`). No new failure from `document-source-update.md`; its two per-document rows pass. Observed `cd server && node --experimental-strip-types --test test/feature-doc-citations.test.ts`: 19 tests, 18 pass, 1 fail — the single failure is pre-existing in `odd/tasks/ingest-lint-ui.md` (8 stale line citations to `IngestJobView.tsx` and `ingest-lint-view.test.tsx`); this document carries no line-number citations.
