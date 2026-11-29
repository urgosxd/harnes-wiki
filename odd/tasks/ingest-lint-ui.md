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

S8 — El lint por dimensión llega por el wire como campo OPCIONAL y ADITIVO: `lint.byDimension` (una entrada por dimensión con `findingCount`, `findingsByThreat`, `blocked` y `skippedReason` opcional) y `lint.unstampedCount`. Ausente, `{}` y `0` son tres hechos distintos y ninguno se dibuja como otro.

S9 — La aritmética es del CLIENTE, en un solo lugar: `Σ byDimension[*].findingCount + (unstampedCount ?? 0) === lint.findingCount`, y por bucket `=` mientras `unstampedCount` falta y `≤` cuando está. Si no cierra, NO se dibuja ninguna caja: se nombran el componente que falló y los dos números.

S10 — Cada dimensión es una CONTRIBUCIÓN, no un segundo veredicto: cinco estados con oraciones distintas, sin badge de veredicto, y `blocked` no decide ninguno de los cinco. `byDimension: {}` con un total distinto de cero es UNA sola oración.

S11 — La oración de la compuerta del wiki se renderiza solo con `blocked === false` y un wiki `blocked: true` se declara payload inesperado. Es un acoplamiento DECLARADO a `BLOCKING_DIMENSIONS = ["kg"]` del compilador (`blocking-eligibility.ts:40`), cita que vive en el árbol del compilador y no es verificable desde este repo.

S12 — Cada caja se nombra por lo que la PRODUCE, nunca por la dimensión sola: la del KG es `Linter de KG` y la del wiki es `Comprobación de citas malformadas (wiki)`, con una línea adentro que dice `Las 26 reglas de lint de wiki no se ejecutan durante la ingesta: se ejecutan sobre el corpus completo.` Un nombre de dimensión que este build no sabe describir se renderiza crudo, tal como lo manda el wire. (Decisión del owner: el número no cambia —KG 118, wiki 0—; solo el nombre y una oración de alcance, porque la ingesta corre UNA sola regla de wiki y el título `wiki` reclamaba el linter de 26 reglas.)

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
- `lint.byDimension` y `lint.unstampedCount` son OPCIONALES y aditivos, y llegan al browser
  tal como los publica el compilador (la `main` de ese árbol está hoy en `b53590e7`; cuando esta
  entrega empezó era `f13a2053`, y `b53590e7` es la referencia para cualquier re-verificación
  posterior contra el wire). El server de este repo no
  tipa ni filtra el snapshot: lo reenvía, así que un productor viejo que no manda los campos
  sigue funcionando y un cliente viejo los ignora. `byDimension` es
  `{ wiki?: { findingCount, findingsByThreat, blocked, skippedReason? }, kg?: … }`, y
  `skippedReason` es una de TRES causas (`disabled`, `declined`, `not-attempted`), no de las
  cuatro de `dimensions[]`: `not-in-route` es una respuesta sobre la dimensión entera, no sobre
  su lint.
- `readDimensionLint(job.lint)` es el único lector de esa mitad y tampoco confía en el wire:
  `absent | nothing-measured | measured | unreadable`. Una dimensión SIN entrada mientras el
  payload reporta otras es `no-entry`, declarada y nunca pintada como uno de los cinco estados;
  un `skippedReason` que este build no conoce se escribe crudo en vez de borrarse; una clave de
  dimensión que este build no puede nombrar es `unreadable`, no se ignora, porque su conteo es
  parte de la suma que hay que reconciliar.
- La aritmética es del CLIENTE: `lintReconciliation(job)` es el ÚNICO punto que exige
  `Σ byDimension[*].findingCount + (unstampedCount ?? 0) === lint.findingCount` y, por bucket,
  `=` mientras `unstampedCount` está ausente y `≤` cuando está presente (con el campo, la
  diferencia es lo que nadie atribuyó; sin él, nada explica el hueco). Al productor no se lo
  cree. Si no cierra, `LintDimensionBoxes` no dibuja NINGUNA caja y nombra los DOS números: el
  que sumó el cliente y el que reporta el job.
- Cinco estados por dimensión con cinco oraciones distintas: `{}` (no se midió), con
  `skippedReason` (no corrió, con la causa), `findingCount: 0` (corrió y no encontró nada),
  `findingCount > 0` (corrió y encontró N, con los buckets que publicó) y `no-entry`. La caja no
  lleva badge ni valor de veredicto, y `blocked` no decide el estado: solo se enuncia aparte
  cuando es `true`. `{}` con un total distinto de cero es UNA sola oración —no hubo medición por
  dimensión y el job reporta N hallazgos, así que no hay atribución—, no esa frase más una
  declaración de reconciliación sobre los mismos números.
