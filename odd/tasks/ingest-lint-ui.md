# Feature: ingest-lint-ui

Ver el lint de cada dimensión al ingestar, en una franja por job y en el orden real del
pipeline (ingest, compile, lint), sin inventar historial ni detalle que el wire no manda.

## Specs

S1 — Ver los linters de cada dimensión al ingestar y mostrar gráficamente todo el flujo. User said: "al ingestar, ver los linters de cada dimensión y mostrar gráficamente todo el flujo".

S2 — El lint se ejecuta después de cada compilación, y el panel debe mostrarlo así. (Decisión del owner: la franja se renderiza después del bloque de Compile, en orden de DOM.)

S3 — Un lint por job, escrito al asentarse; sin historial dentro del job. Un retry crea un job NUEVO, así que el panel debe keyear en el id del job.

S4 — La franja distingue no-corrió / pendiente / limpio / con hallazgos / ilegible; `job.lint === undefined` no puede pintarse como "sin hallazgos".

S5 — Las dimensiones del compilador (wiki, kg) se muestran aparte de las fases del job (ingest, compile), con las cuatro causas de `skipped` traducidas por separado.

S6 — Sin detalle por regla: el job solo lleva agregados y el detalle no está expuesto por job. (Decisión del owner: no Fase 4, no `POST /api/lint`, no proxy.)

S7 — Fail-visible: un lint que no parsea produce aviso visible, nunca panel vacío.

## Contract

Lo que el wire manda, tal como quedó implementado en `web/src/lib/ingest.ts`.

- `GET /api/ingest/jobs/:id` (con `?stackId=` cuando el panel tiene Stack) devuelve el
  snapshot del job. `lint` es OPCIONAL en ese snapshot y, cuando está, es un solo objeto:
  `{ verdict: "proceed" | "review" | "dismiss", findingsByThreat: { HIGH?: number, MEDIUM?: number, LOW?: number }, findingCount: number, blocked: boolean }`.
  Solo agregados: no hay findings por regla, no hay lista de lints y no hay etapa de lint.
- `findingsByThreat` es parcial a propósito: un bucket ausente es "no reportó ese bucket",
  nunca un cero medido. El total es `findingCount`.
- `blocked` es el veredicto del lint sobre la corrida, JAMÁS un proxy de "corrió".
- `dimensions?: DimensionOutcome[]`, con tres variantes cerradas por `status`:
  `{ name: "wiki" | "kg", status: "succeeded", summary }`,
  `{ name, status: "failed", error }`,
  `{ name, status: "skipped", reason }`.
  `reason` es una de cuatro causas distintas y se traduce por separado:
  `not-in-route` (configuración), `disabled` (el servicio), `declined` (el caller) y
  `not-attempted` (el pipeline nunca llegó).
- Los nombres de etapa son los del pipeline: ingest `detecting · fetching · extracting ·
  preparing · committing · projecting · journaling`; compile `detect_changes · extraction ·
  page_generation · finalize · embeddings`. El snapshot trae la etapa ACTUAL y nada más: no
  hay historial, así que no hay etapas completadas ni duraciones que dibujar.
- `jobLintPresence(job)` es el ÚNICO punto de entrada al estado del lint, y devuelve cinco
  valores: `pending | not-run | clean | reported | unreadable`. No confía en su input: llama
  primero al guard `readJobLint(job.lint)`, que sobre un valor sin tipar responde
  `absent | reported | unreadable`.
  - `unreadable` → `unreadable` (garbage nunca es `clean`, ni `pending`, ni `not-run`);
  - `absent` → `pending` si el ingest es `queued`/`running`, `not-run` si es
    `succeeded`/`unchanged`/`failed`;
  - `reported` → `clean` si `findingCount === 0`, `reported` si `> 0`.
- Regla de orden: Ingest, Compile, Lint, en ese orden de DOM, y recién después la capa
  titulada "Compiler dimensions". El lint es un veredicto post-hoc sobre la compilación que
  acaba de cerrar, así que pintarlo antes diría que el veredicto llegó antes del trabajo.
- Regla del retry sin id: un retry ACEPTADO que no nombra job no es un rechazo. El panel no
  puede seguir la corrida nueva, así que limpia el detalle anterior (mismos setters y mismo
  orden que un delete exitoso) y lo dice: el job viejo no puede seguir en pantalla con su
  `lint` como si fuera el nuevo.
- Un job se considera asentado por el par `ingest`/`compile`, nunca por `dimensions` ni por
  `lint`.

## Tasks

- F1 — Tipos y lectores en `web/src/lib/ingest.ts`: `JobLintState`, `LintDecision`, `Threat`, `JobLintReading`, `readJobLint`, `JobLintPresence`, `jobLintPresence`, `DimensionOutcome` y `dimensionOutcomes`/`dimensionRows`. Route: worker. Commit `(uncommitted)`.
- F3 — Vista en `web/src/components/IngestJobView.tsx`: franja de lint después del compile, cinco estados, cuatro oraciones de `skipped`, capa aparte de dimensiones del compilador, sin historial y sin duraciones. Route: worker. Commit `(uncommitted)`.
- F3b — Retry sin id en `web/src/lib/use-ingest.ts`: un retry aceptado que no nombra job limpia el detalle anterior y explica dónde está la corrida nueva. Route: worker. Commit `(uncommitted)`.
- F3c — Cierre de la verificación independiente: `jobLintPresence` pasa a ser guard-first (un solo punto de entrada, `unreadable` como quinto estado) y se fijan los casos de garbage. Route: inline. Commit `(uncommitted)`.

## Open risks

- **R-1 — `stopFollowing` borra un aviso que puso OTRA acción, y el aviso era del usuario.**
  El stop limpia `pollNotice` para no dejar en pantalla un "reconectando" que describe un loop
  que ya terminó, pero no distingue el aviso del follow del aviso de cualquier otra acción: un
  `deleteJob` que falla escribe su propio aviso, y un stop posterior se lo lleva sin que el
  usuario lo haya leído ni descartado, así que pierde un mensaje que era suyo.
  Repro: seguir el job A → intentar borrar el job B y que el DELETE falle (el panel muestra el
  aviso del borrado) → apretar Stop (o borrar A): el aviso del borrado de B desaparece solo.
  No se arregla acá: es una unidad de trabajo aparte, posterior a esta entrega, y necesita que el
  stop sepa qué aviso le pertenece (o que cada acción nombre al dueño del aviso) en vez de
  limpiar el estado a ciegas.
- **El lint por dimensión no existe en el wire.** El snapshot trae UN agregado por job. Lo que
  S1 pide ver "por dimensión" hoy se puede mostrar solo como el agregado del job más el
  reporte de resultados del compilador (`dimensions[]`), que no es un lint por dimensión.
  Cerrarlo requiere que el productor publique un lint por dimensión; no es trabajo de UI.
- **El detalle por regla necesita un endpoint de corpus, con otro alcance.** `findingCount` y
  `findingsByThreat` son lo único que el job lleva. Listar reglas y hallazgos implica leer
  todo el corpus del Stack, que es una consulta distinta (y más cara) que leer un job. Por eso
  S6 lo deja fuera: no hay `POST /api/lint`, no hay proxy y no hay Fase 4.
- **No hay historial de etapas, así que no hay duraciones ni etapas completadas.** El snapshot
  trae la etapa actual; `startedAt` está declarado en el contrato y nunca se escribe. Cualquier
  barra de "cuánto falta" o lista de etapas tildadas sería inventada.

## Log

L1 (user, verbatim): "al ingestar, ver los linters de cada dimensión y mostrar gráficamente todo el flujo".

L2 (owner, correcciones y decisiones): (a) el orden es el del pipeline y el lint va DESPUÉS
del compile: se ejecuta después de cada compilación y el panel tiene que mostrarlo así, en
orden de DOM; (b) la ausencia de lint se deriva del estado del ingest — `pending` mientras
corre, `not-run` cuando ya se asentó — porque un lint post-hoc no puede existir antes de que
la corrida cierre, y `blocked` no decide presencia; (c) un retry crea un job NUEVO, así que el
panel keyea en el id y un retry aceptado sin id limpia el detalle anterior en vez de dejar el
lint de la corrida vieja como si fuera el nuevo; (d) sin Fase 4: no `POST /api/lint`, no
proxy, no detalle por regla — el job solo lleva agregados.