- La compuerta se enuncia como acoplamiento DECLARADO, no como supuesto: la oración "el wiki no
  participa de la compuerta" se renderiza solo con `blocked === false`, y un wiki con
  `blocked: true` se declara payload inesperado en vez de contradecirla. La cita vive en el árbol
  del compilador, nombrada por repositorio y no por ruta relativa:
  `llm-wiki-compiler`, `packages/wiki/src/dimensions/blocking-eligibility.ts:40`,
  `BLOCKING_DIMENSIONS = ["kg"]`. Ese archivo NO está en este repositorio y por eso nada de acá
  puede testearlo: si esa lista cambia, la oración pasa a ser mentira y ningún test local lo nota.
- Ninguna etiqueta se pega a su valor: el separador es un nodo de TEXTO (`SpacedParts`), no un
  `gap` de flex, porque `textContent` —lo que copia el portapapeles y anuncia un lector de
  pantalla— no ve el layout. Lo cubre un test que camina el DOM renderizado y falla en cualquier
  palabra soldada, no siete `toContain`.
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

## Addendum — el módulo de textos, la paleta por severidad y la costura de hallazgos

Decisiones que esta entrega suma al alcance original, más dos ajustes de forma que vinieron con
ellas. Van acá porque son las que un lector futuro va a querer "arreglar" sin saber por qué
están así.

### A1 — La copia de la sección es un MÓDULO, y el español es el único locale

- Vive en `web/src/lib/ingest-texts.ts`: **164 claves** en un solo mapa `es`, de las cuales **34
tienen valor de función** (plantillas con datos).
- Un solo accesor tipado, `ingestText(key)`, que devuelve **el tipo de la clave** y no `string`:
una clave que vale una oración devuelve la oración, y una que vale una plantilla devuelve **esa
función**, así que un call site al que le falta un dato es un error de compilación y no un
`${undefined}` en pantalla. `IngestLocale` sale del propio mapa (`keyof typeof INGEST_TEXTS`), así
que ni una clave inexistente ni un locale inexistente se pueden leer: no hay `undefined` que
renderizar ni fallback de runtime que inventar.
- El módulo **no importa nada**, ni un tipo, así que no puede entrar en un ciclo de imports: los
imports van en la otra dirección, y eso es deliberado.
- **La sección de ingest ahora está en español**, y el español no es un default: es la entrada
(`INGEST_LOCALE = "es"`). Traducir es agregar un mapa de otro locale con TODAS las claves, porque
el compilador no deja leer un locale incompleto.
- Toda cadena visible de la sección sale de ahí: el panel, los resúmenes de RECENT, los botones,
las dos tarjetas de fase, la franja de lint con sus cinco estados, las cajas por dimensión con sus
cinco estados, las cuatro causas de `skipped`, los avisos y las alertas de reconciliación. Los
tests dejaron de tener copias literales: comparan contra el módulo, así que las pruebas de
cardinalidad siguen mordiendo (colapsar dos claves hace fallar `expected 4 to be 5` y
`expected 2 to be 3`) sin que la copia viva en dos lugares.

### A2 — La paleta por severidad, y por qué el color NO lo fija ningún test

HIGH, MEDIUM y LOW, descendentes, y el orden lo garantiza el CÓDIGO (`THREAT_ORDER` recorrido y
filtrado en `IngestJobView.tsx`), no el layout: ningún `order:` ni `column-reverse` puede
reordenar lo que lee un lector de pantalla o copia el portapapeles. Con hallazgos se dibujan solo
los tiers que el payload publicó: un bucket ausente no es un cero medido.

Hay **dos paletas** porque ningún color solo pasa WCAG AA contra los dos fondos (AA contra blanco
techo la luminancia relativa en ~0.176; AA contra `#0f1115` la exige en ~0.200):

| Tier | Oscuro sobre `#0f1115` | Claro sobre `#ffffff` |
| --- | --- | --- |
| HIGH | `#ff8a80` · 8.28:1 | `#b3261e` · 6.54:1 |
| MEDIUM | `#e0b341` · 9.62:1 | `#7a5b00` · 6.32:1 |
| LOW | `#8ab4f8` · 8.97:1 | `#1a56b8` · 6.85:1 |

El tono se cuelga del atributo `data-threat` (`.lint-tier[data-threat="HIGH"]` en
`web/src/styles.css`). Un cero medido **no lleva ese atributo**: lleva `data-threat-zero` y
`data-threat-count="0"`, así que no puede vestir el rojo de HIGH ni por herencia ni por una regla
posterior. La fila de la franja del job tampoco lo lleva: conserva `lint-strip__threat` y nada más,
porque es un total del job y no una severidad.

**El color no está fijado por ningún test, y no se puede fingir que sí**: jsdom no aplica la hoja
de estilos, así que ninguna aserción ve un color. Lo que los tests sí fijan es la COSTURA: qué
elemento lleva `data-threat` y cuál no. Fijar el color de verdad necesita **verificación visual**
(las dos paletas, en los dos `prefers-color-scheme`), que es trabajo pendiente y no una promesa.
El color tampoco es el único canal: la fila siempre trae la palabra del tier y su conteo.

### A3 — La costura de los hallazgos es INERTE, a propósito

`web/src/components/dimension-findings.tsx` acepta `readonly unknown[]`, **no inventa forma de
finding**, no agrega ningún campo al wire y **renderiza cero nodos** (ni wrapper vacío, ni
placeholder): el test afirma `innerHTML === ""`. El call site ya existe dentro de cada caja, así
que cuando llegue la lista no hay que tocar el layout.

Espera la spec del compilador —**cap, truncación, orden y tamaño del payload**—, porque una lista
dibujada antes de esas cuatro decisiones es una promesa que este panel no puede cumplir. El texto
de los dos casos (lista completa y "mostrando N de M") ya tiene su clave: `lintPerRuleDetail`, que
es propia justamente porque esa oración deja de ser cierta cuando la lista llega truncada.

### A4 — `wiki:created` es DATO del compilador, no un bug de acá

El valor del wire **es literalmente** la cadena `"wiki:created"`, con dos puntos adentro. Se pasa
tal cual y se renderiza **verbatim**: nada le saca los dos puntos, nada lo prefija ni lo
reformatea, y un test fija el texto renderizado byte a byte. Si a alguien le suena raro, el
vocabulario a cambiar es el del compilador, no el de este panel.

### A5 — La caja del wiki se llama por lo que ES, porque la ingesta corre UNA sola regla

HALLAZGO (del compiler, citado por el owner y **no verificado en este repo**): el "lint" del wiki a
la hora de ingestar es **UNA regla**, `classifyDocumentThreats → checkPageMalformedCitations`
(`classify-document.ts:58-60`). **Ninguna de las 26 reglas del wiki-linter corre en la ingesta**:
esas corren solo vía `lint()` sobre el corpus completo. Esa cita vive en el árbol del compilador y no
se puede abrir desde acá; se toma como evidencia del owner, igual que
`blocking-eligibility.ts:40`.

LA CONSECUENCIA ERA DE COPIA, NO DE NÚMEROS. Los conteos están bien —KG 118, wiki 0— y ninguna
lógica cambió. Lo que estaba mal era el NOMBRE: una caja titulada `wiki` se lee como el veredicto
del wiki-linter y reclama una cobertura que la ingesta no tiene. Por eso:

- la caja del KG se titula **`Linter de KG`**, porque ese linter sí corre en la ingesta;
- la caja del wiki se titula **`Comprobación de citas malformadas (wiki)`**, y lleva ADENTRO, en su
  propia línea, `Las 26 reglas de lint de wiki no se ejecutan durante la ingesta: se ejecutan sobre
  el corpus completo.` No es un tooltip ni una nota al pie: el título solo no alcanza para
desactivar la lectura de "wiki linter", y por eso la oración vive en su propia clave
(`wikiIngestScope`), editable sola;
- los dos títulos salen de `dimensionBoxTitle(name)` en el módulo de textos, y un nombre que este
  build no sabe describir se renderiza **crudo**, como lo manda el wire: inventarle una etiqueta
  sería afirmar qué hace esa dimensión. El nombre accesible y el visible son el mismo (label-in-name),
  no dos redacciones.

EL PANEL DEL LINTER DE CORPUS **NO** ESTÁ HECHO, y no por olvido: listar las 26 reglas y sus
hallazgos exige leer el corpus del Stack entero, o sea una ruta de proxy nueva en el server y una
consulta distinta (y más cara) que leer un job. El owner está decidiendo si eso entra. Hasta
entonces S6 sigue igual: el job lleva agregados y nada por regla.

### Dos ajustes de forma que vinieron con lo mismo

- **La oración de la compuerta del wiki pasó al nivel de la SECCIÓN.** Es una propiedad de la
  compuerta y no de una dimensión: adentro de la caja, una caja vacía quedaba con una advertencia
  sobre lo que su dimensión NO hace como única otra cosa que decía, y eso se lee como una caja
  rota. La condición no se movió: sigue dependiendo de `blocked === false`, y un wiki con
  `blocked: true` se sigue declarando payload inesperado.
- **Ninguna caja queda sin ancla numérica.** Una caja que corrió y no encontró nada dibuja los
  tres tiers con ceros explícitos (`HIGH 0 · MEDIUM 0 · LOW 0`), en el mismo formato que una caja
  con hallazgos, porque una medición en cero ES una medición y la prosa sola no distingue "no hay
  nada" de "nadie me dijo nada".

## Tasks

- F1 — Tipos y lectores en `web/src/lib/ingest.ts`: `JobLintState`, `LintDecision`, `Threat`, `JobLintReading`, `readJobLint`, `JobLintPresence`, `jobLintPresence`, `DimensionOutcome` y `dimensionOutcomes`/`dimensionRows`. Route: worker. Commit `2fa343e`.
- F3 — Vista en `web/src/components/IngestJobView.tsx`: franja de lint después del compile, cinco estados, cuatro oraciones de `skipped`, capa aparte de dimensiones del compilador, sin historial y sin duraciones. Route: worker. Commit `170b010`.
- F3b — Retry sin id en `web/src/lib/use-ingest.ts`: un retry aceptado que no nombra job limpia el detalle anterior y explica dónde está la corrida nueva. Route: worker. Commit `1ae4c51`.
- F3c — Cierre de la verificación independiente: `jobLintPresence` pasa a ser guard-first (un solo punto de entrada, `unreadable` como quinto estado) y se fijan los casos de garbage. Route: inline. Commit `2fa343e`.
- F4 — Tipos y lectores del lint por dimensión en `web/src/lib/ingest.ts`: `DimensionLintState`, `DimensionLintReading`, `readDimensionLint` y `lintReconciliation`, la única aritmética del cliente. Route: worker. Commit `898f314`.
- F5 — Render de la contribución por dimensión en `web/src/components/IngestJobView.tsx`, `SpacedParts` como separador de texto en las filas etiqueta/valor, y la oración condicional de la compuerta del wiki. Route: worker. Commit `d418dff`.
- F6 — Copia de la sección de ingest a un módulo tipado en `web/src/lib/ingest-texts.ts` (161 claves, 34 plantillas, un solo accesor, español como único locale) y migración de todos los call sites y de los tests. Route: worker. Commit `3dd5911`.
- F7 — Paleta por severidad y costura de hallazgos: `THREAT_ORDER` como garantía de orden, `data-threat` como hook de color con dos paletas AA, el cero sin hook, la compuerta al nivel de sección, el ancla numérica de las cajas en cero y `dimension-findings.tsx` inerte. Route: worker. Commit `3dd5911`.
- F8 — Nombres de las cajas por su productor (S12): `dimensionBoxTitle(name)` y `wikiIngestScope` en `web/src/lib/ingest-texts.ts`, la oración de alcance adentro de la caja del wiki y el título de cada caja en `web/src/components/IngestJobView.tsx`, más los dos tests que fijan que la caja del wiki nunca se titule `wiki` y que la oración aparece una sola vez y solo ahí. Sin cambio de lógica, de números ni de `data-testid`. Route: worker. Commit pendiente: la entrega queda sin commitear por decisión del owner.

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
- **El lint por dimensión ya viaja en el wire, y eso deja tres límites abiertos.** El
  compilador lo publica desde su commit `b53590e7` (`f13a2053` cuando esta entrega empezó;
  `b53590e7` es la referencia para re-verificar contra el wire) (`lint.byDimension` con una entrada por
  dimensión y `lint.unstampedCount` para lo que no se pudo atribuir), así que S1 se puede
  mostrar de verdad y ya no como "el agregado del job más `dimensions[]`". Lo que sigue sin
  estar cerrado: (a) las dimensiones con lint son las del contrato (`wiki`, `kg`) — una
  dimensión nueva del compilador llega como `unreadable` hasta que se agregue acá, porque su
  conteo es parte de la suma que el cliente reconcilia y descartarla haría la suma falsa;
  (b) el acoplamiento de la compuerta (`llm-wiki-compiler`,
  `packages/wiki/src/dimensions/blocking-eligibility.ts:40`, `BLOCKING_DIMENSIONS = ["kg"]`) se
  cita desde otro árbol y no es verificable desde este repo, así que un cambio allí convierte la
  oración en mentira sin que ningún test de acá lo note;
  (c) el detalle por regla sigue sin existir: esto agrega agregados por dimensión, no hallazgos
  por regla, así que S6 no cambia.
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

L3 (decisiones del owner D1/D2/D3, relayadas por el coordinador; esta entrada registra lo que
la entrega implementa y el commit que lo evidencia, en el orden del coordinador y no como cita
textual): (a) el wire se tipa con los dos campos OPCIONALES y aditivos —`lint.byDimension` y
`lint.unstampedCount`—, así que un cliente viejo no se entera y un productor viejo sigue
andando, y la reconciliación (`Σ dimensiones + sin atribuir === total`, con la pata de buckets
`=` sin `unstampedCount` y `≤` con él) queda en UN solo lugar del cliente porque al productor
no se lo cree (commit `898f314`); (b) el render muestra la contribución por dimensión en un
bloque propio, con cinco estados y oraciones distintas, `blocked` fuera de la decisión de estado
y ninguna caja cuando los números no cierran, nombrando los dos números (commit `d418dff`);
(c) la separación etiqueta/valor se arregla ESTRUCTURALMENTE con `SpacedParts` —un nodo de
texto real, no un `gap` de CSS— y la oración de la compuerta del wiki se enuncia condicionada a
`blocked === false`, declarando el acoplamiento a `BLOCKING_DIMENSIONS = ["kg"]` del
compilador (commit `d418dff`). Evidencia del lado del productor: el commit `f13a2053` del árbol
del compilador agregó esos campos al wire; la cita no es verificable desde este repo.

L4 (EVIDENCIA del cierre del agujero de fragmentos y de por qué el arreglo es estructural; medido
sobre `4b18d19` y `cca106d`, no es anécdota): (a) SIETE ESPACIOS ESCRITOS A MANO NO ALCANZABAN.
El test de propiedad que camina el DOM renderizado (`ingest-jobs.test.tsx`, "welds nothing on a
fully populated job") encontró DOS sitios que una lista escrita a mano de siete separadores no
tenía: la franja del lint y cada caja por dimensión, los dos con la misma cadena soldada
`HIGH: 2LOW: 1`. Con `separate()` como passthrough (el separador devuelto sin nodo de texto) ese
test reporta 13 fronteras soldadas -no 11, que es la cifra que se había barajado: no se reprodujo
en esta medición- y acá van las 13 completas, en orden de DOM:
`ing_01J8Z4Q7X3␣https://example.com/article`, `Ingest␣running`, `Stage␣committing`,
`#1␣rolled back`, `rolled back␣connection reset`, `#2␣in flight`, `Compile␣succeeded`,
`Stage␣no current stage`, `Lint gate — job-level result␣findings`, `HIGH: 2␣LOW: 1` (franja del
lint), `HIGH: 2␣LOW: 1` (caja de la dimensión `wiki`), `wiki␣succeeded`, `kg␣skipped`. La caja de
`kg` no aparece porque su `findingsByThreat` viene vacío: el welding necesita dos corridas de texto
que se toquen. (b) EL AGUJERO DE LOS FRAGMENTS QUEDÓ CERRADO y ya NO es un límite documentado.
`Children.toArray` aplana arrays pero no fragments, así que un call site que agrupaba sus partes en
`<>...</>` -un brazo `cond && <>...</>`, un `map` que devuelve un fragment- las renderizaba
soldadas: el peor lugar posible para un agujero, porque `SpacedParts` existe exactamente para que
nada se suelde. `cca106d` aplana los fragments recursivamente antes de intercalar el separador
(fragment anidado, fragment mezclado con hermanos planos, y `null`/`undefined`/`false` adentro sin
dejar un separador duplicado) y reasigna las keys por posición: sin eso React avisa "Encountered
two children with the same key, `.0`", porque cada fragment numera sus hijos desde cero. Evidencia
del RED: los cuatro casos nuevos de `spaced-parts.test.tsx` fallaban antes del fix con
`['a', 'b']` donde se esperaba `['a', 'sep', 'b']`; después, 7/7 verdes y la suite de `web` pasa de
498 a 502 tests. El fragment ya no se declara como boundary en ningún comentario del componente ni
del test.

L5 (EVIDENCIA de la entrega del módulo de textos y de la paleta por severidad; **base `dc6732a`**,
entrega `3dd5911`, medida sobre ese árbol): (a) LA COPIA SE FUE A UN MÓDULO Y LA SECCIÓN QUEDÓ EN
ESPAÑOL. `web/src/lib/ingest-texts.ts` tiene 161 claves en un solo mapa `es` —34 con valor de
función— y un solo accesor tipado que devuelve el tipo de la clave; el módulo no importa nada, así
que no hay ciclo posible. Migrar los call sites incluyó los tests, que ahora comparan contra el
módulo en vez de repetir la copia: las pruebas de cardinalidad no se debilitaron y se midió con
mutaciones (colapsar dos claves de estado → `expected 4 to be 5`; colapsar dos de veredicto →
`expected 2 to be 3`). (b) LA PALETA. Dos paletas porque ningún color solo pasa AA contra
`#0f1115` y contra `#ffffff`: oscuro 8.28 / 9.62 / 8.97:1, claro 6.54 / 6.32 / 6.85:1. El tono se
cuelga de `data-threat`, el cero medido no lleva ese atributo y la fila de la franja del job
tampoco, porque es un total. El orden HIGH/MEDIUM/LOW es del código (`THREAT_ORDER` filtrado), no
del CSS. **El color no lo fija ningún test**: jsdom no aplica la hoja de estilos, así que eso
requiere verificación visual y queda declarado como pendiente. (c) LA COSTURA DE HALLAZGOS SIGUE
INERTE: `dimension-findings.tsx` acepta `readonly unknown[]`, no inventa forma de finding, no
agrega campo al wire y renderiza cero nodos (`innerHTML === ""`); espera la spec del compilador
—cap, truncación, orden y tamaño del payload— y su texto ya tiene clave (`lintPerRuleDetail`).
(d) `wiki:created` ES DATO DEL COMPILADOR: el wire manda literalmente `"wiki:created"`, este panel
lo pasa y lo renderiza verbatim, un test lo fija byte a byte, y nada de acá le saca los dos puntos.
(e) Dos correcciones de forma que entraron con lo mismo: la oración de la compuerta del wiki
subió al nivel de la sección —sigue condicionada a `blocked === false` y un wiki `blocked: true`
sigue declarándose inesperado— y las cajas en cero ganaron ancla numérica (`HIGH 0 · MEDIUM 0 ·
LOW 0`). (f) GATES observados en `3dd5911`: `cd web && npx tsc --noEmit && npx vitest run &&
npm run build` → tsc limpio, 507 tests en 24 archivos verdes, build de producción OK; y el test
nuevo de costura fija que `lint-threat-HIGH` conserva `lint-strip__threat` sin `data-threat`
mientras `lint-dimension-threat-wiki-HIGH` lleva `data-threat="HIGH"`.

L6 (corrección del owner, con evidencia del lado del compilador): EL TÍTULO DE LA CAJA RECLAMABA UNA
COBERTURA QUE LA INGESTA NO TIENE. En la ingesta el wiki corre **una sola** regla
(`classifyDocumentThreats → checkPageMalformedCitations`, `classify-document.ts:58-60` del árbol
del compilador — cita del owner, NO verificada desde este repo) y las **26** reglas del wiki-linter
corren solo vía `lint()` sobre el corpus completo. Los números NO cambian (KG 118, wiki 0) y no se
tocó ninguna lógica: cambia el NOMBRE. La caja del KG es `Linter de KG` y la del wiki
`Comprobación de citas malformadas (wiki)`, con la oración `Las 26 reglas de lint de wiki no se
ejecutan durante la ingesta: se ejecutan sobre el corpus completo.` ADENTRO y en su propia clave
(`wikiIngestScope`); los títulos salen de `dimensionBoxTitle(name)` y un nombre de dimensión que
este build no describe se renderiza crudo. La compuerta sigue a nivel de sección y no se movió, y
ningún `data-testid` cambió. El panel del linter de corpus NO se construyó: pide una ruta de proxy
nueva y una consulta sobre el corpus entero, y el owner está decidiendo. La `main` del compilador
pasó de `f13a2053` a **`b53590e7`**, que es la referencia para re-verificar contra el wire.
Evidencia: los dos tests nuevos se observaron en ROJO antes del cambio —`expected 'wiki' not to be
'wiki'` y la clave de alcance inexistente— y verdes después, y la suite de `web` pasa de 507 a 509
tests sin que se debilitara ningún caso previo.
