# Feature: ingest-lint-ui

Ver el lint de cada dimensión al ingestar, en una franja por job y en el orden real del
pipeline (ingest, compile, lint), sin inventar historial ni detalle que el wire no manda.

## Specs

S1 — Ver los linters de cada dimensión al ingestar y mostrar gráficamente todo el flujo. User said: "al ingestar, ver los linters de cada dimensión y mostrar gráficamente todo el flujo".

S2 — El lint se ejecuta después de cada compilación, y el panel debe mostrarlo así. (Decisión del owner: la franja se renderiza después del bloque de Compile, en orden de DOM.)

S3 — Un lint por job, escrito al asentarse; sin historial dentro del job. Un retry crea un job NUEVO, así que el panel debe keyear en el id del job.

S4 — La franja distingue no-corrió / pendiente / limpio / con hallazgos / ilegible; `job.lint === undefined` no puede pintarse como "sin hallazgos".

S5 — Las dimensiones del compilador (wiki, kg) se muestran aparte de las fases del job (ingest, compile), con las cuatro causas de `skipped` traducidas por separado.

S6 — Sin detalle por regla EN EL JOB: el job solo lleva agregados y el detalle no está expuesto por
job. (Decisión del owner: no Fase 4, no `POST /api/lint`, no proxy.) **Superada en parte por L7
(2026-11-29), y solo en la parte que el owner cambió**: "sin detalle por regla en el job" sigue
vigente y no se tocó — el snapshot del job no cambió, no hay findings por regla adentro de un job y
la franja del job sigue con agregados. Lo aprobado después es una ruta SEPARADA, `POST /lint/corpus`
en este server (proxy de la del servicio), con un panel de corpus que no cuelga de ningún job.

S7 — Fail-visible: un lint que no parsea produce aviso visible, nunca panel vacío.

S8 — El lint por dimensión llega por el wire como campo OPCIONAL y ADITIVO: `lint.byDimension` (una entrada por dimensión con `findingCount`, `findingsByThreat`, `blocked` y `skippedReason` opcional) y `lint.unstampedCount`. Ausente, `{}` y `0` son tres hechos distintos y ninguno se dibuja como otro.

S9 — La aritmética es del CLIENTE, en un solo lugar: `Σ byDimension[*].findingCount + (unstampedCount ?? 0) === lint.findingCount`, en igualdad ESTRICTA siempre y autoritativa. Por bucket: `=` cuando `unstampedCount` falta o vale `0`, y NO COMPARABLE —el cliente se abstiene sin acusar ni absolver— cuando es positivo, porque el wire no manda desglose por tier de los no atribuidos (ver S17, que reemplaza el `≤` que decía esta línea). Si el total no cierra, NO se dibuja ninguna caja: se nombran el componente que falló y los dos números.

S10 — Cada dimensión es una CONTRIBUCIÓN, no un segundo veredicto: cinco estados con oraciones distintas, sin badge de veredicto, y `blocked` no decide ninguno de los cinco. `byDimension: {}` con un total distinto de cero es UNA sola oración.

S11 — La oración de la DECISIÓN sobre el wiki (`El wiki no participa en la decisión de lint: un
finding HIGH aquí no puede rechazar un trabajo.`) se renderiza solo con `blocked === false` y un wiki
`blocked: true` se declara payload inesperado. Es un acoplamiento DECLARADO a
`BLOCKING_DIMENSIONS = ["kg"]` del compilador (`blocking-eligibility.ts:40`), cita que vive en el
árbol del compilador y no es verificable desde este repo. (L15 cambió UNA palabra —`compuerta` pasó a
`decisión de lint`— porque el mismo concepto tenía dos nombres en la misma pantalla; la afirmación, la
condición y el acoplamiento no se tocaron.)

Nota de método, sobre las citas `path:line` de este documento (no es un `S#`): una cita puede estar en
tres estados y no en dos. RESUELVE cuando al abrir la revisión leída la línea contiene la
construcción que la oración nombra. RESOLVIÓ en otra revisión y hoy no: es **stale**, y es un
problema de MANTENIMIENTO — la evidencia existió y se puede recuperar del historial. NUNCA RESOLVIÓ:
nació falsa y es un problema de ORIGEN — no hay revisión que la haga verdadera, así que no se
"actualiza", se reemplaza por la línea real o se borra. Las citas a archivos de OTRO repositorio no
son ninguno de los tres estados: no son verificables desde acá y se marcan así, una por una.

El estado mecánico lo cuida un test (`server/test/feature-doc-citations.test.ts`): resuelve cada
cita contra el checkout y falla si el archivo no está, si la línea se pasa del final, si la línea
está vacía o si es una llave de cierre sola. Falla TAMBIÉN si el documento mismo no está en un
checkout que sí tiene `odd/`, nombrando la ruta que buscó: un documento borrado o renombrado es un
fallo, no una ausencia, porque un gate que se saltea cuando desaparece su sujeto se lee igual que un
verde. Solo se saltea cuando no hay checkout —no hay `odd/` en la raíz— y el skip lo dice. Su LÍMITE,
dicho y no insinuado: eso atrapa la clase nacida-falsa, la stale cuando la deriva deja atrás una
línea vacía o una llave suelta, y el documento ausente; NO puede atrapar una cita que apunta a una
línea real pero EQUIVOCADA. La semántica —¿esta línea dice lo que la oración afirma?— se sigue
leyendo a mano, y una cita verde no es una cita verdadera.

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
  `skippedReason` es una de CUATRO causas (`disabled`, `declined`, `not-attempted`, `not-in-route`),
  las mismas cuatro de `dimensions[]` (ver L38): `not-in-route` es un hecho de TOPOLOGÍA —la dimensión
  no forma parte de la ruta de esta corrida, así que no se ejecutó— y no una decisión de nadie, por eso
  tiene su propia oración y no reusa la de las otras tres. Un QUINTO valor sigue sin tipar de los dos
  lados: el renderer lo escribe crudo y lo marca con `data-lint-reason-unknown="<token crudo>"`.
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

## Verificación

Regla de esta entrega, escrita para no volver a decidirla por feel: **un delta que toca el wire, una
invariante, auth o la persistencia pide verificación INDEPENDIENTE** — la corre un par, no quien
escribió el cambio. Esta sección no reemplaza ese estándar: lo precede. Lo que sigue es la única
EXENCIÓN que este documento admite, y viene con sus tres cláusulas porque una exención sin cláusulas
es una costumbre.

### La exención: presentación pura, pinneada y probada por MUTACIÓN

Un delta de PRESENTACIÓN queda exento de verificación independiente solo si cumple las tres, y las
tres se PRUEBAN, no se declaran:

- **(a) No toca ninguna de las cuatro clases.** No cambia ninguna lectura del wire, ninguna
  invariante, nada de auth y nada de persistencia. Es la clase de cambio para la que existe el
  estándar; si el delta roza una, la exención no aplica y manda el estándar.
- **(b) Pinea cada valor en pantalla por IGUALDAD EXACTA.** El test afirma el string que se dibuja
  carácter por carácter —contra la clave de la copia, no contra su espíritu—, no `toContain` sobre
  una parte ni un `match` laxo. Sin (b) la aserción es una opinión sobre el render.
- **(c) Prueba por MUTACIÓN que cada pin nuevo se pone ROJO cuando el comportamiento se revierte.**
  Se restaura la línea anterior, se observa el rojo, se vuelve a poner la línea. Sin (c) el pin no
  muerde: un test que no puede fallar no es evidencia.

Cualquier delta que falle (a), (b) o (c) NO está exento.

### El caso que la fija, con nombre

`d108753` —un `lintRuns` AUSENTE del payload se declara «no informado», y `[]` sigue dibujando
nada— es el ejemplo, y por qué califica:

- (a) es RENDER-ONLY: `lintRuns` no entra en ninguna reconciliación, no hay invariante que lo lea, y
  el diff no toca auth ni persistencia.
- (b) el caso ausente está pinneado por un string EXACTO (`lintRunsNotReported`, verbatim, contra la
  clave de la copia) y además por dos regexes que prohíben la lectura equivocada: ni «0 corridas»,
  ni «ninguna», ni «no hubo».
- (c) la mutación que restaura `return null` en el renderer pone ese test en rojo con el mismo
  `AssertionError: expected null not to be null` (`lint-runs.test.tsx:92`).

Exento, y el razonamiento queda escrito acá en vez de aplicado por feel.

### La falla que esto evita

Una exención aplicada en silencio se vuelve un hábito: el próximo lee «este no necesitaba
verificación» y hereda la CONCLUSIÓN sin las tres cláusulas que la hicieron verdadera, y a la tercera
iteración se exime un delta de wire porque el anterior de presentación tampoco la pidió. La exención
se escribe como regla, con sus cláusulas y su ejemplo, o no se aplica.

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
`blocking-eligibility.ts:40`, cita que tampoco es verificable desde acá.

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

EL PANEL DEL LINTER DE CORPUS **NO** ESTABA HECHO cuando se escribió A5, y no por olvido: listar las
26 reglas y sus hallazgos exige leer el corpus del Stack entero, o sea una ruta de proxy nueva en el
server y una consulta distinta (y más cara) que leer un job. El owner lo aprobó después: ver **A6**,
que es donde vive el panel y donde se registra por qué `POST /lint/corpus` es una ruta propia y no
una extensión del job.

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

## Addendum — el panel del linter de corpus

El panel que A5 dejó pendiente. Una corrida del lint del corpus ENTERO, pedida por el usuario, sobre
`POST /lint/corpus` (server: `server/src/api/lint-routes.ts`, commit `6cc03f1`) y dibujada en
`web/src/components/corpus-lint-panel.tsx` (commit `6cc65b8`).

### A6 — Seis decisiones del owner, y el porqué de cada una

- **Trigger explícito, y nada más.** Nada corre al montar, al abrir el panel ni al ingestar. La
  medición es post-hoc y sobre el corpus completo, así que la pide el usuario; el test que la fija
  afirma CERO requests al renderizar. Un click es un request aunque llegue un segundo click antes de
  que se pinte el estado deshabilitado, porque el guard va en un `ref` y no en el render.
- **Sin caché silenciosa, ni acá ni en el server.** El server no memoiza, no guarda "el último
  resumen", no manda ETag ni deduplica llamadas concurrentes: cada request vuelve a correr el lint y
  estampa su propio `ranAt` DESPUÉS de que el servicio contestó. Un resultado guardado servido como
  actual es exactamente la mentira que esta superficie existe para evitar. El test lo muerde
  cambiando el cuerpo del upstream entre dos llamadas: la segunda respuesta solo puede leer el
  cuerpo nuevo si el lint corrió de nuevo. Una corrida que FALLA no lleva `ranAt`: una fecha al lado
  de un rechazo se lee como "corrió un lint y esto es lo que encontró".
- **Alcance en pantalla, no en un comentario.** `corpusLintScope` es una oración PERMANENTE —antes
  del primer run y después de todos— que dice que el resultado es del corpus completo, que se toma
  después del hecho y que NO es el lint de la ingestión que se está mirando. Sin ella, un conteo de
  corpus debajo de un job se lee como el veredicto de ese job.
- **Severidad ≠ amenaza.** Los conteos vienen keyed `errors` / `warnings` / `info`; el resto del
  producto habla de HIGH / MEDIUM / LOW `threat`. Ejes distintos, productores distintos: nada de este
  panel lleva `data-threat`, `.lint-tier` ni un `data-testid` que empiece con `lint-` (los tres
  afirmados como AUSENTES), las filas llevan `data-severity`, y el color cuelga de ese hook y de
  nada más. Mapear un eje al otro sería reetiquetar hallazgos que nadie volvió a evaluar.
- **`health` no está verificado, y por eso no se dibuja.** El resumen del servicio puede traer un
  campo `health`. Nada en este build verificó qué significa —ni su escala, ni su dirección, ni si un
  número bajo es bueno—, así que dibujarlo sería una interpretación que nadie hizo. No se dibuja, no
  se nombra y no se valida: se reenvía tal cual (el server no filtra campos que no usa) y el panel lo
  ignora. El test mide `container.innerHTML`, no `textContent`, porque un atributo o un `data-*`
  filtrarían `health` sin que aparezca una sola letra en el texto.
- **`results` lo agrupa y lo trunca ESTE lado, y lo dice con los dos números.** `results` es un array
  PLANO: el panel agrupa por la `rule` de cada entrada, ordena por conteo descendente y después por
  id de regla ascendente (comparación de code units, no `localeCompare`, para que el orden no sea una
  propiedad del locale del lector), y corta en 10 grupos con 3 mensajes de ejemplo por grupo. Los dos
  topes se ENUNCIAN SOLO CUANDO MUERDEN, con los dos números: "mostrando 3 de 3" sería un aviso de
  truncación sobre una lista que nadie truncó, y eso enseña a saltear la línea que importa.

#### La paleta por severidad, medida contra `--bg-elevated`

Las filas viven adentro de `.corpus-lint`, cuyo fondo es `--bg-elevated` (`#171a21` en oscuro,
`#f5f6f8` en claro) y NO el `--bg` de la página, así que la medición es contra ese valor:

| Severidad | Oscuro sobre `#171a21` | Claro sobre `#f5f6f8` |
| --- | --- | --- |
| errors | `#d98bf5` · 7.43:1 | `#6a1b9a` · 8.68:1 |
| warnings | `#bcd94a` · 10.91:1 | `#4d6b00` · 5.68:1 |
| info | `#4ecdc4` · 9.00:1 | `#00695c` · 6.12:1 |

Los seis pasan AA (4.5:1) y cuatro pasan AAA (7:1); el más bajo es `warnings` en claro, con 1.26x el
mínimo de AA. **Los tonos no comparten ni un hue con la paleta de tiers**: ángulos 284 / 72 / 176
contra 5 / 43 / 217, y el par más cercano entre las dos paletas (72 contra 43) está a 29 grados y
nunca aparece en la misma pantalla. El cero medido lleva `data-severity-zero` y el conteo no
publicable `data-severity-unreported`, NINGUNO con `data-severity`, así que ninguno puede vestir un
tono de severidad: un "errores: 0" violeta se leería como una alerta sobre el número contrario a una
alerta. Igual que en la paleta de tiers, **ningún test fija el color** —jsdom no aplica la hoja de
estilos— así que fijarlo de verdad pide verificación visual en los dos `prefers-color-scheme`, y eso
sigue pendiente. El color tampoco es el único canal: cada fila dice su número en TEXTO.

#### Ausente ≠ vacío ≠ cero, y por qué eso es un test y no una promesa

Un `results` ausente, o que no es un array, o con una entrada que no es objeto, o con una `rule`
ausente o **en blanco**, se declara ILEGIBLE y no dibuja ni un conteo: "no hay hallazgos" es una
afirmación sobre el corpus, y un cuerpo ilegible no es evidencia de ella. `{errors: 0, warnings: 0,
info: 0, results: []}` es el hecho opuesto —corrió, midió nada, y eso es una respuesta— y dibuja los
tres ceros explícitos MÁS la oración de que corrió y no encontró nada. Un conteo que no es un número
finito y no negativo (`"3"`, `null`, `Infinity` vía `1e999`) se dice `sin dato`, jamás un 0
coaccionado.

#### La regla de sesión: el defecto que esta entrega tenía

VERIFICADO y corregido en `6cc65b8`. El panel construía su PROPIO `ApiClient`, que no lleva
`onUnauthorized`, así que un 401 a mitad de sesión pintaba
`No se pudo ejecutar el lint del corpus… request failed with 401`, mientras el resto de las
superficies firmaba la salida por `onUnauthorized` (`App.tsx`, `Session`, línea 140). Arreglado SIN
tocar `App.tsx`: `useIngest` expone el cliente que ya construye (`ingest.client`),
`IngestJobsPanel` monta el panel con ése (`<CorpusLintPanel client={ingest.client} stackId={…} />`) y
la prop `client` del panel es **obligatoria, sin fallback local**, para que un montaje futuro no
pueda reintroducir el agujero en silencio.

Dos tests lo fijan. El primero, un 401 contestado en el cliente del panel: el handler de ESE cliente
corre una vez y NO queda resultado viejo en pantalla. El segundo es el punto de montaje, no la prop:
el click llega al transporte de `ingest.client` y su `onUnauthorized` es el que se llama — un cliente
construido localmente contestaría la misma URL con un request que ningún test ve.

`UseIngestResult.client` es obligatorio, así que tres dobles de test tuvieron que llevar un cliente
inerte (`corpus-lint-panel.test.tsx`, `ingest-jobs.test.tsx`, `ingest-panel-controls.test.tsx`). El
tercero estaba fuera de las superficies de edición de esta unidad y el owner lo autorizó aparte, con
el precedente de `retractDocument`: **un contrato de producción no se afloja para satisfacer un doble
de test**. Los tres stubs son la MISMA forma —un helper `inertClient()` que tira si se lo usa—, para
que un lector vea un patrón y no tres.

El panel se monta con el `stackId` del link como `x-stack-id` — el mismo tenant con el que se lee
todo lo demás en esa página, y no el Stack que el panel de ingesta eligió para sus escrituras: el
corpus que se linta es el del link, no el de una elección local que el usuario puede no haber hecho.

#### Lo que este panel NO hace, y no por olvido

- No es el lint de un job y no cuelga de ninguno: es el corpus, tomado cuando el usuario lo pide.
- No guarda historial: el estado tiene UNA lectura, así que no pueden existir dos resultados que
  parezcan simultáneos. Re-ejecutar REEMPLAZA, y un rechazo limpia el anterior.
- No dibuja `health`, no mapea severidades a tiers y no inventa forma de finding por regla: agrupa lo
  que el array plano trae.
- No inventa un conteo: `sin dato` es el único texto para un campo que no se pudo leer como número.

### A7 — La lista de findings por dimensión: el wire, el tope y la invariante del cliente

El productor ya manda los findings mismos, así que la costura inerte de A3 se llenó. Lo que sigue es
el contrato tal como quedó implementado, y las decisiones que un lector futuro querría "arreglar" sin
saber por qué están así.

- **EL WIRE.** `lint.findingsByDimension` es un campo OPCIONAL y ADITIVO, hermano de `byDimension`:
  `{ findings: JobLintFinding[], truncated: boolean, omittedCount: number }`, las TRES requeridas, y
  `JobLintFinding { rule: string; severity: "error" | "warning" | "info"; threat: Threat;
  message: string; file?: string; line?: number }`. Referencia del productor: `llm-wiki-compiler`,
  `main` en `426dffd5`. Ese árbol NO está en este repositorio, así que nada de acá puede verificar la
  cita: es el mismo acoplamiento declarado que ya llevan `blocking-eligibility.ts:40` y
  `classify-document.ts:58-60`.
- **NO HAY `location` NI `entityType`.** La ubicación se COMPONE de `file` más `line` opcional:
  `file:line` cuando `line` es un número finito, `file` solo cuando no lo es, y NINGUNA ubicación
  cuando el payload no nombre un `file`. Nunca se imprime `undefined` y nunca se imprime un
  placeholder por un archivo que el payload no nombró.
- **EL TOPE ES DEL PRODUCTOR: 200 por dimensión.** Él calcula `truncated` y `omittedCount`. El cliente
  NO corta nada y no cuenta nada por su cuenta: declara lo que el payload declaró. La línea de
  truncación se dibuja **solo con `omittedCount > 0`** y dice mostrado-de-total en palabras y en
  dígitos, con el TOTAL contado (`findings.length + omittedCount`), nunca la constante del tope: por
  eso los dos pines que la fijan usan totales que NO son 200 (`3 de 40` y `200 de 250`), porque un
  fixture de `2 de 200` deja total y tope con el mismo valor y no distingue una cosa de la otra.
- **LA CONTRADICCIÓN DE COMPLETITUD ES UN PAGO ILEGIBLE, EN LAS DOS DIRECCIONES (enmienda del cierre).**
  `truncated` y `omittedCount` son dos enunciados sobre UN solo hecho, y la definición del propio
  productor hace `truncated === (omittedCount > 0)`. Una página donde no coinciden es internamente
  **inconsistente**, y la doctrina para un payload inconsistente es declararlo, nunca dibujarlo. Por
  eso `truncated: true` con `omittedCount: 0` —que dibujaba `El productor declara esta lista
  incompleta: mostrando 3 de 3 findings.`, una oración que se contradice y enseña a saltear la línea
  que importa— **y** la dirección inversa, `truncated: false` con `omittedCount > 0`, caen las dos en
  el MISMO camino: la oración de lista ilegible que ya existía, cero filas, cero grupos, y los
  totales de arriba sin tocar. No hay dos lecturas ni una elegida por campo: elegir uno sería
  inventar una política que el productor no publicó, así que hay UNA sola política aplicada a los dos
  lados. Consecuencia que se sigue de eso: **`mostrando N de N` es inalcanzable**, porque una página
  dibujada siempre tiene `omittedCount > 0` y por lo tanto `shown < total`.
- **LA INVARIANTE ES DEL CLIENTE:** `findings.length + omittedCount === byDimension[dim].findingCount`,
  y `byDimension[dim].findingCount` es el total autoritativo. Si no cierra, **no se dibuja ninguna
  fila** y se nombran los DOS números: una lista equivocada es peor que un hueco declarado, porque una
  lista parcial dibujada como completa no se distingue de una completa. Es la misma política que la
  reconciliación de conteos que ya existía, aplicada al contenido de la lista.
- **UNA ENTRADA ILEGIBLE DEJA ILEGIBLE LA LISTA, NO LA FILA.** Una entrada que no es un objeto con
  `rule` string no vacío y `message` string —o con un `threat` que este build no agrupa, o con
  `file`/`line` del tipo equivocado— hace que la dimensión no dibuje filas ni grupos y no afirme nada:
  las filas restantes serían un subconjunto presentado como el del payload, y la que falta se ve
  exactamente igual que un finding que el productor nunca reportó. Los totales de arriba NO cambian.
- **LOS OTROS DOS SILENCIOS, DISTINTOS.** `findingCount > 0` sin página (o con la dimensión ausente de
  `findingsByDimension`) se dice como "la lista no viene en este payload", con el conteo que la
  dimensión informó: una lista vacía debajo de "encontró 3" se lee como tres findings que nadie
  consideró dignos de listar. `findingCount === 0` no dibuja nada —ni lista, ni título vacío, ni
  wrapper— porque un cero medido ya lo dice la oración de la caja. `health` no se lee en ninguna parte:
  el payload del job ni siquiera lo lleva.
- **EL ORDEN: dos reglas a la vez.** El wire llega plano, ordenado por threat, después rule, después
  file. Acá se agrupa por `threat` descendente recorriendo `THREAT_ORDER` —la ÚNICA declaración de ese
  orden, movida a `ingest.ts` para que la franja, las cajas y la lista no puedan divergir— y ADENTRO
  de cada grupo se preserva el orden de llegada. No se re-ordena y no se re-rankea: ese orden es
  decisión del productor, y un cliente que lo cambiara impondría un ranking que nadie publicó.
- **LA PALETA ES LA QUE YA EXISTE.** Los títulos de grupo llevan `data-threat` y `.lint-tier`, porque
  los findings están en el eje `threat` —a diferencia del panel de corpus, que está en severidad—. El
  hook va en el TÍTULO del grupo y no en la fila: un finding no es su threat, y pintar la fila entera
  haría que el color dijera algo que la fila no afirma. La paleta de severidad del corpus no se toca.
- **LO QUE DELIBERADAMENTE NO SE DIBUJA: `severity` por fila.** Cada entrada lo trae, y esta caja habla
  `threat`; una fila con los dos ejes le pediría al lector comparar dos mediciones que nadie comparó.
  El campo no se dibuja, no se valida y no es hook: si alguien quiere severidad por fila, eso necesita
  su PROPIO panel —como el del corpus, y por las mismas razones—, no una bandera en éste.
- **LA COPIA QUE DEJÓ DE SER CIERTA.** `lintPerRuleDetail` decía "El detalle por regla no se expone
  por trabajo; aquí solo se informan los totales anteriores." Ahora dice dónde está la lista, que el
  productor la topa en 200 por dimensión y declara lo que omitió, y que una entrada no lleva más
  ubicación que `file` y `line`. Cuatro claves nuevas acompañan: truncación (mostrado-de-total),
  lista-que-no-viene, lista-ilegible y desajuste con los dos números.
- **MORFOLOGÍA DEL SINGULAR (decisión del owner).** Un conteo que puede valer 1 lleva las DOS formas
  —`1 finding` / `N findings` y `1 chunk` / `N chunks`, y lo mismo para `requests`—, y las elige el
  MÓDULO de textos (`findingCountWord`, `chunkCountWord`, `requestCountWord`), no el call site: así
  ninguna plantilla puede quedarse en plural y ningún call site puede elegir la forma equivocada.
  Copia solo-plural es un bug en el primer número que lee una persona. `chunks` y `requests` siguen en
  inglés, confirmado por el owner.

S13 — La franja del lint es la DECISIÓN sobre los findings de ese job, no una compuerta al lado del
lint. Título exacto: `Decisión de lint`, en una clave NUEVA (`lintDecisionTitle`) y con la vieja
(`lintScopeLabel`) borrada: sin clave huérfana y sin el literal viejo en ningún componente. Su línea
de alcance (`lintDecisionScope`) dice las dos cosas que el lector necesita, en español y con el
vocabulario sin traducir: la decisión se toma sobre los findings de ESTE trabajo, y **solo el KG es
elegible para bloquear** — lo que tiene que coincidir con la oración del wiki, que dice lo mismo desde
el otro lado. Pedido del owner, verbatim: "Rename it, as a NEW key in the texts module with the old
key removed (no orphan, no literal left in a component)" y "Title: **`Decisión de lint`**".

S14 — El REGISTRO DE CORRIDA (`lint.lintRuns`) es aditivo y llega con la forma que el productor
publicó: **0 a 3 corridas por job** —el clasificador de amenazas sobre un documento, el lint de KG
dentro de la transacción y el lint de corpus del wiki después del compile—, cada una con
`dimension`, `scope` (`page-local` | `corpus` | `threat-classifier`), `rulesRun`, `startedAt`,
`endedAt`, `durationMs`, `findings`, `outcome` (`completed` | `skipped-budget` | `failed`) y
`reason?`. **Una corrida NO lleva veredicto ni flag de bloqueo**: eso lo decide el job. La costura es
un bloque **DEL JOB**, renderizado UNA vez (`Corridas de lint`, en
`web/src/components/lint-runs.tsx`): cada corrida declara su `dimension` y su `scope` propios, así que
nada se atribuye por posición y ninguna corrida se archiva bajo una caja. Sin registro no dibuja NADA
—ni contenedor, ni placeholder, ni `data-testid`—; un registro ilegible se declara UNA vez, a nivel del
job; y `skipped-budget` / `failed` no se dibujan como una corrida completada con cero: cada desenlace
tiene su oración y un `failed` muestra su `reason`. El `findings` de una corrida es lo que ESA corrida
informó y NO se reconcilia contra `byDimension[d].findingCount` (ver A8).

S15 — `byDimension[d].measurement` tiene TRES estados: **ausente = desconocido** (un job anterior al
campo; nunca se rellena con `complete`), `complete`, y **`not-measured` + razón** (`lint-failed` |
`lint-timeout`). En `not-measured` los conteos son un **PISO**, no un valor: llevan una marca visible
sobre los números y una oración propia de la forma `Medición incompleta: estos números son un piso,
porque …`, con la razón en prosa —el token en inglés no llega a la pantalla—. Ausente y
`not-measured` son hechos distintos y no comparten oración, marca ni nodo. El TOTAL de la caja
respeta la misma distinción: con `complete` afirma lo que el lint **encontró**, con
`not-measured` lo enuncia como mínimo, y con `measurement` **ausente** afirma solo lo que el trabajo
**informa** —nunca lo que el lint encontró, y nunca un cero medido—.

S15.1 — **LA CODIFICACIÓN (registrada en L17; esta spec fijaba los estados y NO la forma, que es
exactamente por donde entró la divergencia).** `measurement` es un REGISTRO del productor, no un
string y no un par de campos hermanos:

```ts
type DimensionMeasurementRecord =
  | { status: "complete" }
  | { status: "not-run" }
  | { status: "not-measured"; reason: string; detail?: string };
```

Cuatro hechos dibujables y ninguno se rellena: la clave **ausente** es `unknown` (un job anterior al
campo), y los tres `status` son `complete`, `not-measured` (PISO) y `not-run`. **`not-run` es un
estado propio**: tiene su oración (`Medición no ejecutada: …`, L17), NO lleva marca de piso sobre los
números —no se cortó nada— y no afirma completitud; su TOTAL tampoco concluye limpieza. **`detail`
se TRANSPORTA y NO se dibuja**: es texto libre del productor, sin redacción revisada de este lado, así
que viaja con la lectura y nunca se vuelve un token en pantalla. **NO existe `measurementReason`
hermano**: la razón vive adentro del registro que la publica, y el par string + hermano fue una
codificación nuestra, borrada (L17). Las contradicciones se DECLARAN, no se eligen: un `status`
desconocido, un objeto sin `status`, un string suelto, `reason` al lado de `complete` o de `not-run`,
una `reason` vacía o no-string y un `detail` no-string leen `unreadable`.

## Addendum — lo que corrió es del JOB, y la decisión tiene una sola palabra

Tres decisiones del owner tomadas al revisar el bloque anterior. Ninguna cambia números, ni el wire,
ni un `S#` que no sea el que estas tres tocan (S11 y S14).

### A8 — El guard del barrido mide una PROPIEDAD, no un conteo

El barrido del literal retirado (`ingest-lint-view.test.tsx`, «leaves no trace of the retired wording
anywhere in `web/src`») guardaba al glob con `> 20` archivos. Eso es un parche con fecha de
vencimiento: el día que el árbol tenga 21 —o el día que un rename lo deje en 19— el test se pone rojo
por el GUARD y no por un cambio real, que es el mismo defecto que esta entrega viene sacando, en
miniatura.

El guard ahora afirma la propiedad que el barrido necesita: que **alcanzó los archivos que el rename
TIENE que tocar**. La lista es un conjunto NOMBRADO —`components/spaced-parts.tsx`,
`components/IngestJobView.tsx`, `components/lint-runs.tsx`, `lib/ingest-texts.ts`, `styles.css`—, así
que un barrido que no llegó a `spaced-parts.tsx` falla, y un barrido que llegó a un conjunto vacío
también. No queda ningún umbral numérico.

El glob pasó a ser **root-absoluto** (`/src/**/*.{ts,tsx,css}`) por una razón medida: con el patrón
relativo (`../**/*…`) el bundler nombra los archivos de este directorio `./x` y el resto `../y`, o sea
que las claves no son comparables entre sí — exactamente la inconsistencia que un guard de «¿llegamos
a este archivo?» no puede permitirse. Con la raíz absoluta toda clave es `/src/...`, se le saca el
prefijo y quedan los nombres que el guard afirma.

### A9 — Un concepto, una palabra: `decisión`

`wikiGateParticipation` decía `compuerta` mientras la franja de arriba decía `decisión`: dos palabras
para un concepto en una pantalla, que le piden al lector decidir si son dos cosas. La oración ahora
dice `El wiki no participa en la decisión de lint: un finding HIGH aquí no puede rechazar un
trabajo.` — **la afirmación no se tocó**, y sigue siendo la mitad opuesta de `lintDecisionScope`
(solo el KG puede bloquear).

El barrido de `web/src` buscando `compuerta` / `gate` encontró, además de esa oración, siete
apariciones y NINGUNA es copia visible:

| Dónde | Qué es | Qué pasó |
| --- | --- | --- |
| `App.tsx` (`type Gate`, `gate`, `gate__card`, `gate__title`, `gate__hint`, `gate__submit`) | la compuerta de SESIÓN (boot / login / unreachable) | se deja: es otro concepto y otro idioma de identificador, no copia de la decisión de lint |
| `login-screen.tsx` (`className="gate"`, comentario «a second gate beside `pending`») | el mismo gate de sesión | se deja, misma razón |
| `styles.css` («Sign-in gate») | el mismo gate de sesión | se deja, misma razón |
| `stack-notice-regressions.test.tsx` (comentario) | cita el nombre de un archivo del server, `stack-scope-gate.test.ts` | se deja: renombrar un archivo de otro árbol no es de esta unidad |
| `lib/ingest.ts` (comentario) | «the gate between the wire and this type», o sea el LECTOR | se deja: es un guard de validación, no la decisión de lint |
| `lib/ingest-texts.ts` y `IngestJobView.tsx` (comentarios y nombre de clave `wikiGateParticipation`) | la MISMA decisión, nombrada en inglés | se deja el identificador a propósito: la clave está citada por nombre en S11, A5 y los logs, y renombrarla es un cambio de contrato interno que no cambia una letra en pantalla |
| `data-testid="lint-dimension-gate-wiki"` | el hook del nodo que dibuja esa oración | se deja: es un hook de test, no copia |

La copia visible de la sección nombra el concepto UNA vez y con una palabra; un test lee las DOS
oraciones **desde el DOM renderizado** y falla si alguna empieza a nombrar otro concepto (`compuerta`,
`gate`) o si la del wiki pierde su afirmación.

### A10 — El registro de corrida es del JOB: un bloque, no un campo de cada caja

El verificador no podía cubrir `lintRuns` presente SIN `byDimension`: no se dibujaba ninguna caja, así
que las corridas no tenían dónde ir. La razón es conceptual, no de layout: **lo que corrió es
información del JOB, no de una caja**. Una corrida cubre un ALCANCE, y uno de esos alcances es el
corpus entero — una corrida que no pertenece a ninguna caja.

- El registro vive en `web/src/components/lint-runs.tsx` (renombrado desde
  `dimension-run-header.tsx`, porque el concepto se mudó), se titula **`Corridas de lint`**
  (`lintRunsTitle`, clave nueva) y se monta UNA vez en `IngestJobView`, entre la franja de la decisión
  y el bloque por dimensión: `<LintRuns lint={job.lint} />`.
- **Cada corrida declara lo suyo**: `dimension`, `scope`, ventana (`startedAt`, y `endedAt` o
  `durationMs`), `rulesRun`, `findings` y `outcome` (`completed` / `skipped-budget` / `failed` +
  `reason`). Nada se atribuye por posición: no hay filtro por dimensión ni montaje por dimensión.
- **0 corridas no dibuja NADA** — ni bloque, ni wrapper, ni `data-testid` — (`innerHTML === ""`).
  ⚠ CORREGIDO POR L37: eso vale para la lista VACÍA (`[]`). Un `lintRuns` AUSENTE no dice «no hubo
  corridas» sino «este registro no lo dice», y ahora se declara en una línea.
  Un `lintRuns` ILEGIBLE se declara UNA vez, a nivel del job; y una lint entera ilegible no se declara
  acá, porque la franja ya lo hizo: un hecho, una voz.
- **La dimensión se dibuja como la manda el wire**, no con `dimensionBoxTitle`: ese título describe lo
  que mide una CAJA (`Comprobación de citas malformadas (wiki)`) y una corrida de alcance `corpus` es
  el lint de las 26 reglas, así que ese nombre afirmaría una cobertura que la corrida no tiene.
- Las cajas vuelven a ser lo suyo: su medición y su lista de hallazgos. Pierden el prop `runs`, el
  filtro `runsFor` y el montaje del header.
- **Ninguna corrida lleva veredicto ni flag de bloqueo**: el job decide, la corrida informa. El lector
  los descarta aunque el payload los traiga, y hay un test que se los pasa y afirma que no sobreviven.

#### La nota de política que este addendum tiene que dejar escrita

**El `findings` de una corrida es lo que ESA corrida informó, y NO se reconcilia contra
`byDimension[d].findingCount`.** Responden preguntas distintas —una invocación contra el agregado de
la dimensión sobre posiblemente varias corridas—, así que no hay invariante entre los dos, no se
inventa uno y no se imprime ningún aviso cuando difieren. Para que un lector no confunda uno con otro,
la etiqueta de la fila es `Findings de esta corrida` (`runFindingsLabel`) y el bloque lo dice en su
propia oración de alcance (`lintRunsScope`): ese recuento NO es el total de la dimensión.

S16 — Un finding cuyo `threat` este build no puede ubicar se DECLARA en un grupo propio, y JAMÁS se
rinde como `LOW`. Pedido del owner, verbatim: "Do not merge distinct unknown tier tokens into one
bucket. Losing the token is losing information". Los dos casos son DOS hechos distintos:

- `threat` ausente, `null` o en blanco → el grupo plano `sin tier`, heading `sin tier: 2`, testid
  `lint-dimension-findings-group-untiered`.
- `threat` presente pero fuera de `HIGH|MEDIUM|LOW` → SU PROPIO grupo con el token, dibujado después
de `LOW`, heading `sin tier (CRITICAL): 2`, testid `lint-dimension-findings-group-untiered-CRITICAL`,
  "so an operator can see `CRITICAL` on screen instead of a silent merge". Varios tokens distintos
  son varios grupos, ordenados "deterministically (token ascending by code unit), with the plain `sin
tier` group last".

`sin tier` va lowercase, exactamente como está escrito, y el token se reproduce verbatim: es
vocabulario del wire y no se traduce, no se baja a minúsculas y no se fusiona. Nunca `LOW`, nunca un
grupo vacío (el grupo plano se dibuja solo con conteo > 0, como los tres tiers). Una entrada
ESTRUCTURALMENTE malformada —no-objeto, `rule`/`message` no-string, `file`/`line` del tipo equivocado,
`threat` que no es ni string ni `null`— SIGUE invalidando la lista entera: faltante de tier y
deformidad son cosas distintas. El wire no trae ningún bucket untiered por dimensión, así que la
reconciliación del job (`Σ dimensiones + unstamped = findingCount` y las patas por tier) NO se toca y
no se inventa un cuarto bucket del lado del wire.

S17 — La pata por tier compara por VALOR de `unstampedCount`, nunca por su presencia, y no relaja nada.
Decisión del owner, verbatim: "`unstampedCount` = sin DIMENSIÓN; nunca usarlo para relajar diferencias de
THREAT". `unstampedCount` ausente o `0` → igualdad estricta por tier: un cero declarado EXCLUYE la
divergencia, así que no puede ser el campo que la excuse. `unstampedCount > 0` → la pata por tier NO ES
COMPARABLE: esos findings pueden llevar cualquier tier y el wire no manda desglose por tier para ellos,
así que ni el faltante ni el exceso son demostrables. Ahí se ABSTIENE (`ok`, que el tipo ya documenta
como "no se encontró un mismatch", nunca como "los números están bien"). El `≤` era la posición
intermedia y era falsa en las dos direcciones: daba por bueno un tier por debajo del job mientras
acusaba al que estaba por encima. La pata del total (`Σ byDimension.findingCount + (unstampedCount ??
0) === lint.findingCount`) queda en igualdad ESTRICTA siempre y es la autoritativa: no se negocia un
veredicto de bucket contra ella. ~~No se agrega un tercer estado al tipo de retorno: es contrato de todos
los renderers y no se inventa acá.~~ **DEROGADO por S19 (L21):** el tercer estado `incomplete` SÍ se
agregó, porque sin él un trabajo que no se puede comprobar se dibujaba como medido.

S19 — Un trabajo cuya aritmética de tier NO SE PUDO COMPROBAR no se dibuja como medido. Decisión del
owner, verbatim: "información de tier incompleta para este trabajo". `lintReconciliation` responde una
TERCERA cosa, `incomplete` con `missing: [{ scope, field }]`, cuando `untieredCount` falta —en el job o
en una dimensión—: no es `mismatch`, porque nada en el payload se contradice, y no es `ok`, porque `ok`
siempre significó "no se encontró un mismatch", nunca "los números están bien". La franja por dimensión
dice EXACTAMENTE esa oración —prosa en español, con `tier` en inglés porque es vocabulario del wire— y
esa oración REEMPLAZA el cuadro ordenado del trabajo: ninguna caja, ningún `encontró N`, ninguna caja
"limpia", porque un trabajo que no se pudo comprobar no puede pasar por medido. `missing` puede nombrar
el job y/o varias dimensiones, así que la copia NO elige por él: una sola oración más, como máximo, una
lista compacta con los alcances nombrados (`trabajo` para el agregado, y el nombre del wire para cada
dimensión), sin una caja por dimensión. El camino `ok` y el camino `mismatch` quedan intactos, y un
`mismatch` DEMOSTRADO gana sobre un `incomplete` del mismo alcance: la evidencia manda sobre un silencio.

S20 — Todo recuento del lint es ENTERO y NO NEGATIVO; lo fraccionario es ILEGIBLE de su nivel, nunca se
trunca ni se redondea. Decisión del owner, verbatim: "todo recuento del lint es entero no negativo; lo
fraccionario es ilegible de su nivel, nunca se trunca ni se redondea". Un predicado ÚNICO
(`Number.isInteger(value) && value >= 0`) guarda `findingCount` y `untieredCount` en los dos niveles,
`unstampedCount` y cada valor de bucket por threat, sin condicionales duplicados. Un fraccionario llega
al estado `unreadable` de su NIVEL —el cuerpo del job, o toda la mitad `byDimension`— y no se redondea
porque redondear inventaría el recuento que el productor no pudo expresar: un valor que nada pudo
contar no se dibuja como dato. Un bucket NEGATIVO es igual de ilegible: es el mismo agujero en otra
esquina (ese loop miraba solo finitud). `durationMs` NO es un recuento y tiene su propio guard: un
milisegundo fraccionario es lectura de reloj, y apretarlo habría cambiado un contrato ajeno por
accidente.

S21 — Las contradicciones semánticas del KG son un ORIGEN APARTE, con CUATRO estados y una copia
exacta; van al lado de los recuentos y FUERA de toda reconciliación. `byDimension.kg.contradictions`
no es un finding: una contradicción es una pregunta sobre dos aserciones, no lleva tier, no suma
ningún addend y ninguna pata de `lintReconciliation` la lee. Los cuatro estados los decide SOLO
`status`, nunca la vacuidad —`evaluated` y la pata de durabilidad cargan listas vacías idénticas byte a
byte y significan lo contrario—: (1) miembro AUSENTE → `Contradicciones semánticas: desconocido — no se
sabe si la evaluación corrió para este trabajo.`, sin listas; (2) `evaluated` con listas vacías →
`Sin contradicciones (verificado).`, el único lugar donde la vacuidad es una respuesta; (3) `failed` →
`No se pudo evaluar` más la razón del productor VERBATIM; (4) SIN `status` (durabilidad) → franja
`desconocido` con las listas PUBLICADAS dibujadas y sin afirmar clear. Las `questions` se dibujan TODAS,
sin tope, cada una con su id `kgf:` y su `token` CUANDO ESTÁ PRESENTE (una HIGH ya respondida no trae
token y sigue listada y respondible por id); `reported` se dibuja con su tope y su truncación DECLARADA
con `omittedCount`, que cuenta `reported` solo y nunca una pregunta; y `message` nunca se parsea. El
bloque se rotula `Contradicciones semánticas` —español, exactamente así— y va ADENTRO de la caja del KG,
DESPUÉS de los grupos de tier: nada de esto se mezcla con la lista de tier, porque las contradicciones
son un origen y una semántica distintos. El `untieredCount` de la dimensión se dibuja además como
recuento DECLARADO (`12 sin tier`) separado de las filas, visible aunque la página paginada no traiga
esas filas. Decisión del owner, registrada: cuando la prudencia y el wire no coinciden, gana el wire —
se degrada la aserción, nunca el dato.

S22 — El aviso de trabajo anterior dice CUÁNDO el panel de detalle muestra un job que no es el que
está corriendo. La decisión es por **identidad sola** (`runningJob.id !== job.id`) y **nunca por
relojes**: comparar `updatedAt` en cualquiera de las dos direcciones es falso, porque un job mostrado
con reloj MÁS NUEVO sigue sin ser el que corre, y dos relojes IDÉNTICOS sobre ids distintos siguen
siendo dos jobs distintos. `runningJob` ausente, `null` o `undefined` significa "no se declaró nada
corriendo" → **sin aviso**, jamás un aviso inventado: una lista vacía o asentada no es evidencia de
un job anterior. El aviso cita el `id`, el estado de `ingest` y el de `compile` del job que CORRE,
nunca los del job mostrado. Suma a la pantalla y no reemplaza nada: el `lintRuns` del job anterior se
renderiza idéntico con y sin aviso. La regla de "qué está trabajando todavía" no se duplica. Y los
props que eligen UN elemento entre varios declaran su opción vacía (`| undefined` escrito, no
heredado): eso es lo que `exactOptionalPropertyTypes` cazó.

## Tasks

- F1 — Tipos y lectores en `web/src/lib/ingest.ts`: `JobLintState`, `LintDecision`, `Threat`, `JobLintReading`, `readJobLint`, `JobLintPresence`, `jobLintPresence`, `DimensionOutcome` y `dimensionOutcomes`/`dimensionRows`. Route: worker. Commit `2fa343e`.
- F3 — Vista en `web/src/components/IngestJobView.tsx`: franja de lint después del compile, cinco estados, cuatro oraciones de `skipped`, capa aparte de dimensiones del compilador, sin historial y sin duraciones. Route: worker. Commit `170b010`.
- F3b — Retry sin id en `web/src/lib/use-ingest.ts`: un retry aceptado que no nombra job limpia el detalle anterior y explica dónde está la corrida nueva. Route: worker. Commit `1ae4c51`.
- F3c — Cierre de la verificación independiente: `jobLintPresence` pasa a ser guard-first (un solo punto de entrada, `unreadable` como quinto estado) y se fijan los casos de garbage. Route: inline. Commit `2fa343e`.
- F4 — Tipos y lectores del lint por dimensión en `web/src/lib/ingest.ts`: `DimensionLintState`, `DimensionLintReading`, `readDimensionLint` y `lintReconciliation`, la única aritmética del cliente. Route: worker. Commit `898f314`.
- F5 — Render de la contribución por dimensión en `web/src/components/IngestJobView.tsx`, `SpacedParts` como separador de texto en las filas etiqueta/valor, y la oración condicional de la compuerta del wiki. Route: worker. Commit `d418dff`.
- F6 — Copia de la sección de ingest a un módulo tipado en `web/src/lib/ingest-texts.ts` (161 claves, 34 plantillas, un solo accesor, español como único locale) y migración de todos los call sites y de los tests. Route: worker. Commit `3dd5911`.
- F7 — Paleta por severidad y costura de hallazgos: `THREAT_ORDER` como garantía de orden, `data-threat` como hook de color con dos paletas AA, el cero sin hook, la compuerta al nivel de sección, el ancla numérica de las cajas en cero y `dimension-findings.tsx` inerte. Route: worker. Commit `3dd5911`.
- F8 — Nombres de las cajas por su productor (S12): `dimensionBoxTitle(name)` y `wikiIngestScope` en `web/src/lib/ingest-texts.ts`, la oración de alcance adentro de la caja del wiki y el título de cada caja en `web/src/components/IngestJobView.tsx`, más los dos tests que fijan que la caja del wiki nunca se titule `wiki` y que la oración aparece una sola vez y solo ahí. Sin cambio de lógica, de números ni de `data-testid`. Route: worker. Commit `66c3a22`.
- F9 — Proxy del lint de corpus en `server/src/api/lint-routes.ts` y `IngestClient.lintCorpus`: el wrapper `{ranAt, summary}` con el resumen verbatim (`health` ignorado a sabiendas), el mapeo de rechazos copiado de la convención de ingest y la regla de NO caché, con el test de dos corridas y cuerpos distintos. Route: worker. Commit `6cc03f1`.
- F10 — El panel del lint de corpus (S6 en lo que sigue vigente) en `web/src/components/corpus-lint-panel.tsx`, con la copia en `ingest-texts.ts`, la paleta por severidad en `styles.css` y el cliente de `POST /lint/corpus` en `api.ts`: trigger explícito, `ranAt` absoluto y edad recalculada, reemplazo en vez de acumulación, agrupación y topes 10/3 enunciados solo cuando muerden, `data-severity` en vez de `data-threat`, ausente≠vacío≠cero y `health` nunca dibujado. Incluye el arreglo de sesión (E): `useIngest` expone su cliente y el panel lo exige. Route: worker. Commit `6cc65b8`.
- F11 — La lista de findings por dimensión: tipos `JobLintFinding`, `DimensionFindingsPage` y `findingsByDimension` en `web/src/lib/ingest.ts`, la sección real en `web/src/components/dimension-findings.tsx` y su montaje en cada caja de `IngestJobView.tsx`, más la paleta en `styles.css`, la copia en `ingest-texts.ts` y los tests. Agrupación por `threat` con `THREAT_ORDER` y orden del productor preservado adentro, ubicación compuesta de `file`+`line`, línea de truncación declarada, la invariante `findings.length + omittedCount === findingCount` que se niega a dibujar y nombra los dos números, la entrada ilegible que deja ilegible la lista, la lista que no viene en el payload, la frase de `lintPerRuleDetail` reemplazada y el singular de todo conteo que pueda valer 1. Route: worker. Commit `ab03141`.

- F12 — Renombrar la franja a la DECISIÓN (S13): `lintDecisionTitle` / `lintDecisionScope` en
  `web/src/lib/ingest-texts.ts` con `lintScopeLabel` borrada, el título y la línea de alcance en
  `web/src/components/IngestJobView.tsx`, la actualización de los tests que leían la clave vieja, y el
  test que barre TODO `web/src` en busca del literal retirado. Incluye el único cambio autorizado
  fuera de las superficies de la unidad: la línea de comentario de
  `web/src/components/spaced-parts.tsx` que citaba el título viejo como ejemplo de soldadura. Route:
  worker. Commit `59616b4`.
- F13 — La costura del REGISTRO DE CORRIDA (S14): `LintRun` / `LintRunsReading` / `readLintRuns` en
  `web/src/lib/ingest.ts`, `web/src/components/dimension-run-header.tsx` con una LISTA por dimensión,
  el montaje en cada caja y la declaración de un registro ilegible. Sin veredicto y sin flag de
  bloqueo en la corrida; `skipped-budget` y `failed` con oración propia, y `failed` con su `reason`.
  Route: worker. Commit `8d91fc9`, junto con F14: las dos unidades montan en la MISMA caja, el mismo
  describe de tests y el mismo bloque de copia, así que se commitearon como una sola costura (ver
  L13(d), que registra los gates de cada árbol).
- F14 — Los TRES estados de `measurement` y la regla del PISO (S15): `DimensionMeasurement` y el
  lector en `web/src/lib/ingest.ts`, la marca `≥` sobre los tiers con `data-threat-floor`, la oración
  de piso con su razón en prosa y las oraciones de `complete` y de desconocido, con el test que
  compara las dos cadenas renderizadas. La regla del PISO en el TOTAL de la caja es la unidad
  siguiente, `7d6e709`. Route: worker. Commit `8d91fc9`.
- F15 — El registro de corrida pasa a nivel del JOB (S14, A10): `web/src/components/lint-runs.tsx`
  (renombrado desde `dimension-run-header.tsx`, con `LintRuns` en lugar de `DimensionRunHeader`), el
  título `Corridas de lint`, el montaje ÚNICO entre la franja y el bloque por dimensión, la fila del
  `findings` de la corrida con su etiqueta propia, y la retirada del prop `runs`, del filtro
  `runsFor` y del montaje por caja. Route: worker. Commit `369af9a`.
- F16 — El guard del barrido de la copia retirada mide una PROPIEDAD (A8): conjunto nombrado de
  archivos alcanzados, glob root-absoluto y sin umbral numérico, con el guard probado en ROJO
  estrechando el glob. Route: inline. Commit `ac7a954`.
- F17 — Un concepto, una palabra (S11, A9): `wikiGateParticipation` dice `la decisión de lint` con su
  afirmación intacta, el test que lee las DOS oraciones desde el DOM, y el barrido de
  `compuerta`/`gate` en `web/src` con cada aparición clasificada. Route: inline. Commit `ac7a954`.
- F18 — La CODIFICACIÓN de `measurement` y el estado `not-run` (S15, S15.1): el registro del productor
  como tipo (`DimensionMeasurementRecord`), UN lector normalizando los tres `status` a la unión
  interna, `not-run` con oración propia y sin marca de piso, `detail` transportado y no dibujado, el
  string inventado y su hermano `measurementReason` BORRADOS con sus fixtures movidas a la forma real,
  y las contradicciones declaradas `unreadable`. Route: inline (P0 con diagnóstico confirmado).
  Commit: el de esta unidad.
- F19 — Un tier que este build no puede ubicar se declara, nunca se vuelve `LOW` (S16): `untieredRow`
  y `untieredTokenRow` en `web/src/lib/ingest-texts.ts`, y en
  `web/src/components/dimension-findings.tsx` el lector `readTier` (tres respuestas, solo la forma no
  string invalida la lista) más `bucketsOf` (LOW, luego un grupo por token por code unit, y el grupo
  plano `sin tier` último, con los vacíos descartados en UN lugar). Tests en
  `web/src/components/dimension-findings.test.tsx` y el comentario de la paleta sin cuarto tono en
  `web/src/styles.css`. SIN tocar `ingest.ts`: no hay bucket untiered en el wire, así que la
  reconciliación del job queda exactamente como estaba. Route: worker. Commit `cbd4371`.
- F20 — La pata por tier de `lintReconciliation` compara por valor y se abstiene sin desglose (S17):
  `≤` BORRADO en `web/src/lib/ingest.ts`, `unstampedCount > 0` devuelve `ok` tras el total estricto, y
  los casos RED pineados en `web/src/lib/ingest.test.ts` (cero declarado con faltante → mismatch; positivo
  por encima del job → NO se acusa). Route: worker (el agente no commitea; el commit lo hace el orquestador
  con el gate sobre el índice). Commit: el de esta unidad.
- F24 — Todo recuento entero y no negativo (S20): predicado único `isMeasuredCount` en
  `web/src/lib/ingest.ts` guardando job, dimensión, buckets y `unstampedCount`; `isMeasuredDuration`
  separado para `durationMs`; y 8 casos en `web/src/lib/ingest.test.ts` (7 fraccionarios + un borde
  entero) probados también por MUTACIÓN —restaurado el predicado finito, los 7 vuelven a rojo—. Route:
  worker. Commit `05d3ca0`.
- F23 — La tercera respuesta de la reconciliación (S19): `lintIncompleteTiers`,
  `lintIncompleteScopesLabel`, `lintIncompleteScopeJob` y `lintIncompleteScopeRow` en
  `web/src/lib/ingest-texts.ts`; en `web/src/components/IngestJobView.tsx` la oración y la lista compacta
  de alcances, que retiran las cajas y la línea de la compuerta del wiki; y los cuatro casos que fijan
  el estado en `web/src/components/ingest-lint-view.test.tsx` (la oración y la ausencia de `encontró`,
  los alcances nombrados sin caja, `ok` intacto y `mismatch` ganándole a `incomplete`). Route: worker (el
  agente no commitea; el commit lo hace el orquestador con el gate sobre el índice). Commit: el de esta
  unidad.

- F25 — Las contradicciones semánticas del KG (S21): el bloque `Contradicciones semánticas` en
  `web/src/components/IngestJobView.tsx` montado dentro de la caja del KG después de los grupos de
  tier, con las cuatro franjas, las `questions` sin tope y `reported` con su truncación declarada; la
  línea `N sin tier` como recuento declarado de la dimensión, fuera de las filas; la copia en
  `web/src/lib/ingest-texts.ts` (español con vocabulario del wire: `questions`, `reported`, `sin
  tier`, `kgf:`); los estilos en `web/src/styles.css`; y 15 tests RED→GREEN en
  `web/src/components/ingest-lint-view.test.tsx` con las cuatro fixtures reales del productor. Route:
  inline (el agente no commitea; el commit lo hace el orquestador con el gate sobre el índice).
  Commit: el de esta unidad.

- F26 — El aviso de trabajo anterior (S22): `mostRecentlyUpdatedRunning` exportado SIN CAMBIOS desde
  `web/src/lib/use-ingest.ts` (segundo consumidor, el panel; el primero es el auto re-adjuntar) y
  `runningJob` enhebrado desde `web/src/components/IngestJobsPanel.tsx` hasta
  `web/src/components/IngestJobView.tsx`, donde el aviso se dibuja solo cuando la identidad difiere y
  cita los estados del job que corre, con la copia en `web/src/lib/ingest-texts.ts`, los estilos en
  `web/src/styles.css` y el prop declarando su opción vacía para `exactOptionalPropertyTypes`. Cuatro
  pines de regresión en `web/src/components/ingest-jobs.test.tsx`, entre ellos el par (relojes
  iguales + ids distintos → aviso; mismo id + cuatro años de diferencia → sin aviso). Route: worker.
  Commits `12161c4`, `3b770e2`.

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

L7 (decisión del owner, 2026-11-29: el panel de corpus entra, y entra separado). Lo que A5 dejó
pendiente se aprobó después, y el registro va acá porque cambia el alcance de una spec ya escrita:
(a) **S6 se supera SOLO en la parte que el owner cambió.** "Sin detalle por regla en el job" sigue
vigente y no se tocó —el snapshot del job no cambió, no hay findings por regla adentro de un job y la
franja del job sigue con agregados—; lo nuevo es una ruta SEPARADA, `POST /lint/corpus` en este
server, proxy de la del servicio, con un panel que no cuelga de ningún job. (b) **Las seis decisiones
del panel** quedan en A6: trigger explícito (cero requests al montar, guard en un `ref`), sin caché
silenciosa en ninguno de los dos lados con `ranAt` estampado por request y ausente en todo rechazo,
alcance en pantalla como oración permanente, severidad ≠ amenaza con `data-severity` (nunca
`data-threat`, nunca `.lint-tier`, nunca un `data-testid` `lint-*`) y paleta propia, `health` no
verificado y por eso no dibujado, y `results` agrupado por `rule` y truncado por NOSOTROS en 10
grupos / 3 mensajes con los dos topes enunciados solo cuando muerden. (c) **LA SESIÓN ERA UN DEFECTO
DE LA ENTREGA, no una decisión**: el panel construía su propio `ApiClient` sin `onUnauthorized` y un
401 a mitad de sesión se pintaba como error mientras el resto del producto firmaba la salida por
`App.tsx:140`. Arreglado sin tocar `App.tsx`: `useIngest` expone su cliente como `ingest.client`, el
panel lo monta con ése y la prop `client` es **obligatoria** para que un montaje futuro no reintroduzca
el agujero en silencio. (d) EVIDENCIA. Los dos tests de sesión se observaron en ROJO contra el defecto
restaurado —un cliente construido adentro del panel—: la corrida buena no llegaba al transporte del
stub (`Unable to find an element by: [data-testid="corpus-lint-ran-at"]`) y el click del montaje real
no tocaba el transporte inyectado (`expected [] to deeply equal [{ method: 'POST', url:
'/api/lint/corpus' }]`); con el cliente inyectado, los 15 tests de `corpus-lint-panel.test.tsx` pasan.
(e) `UseIngestResult.client` obligatorio rippeleó a TRES dobles de test; el tercero
(`ingest-panel-controls.test.tsx`) estaba fuera de las superficies de esta unidad y el owner lo
autorizó aparte, con el precedente de `retractDocument`: **un contrato de producción no se afloja para
satisfacer un doble de test**. Los tres stubs son la misma forma (`inertClient()`, que tira si se lo
usa) y ningún archivo más falló por la misma razón. (f) GATES observados: `cd server && npx tsc
--noEmit` limpio y `npm test` → 567 tests, 0 fail en `6cc03f1`; `cd web && npx tsc --noEmit && npx
vitest run` → tsc limpio y 529 tests en 25 archivos verdes en `6cc65b8`. (g) Los pines que el
verificador pidió y que esta entrega suma: un `x-stack-id` en blanco y uno con coma no mandan NINGÚN
parámetro `stackId` al upstream (ni vacío), un conteo no finito / string / `null` se dice `sin dato`
con `data-severity-unreported` y sin tono, una entrada con `rule` en blanco deja la lista ilegible, y
`container.innerHTML` no contiene `health` ni ningún valor suyo.

L8 (entrega de la lista de findings por dimensión; **base `a190040`**, entrega `ab03141`). (a) EL WIRE
LLEGÓ Y LA COSTURA SE LLENÓ. El productor publica `lint.findingsByDimension[name]` con
`{ findings, truncated, omittedCount }` —las tres requeridas— y cada entrada
`{ rule, severity, threat, message, file?, line? }`; referencia `llm-wiki-compiler`, `main` en
`426dffd5`, árbol que NO está en este repo y por eso no es verificable desde acá (misma cita declarada
que `blocking-eligibility.ts:40`). El detalle completo queda en A7. (b) LAS TRES COSAS QUE NO SE
NEGOCIAN, y cómo quedaron OBSERVADAS, no prometidas: la línea de truncación es DECLARADA y dice
mostrado-de-total en palabras y dígitos (`El productor declara esta lista incompleta: mostrando 2 de
200 findings.`), y se dibuja con `truncated` **o** con `omittedCount > 0`; la invariante
`findings.length + omittedCount === findingCount` se chequea en el cliente y en desajuste NO dibuja
filas ni grupos y nombra los dos números (`...suman 2, mientras que la dimensión informa 5.`); y la
frase falsa —"El detalle por regla no se expone por trabajo; aquí solo se informan los totales
anteriores."— ya NO está: un test la afirma con sus propios bytes, tomada de `document.body`, y
compara contra `ingestText("lintPerRuleDetail")`, que ahora dice dónde está la lista, el tope de 200
por dimensión con su declaración de omitidos, y que una entrada no lleva más ubicación que `file` y
`line`. (c) DECISIÓN DEL OWNER, tres puntos, todos implementados: el SINGULAR es obligatorio —`1
finding` / `N findings` y `1 chunk` / `N chunks` (y `1 request`), elegido adentro del módulo de textos
y fijado con `toBe`, así que una plantilla solo-plural falla; `chunks` y `requests` siguen en inglés,
confirmado; y `severity` NO se dibuja por fila porque la caja habla `threat`, con la regla de
seguimiento escrita en A7: severidad por fila necesita su propio panel, como el del corpus, no una
bandera en éste. (d) EVIDENCIA RED/GREEN. RED observado antes de implementar, en
`web/src/components/dimension-findings.test.tsx`: 31 de 33 casos en rojo (`31 failed | 2 passed`) con
el componente todavía inerte —fallaban los grupos, la truncación, el desajuste, las diez formas de
entrada ilegible, la lista ausente, la ubicación y el singular (`expected 'Se ejecutó y encontró 1
findings.' to be 'Se ejecutó y encontró 1 finding.'`)—; después de implementar, 33/33 verdes. (e) DOS
REGLAS QUE SE MOVIERON Y POR QUÉ. `THREAT_ORDER` pasó de `IngestJobView.tsx` a `ingest.ts`, junto al
tipo `Threat` que ordena, porque ahora lo recorren la franja, las cajas y la lista: dos copias de un
orden son dos órdenes el día que alguien edita una. Y la costura inerte de A3 se reemplazó por el
test de MONTAJE (la sección vive dentro de la caja que la posee, con el conteo y la página), porque
las reglas de lectura se prueban contra el componente en su propio archivo. (f) UNA ASERCIÓN FUERA DE
LAS SUPERFICIES DE LA UNIDAD, declarada: `web/src/components/corpus-lint-panel.test.tsx` fijaba el bug
del plural con `expect(ingestText("lintReported")(1)).toContain("1 findings")`, que la regla del owner
vuelve falso; se cambió a `toBe("El lint se ejecutó e informó 1 finding.")` —una línea, la única
edición fuera de las superficies autorizadas de esta entrega— y queda acá para que el revisor la vea
y, si prefiere, la revierta con su propio criterio. (g) GATES observados en `ab03141`:
`cd web && npx tsc --noEmit && npx vitest run && npm run build` → tsc limpio, 566 tests en 26 archivos
verdes, build de producción OK; `cd server && npm test` → 567 tests, 0 fail. Ningún archivo del server
se tocó.

L9 (cierre de los dos hallazgos del verificador independiente; **base `8641a73`**, entrega la de este
commit). (a) LA ORACIÓN SE CONTRADECÍA. Una página con `truncated: true` y `omittedCount: 0` dibujaba
`El productor declara esta lista incompleta: mostrando 3 de 3 findings.` —un aviso de truncación sobre
una lista que nadie truncó, exactamente lo que la regla del corpus prohíbe para `mostrando N de N`,
porque enseña a saltear la línea que importa—. La definición del propio productor hace
`truncated === (omittedCount > 0)`, así que ese payload es internamente INCONSISTENTE, y la doctrina
para un payload inconsistente es declararlo, nunca dibujarlo: la línea de truncación se dibuja **solo
con `omittedCount > 0`**, y una página donde los dos campos no coinciden cae en el camino
`unreadable` que ya existía (su oración, cero filas, cero grupos, totales de arriba intactos). **Una
sola política, las dos direcciones**: `truncated: true` con `omittedCount: 0` y `truncated: false` con
`omittedCount > 0` reciben la misma respuesta, porque elegir un campo sobre el otro sería inventar una
política que el productor no publicó. A7 queda enmendado en su lugar y la consecuencia se sigue de
ahí: `mostrando N de N` es inalcanzable, porque toda página dibujada tiene `omittedCount > 0` y por lo
tanto `shown < total`. El comentario de `dimensionFindingsTruncated` en `ingest-texts.ts` decía la
política vieja ("`truncated` OR omissions") y se corrigió también: el texto de la clave NO cambió.
(b) EL TEST QUE NO DISCRIMINABA. `dimension-findings.test.tsx` fijaba `findingCount: 200` con
`omittedCount: 198` → `2 de 200`, y el tope constante también es 200: una implementación que imprimiera
el tope en vez del total contado pasaba igual. Reemplazado por dos conteos que difieren de 200 en las
dos ranuras, con `toBe` sobre la oración compuesta, nunca `toContain`:
`expect(screen.getByTestId(`${ID}-truncation`).textContent).toBe(ingestText("dimensionFindingsTruncated")(3, 40));`
—40 hallazgos, 3 mostrados, 37 omitidos— y
`expect(screen.getByTestId(`${ID}-truncation`).textContent).toBe(ingestText("dimensionFindingsTruncated")(200, 250));`
—200 mostrados de 250—. DISCRIMINACIÓN MEDIDA, no argumentada: con `total: 200` en lugar de
`total: listed` las dos fallan (`expected 'El productor declara esta lista incom…' to be 'El productor
declara esta lista incom…'`), y el fixture viejo de `2 de 200` habría pasado. (c) LOS DEMÁS SONDEOS
DEL VERIFICADOR, todos agregados: `findingCount: 5` con 2 filas y `omittedCount: 2` → cero filas, cero
grupos y la oración de desajuste con los dos números (`4` y `5`); `findingCount: 0` con una página NO
vacía → `container.innerHTML === ""`; `omittedCount: -1` → ilegible; dos entradas con `severity` que
ni siquiera tiene forma de severidad (`{not: "a severity"}`, `4242`) → siguen siendo 2 filas, porque el
campo no se lee; y una página mixta (`zeta`/`alpha` HIGH, `mike`/`bravo` MEDIUM, `lima` LOW) → grupos
HIGH, MEDIUM, LOW y filas en el orden de llegada, sin cambios. (d) DOS FIXTURES TUVIERON QUE MOVERSE
CON LA POLÍTICA, y no es debilitar nada: el caso que declaraba omisiones sin `truncated` ahora espera
ILEGIBLE (hallazgo (a) del verificador), y el que sumaba omisiones para cerrar en 5 pasó a
`truncated: true`, que es la única forma consistente de esa página. Ninguna aserción previa quedó más
laxa: la de `2 de 200` se reemplazó por dos más estrictas. (e) RED/GREEN observados: antes del cambio,
`npx vitest run src/components/dimension-findings.test.tsx` → `2 failed | 36 passed`, las dos
direcciones de la contradicción dibujando filas (`expected [ <li …(4)>…(2)</li>, …(2) ] to have a
length of +0 but got 3` y `… but got 1`); después, 38/38 verdes. (f) GATES observados en este commit:
`cd web && npx tsc --noEmit && npx vitest run && npm run build` → tsc limpio, **571 tests** en 26
archivos verdes, build de producción OK; `cd server && npm test` → **567 tests, 0 fail**. Ningún
archivo del server se tocó.

L10 (owner, verbatim, dos mensajes; el segundo trae la forma REAL del wire): (1) "Rename it, as a NEW
key in the texts module with the old key removed (no orphan, no literal left in a component)" /
"Title: **`Decisión de lint`**" / "Its scope line must state two things plainly: it decides over this
job's findings, and only KG is eligible to block". (2) "`lintRuns` is not provisional anymore — build
the seam against this exact shape. Additive, and **0 to 3 runs per job — not one**... Fields:
`dimension`, `scope` (`page-local` | `corpus` | `threat-classifier`), `rulesRun`, `startedAt`,
`endedAt`, `durationMs`, `findings`, `outcome` (`completed` | `skipped-budget` | `failed`), `reason?`."
/ "A run carries NO verdict and NO blocking flag." / "`byDimension[d].measurement`: absent = UNKNOWN,
`complete`, and `not-measured` + reason (`lint-failed` | `lint-timeout`) — and in this state the
counts are a **FLOOR, not a value**." / "You need a visible mark on the numbers AND a sentence of its
own, of the form *medición incompleta: estos números son un piso*". El owner aprobó además dos
extensiones de superficie, con su razón: `web/src/lib/ingest.ts` + `web/src/lib/ingest.test.ts` —"the
canonical reader stays canonical" y "duplicating the `byDimension` traversal inside a component to
avoid touching the file that owns it would give us two readers that drift"— y
`web/src/components/spaced-parts.tsx`, "change the one example string in the doc comment and **nothing
else in that file**".

L10 — EVIDENCIA de S13, S14 y S15 (base `ebb9ed7`, sin commit: todo queda en el árbol de trabajo).
(a) EL RENOMBRE. `lintScopeLabel` se borró y entraron `lintDecisionTitle` (`Decisión de lint`) y
`lintDecisionScope`; la franja dibuja el título, la línea de alcance y la usan como `aria-label`. Los
cuatro tests que leían la clave vieja se actualizaron (`ingest-lint-view.test.tsx` ×3,
`ingest-jobs.test.tsx` ×1) y el de alcance ahora compara las DOS oraciones —la de la franja y la del
wiki— para que una reformulación que las haga discrepar no pase. El barrido del literal retirado se
observó en ROJO con exactamente un ofensor (`components/spaced-parts.tsx`) y se cerró con el único
cambio autorizado en ese archivo; hoy barre `web/src/**/*.{ts,tsx,css}` con `import.meta.glob`
—sin `node:fs`, que este tsconfig no tipa— y con un guard que exige más de 50 archivos para que un
glob vacío no lo deje pasar para siempre. (b) EL REGISTRO DE CORRIDA. `readLintRuns` es guard-first y
sus tres respuestas son `absent` / `unreadable` / `runs`; conserva un `scope` o un `outcome` que no
conoce en vez de borrar la corrida, y NO publica veredicto ni bloqueo aunque el payload los traiga
(hay un test que le pasa `verdict` y `blocked` y afirma que no sobreviven). `DimensionRunHeader` acepta
una lista y dibuja alcance, inicio, fin/duración, reglas y desenlace, con una sola forma para wiki y
kg (un test compara el markup de las dos dimensiones y las declara iguales salvo el id). La costura es
INERTE sin registro: `innerHTML === ""` con `runs` ausente y con `runs: []`. ⚠ CORREGIDO POR L37: las
DOS se dibujaban igual, y el wire SÍ expresa la diferencia — `[]` es «hay registro y está vacío»,
ausente es «este registro no lo dice». (c) LA FAMILIA Y EL PISO.
`readDimensionLint` gana `measurement` SOLO cuando el payload lo trae; el piso se dibuja con `≥` sobre
cada tier y con `data-threat-floor`, y su oración mapea `lint-failed` / `lint-timeout` a prosa. (d)
RED/GREEN observados: antes de implementar, los cinco tests de caja fallaban (sin nodos ni marcas) y
el del header no compilaba por ausencia del módulo; después, verdes. Dos mutantes medidos y
REVERTIDOS, no argumentados: una costura que rellena el vacío con `corpus` / `0 ms` / `0 reglas`
rompe el test de "inventa NADA" (`expected [ <div …>, …(1) ] to have a length of +0 but got 2`), y un
piso que imprime la oración de `complete` rompe el test de comparación
(`expected 'Medición completa: …' not to be 'Medición completa: …'`). (e) EL DIFERENCIAL que el owner
pidió: el `readDimensionLint` del commit base `ebb9ed7` contra el de este cambio, sobre nueve payloads
reales (sin `byDimension`, `{}`, medido, con `skippedReason`, con `unstampedCount: 0`, con una
dimensión desconocida, con basura, con `lintRuns`): `JSON.stringify` IGUAL en los nueve, y cuando el
payload trae `measurement` la única diferencia es esa propiedad. El arnés fue un archivo de scratch
dentro del árbol, borrado antes de terminar. (f) GATES observados: `cd web && npx tsc --noEmit` limpio
y `npx vitest run` → **622 tests en 27 archivos** verdes, `npm run build` OK; `cd server && npm test`
→ **567 tests, 0 fail**. (g) LA PROPIEDAD DE SOLDADURA CUBRE EL HEADER: el fixture de `welds nothing
on a fully populated job` ahora lleva una corrida declarada, y con un mutante que cambió
`SpacedParts` por dos `span` hermanos en la fila de alcance la propiedad falló (`Receive` con la
frontera soldada); revertido. Nada más de `spaced-parts.tsx` se tocó: su test (7 casos) sigue
intacto. (g) EL LÍMITE: `lint.lintRuns` es la ubicación asumida —hermana de `byDimension` y
`findingsByDimension` dentro de `lint`—, y si el productor la publica a nivel del job el arreglo es el
lector y un call site, no la forma dibujada.

L11 — CIERRE DEL HALLAZGO DEL VERIFICADOR INDEPENDIENTE (base `ebb9ed7`, sin commit: todo queda en el
árbol de trabajo). (a) EL DEFECTO: el piso no llegaba al TOTAL de la caja. Bajo `measurement:
not-measured` cada fila de tier ya llevaba `≥` y la oración de piso ya precedía a los conteos, pero
la oración propia de la caja seguía diciendo `Se ejecutó y encontró 42 findings.` —la forma de
`complete`, o sea un valor exacto debajo de una línea que declara el recuento cortado— y, en el caso
degenerado, `Se ejecutó y no encontró nada.`, que afirma un CERO medido al lado de una oración que
dice que el recuento se cortó antes de terminar. La regla es absoluta —un piso no se dibuja nunca
como si fuera exacto— y el caso degenerado era la violación más clara, porque el cero es el único
número que un piso no puede sostener de ninguna manera. (b) EL ARREGLO, DOS CLAVES NUEVAS Y NINGÚN
CAMBIO DE ESTADO: `lintDimensionFoundFloor(count)` → `Se ejecutó y encontró al menos N findings.`
(el conteo NO se pierde: se lo nombra como mínimo, y `al menos` no se lee como valor ni salteando las
marcas de arriba) y `lintDimensionFoundNothingFloor` → `Se ejecutó, pero el recuento quedó cortado
antes de terminar: 0 findings es solo el mínimo contado, así que no se puede descartar que el lint
haya encontrado más.` (nombra el cero como mínimo, no concluye en ninguna dirección y no dice `nada`).
`dimensionLintSentence(box, floor)` recibe el único booleano que ya gobernaba toda la familia, así que
el piso tiene UN dueño y no una segunda derivación. `complete` y el measurement AUSENTE quedan byte a
byte como estaban: el piso es el único estado que cambió. (c) RED OBSERVADO antes de implementar
(`npx vitest run src/components/ingest-lint-view.test.tsx` → `3 failed | 95 passed`, con los tres
nombres y sus mensajes): `does not let a floor read as an exact total…` →
`expected 'Se ejecutó y encontró 42 findings.' not to be 'Se ejecutó y encontró 42 findings.'`;
`refuses to assert a zero when the FLOOR is zero…` → `expected 'Se ejecutó y no encontró nada.' not
to contain 'Se ejecutó y no encontró nada.'`; y `keeps the three states pairwise DIFFERENT…` →
`expected 2 to be 3` (solo dos totales distintos entre los tres estados). Después del cambio, los dos
archivos enfocados: `2 passed`, `98 passed`. (d) LOS PINES DE REGRESIÓN que el verificador pidió, y
que ya eran verdes (son pines, no RED): piso de cero con `ingestText("threatRowFloor")(tier, 0)` y
`data-threat-floor` en los TRES tiers; `not-measured` sin razón → `measurementFloorUnstated` con
`data-lint-measurement="floor"`; y en `dimension-run-header.test.tsx` un `outcome` y un `scope`
desconocidos recorridos DESDE EL PAYLOAD CRUDO (`readLintRuns` → `DimensionRunHeader`), porque el
lector es la costura que puede comerse el token: `aborted` → `runOutcomeUnknown("aborted")`, nunca
`runOutcomeCompleted` y con `data-run-outcome="aborted"`; `stack-wide` crudo en pantalla, distinto de
los tres alcances conocidos, con `data-run-scope="stack-wide"`. (e) UNA ASERCIÓN PREVIA SE MOVIÓ CON
LA REGLA, y no se debilitó: `keeps the findings list and the counts untouched by a floor` afirmaba
`lintDimensionFound(1)` sobre un payload con piso; ahora afirma la forma de piso, que el conteo siga
diciendo `1 finding`, la marca `≥1` en el tier y —lo que ese test existe para fijar— que la lista de
findings no se re-lee, no se re-corta y no se re-reconcilia. (f) GATES observados: `cd web && npx tsc
--noEmit` limpio, `npx vitest run` → **630 tests en 27 archivos**, y `npm run build` OK; `cd server &&
npm test` → **567 tests, 0 fail**. Ningún archivo del server se tocó y nada se commiteó.

L12 — EL MISMO DEFECTO EN LA OTRA AUSENCIA: el total bajo `measurement` AUSENTE (base `ebb9ed7` con
L11 en el árbol de trabajo, sin commit). (a) EL DEFECTO: `measurement` ausente es DESCONOCIDO —el
payload no dice si el recuento está completo ni si es un piso— y sin embargo la oración total de esa
caja era la de `complete`, byte a byte: `Se ejecutó y encontró 42 findings.` es una afirmación de
exactitud sentada justo debajo de `no se sabe si el recuento está completo ni si es un piso`. Bajo
incertidumbre solo se puede afirmar lo que el payload INFORMA, nunca lo que el lint ENCONTRÓ. (b) EL
ARREGLO, DOS CLAVES NUEVAS Y NINGÚN CAMBIO DE ESTADO: `lintDimensionReports(count)` → `El trabajo
informa N findings, y no se sabe si el recuento está completo.` (el número queda visible: es lo que el
payload trae) y `lintDimensionReportsNothing` → `El trabajo informa 0 findings, y no se sabe si el
recuento está completo, así que no se puede afirmar que el lint haya medido un cero.` (declara el cero
y rechaza llamarlo medición; no concluye limpieza y no dice `encontró nada`). `dimensionLintSentence`
recibe ahora UN estado derivado (`MeasurementState = complete | not-measured | unknown`, con `unknown`
como miembro y no como `undefined` para que el `switch` sea exhaustivo) en lugar del booleano `floor`,
así que la derivación sigue teniendo un solo dueño y los tiers leen el mismo valor. `complete`
conserva su redacción byte a byte y `not-measured` conserva sus dos formas de piso. (c) RED OBSERVADO
antes de implementar (`npx vitest run src/components/ingest-lint-view.test.tsx` → `9 failed | 77
passed`): `does not let an UNKNOWN measurement read as an exact find…` → `expected 'Se ejecutó y
encontró 42 findings.' not to be 'Se ejecutó y encontró 42 findings.'`; `refuses to conclude cleanliness
when the measurement is UNKNOWN…` → `expected 'Se ejecutó y no encontró nada.' not to be 'Se ejecutó y
no encontró nada.'`; `yields SIX pairwise different totals…` → `expected 4 to be 6` (los dos
desconocidos eran las formas exactas); y `pins all SIX total sentences to literals…` → `expected 'Se
ejecutó y encontró 42 findings.' to be 'El trabajo informa 42 findings, y no …'`. GREEN: el archivo
enfocado queda verde salvo la aserción fuera de superficie que se nombra en (e). (d) ASERCIONES QUE SE
MOVIERON, y por qué es CAMBIO DE REGLA y no debilitamiento: cinco en `ingest-lint-view.test.tsx`
afirmaban la forma de `complete` sobre cajas SIN `measurement` (`renders five pairwise DIFFERENT
sentences…` textos 2 y 3; `reads a zero count with no reason…`, renombrado a `…its own state, not as a
skip, and claims no measurement for it`; `reports a dimension's total and the buckets…`; `draws a zero
box with the three tiers stated as zeros…`; `keeps blocked out of the state decision…`), y `leaves the
complete and ABSENT totals byte for byte…` pasó a `pins all SIX total sentences to literals…`, que
fija las SEIS oraciones completas —exacta, piso y desconocida, con y sin conteo— porque la propiedad
ahora es que ninguna se mueva a la afirmación de otra. La propiedad retirada (ausente comparte la
oración de `complete`) ES el defecto, así que no se perdió cobertura: se agregó la de que las seis son
distintas dos a dos y que las dos desconocidas no son ninguna de las cuatro de conteo. (e) LA ÚNICA ASERCIÓN FUERA DE SUPERFICIE, RESUELTA CON PERMISO DEL OWNER (opción 1, un solo
archivo): `web/src/components/dimension-findings.test.tsx` afirmaba en `renders a dimension that found
one finding in the singular` `lint-dimension-sentence-wiki === "Se ejecutó y encontró 1 finding."`
sobre un `dim({findingCount: 1})` SIN `measurement`, que es la conducta que esta regla corrige. El
arreglo fue **el fixture y solo el fixture**: `measurement: "complete"` se agregó a ESE caso, y la
aserción literal quedó intacta, porque el sujeto de ese test es la MORFOLOGÍA del singular dentro de
una oración exacta y convertirla en `lintDimensionReports(1)` le habría dado dos sujetos y habría
dejar la morfología sin dueño. El token crudo que el fixture publica es el de wire, `"complete"`
(`DimensionLintState.measurement`), y `readMeasurement` lo normaliza a `{ kind: "complete" }`
(`if (measurement === "complete") return { kind: "read", measurement: { kind: "complete" } }`), así
que el estado declarado es exactamente el que el lector acepta. El estado se agregó EN EL CASO y no
en los fixtures compartidos `dim()` / `kg()`, para que la regla nueva no quede diluida en un fixture
común. Ninguna otra aserción de ese archivo se tocó. (f) GATES observados: `cd web && npx tsc --noEmit`
limpio, `npx vitest run` → **633 tests en 27 archivos, 0 fallos** (`ingest-lint-view.test.tsx` 86,
`dimension-findings.test.tsx` 38), y `npm run build` OK; `cd server && npm test` → **567 tests, 0
fail**. Nada se commiteó: la verificación de esta regla corre antes del commit y la ejecuta el owner.

L13 — LOS DOS AVISOS ("el DOM declara lo que el render no muestra") y los TRES COMMITS de S13–S15, en
`main`, cada uno con su árbol verde. (a) UN SOLO DUEÑO DE LA MEDICIÓN. `DimensionLintCard` deletreaba
`entry.measurement?.kind ?? "unknown"` DOS veces: la derivación que alimentan la oración y las marcas,
y un segundo deletreo en `data-lint-measurement`. Mismo valor hoy, dos dueños mañana. Ahora hay UNA
expresión (`const measurementState: MeasurementState = entry.measurement?.kind ?? "unknown"`) y el
atributo la lee. La aserción que impide la vuelta es `derives the measurement in ONE expression, so the
attribute cannot disagree with the box`: barre `IngestJobView.tsx` por el bundler (`import.meta.glob`
con `?raw`, sin `node:fs`) y exige EXACTAMENTE una aparición de `entry.measurement?.kind`, con guard de
que el glob trajo el archivo. Su forma observable la fija el test hermano `states in the attribute
exactly the measurement it draws, for all three states`, que compara el atributo con el nodo que la
caja dibuja para `complete`, `not-measured` y el campo ausente. ROJO observado antes del arreglo:
`expected 2 to be 1`. (b) UN ATRIBUTO NO PUEDE DECLARAR UNA MEDICIÓN QUE LA CAJA NO DIBUJA. Una caja
`not-run` cuyo payload SÍ traía `measurement: not-measured` llevaba `data-lint-measurement="not-measured"`
sin dibujar NADA de medición: hoy ninguna regla de CSS se le cuelga, que es exactamente por lo que se
lo creería después. El atributo se emite ahora solo cuando la caja enuncia conteos (`tiers !== undefined`,
la MISMA condición que dibuja `MeasurementLine`), así que `not-run` y `no-entry` no llevan atributo
alguno, y la caja que sí enuncia conteos lo conserva (el test lo afirma en las dos direcciones). ROJO
observado: `expected 'not-measured' to be null`. (c) UN CAMBIO FUERA DE LOS DOS AVISOS, con su razón: el
guard del barrido de S13 exigía `> 50` archivos bajo `web/src`, y el árbol del commit del renombre tiene
49 (el header de corrida todavía no existe), así que ese commit era ROJO por el guard y no por el
renombre. El umbral pasa a `> 20` con la razón escrita al lado: la propiedad es que el glob no venga
vacío, no el tamaño del repositorio del día, y un umbral pegado al conteo de hoy convierte un heurístico
en un tripwire que falla en cualquier renombre, división o borrado. (d) LOS COMMITS y sus gates
OBSERVADOS en ese árbol, no después: `59616b4` — `feat(web): call the job-level lint what it is, the
decision over the findings` (F12/S13; 5 archivos, +154/−41) → tsc limpio, **573 tests en 26 archivos**,
build OK, server **567 pass / 0 fail**; `8d91fc9` — `feat(web): carry the lint run record and the three
measurement states` (F13+F14 con los dos avisos; 8 archivos, +1675/−5) → tsc limpio, **628 tests en 27
archivos**, build OK, server **567 pass / 0 fail**; `7d6e709` — `fix(web): never present an unmeasured
count as an exact one` (la regla del piso en el total, las seis oraciones fijadas por literal; 4
archivos, +378/−13) → tsc limpio, **636 tests en 27 archivos**, build OK, server **567 pass / 0 fail**.
(e) LA SEPARACIÓN, y lo que se movió por ella: F13 y F14 comparten la caja, el describe de tests y el
bloque de copia, y se commitearon juntas por eso —no porque un árbol intermedio fuera ROJO—, mientras
que la regla del TOTAL sí se separó: `dimensionLintSentence` vuelve a recibir un solo `box` en el
árbol de `8d91fc9` y el estado entra recién en `7d6e709`. El helper `total()` se movió al grupo de tests
del total, que es el único que lo usa, para que el commit del medio no dejara un helper sin sujeto. Nada
se reescribió: sin `amend`, sin `rebase`, sin `stash`, y el árbol de trabajo queda limpio con el
historial tal como se observó.

L14 (owner, verbatim, tres decisiones de la revisión del bloque anterior): (1) "The sweep guard must
measure a PROPERTY, not a count… Replace the threshold with a property assertion: the sweep must prove
it actually scanned the files the rename MUST reach. Assert the glob result contains a **named set** of
paths, at minimum `components/spaced-parts.tsx`, `lib/ingest-texts.ts`, `components/IngestJobView.tsx`…
A sweep that failed to reach `spaced-parts.tsx` must fail the test, and so must a sweep that reached an
empty set. Remove the numeric threshold." (2) "One concept, one word. `compuerta` survives in the wiki
box's sentence while the strip says `decisión`… Unify on **decisión**… A test must read both sentences
together and fail if either one starts naming a different concept. Scan `web/src` for any other
surviving `compuerta`/`gate` copy and unify those too; report what you found." (3) "Move the run record
to JOB level — structural fix, not an exception… **what ran is information about the JOB, not about a
box.** Move the run record OUT of the per-dimension cards into ONE job-level block, titled `Corridas de
lint`, rendered once." Con las cinco condiciones de la corrida (dimensión, alcance, ventana/duración,
`findings`, `outcome`), "0 runs draws nothing at all", "An unreadable `lintRuns` is declared ONCE at job
level", "Remove the per-dimension filtering and the per-dimension mount", "No run carries a verdict or
a blocking flag", y la nota de política: "a run's `findings` is what THAT RUN reported, and it is
deliberately NOT reconciled against `byDimension[d].findingCount`… Do not invent an invariant between
them; do not print a warning when they differ."

L15 — EVIDENCIA de A8, A9 y A10 (base `0da918e`, sin commit: todo queda en el árbol de trabajo para la
verificación independiente). (a) EL GUARD ES UNA PROPIEDAD. La lista nombrada es
`components/spaced-parts.tsx`, `components/IngestJobView.tsx`, `components/lint-runs.tsx`,
`lib/ingest-texts.ts` y `styles.css`, y el glob pasó a `/src/**/*.{ts,tsx,css}` porque con el patrón
relativo las claves llegan como `./spaced-parts.tsx` y `../lib/ingest-texts.ts` —medido, no supuesto— y
no son comparables entre sí. ROJO observado estrechando el glob a `/src/*.{…}` (el barrido deja de
alcanzar los archivos que el rename tiene que tocar):
`AssertionError: expected [ 'App.tsx', …(6) ] to include 'components/spaced-parts.tsx'`; restaurado el
glob, verde. (b) UNA PALABRA. `wikiGateParticipation` pasó de `no participa en la compuerta` a `no
participa en la decisión de lint` con la afirmación intacta, y el test nuevo lee las DOS oraciones
desde el DOM (`lint-decision-scope` y `lint-dimension-gate-wiki`). ROJO observado restaurando la
oración vieja: `AssertionError: expected 'El wiki no participa en la compuerta:…' to match
/decisión/i`; después, verde. El barrido de `compuerta`/`gate` en `web/src` y qué se hizo con cada
aparición queda en la tabla de A9. (c) EL BLOQUE ES DEL JOB. `dimension-run-header.tsx` se renombró a
`lint-runs.tsx` (`mv`, sin `git mv`: nada se stagea) y `DimensionRunHeader` pasó a `LintRuns`, que lee
`readJobLint` y después `readLintRuns` y se monta una sola vez en `IngestJobView` entre la franja y el
bloque por dimensión. Las cajas perdieron el prop `runs`, el filtro `runsFor` y el montaje. La fila
nueva es `Findings de esta corrida` con `runFindingCount` (singular incluido), y el bloque declara en
`lintRunsScope` que ese recuento no es el total de la dimensión. ROJO/GREEN observados en
`lint-runs.test.tsx`: los 21 casos nuevos fallaron primero con el módulo todavía exportando el
componente viejo (`Element type is invalid: … got: undefined`) y después pasaron 21/21. Los casos de
integración que el owner pidió —`lintRuns` SIN `byDimension`, 0 corridas, varias corridas con su
dimensión y alcance propios, ilegible declarado una sola vez— quedaron en `ingest-lint-view.test.tsx`.
(d) LA PROPIEDAD DE SOLDADURA SIGUE ALCANZANDO EL BLOQUE: con un mutante que cambió `SpacedParts` por
dos `span` hermanos en la fila de dimensión, `welds nothing on a fully populated job` falló
(`expected [ 'Dimensión␣kg' ] to deeply equal []`) y se revirtió. (e) GATES observados: `cd web && npx
tsc --noEmit` limpio, `npx vitest run` → **645 tests en 27 archivos, 0 fallos**, `npm run build` OK;
`cd server && npm test` → **567 tests, 0 fail**. Nada se commiteó.

L16 — EVIDENCIA de los commits y de las tres sondas durables (owner, 2026-01-01, sobre `0da918e`). El
árbol se partió en tres slices, cada uno verde en su PROPIO árbol (verificado sobre el índice, no sobre
el árbol sucio):

- `369af9a` `feat(web): report the lint runs once for the job, not per dimension` — 8 archivos,
  +946/−524: `lint-runs.tsx` y su test, la baja de `dimension-run-header.*`, `IngestJobView.tsx`,
  `styles.css`, las claves de corrida de `ingest-texts.ts` y los tests de corrida de
  `ingest-lint-view.test.tsx`. Gates: `tsc --noEmit` limpio, `vitest run` → **647 passed / 27
  archivos**, `npm run build` OK.
- `ac7a954` `fix(web): picture the lint decision with one word everywhere` — 2 archivos, +77/−13: la
  oración del wiki, el test que lee las DOS oraciones desde el DOM y el guard del barrido como
  propiedad. Gates: `tsc --noEmit` limpio, `vitest run` → **648 passed / 27 archivos**, `build` OK.
- `docs(odd): record the job-level runs and the unified wording` — este documento.

LAS TRES SONDAS DURABLES del verificador están en `ingest-lint-view.test.tsx` y se probaron en ROJO
contra `0da918e` en una copia del commit base fuera del worktree (con `node_modules` enlazado), una por
una: (1) el orden de los bloques —`expected [ 'lint-strip', 'lint-dimensions' ] to deeply equal
[ 'lint-strip', 'lint-runs', 'lint-dimensions' ]`— más el `closest('[data-testid^="lint-dimension-box"]')`
que debe ser `null`; (2) un job LIMPIO con `findingCount: 0`, sin `byDimension` y UNA corrida, donde
`lint-runs-record` cuenta 1 sin que exista ninguna caja; (3) los dos recuentos de la corrida fijados a
los literales `1 regla` y `1 finding`, no al resultado del módulo (una llamada al módulo coincidiría
consigo misma aunque derivara a plural). En el árbol del cambio las tres pasan.

EL ROJO DEL SERVER NO SE REPRODUJO EN EL WORKSPACE: `cd server && npm test` dos veces → **# tests 567,
# pass 567, # fail 0** y el test nombrado presente y `ok` (`ok 408 - a turn whose model step throws
reports the real message`). El árbol `server/` está intacto respecto de `0da918e` (`git status
--short server/` vacío), así que el fallo que el verificador vio en SU scratch fue de su copia y no de
esta entrega; no se tocó ni un archivo del server.

L17 — P0 DE FORMA: EL LECTOR LEÍA UNA CODIFICACIÓN QUE INVENTAMOS (S15, S15.1, F18). (a) EL SÍNTOMA,
en pantalla: `El lint por dimensión de este payload no se pudo leer` (la oración vive en
`web/src/lib/ingest-texts.ts:440` y la dibuja `IngestJobView.tsx:1215`; la cita anterior apuntaba a
la fila por tier de la franja, que no es de dónde sale la oración)
sobre payloads legales. (b) EL PAYLOAD REAL, el que el productor publica: el wiki con
`{"status":"not-measured","reason":"lint-timeout","detail":"…"}` y `findingCount: 889`, el kg con
`{"status":"complete"}` y `findingCount: 200`. (c) EL PUNTO DE RECHAZO, exacto: `readMeasurement`
modelaba `measurement` como el STRING `"complete" | "not-measured"` más un hermano `measurementReason`
—una codificación nuestra, que nunca existió en el wire—, así que respondía `unreadable` para el
registro real; `readDimensionLintEntry` dropeaba la entrada, `readDimensionLint` respondía `unreadable`
y el bloque declaraba el lint por dimensión ilegible. La invariante de reconciliación NO saltó, y está
bien: devuelve `ok` cuando la lectura es ilegible, porque esto es un RECHAZO DE FORMA y no un hallazgo
de integridad. Dos defectos distintos con el mismo síntoma se habrían confundido sin esa distinción.
(d) LA REGLA, en las palabras del owner y como regla de esta casa: **"a reader is tested against the
producer's published shape, not against the shape we imagined."** La spec nombraba los tres estados y
nunca fijó la FORMA: por ahí entró la divergencia, y S15.1 la fija ahora. (e) LO QUE SE HIZO:
`DimensionMeasurementRecord` transcribe el registro del productor (tres `status`), UN lector
(`readMeasurement`) lo normaliza a la unión interna, la codificación string y su hermano
`measurementReason` se BORRARON —no quedan como segunda rama aceptada: dos codificaciones de un campo
son dos dueños—, `not-run` es estado propio con oración propia y SIN marca de piso, `detail` se
transporta y no se dibuja, y las contradicciones se declaran `unreadable` en vez de elegirse (un
`status` desconocido, un objeto sin `status`, un string suelto, `reason` al lado de `complete` o de
`not-run`, una `reason` vacía o no-string, un `detail` no-string). (f) LOS NUEVE FIXTURES DE
`ingest.test.ts` QUE FIJABAN LA INVENCIÓN se movieron a la forma real y el resto se reemplazó por los
casos del registro (los tres `status`, el `detail` transportado, las contradicciones); el fixture
equivalente de `dimension-findings.test.tsx:1208` —autorizado por el owner como "esa línea y nada
más", porque es el MISMO defecto— pasó a `measurement: { status: "complete" }` con su sujeto intacto
(el singular dentro de una frase exacta). (g) RED/GREEN observados, en el árbol de trabajo:
`npx vitest run src/lib/ingest.test.ts src/components/ingest-lint-view.test.tsx` → antes del arreglo
**26 failed | 191 passed (217)**, entre ellas el caso del payload real (wiki 889 / kg 200) que ahora es
la regresión que habría atrapado el P0; después, **217 passed (217)**. Suite completa: **659 passed en
27 archivos**, `tsc --noEmit` limpio y `npm run build` OK. (h) GATES SOBRE EL ÍNDICE DEL COMMIT (`git checkout-index -a --prefix="$(mktemp -d)"`, con
`node_modules` enlazado; el árbol staged ES el árbol del commit):

- **WEB: VERDE EN TODAS LAS CORRIDAS**, en el árbol de trabajo y en cada exportación del índice:
  `tsc --noEmit` limpio, **659 tests en 27 archivos**, `npm run build` OK.
- **SERVER** (`cd server && npm test`; 567 tests en todas las corridas). El ledger completo, con el
  test que falló en cada una:
  - **workspace ×3**: 564 pass / 3 fail (`a turn streams frames and the conversation keeps the reply`
    #177, `reusing an idempotency key does not start a second turn` #179, `every streamed delta
    reaches the hook and matches the final text` #411); 567 / 0; 567 / 0.
  - **índice, árbol T1** (antes de esta entrada de L17) ×3: 562 / 1 (#411); 563 / 0 (skipped 4);
    560 / 3 (#191 `each user keeps their own history when running at the same time`, #196 `MCP
    connections are per tenant and do not grow with turns`, #411).
  - **índice, árbol T2** (el del commit, salvo esta tabla) ×4: 562 / 1 (#410 `a conversation recalls
    its first turn after the session is rebuilt`); 560 / 3 (#191, #196, #411); 561 / 2 (#191, #196);
    y **la corrida que decidió el caso: 562 / 1 / skipped 4 (#411)**.
- **EL ROJO ES DEL ENTORNO, NO DEL COMMIT**, y esta es la prueba, no la excusa: `git status --short
  server/` está VACÍO (no se tocó ni un archivo del server), el mismo rojo aparece en el árbol de
  trabajo y en la copia del índice, y el CONJUNTO de tests que falla CAMBIA entre corridas —cuatro
  nombres distintos en nueve corridas— y todos llaman al endpoint de modelo. Un gate verde mide dos
  cosas a la vez, el commit y el entorno; acá el entorno no está sano. **Decisión del owner
  (2026-01-01): se documenta el ledger y se sigue; no se apagan tests.** Distinguir "este commit está
  roto" de "este entorno está roto" es la misma vara que ya se aplica a la copia scratch.

L18 — LA LISTA NO SE PIERDE POR UNA FILA, Y UN TOKEN NO SE PIERDE POR FUSIONARLO (S16, F19; base
`4577270`, sin commit: la unidad la verifica y la commitea el owner). (a) EL DEFECTO. `readEntry`
devolvía `undefined` para cualquier `threat` que no fuera HIGH/MEDIUM/LOW, y una sola entrada así
hacía ILEGIBLE la lista entera: un trabajo real lleva 889 findings en el wiki, así que una fila rara
tapaba las otras 888. (b) EL ARREGLO, y la enmienda del owner que lo corrigió a mitad de camino: el
primer corte mandaba todo lo no ubicable a un solo bucket `sin tier`, y el owner lo rechazó —
"Do not merge distinct unknown tier tokens into one bucket. Losing the token is losing information" —,
así que ahora hay TRES hechos y TRES respuestas en `readTier`: un tier conocido es un tier; `threat`
ausente, `null` o en blanco es el grupo plano `sin tier`; y un token presente fuera de
HIGH|MEDIUM|LOW es SU PROPIO grupo, con el token en el heading (`sin tier (CRITICAL): 2`), dibujado
después de LOW, tokens ordenados por code unit ascendente (comparación `<`, no `localeCompare`) y el
grupo plano ÚLTIMO. `bucketsOf` descarta los vacíos en UN solo lugar, así que "un grupo se dibuja solo
con filas" es una regla y no cinco. `threat` que no es ni string ni `null` (`12`, `["HIGH"]`) SIGUE
siendo deformidad estructural y sigue invalidando la lista: faltante de tier ≠ deformidad. Nada se
rinde como `LOW`: ese es el defecto que la unidad entera existe para matar. (c) LOS NOMBRES, verbatim:
heading plano `sin tier: 1`, heading con token `sin tier (CRITICAL): 1`, testids
`lint-dimension-findings-group-untiered` y `lint-dimension-findings-group-untiered-CRITICAL` (con sus
`-heading-` hermanos), y `data-threat-row` de la fila vale el tier, el token o `untiered` — nunca queda
vacío. Ningún heading de los dos buckets no-tier lleva `data-threat` ni `.lint-tier`: no hay cuarto
tono, y reusar el azul de LOW sería exactamente la afirmación que el código rechaza (comentado en
`styles.css`). Dos claves nuevas de plantilla en el módulo de textos (`untieredRow`,
`untieredTokenRow`), ninguna renombrada ni borrada: 55 claves con valor de función contra 53 en la misma
medida sobre `4577270`. (d) RED OBSERVADO antes de implementar, con la copia ya agregada para que el
fallo fuera de conducta y no de compilación: `npx vitest run src/components/dimension-findings.test.tsx`
→ **11 failed | 43 passed (54)**, y los once fallaban con `Error: the wiki findings toggle was not
rendered` — la lista declarada ilegible, sin puerta, que es exactamente el defecto. GREEN después:
**54 passed (54)**. (e) LA ÚNICA EXPECTATIVA QUE SE MOVIÓ, declarada: el caso
`["an unknown threat", { rule: "broken-citation", message: "m", threat: "CRITICAL" }]` de la tabla
`MALFORMED` salió de esa tabla —`CRITICAL` ya no invalida nada— y en su lugar entraron dos formas que sí
son estructurales, `["a numeric threat", { …, threat: 12 }]` y `["an array threat", { …, threat:
["HIGH"] }]`, más la aserción de que una lista ilegible no inventa ningún bucket `untiered`. Ninguna
otra aserción previa se tocó. (f) LO QUE NO SE TOCÓ, y por qué: `ingest.ts` queda intacto porque el
wire NO trae un bucket untiered por dimensión, así que `Σ dimensiones + unstamped = findingCount` y las
patas por tier siguen exactamente como están; un cuarto bucket del lado del wire sería inventar un
campo. Tampoco se tocaron `lint-runs.tsx`, el `IngestJobView.tsx` ni la declaración de las 26 reglas
(`ingest-texts.ts:565-566`). (g) GATES OBSERVADOS sobre un árbol que es HEAD más SOLO los cinco archivos de
esta unidad (`git archive HEAD` a un `mktemp -d` con `web/node_modules` enlazado; el worker no stagea
ni commitea, así que exportar el índice era imposible sin tocar el índice real, y esta copia reproduce
el árbol del commit): `tsc --noEmit` limpio, **683 tests en 27 archivos, 0 fallos** (base 670; +13 es la
diferencia de este archivo, 41 → 54), `npm run build` OK. (h) EL ÁRBOL DE TRABAJO NO ESTABA LIMPIO AL
EMPEZAR, y eso NO es de esta unidad: `web/src/lib/ingest.ts` y `web/src/lib/ingest.test.ts` ya venían
modificados por otro escritor (la pata de buckets de `lintReconciliation`), quedan intactos y NO forman
parte de estos cinco archivos; el commit de S16 no los incluye.

L19 — Decisión del owner sobre el eje tier/`unstampedCount`, verbatim: "`unstampedCount` = sin
**dimensión**; nunca usarlo para relajar diferencias de **threat**", y "sin `untieredCount` inventado
por cliente". Consecuencia aplicada: el `≤` de `lintReconciliation` se BORRÓ; con `unstampedCount > 0`
la pata por tier se abstiene en vez de relajarse, porque el wire no trae desglose por tier de los no
atribuidos. RED medido con el código anterior, dos fallos reales: `unstampedCount: 0` con un HIGH de 2
contra 5 del job devolvía `ok` (el cero declarado excusaba la divergencia), y `unstampedCount: 2` con
suma de buckets 6 contra 4 devolvía `mismatch` (el `≤` acusaba en una dirección y perdonaba en la
otra). GREEN: 122 passed en `web/src/lib/ingest.test.ts`. Cambio VISIBLE declarado: un job con findings
no atribuidos deja de mostrar advertencia por bucket; el total sigue acusando cualquier divergencia de
agregación. Lo NO MEDIDO sigue siendo lo mismo: no hay payload real del job, así que
`byDimension.wiki.findingCount`, `findingsByThreat`, `findings.length` y `omittedCount` no están
observados, y no se estiman.

L20 — Verificación independiente de `cbd4371` y `5245cf5`: **clear**. Probado el orden real de grupos
(`["HIGH: 1","MEDIUM: 1","sin tier (CRITICAL): 1","sin tier (WEIRD): 1","sin tier: 1"]`), la ausencia de
cualquier `LOW:` en el DOM, cero botones en las cuatro formas malformadas, y el `≤` muerto por MUTACIÓN
(reintroducido en una copia, el caso `unstampedCount: 0` con tier por debajo volvió a responder `ok` y el
test falló; revertido). Gates por archivado de cada commit: `cbd4371` 683/27, `5245cf5` 687/27, `tsc`
limpio y build OK en los dos. Dos defectos de documentación del orquestador, corregidos acá:
(1) S9 seguía afirmando el `≤` que S17 derogó —S9 se reescribe arriba, y esta es la entrada verbatim del
cambio de requisito—; (2) el cuerpo de `5245cf5` dice "683 passed" cuando su índice da 687 (5 casos
agregados, 1 reemplazado en `ingest.test.ts`). **No se hace amend**: el hash `5245cf5` queda como está y
la cifra correcta es la de esta línea. La lección es la misma que la del ledger del server: el número que
un commit afirma sobre sí mismo también hay que medirlo, no heredarlo del árbol de trabajo.

L21 — EL WIRE SÍ TIENE EL BUCKET SIN TIER, Y LAS REGLAS QUE LO LEEN (S19, F23; base `d4c0075`). (a) EL
CAMPO ESTÁ EN LOS DOS NIVELES: `lint.untieredCount` en el agregado del job y `untieredCount` en cada
entrada de `lint.byDimension`. (b) `undefined` ES DESCONOCIDO Y NUNCA `0`: un registro escrito antes de
que el campo existiera no dice nada sobre findings sin tier, así que ningún lector rellena un cero que
convierta "nadie me lo dijo" en "no hay"; un `0` presente SÍ es una medición y se queda como tal. (c) EL
AGREGADO NUNCA SE RECOMPONE DESDE LAS DIMENSIONES: cada una publica su propio valor y sumarlos inventaría
un número que el wire no mandó —y dejaría la invariante del agregado sin poder fallar—, que es por lo que
`missing` nombra al job aparte de cualquier dimensión. (d) `incomplete` SALE SOLO CUANDO EL DATO FALTA DE
VERDAD, y solo después de que ninguna pata demostrable haya fallado: la pata del total y las de bucket se
contestan primero, así que un `mismatch` gana sobre un `incomplete` del mismo alcance. (e) LO QUE FALTABA
EN LA SUPERFICIE, y de dónde salió: `lintReconciliation` ya devolvía `incomplete` y la vista lo ignoraba,
de modo que un trabajo NO COMPROBABLE se dibujaba con su cuadro ordenado de cajas —el mismo defecto que
dibujar un lint ausente como limpio, en otro eje—. S19 lo reemplaza por la oración del owner más una lista
compacta de los alcances que `missing` nombra. (f) LÍMITE VIVO: `DimensionLintState` —el tipo del wire por
dimensión— todavía NO declara `untieredCount`, aunque `readDimensionLint` lo lee y la caja lo lleva; esa
línea pertenece a la unidad de `web/src/lib/ingest.ts` que corre al lado, y sin ella una dimensión con
findings no se puede cerrar nunca. El árbol de tests lo asume con un solo helper (`dimTiers`), no con
casts dispersos. (g) GATES OBSERVADOS: `npx tsc --noEmit` limpio sobre los cinco archivos de esta unidad
más la autorización de (h); `npx vitest run` **707 passed en 27 archivos, 0 fallos** (`ingest-lint-view`
103, +4 de esta unidad; base 703 tras `ddd153f`, 701 antes de él). (h) UN ARCHIVO FUERA DE LA SUPERFICIE
AUTORIZADA, y por qué: `web/src/components/dimension-findings.test.tsx` — tres casos dibujaban cajas con
fixtures que OMITÍAN `untieredCount`, que es exactamente "no se puede comprobar", así que con S19 vigente
dejaron de dibujar. El arreglo NO es una aserción debilitada: sus helpers `lint()`, `dim()` y `kg()`
declaran `untieredCount: 0` ("medido, no hay"), que es lo que esos fixtures siempre significaron. El job
lo admite el tipo (`JobLintState.untieredCount?`) sin cast; la dimensión NO —`DimensionLintState` declara
`findingCount`, `findingsByThreat`, `blocked`, `skippedReason` y `measurement`, y ningún `untieredCount`,
que vive en la caja (`DimensionLintBox`, variante found-findings)— así que el helper `dimTiers` es el
único cast, con la cita del tipo al lado. Ningún fixture que pruebe el caso desconocido recibió el cero.
L22 — AUTOCORRECCIÓN DEL ORQUESTADOR, y es la misma clase de defecto que esta feature viene cazando:
afirmamos que el wire no traía ningún bucket sin tier, y SÍ lo traía. Afirmar una AUSENCIA sin leer el
tipo es el defecto, no un detalle de redacción: es el mismo "no está" que después se dibuja como "limpio"
cuando en realidad nadie lo había leído. Consecuencia aplicada: L21 registra las reglas reales del campo,
S19 el estado que las lee sin inventar un cero, y la lección queda escrita acá —una ausencia se mide
leyendo la fuente, nunca se deduce de que ningún test verde la mencione—.

L23 — La regla del entero entra al spec, verbatim del owner: "todo recuento del lint es entero no
negativo; lo fraccionario es ilegible de su nivel, nunca se trunca ni se redondea". Entra al documento
porque hasta ahora vivía SOLO en el cuerpo de `05d3ca0`, y lo que no está en el spec no lo implementa la
próxima sesión: lo redescubre por accidente o lo viola. Es la misma razón por la que se reescribió S9
cuando seguía afirmando el `≤` derogado. Evidencia del commit citado, medida sobre su propio índice:
`tsc` limpio, 715/27, build OK; RED de los 7 casos fraccionarios y prueba por mutación de que el
predicado entero es el que los mantiene en rojo.

L24 — WIRE NUEVO ANUNCIADO, PENDIENTE DE EVIDENCIA (no es spec todavía). El owner reporta del
compilador (`main` @ `39130f98`): `byDimension.kg.contradictions`, con findings semánticos evaluados en el
job. Contrato tal como fue informado: `questions` con una por HIGH **sin cap**, cada una con id `kgf:` y
token `res_`; `reported` con cap 200 y `omittedCount`; **ausente = UNKNOWN** (registro anterior al campo,
**o nada evaluado**), nunca 0 y nunca "sin contradicciones"; **presente con listas vacías = juzgado y
limpio**, y eso sí se afirma. Cuando haya imagen nueva: sección de contradicciones en el recuadro de KG
con los tres estados, y el invariante NO cambia — `contradictions` va APARTE de `findingCount` y no
participa en ninguna reconciliación existente; las `questions` se muestran TODAS, porque una pregunta que
bloquea no se pagina.

Por qué esto es una entrada de Log y no un `S#`: el texto de arriba es una descripción recibida, no la
forma publicada. Un lector se prueba contra el tipo del productor, no contra la paráfrasis — la lección
del P0 costó nueve tests verdes sobre una forma que nunca existió en el wire. Así que no se implementa, no
se especifica como normativo y no se agrega a ninguna reconciliación hasta leer la forma real en una
captura de Network de una ingesta nueva. No se escribe un `S#` desde una paráfrasis, ni siquiera cuando la
paráfrasis viene del owner.

L25 — LAS CONTRADICCIONES EN PANTALLA (S21, F25; base `0420a80` + `73d04f3`). Criterio del owner,
verbatim: "cuando la prudencia y el wire no coinciden, gana el wire — se degrada la aserción, nunca el
dato". Se aplica al pie de la letra en la pata de durabilidad: sus listas se DIBUJAN (son bytes que el
payload publicó) y lo único que se degrada es el veredicto, que queda en `desconocido`. La copia
exacta, verbatim del owner: ausente → `Contradicciones semánticas: desconocido — no se sabe si la
evaluación corrió para este trabajo.`; `evaluated` vacío → `Sin contradicciones (verificado).`;
`failed` → `No se pudo evaluar` + la razón; sin `status` → franja `desconocido` + las listas. Las
`questions` se dibujan TODAS (sin tope) y `reported` con su tope declarado por `omittedCount`. El
bloque va aparte de los tiers y fuera de toda reconciliación, y la línea `N sin tier` de la dimensión
queda visible aunque la página no traiga esas filas. Evidencia sobre su propio índice: `tsc` limpio,
747/27, build OK; y por MUTACIÓN, cuatro veces: la franja de la pata de durabilidad afirmando clear → 2
rojos; la franja borrada → 2 rojos; la línea `N sin tier` no dibujada → 2 rojos; `questions` cortadas
en 200 → 1 rojo (`expected … to have a length of 250 but got 200`). Restaurado cada vez, con el archivo
idéntico byte a byte al de antes de mutar.

L26 — EL AVISO DE TRABAJO ANTERIOR, Y LA REGLA QUE LO DECIDE (S22, F26; base `d1efa9d`, commits
`12161c4` y `3b770e2`). (a) EL DEFECTO, en pantalla: un ingest nuevo puede estar compilando mientras el
panel de detalle sigue mostrando el job anterior, y cada fila de abajo es verdadera — el lector le
atribuye a la corrida que espera el lint y las corridas de una corrida ya cerrada. El arreglo SUMA un
aviso compacto y no toca ninguna fila: ingest, compile, lint y el `lintRuns` declarado se renderizan
idénticos con y sin él, y un test fija exactamente eso (el subárbol del job anterior es el mismo con
aviso y sin aviso). (b) LA DECISIÓN ES POR IDENTIDAD SOLA: `runningJob.id !== job.id`. Comparar
`updatedAt` es falso en las dos direcciones — un job mostrado con reloj más nuevo sigue sin ser el que
corre, y dos relojes idénticos sobre ids distintos son dos jobs distintos. `runningJob`
ausente/`null`/`undefined` es "no se declaró nada corriendo" y no produce aviso. La regla de "qué está
trabajando todavía" no se reescribió: `mostRecentlyUpdatedRunning` se EXPORTA tal cual y el panel la
reusa (segundo consumidor; el primero es el auto re-adjuntar), así que no hay segunda regla ni
comparación de relojes en la vista. (c) EL AVISO CITA AL QUE CORRE: su `id`, su estado de `ingest` y
el de `compile`, nunca los del job mostrado. (d) LO QUE `exactOptionalPropertyTypes` CAZÓ, reportado y
no disimulado: el primer intento de gate de `12161c4` NO COMPILÓ, porque un prop opcional que elige un
elemento entre varios heredaba el `undefined` del tipo compartido, así que `runningJob` declara su
opción vacía escrita. (e) LOS CUATRO PINES Y SU ALCANCE HONESTO: el pin del reloj más nuevo muerde la
FRESCURA del reloj — muere contra una mutación `>`, sobrevive a una mutación `!==`, así que solo no
alcanza —, y el PAR del pin 2 — relojes idénticos con ids distintos → aviso; mismo id con cuatro años
de diferencia → sin aviso — es el que muerde la identidad ENTERA, porque mata las dos direcciones de la
comparación de relojes. (f) LA PRUEBA: los cuatro pines pasan de entrada contra el código correcto (un
pin de regresión no tiene RED), así que se midieron por MUTACIÓN sobre una exportación del índice en
`mktemp -d` — `id !== id` → `updatedAt !== updatedAt`: 4 rojos; → `updatedAt > updatedAt`: 6 rojos, los
dos pines previos incluidos — con el archivo de producción restaurado intacto. (g) GATES observados
sobre el índice propio: `12161c4` → tsc limpio, 27 archivos / 755 tests, build OK; `3b770e2` → tsc
limpio, 27 archivos / 759 tests, build OK. (h) LO QUE ESTA UNIDAD NO ESCRIBIÓ, y por qué: el pedido de
"tarjetas de dimensiones durante el compile" YA ESTABA SATISFECHO — `IngestJobView.tsx:312` gatea solo
en `breakdown.length > 0`, y `ingest-dimensions.test.tsx:212-213` renderiza un payload con
`compile.status: "running"` y sus tarjetas — así que no se escribió código para eso y no hay defecto
que registrar. Lo abierto no es técnico: si el humano NO VE las tarjetas o las encuentra poco
prominentes, es un pedido de diseño y necesita su propia unidad.

L27 — ARQUITECTURA A: EL KG SE COMPILA APARTE, Y ESTE CLIENTE TODAVÍA NO TIENE LOS CAMPOS
(PENDIENTE DE EVIDENCIA; base `a4524d5`). NO es un `S#` y no se implementa: ninguno de los campos que
esta decisión toca existe hoy en el wire, y escribir un spec desde una decisión de arquitectura sin forma
publicada es justamente lo que L24 prohíbe. Lo que sigue es la decisión del humano y sus consecuencias,
registradas para que la próxima sesión no las redescubra por accidente ni las contradiga.

1. LA DECISIÓN DEL HUMANO: **arquitectura A** — el KG pasa a tener compilación explícita, y la regla de
   la casa se mantiene: **los linters corren después de la compilación**. Pide ver esa compilación por
   dimensión en la UI. Ese render no existe y no se escribe todavía.

2. CONSECUENCIAS PARA ESTE CLIENTE, tal como las fijó el owner: (a) el estado mixto —`ingest.settled`
   más el estado de compile de KG— pasa a ser el **caso normal**, no un borde, y exige DOS campos, dos
   hechos: un `failed` que colapse "no compiló" con "compiló y falló" miente por omisión. (b) El lint de
   KG se mueve a después de la compilación de KG, así que el `findingCount` de KG **puede llegar después
   del asentamiento**, y del lado del compilador queda una decisión de settle abierta: o el job espera al
   lint, o asienta antes. (c) El bloque `Contradicciones semánticas` (S21) probablemente juzga contra el
   grafo compilado en vez de en `afterCommit`, lo que cambia cuándo ese juicio puede existir.

3. RESTRICCIÓN DE TRABAJO, verbatim del owner: 'nada de render nuevo hasta que el spec del compilador
   aterrice', y 'no toques la reconciliación hasta que el compilador diga si `findingCount` de KG llega
   al settle o después'. El motivo, registrado: si el lector empieza a leer un `findingCount` que todavía
   no existe, los tres veredictos (`ok`/`mismatch`/`incomplete`) cambian de significado sin cambiar de
   nombre, que es la peor clase de cambio.

4. REQUISITO DE WIRE que este cliente necesita, y que se manda al compilador ya: el estado previo al
   lint de KG NO puede llegar como `findingCount: 0`. `0` es una medición y significa "miró y no
   encontró"; antes de correr el lint el hecho correcto es AUSENTE (o un estado distinto y nombrado). Un
   cero provisorio presentado como dato es exactamente el defecto que este documento persigue desde S9.

5. QUÉ NO SE TOCA MIENTRAS TANTO: nada de render por dimensión (depende de `compile.dimensions[k].state`
   y de timestamps que no existen), nada de reconciliación, y el render de `job.dimensions` durante el
   compile queda como está — ya funciona, ver L26(h).

Evidencia de esta entrada: `cd web && npx vitest run` sobre `a4524d5` → **27 archivos, 759 tests
pasando, 0 fallos**. Un commit solo de documentación: cero código, cero tests, cero fixtures tocados.

NOTA DE SESIÓN — El canal del supervisor emitió varios mensajes EN BLANCO durante esta sesión; no se
perdió trabajo: mientras eso pasaba HEAD quedó en `0420a80` y no se perdió ninguna unidad.

L28 — PIN ASIGNADO, PENDIENTE: EL RENDER DEL FALLO DE COMPILACIÓN DE KG (no es spec; base `34a18a0`).
NO es un `S#` y NO se implementa todavía: los campos que esta regla lee no existen en el wire, y ahora
mismo ni siquiera se sabe con certeza cuál es el campo que falta mirar. Lo que sigue es la asignación
del compilador, la regla del Chief y las dos comprobaciones hechas hoy, registradas para que la próxima
sesión no asuma ninguna de las dos cosas por su cuenta.

1. ASIGNACIÓN. El lado compilador le asignó a este cliente el pin de RENDER de la derivación de fallo de
   compilación de KG. Su spec: `odd/tasks/per-dimension-compile-lint.md`, rama
   `feat/per-dimension-compile-lint`. Hasta que ese spec aterrice, acá no hay spec nuevo.

2. LA REGLA, del ruling del Chief: un job con `ingest.status = "succeeded"` y una dimensión de KG cuyo
   estado de compile es `failed` (con el paso de lint `no-ejecutado`, `reason: "compile-failed"`) **NO
   se renderiza nunca como un éxito limpio** — el panel deriva la dimensión fallada al frente.
   **Prohibido en el wire: cualquier status estilo `partially_failed`**. El estado es DERIVABLE, así que
   no se agrega ningún campo nuevo y este cliente no va a necesitar uno.

3. EL PIN ASIGNADO, verbatim en su intención: un job de fixture con
   `dimensions[kg].status === "failed"` e `ingest.status === "succeeded"` NO debe renderizarse como un
   éxito limpio. Su RED es que **hoy sí lo hace**.

4. DOS HECHOS A COMPROBAR CUANDO SE ESCRIBA EL PIN, anotados ahora para no asumir ninguno de los dos:
   (a) `dimensions[].status` YA se dibuja hoy como `StatusBadge` por tarjeta (`IngestJobView.tsx:475`),
   así que el fallo YA es parcialmente visible a nivel de tarjeta; (b) lo que falta es la DERIVACIÓN DE
   NIVEL JOB — si la superficie de nivel job sigue presentando un éxito limpio mientras una dimensión
   falló. La aserción exacta del pin depende de cómo el spec defina 'foreground', así que no se escribe
   a ciegas.

5. UN PIN RED NO SE PUEDE COMMITEAR EN UNA SUITE VERDE. Aterriza junto con la fase de implementación, no
   antes. Mientras tanto el pin vive en este documento: fixture, aserción esperada y el motivo.
   Registrarlo acá ES el mecanismo — el mismo que salvó a S20 y a L24 de ser redescubiertos.

Evidencia de esta entrada: `cd web && npx vitest run` sobre `34a18a0` → **27 archivos, 759 tests
pasando, 0 fallos**. Un commit solo de documentación: cero código, cero tests, cero fixtures tocados.

L29 — PARTE (a) IMPLEMENTADA; PARTE (b) EXPLÍCITAMENTE NO HECHA, ESPERANDO EL SPEC (base `bc02546`).

1. PARTE (a), HECHA AHORA. Un job con `ingest.status: "succeeded"` y una dimensión con
   `dimensions[].status: "failed"` ya NO se dibuja como éxito limpio: la derivación es del cliente y
   lee `dimensions[].status` y nada más. NO lee `compile.*` y NO pide un campo nuevo al wire — el
   estado es derivable, exactamente como decía el punto 2 de L28. Vive en una función pura de la capa
   de vista, `jobBadgeVerdict` (`web/src/components/IngestJobView.tsx`), con forma
   `{ status, failedDimensions }`: con cualquier dimensión en `failed`, `status` es la palabra del
   wire, `failed`, y NO se acuña ningún `partially_failed` ni se traduce ningún valor. Debajo del
   encabezado se dibuja UNA línea (`job-failed-dimensions`, clase `job__dimension-failure`) con la
   prosa en el módulo de textos (`ingestText("jobFailedDimensions")`, español, nombres del wire
   verbatim): nombra las dimensiones falladas y no afirma que el ingest haya fallado, ni que el grafo
   KG se haya escrito o no.

2. LO QUE ESTA PARTE NO TOCA, y sigue congelado: el render propio de cada tarjeta de dimensión (su
   badge ya dibujaba su propio estado), la reconciliación, el bloque de contradicciones y el banner.
   Todo lo que sea estado de COMPILE por dimensión espera al spec del compilador.

3. PARTE (b), NO HECHA, CON SU PIN. Que una dimensión fallada suba a la banda principal —el
   'foreground' que nombra el ruling del Chief— depende de cómo el spec
   (`odd/tasks/per-dimension-compile-lint.md`, rama `feat/per-dimension-compile-lint`) defina ese
   vocabulario, así que acá NO se implementa y NO se adivina. Su pin, verbatim en su intención: un
   job de fixture con `dimensions[kg].status === "failed"` e `ingest.status === "succeeded"` debe
   presentar el fallo EN LA BANDA PRINCIPAL, no sólo en el badge y en la línea de dimensiones
   falladas; hoy la banda principal sigue siendo ingest → compile → lint, y la parte (a) no la
   reordena ni la reinterpreta.

4. TESTS DE LA PARTE (a), en `web/src/components/ingest-dimensions.test.tsx`: (i) `succeeded` +
   `kg failed` → el badge NO dice éxito y dice `failed`, y la línea nombra `kg`; (ii) todo
   `succeeded` → el badge queda igual que antes; (iii) `ingest: failed` con dimensiones sanas → sin
   cambios; (iv) dos dimensiones falladas → la línea nombra las dos, sin badge duplicado; (v)
   `dimensions` ausente → no se deriva nada (ausencia no es falla).

Evidencia de esta entrada: `cd web && npx vitest run` sobre el índice de este commit → **27 archivos,
765 tests pasando, 0 fallos**.

CORRECCIÓN A L29 (a) — DOS SUPERFICIES, DOS AFIRMACIONES (base `d3920bb`). La derivación tal como
aterrizó disparaba con CUALQUIER dimensión fallada, así que un job con `ingest.status: "running"` y
una dimensión en `failed` leía `failed`: una palabra terminal describiendo un job vivo, el mismo
defecto que el banner de job viejo existe para evitar. Se separan las dos superficies:

1. El BADGE es el ESTADO del job. Mientras el ingest NO haya asentado (`queued` / `running`, leído
   exactamente como ya lo lee `isIngestSettled`, que es como lo lee el lint: sin relojes y sin
   campos nuevos) muestra el estado VIVO, sin excepción. Una vez asentado (`succeeded` / `failed` /
   cualquier otro terminal), cualquier dimensión en `failed` deriva el badge a la palabra del wire,
   `failed`.
2. La LÍNEA `Dimensiones falladas: …` es el HECHO de la dimensión, y se dibuja SIEMPRE que exista una
   dimensión fallada — **inclusive durante la corrida**. El fallo nunca se esconde: sólo deja de
   apropiarse del badge. Una palabra terminal no describe jamás un job vivo, y la línea es
   incondicional.

Tests de la corrección, en `web/src/components/ingest-dimensions.test.tsx`: (i) `running` + `kg
failed` → badge `running` Y línea `Dimensiones falladas: kg` presente; (ii) `queued` + falla → misma
forma; (iii) `succeeded` + falla → badge `failed` + línea, igual que en `d3920bb`; (iv) todas
`succeeded` → sin cambios en ningún estado del ingest; (v) `dimensions` ausente → sin cambios y sin
línea. El par de cada caso es el punto: suprimir la línea durante la corrida satisface el badge y
rompe la aserción de la línea. Dos mutaciones verificadas en rojo: (i) restaurar la derivación sin
la compuerta de asentamiento → el caso `running` falla con `expected 'failed' to be 'running'`;
(ii) dibujar la línea sólo cuando el job asentó → el caso `running` falla con `Unable to find an
element by: [data-testid="job-failed-dimensions"]`.

L30 — DEFECTO DE PROCESO: `ec0e38d` ESTÁ EN ROJO SOBRE SU PROPIO ÍNDICE, Y ESTA ENTRADA ES SU
REGISTRO (base `fe5b5ef`).

1. `ec0e38d` NO COMPILA SOBRE SU PROPIO ÍNDICE. Medido con `git archive ec0e38d` a un directorio
   temporal y `npx tsc --noEmit` en `web/`: exit 2, CUATRO errores — `TS2322` `"embedding"` no
   asignable a la unión de etapas de ingest, `TS2322` `"compiling"` no asignable a la unión de etapas
   de compile, `TS2353` `done` no existe en `JobProgress`, y un segundo `TS2322` `"embedding"`. Los
   cuatro viven en fixtures de `ingest-dimensions.test.tsx`. El MISMO árbol pasó `vitest` (27
   archivos, 771 tests) y `vite build` OK: todas las demás compuertas dijeron verde.
2. `fe5b5ef` LO REPARA y es verde sobre su propio índice: `tsc --noEmit` sin salida (exit 0), 771/27 y
   `vite build` OK. Repara los FIXTURES, no el tipo: el vocabulario del wire no se aflojó ni una letra.
3. SIN AMEND Y SIN REBASE (regla vigente). El historial conserva un commit que no compila, y esta
   entrada es su registro: el próximo lector NO puede asumir que `ec0e38d` es un ancestro verde.
4. LA LECCIÓN, en una línea: **`vitest` NO puede chequear un tipo.** Fixtures con vocabulario de wire
   que la unión no permite pasaron 771 tests; solo `tsc` los rechazó. Una suite verde sobre un
   vocabulario de wire inválido es la misma familia que los nueve fixtures que fijaban una forma
   `measurement` que nunca existió: el test verifica lo que se le dijo, no lo que el tipo permite. Por
   eso **`tsc` es la primera compuerta y no es opcional**, y una compuerta se corre contra el índice
   propio del commit ANTES de que el commit exista, cuando es posible.

Evidencia de esta entrada: `tsc --noEmit` sobre el índice de `ec0e38d` → exit 2 con los cuatro errores
de arriba; `vitest run` sobre ese mismo índice → **27 archivos, 771 tests pasando**; `vite build` sobre
ese mismo índice → **OK**. Y sobre `fe5b5ef`: `tsc --noEmit` → sin salida, `vitest run` → **27
archivos, 771 tests pasando**, `vite build` → **OK**. Cambio solo de documentación en
`odd/tasks/ingest-lint-ui.md`, sin código y sin tests nuevos: la excepción de test-first es que no hay
comportamiento que fijar, y lo verificado es la medición del historial, no una promesa.

L31 — LIMITACIÓN CONOCIDA CON DEPENDENCIA ACEPTADA: `questions` SE ENSANCHA, `Threat` NO (base
`6c3dc43`, solo documentación, sin código).

1. EL PRODUCTOR ENSANCHA EL MIEMBRO SEMÁNTICO, NO EL VOCABULARIO. `questions` pasa de "una entrada por
   cada HIGH" a "una entrada por cada hallazgo semántico adjudicable, en cualquier tier". La unión
   `Threat` NO se abre: sigue siendo `HIGH | MEDIUM | LOW`, cerrada (`web/src/lib/ingest.ts:337`). Lo
   que se ensancha es QUÉ HALLAGOS ENTRAN en `questions`, no qué tokens existen.
2. VERIFICADO DE ESTE LADO POR SONDA DE COMPORTAMIENTO, NO POR LECTURA: NO existe ninguna compuerta
   `threat === "HIGH"` en el camino de `questions`. El lector valida `threat` contra `THREAT_ORDER` sin
   estrechar (`ingest.ts:350`, `:1300`, `:1302`), y la vista dibuja `questions` con
   `questions.length > 0` y `.map`, sin condición de `threat` y sin filtro
   (`IngestJobView.tsx:2186-2224`). Una entrada `MEDIUM` se renderiza igual que una `HIGH`, con el
   mismo `data-testid`. El cambio es, entonces, COMPATIBLE EN PANTALLA: el mismo componente, más
   entradas.
3. LA LIMITACIÓN CONOCIDA, y su dependencia aceptada: un `threat` FUERA de la unión cerrada hace que el
   lector devuelva `unreadable` y DESAPARECE la entrada de dimensión COMPLETA (`ingest.ts:1133`) —
   counts, caja y `questions`, no solo la fila ofensora. Eso es aceptable SOLO mientras la unión siga
   cerrada, y el productor está fijando ese cierre de su lado (todo `threat` emitido debe pertenecer a
   la unión), así que el rojo salta en su suite antes de llegar a este panel.
4. LO QUE REABRE ESTO: si la unión se abre alguna vez, `questions` necesita el mismo tratamiento que la
   lista de findings ya tiene para `sin tier` — un grupo DECLARADO que cargue el token desconocido,
   nunca `unreadable` para la entrada entera (`IngestJobView.tsx:1400-1401`,
   `lint-dimension-untiered-<name>`). Un token que nadie declaró no puede matar una lista. El productor
   acordó avisar a este lado ANTES de que un cambio así aterrice.
5. NO HAY NADA QUE CONSTRUIR AHORA: ningún cambio de renderer, ningún grupo nuevo.

L32 — PENDIENTE DE EVIDENCIA: DOS DEFECTOS CONFIRMADOS DE ESTE LADO, ENCONTRADOS POR SONDA DE
COMPORTAMIENTO CONTRA LA FORMA ANUNCIADA DEL PRODUCTOR (base `016d93d`, solo documentación).

Marcado PENDIENTE DE EVIDENCIA: la sonda se corrió fuera de esta escritura, y lo que falta para
cerrar la entrada es la certificación del productor y el TIPO PUBLICADO de `lint.steps` y la posición
exacta de `omittedQuestions`. Un lector probado contra una paráfrasis es el defecto P0.

1. UNA LISTA `questions` CAPEADA SE DIBUJARÍA COMO COMPLETA. `omittedCount` aplica SOLO a `reported`
   (`web/src/lib/ingest-texts.ts:851`; emitido en `web/src/components/IngestJobView.tsx:1700-1708`), y
   el bloque de preguntas dibuja `questions: N` sin ninguna vía declarada de omisiones
   (`IngestJobView.tsx:2186-2224` para el render, y el encabezado sale de
   `web/src/lib/ingest-texts.ts:846`); el comentario de `IngestJobView.tsx:1551` afirma que `questions`
   nunca se pagina, y `omittedQuestions` tiene 0 ocurrencias en el repo. Sonda: 3 questions + `omittedQuestions: 40` →
   `questions: 3`, tres filas, y NADA en el documento menciona las 40. El productor está agregando un
   cap MEDIUM a `questions`, así que esto se vuelve una mentira en el momento en que aterrice. DOS
   CAPS, DOS NÚMEROS, DOS FRASES: el aviso de `reported` no se reusa jamás para `questions`.
2. UN LINT DE KG NO EJECUTADO SE DIBUJA COMO LIMPIO, Y CON `measurement.complete` COMO UN CERO MEDIDO.
   `readJobLint` (`web/src/lib/ingest.ts:869-920`) nunca lee `lint.steps` (0 ocurrencias de `steps` en
   ese módulo), y la franja del job elige su frase por `findingCount`
   (`IngestJobView.tsx:918`). Sonda con `steps.kg = {status:"no-ejecutado", reason:"compile-failed",
   detail}` e `ingest.status: succeeded`: `byDimension` sin `kg` → la franja dice **`El lint se ejecutó
   y no encontró nada que informar.`** (la caja de KG es honesta, la FRANJA miente); con
   `kg.findingCount: 0` + `measurement:{status:"complete"}` → la caja de KG dice `Medición completa` y
   `Se ejecutó y no encontró nada.` sobre un lint que nunca corrió. La verdad hoy depende de
   `measurement`, nunca de `steps`.
3. NADA IMPLEMENTADO: se espera la certificación del productor y el tipo PUBLICADO de `lint.steps` más
   la posición exacta de `omittedQuestions`. El vocabulario de wire no se inventa de este lado.
4. NOTA DE MÉTODO QUE VALE QUEDARSE: los dos defectos se encontraron con una sonda de comportamiento
   sobre un payload hipotético construido desde la descripción del productor — la suite de 774 tests no
   podía verlos porque ningún fixture cargaba esos miembros. Misma familia que los nueve fixtures que
   fijaban una forma `measurement` que nunca existió: el test verifica lo que se le dijo, no lo que el
   tipo permite ni lo que el productor emite.

Cambio solo de documentación en `odd/tasks/ingest-lint-ui.md`, sin código y sin tests nuevos: no hay
comportamiento que fijar, y la evidencia de la sonda es del productor/lead, no reproducida en esta
escritura.

L33 — DOS COMMITS CERRARON TRES DEFECTOS DE AUSENCIA Y LA SUMA CON UN CERO QUE NADIE PUBLICÓ
(`d68b6e0` y el commit de esta entrada, sobre `71a1e54`).

1. `d68b6e0` — LA FRANJA LEE EL LINT POR SU GUARDA, Y LA FRASE NOMBRA SU SUJETO. Tres defectos
   confirmados por la auditoría de 19 miembros: (a) la franja leía los recuentos de
   `job.lint` CRUDO —el defecto y su razón están escritos en `IngestJobView.tsx:940-946`, y hoy `:939`
   pasa por `jobLintPresence`—, así que un payload con `findingCount > 0` y sin `findingsByThreat` rompía el
   render con `TypeError: Cannot read properties of undefined (reading 'HIGH')` y vaciaba el panel
   entero; ahora todo pasa por `readJobLint`; (b) `mismatchSentence` descartaba `failure.scope`, y
   una suma de UNA dimensión se anunciaba con el TRABAJO como sujeto; (c) con `byDimension.kg`
   ausente, la reconciliación aritmetizaba la entrada faltante como 0 y producía una sentencia de
   mismatch que ADEMÁS suprime todas las cajas, así que `No hay entrada para esta dimensión` era
   inalcanzable. Cuatro tests nuevos, uno por caso, y tres mutaciones con su línea restaurada.

2. El commit de esta entrada — NUNCA SUMAR UN SUMANDO QUE EL PAYLOAD NO PUBLICÓ. Ver `DR-01`.

DR-01 — REGISTRO DE DEFECTO: `(unstamped ?? 0)` SOBRE UN SUMANDO NO PUBLICADO, EN UN TOTAL QUE SE
DIBUJA. Estado: PARCIALMENTE CERRADO, con un condicionante ABIERTO que decide el productor.

  QUÉ ESTABA MAL. `lintReconciliation` (`web/src/lib/ingest.ts`, pata del total) sumaba los
  `findingCount` de `byDimension` y, cuando `unstampedCount` venía AUSENTE, sustituía `0` y
  comparaba. El resultado se RENDERIZABA: con 3 findings atribuidos y 8 informados por el trabajo, el
  panel decía "las dimensiones más los findings sin procedencia suman 3, mientras que el trabajo
  informa 8". La mitad "más los findings sin procedencia" era una suma que el payload nunca publicó:
  nadie dijo cuántos findings no tienen procedencia. Lo mismo en la pata de buckets ("los recuentos
  por dimensión suman 3") y en una dimensión que informa su `findingCount` y omite
  `findingsByThreat` por completo (sumada como `0 + 0 + 0`). Un `0` publicado es una MEDICIÓN; uno
  sustituido es una invención, y la diferencia entre "no hay" y "no me dijeron" es la misma que esta
  pantalla ya hace entre `clean`, `not-run` y `unreadable`.

  DÓNDE ESTABA. `web/src/lib/ingest.ts`: `attributedTotal + (unstamped ?? 0)` en la pata del total,
  `entry.box.findingsByThreat[threat] ?? 0` en la pata de buckets, y `sumBuckets` sobre un
  `findingsByThreat` que la guarda normalizaba a `{}` tanto para "publicado y vacío" como para
  "ausente".

  QUÉ CAMBIÓ. Un sumando AUSENTE ya no produce una suma: la pata del total y la de buckets distinguen
  las DOS direcciones. Por DEBAJO de lo informado la suma NO ES COMPUTABLE (cualquier valor no
  negativo podría cerrarla) → `incomplete` nombrando el campo (`unstampedCount`, o `findingsByThreat`
  y su dimensión). Por ENCIMA sigue siendo PROBABLE (el sumando solo puede sumar) → `mismatch` como
  antes. Un `0` PRESENTE conserva el camino de siempre, y `{}` (nada medido) queda exento porque no
  hay suma por dimensión que sumar y la superficie ya lo dice con sus propias palabras. La guarda
  conserva la AUSENCIA del miembro en la caja (`findingsByThreat?`), que es lo que hace la distinción
  posible. Tests: el par de asimetría (ausente → `incomplete`; `0` presente → la aritmética de
  siempre), el bucket sin suma, y la dimensión sin desglose.

  CONDICIONANTE ABIERTO — QUÉ LO LEVANTA. La REDACCIÓN FINAL para un `findingCount` que llega TARDE
  (después de que el trabajo settleó) NO está decidida acá: la decide la RESPUESTA DE SETTLE del
  productor — si el `findingCount` del KG llega EN el settle o DESPUÉS de él. Si llega después, el
  total que hoy se informa puede ser el de una ejecución incompleta, y entonces ni `incomplete` ni
  `mismatch` son la frase final: hará falta una tercera que diga que el número todavía se está
  completando. Hasta que esa respuesta llegue, este render es DELIBERADAMENTE PROVISIONAL, y
  provisional quiere decir con fecha de revisión, no "ya está": el levantamiento del condicionante es
  la respuesta de settle del productor, no una decisión de este lado. La marca vive también en el
  código, en el comentario de la pata del total (`DR-01`), para que quien edite esa rama la lea ANTES
  de tocar el sumando.

  NOTA DE MÉTODO. Cinco fixtures existentes tuvieron que DECLARAR `unstampedCount: 0` para conservar
  su sujeto (una suma computable), y una conservó su aserción sin cambios: la ausencia que antes se
  leía como cero ahora es su propio `incomplete`, y dejar esos fixtures como estaban habría hecho que
  probaran la regla nueva sin decirlo. Un fixture que cambia de significado en silencio es
  indistinguible de un test debilitado.

L34 — LA IGNORANCIA SOBRE UNA RAZÓN DE SKIP AHORA ES LEGIBLE POR MÁQUINA, Y LA UNIÓN NO SE TOCA
(base `c473522`).

QUÉ SE MIDIÓ PRIMERO. Una entrada `byDimension.kg` con `skippedReason: "not-in-route"` renderizada en
una copia scratch (`mktemp -d` + `git archive`, node_modules enlazado): NO lanza, NO cae a una rama
por defecto, NO se rotula como una de las tres conocidas y NO imprime `undefined`. El `??` de
`dimensionLintSentence` (`IngestJobView.tsx`, `case "not-run"`) ya declaraba la ignorancia en prosa:
«No se ejecutó: el payload da una razón que esta compilación no conoce (not-in-route).»

LAS DOS UNIONES, QUE NO SON LA MISMA. El productor manda `not-in-route` y esa razón está DENTRO de
`DimensionSkipReason` (cuatro valores, superficie `dimensions[]`) pero FUERA de
`DimensionLintSkipReason` (tres valores, superficie `byDimension[].skippedReason`). Que ambas uniones
del productor sean en realidad el mismo tipo es una PREGUNTA ABIERTA del otro lado, y no se resuelve
acá: este lado declara lo que no entiende en vez de inferirlo.

QUÉ SE AGREGÓ. Un canal machine-readable junto a la prosa: `data-lint-reason-unknown="<razón cruda>"`
en la caja de la dimensión. Lleva la RAZÓN y no un flag booleano, por dos motivos: un flag no puede
decir CUÁL fue la razón no reconocida, y se reusaría en silencio el día que una cuarta razón conocida
entre a la unión. Su AUSENCIA es lo que dice que la compilación conoce la razón, y eso se pinea con
tres casos, uno por valor conocido. La prosa quedó EXACTAMENTE como se midió.

LA REGLA. La unión NO se ensancha para tragarse un valor que la compilación no entiende, y no se
mapea sobre ninguna de las tres: declarar la ignorancia es el punto. Un predicado único
(`unrecognisedLintReason`, con `Object.hasOwn`) alimenta la frase y el atributo, así que no pueden
contradecirse, y `Object.hasOwn` —no un índice suelto ni `in`— evita que una razón como `toString`
herede del prototipo y se dibuje como conocida.

MUTACIONES. (1) Quitar el atributo → rojo: `expected null to be 'not-in-route'`. (2) Emitir un
booleano (`"true"`) en lugar de la razón cruda → rojo: `expected 'true' to be 'not-in-route'`. Ambas
restauradas, con los 786 tests del panel y las tres conocidas en verde.

L35 — LA PATA DEL TOTAL NO DEDUCE EL SUMANDO QUE LE FALTA, NI SIQUIERA CUANDO YA CIERRA
(base `1f8296e`).

QUÉ ESTABA MAL, Y POR QUÉ NO ERA UNA SIMETRÍA SINO UN ATAJO. `lintReconciliation`
(`web/src/lib/ingest.ts:1647`) aplicaba la regla correcta a `A < T` (no computable → `incomplete`) y
a `A > T` (probable → `mismatch`), pero dejaba pasar sin veredicto el caso `A === T` con
`unstampedCount` AUSENTE: la pata caía hasta el `ok` final y el panel informaba como VERIFICADA una
suma que nunca se pudo cerrar. Con `A = T = 8` y `U = 1` el resultado sería `mismatch`, así que el
`ok` no medía nada: era una suposición con la ropa de una medición. El error es de circularidad, no
de aritmética — la identidad `A + U = T` es exactamente lo que esta pata TESTEA, así que usarla como
premisa para leer `U = 0` y después reportar la igualdad como comprobada asume la conclusión. Un
sumando ausente no es computable en NINGUNA dirección; lo único que la ausencia no puede ocultar es
el exceso, porque `unstampedCount >= 0` hace de `A` una cota inferior de `A + U`.

QUÉ LA REEMPLAZÓ. La misma regla que ya regía en las otras dos direcciones, sin excepción de
igualdad: `unstampedCount` AUSENTE con un medio por dimensión medido → `incomplete` nombrando
`unstampedCount` cuando `A <= T`, y `mismatch` cuando `A > T`. Sin cambios: `incomplete` cuando no
cierra, la aritmética de siempre cuando el `0` está PRESENTE, y el `mismatch` del exceso. La
condición de la rama dejó de ser `attributedTotal !== jobState.findingCount` —ese `!==` era el
angostamiento— y el comentario de la pata del total y la cabecera de `lintReconciliation` explican
la circularidad donde se lee la rama, no solo acá.

LA REGLA COHERENTE QUE SE RECHAZA, CON NOMBRE Y FALLA. «Afirmar la identidad y derivar siempre
`U = T − A`» es la alternativa que va a volver a proponerse, y es atractiva por una razón real: hace
que `U` sea computable siempre, que `incomplete` no dispare nunca más y que todo payload tenga un
veredicto. Su falla es la misma circularidad, un paso más limpia: la derivación ASUME que la
identidad vale, y la identidad es justamente lo que está en duda. Un `T − A` derivado no distingue
«no hay findings sin procedencia» (medición, `0` publicado) de «no me dijeron cuántos hay»
(desconocido), que es la distinción que esta pantalla ya hace entre `clean`, `not-run` y `unreadable`.
Queda escrito para que la próxima sesión no la re-derive como mejora.

FIXTURES: DECLARAN EL DATO EN VEZ DE APOYARSE EN LA SUSTITUCIÓN. Setenta y dos tests se pusieron
en rojo con la regla nueva (6 en `ingest.test.ts`, 63 en `ingest-lint-view.test.tsx`, 3 en
`dimension-findings.test.tsx`) y NINGUNO se arregló debilitando una aserción: 0 líneas `expect(`
removidas. Setenta y uno quedaron con `unstampedCount: 0` DECLARADO — en el helper `lint()` de
`ingest-lint-view.test.tsx` y de `dimension-findings.test.tsx`, o en el payload puntual de
`ingest.test.ts` — porque su construcción atribuye TODOS los findings del trabajo a una dimensión
(`sum(byDimension[*].findingCount) === findingCount`): no hay findings sin procedencia que publicar,
así que el cero es VERDADERO del fixture y no un valor elegido para que pase. Un fixture que modelara
findings sin procedencia tendría que publicar un conteo POSITIVO; escribir `0` ahí sería fabricar una
medición, el mismo defecto un nivel más abajo. El restante es el que modela la AUSENCIA como sujeto:
pasó a un literal que la declara por omisión, en vez de heredar el default que el helper ahora fija.
Cinco de los setenta y uno tenían como sujeto el `ok` de un total que CIERRA: conservaron ese sujeto
declarando el dato, y el caso opuesto —total que cierra + `unstampedCount` AUSENTE → `incomplete`
nombrando el campo— quedó pineado aparte, junto al exceso con el sumando ausente. Suite final: 788.

ALCANCE DEL ARCHIVO, DICHO EN VOZ ALTA. `web/src/components/dimension-findings.test.tsx` estaba
FUERA de las superficies originales de esta unidad y se tocó igual, porque el cambio de regla afecta
legítimamente a fixtures que modelan aritmética: sin la declaración, sus tres casos habrían quedado
afirmando «las cajas se dibujan» sobre un payload que ya no se puede verificar. Tres líneas de
fixture, ninguna aserción modificada.

MUTACIÓN. Restaurar el `ok` temprano del caso que cierra (`if (attributedTotal ===
jobState.findingCount) return { kind: "ok" };`) pone en rojo el test nuevo con `expected 'ok' to be
'incomplete'`. Restaurada la línea; suite completa en verde.

L36 — TAXONOMÍA DEL DATO DECLARADO EN UN FIXTURE: **justificado** / **inerte** / **fabricado**
(base `3e5639c`).

POR QUÉ HACÍA FALTA UN NOMBRE. La entrada L35 dejó escritos setenta y uno `unstampedCount: 0`
DECLARADOS en fixtures, y la frase «el cero es VERDADERO del fixture» aguanta solo si se puede
distinguir el caso en que efectivamente lo es del caso en que el valor nunca se lee. Sin nombres, esa
distinción se pierde en el diff: todo queda como «un `0` más». Quedan tres estados, y son los tres
que un dato declarado en un fixture puede tener.

1. **justificado** — la declaración es VERDADERA de la construcción del fixture: el fixture modela
   aritmética y su mitad por dimensión cumple `Σ byDimension[*].findingCount === findingCount`, así
   que genuinamente no hay findings sin procedencia que publicar. La declaración es un hecho que el
   fixture demuestra.

2. **inerte** — la mitad por dimensión no se construye en absoluto (fixtures que fijan
   `findingCount` sin `byDimension`), así que `lintReconciliation` responde `ok` antes de que la pata
   del total llegue a correr. El valor heredado NO PUEDE alcanzar la aserción: no es verdadero ni
   falso respecto del fixture, simplemente nunca se lee. Llamarlo *inerte* es la respuesta correcta:
   justificarlo sería mentir, y borrar la justificación donde sí aplica sería una pérdida.

3. **fabricado** — el fixture SÍ modela findings sin procedencia y el cero declarado los esconde. Es
   la única categoría que alguna vez es aceptable arreglar cambiándola, y cambiarla es obligatorio:
   una declaración fabricada es el mismo defecto que se está arreglando, un nivel más abajo,
   cometido en código de test.

BASE MEDIDA, NO IMPRESIÓN. Setenta y un fixtures declaran `unstampedCount: 0`. Una muestra
independiente de catorce encontró que cada uno era **justificado** o **inerte**, y ninguno
**fabricado**. Doce fixtures son el caso **inerte**. El nombre que se les da es el TÍTULO del test,
no su línea, y todos comparten la misma razón de fondo: el fixture fija `findingCount` a través del
helper `lint()` y NO construye la mitad por dimensión, así que `lintReconciliation` responde `ok`
antes de que la pata del total llegue a correr y el `unstampedCount: 0` heredado del helper NUNCA se
lee. Los doce, en `web/src/components/ingest-lint-view.test.tsx`, con lo que cada uno construye:

1. `reports the total and the threats that are actually present` — `lint({ findingCount: 3,
   findingsByThreat: { HIGH: 2, LOW: 1 } })`, sin `byDimension`; el sujeto es el total y los buckets.
2. `says the ingest was blocked when the lint blocked it` — `lint({ findingCount: 1, blocked: true })`,
   sin `byDimension`; el sujeto es la oración de bloqueo.
3. `says where the per-rule detail IS, without linking anywhere` — `lint({ findingCount: 1 })`, sin
   `byDimension`; el sujeto es la nota de dónde vive el detalle.
4. ``titles the strip `Decisión de lint`, in those exact words`` — `lint({ findingCount: 77 })` más las
   `dimensions` del wire, que no son el `byDimension` del lint; el sujeto es el título.
5. `says the decision is over THIS job's findings, and that only the KG can block` —
   `lint({ findingCount: 77, findingsByThreat: { HIGH: 2 } })`, sin `byDimension`; el sujeto es el
   alcance de la decisión.
6. `names no dimension and claims no per-dimension coverage, in any of the five states` — cinco
   estados y NINGUNO con `byDimension`; el sujeto es la ausencia de cobertura por dimensión.
7. `is still exactly ONE strip for the whole job, never one per dimension` — `lint({ findingCount: 2,
   findingsByThreat: { HIGH: 2 } })` y dos `dimensions` del wire; el sujeto es cuántos strips hay.
8. `keeps the lint out of the cards entirely` — `lint({ findingCount: 2, verdict: "dismiss" })`, sin
   `byDimension`; el sujeto es lo que dicen las tarjetas de dimensión.
9. `renders the lint strip AFTER the compile it comments on` — `lint({ findingCount: 1 })`, sin
   `byDimension`; el sujeto es el orden en el DOM.
10. `keeps no lint history: a replaced lint replaces the strip` — dos renders, el segundo con
    `lint({ findingCount: 0 })`, ninguno con `byDimension`; el sujeto es que no hay historia.
11. `issues no request while drawing every state it knows` — `lint({ findingCount: 3 })` más las
    `dimensions` del wire; el sujeto es el espía de `fetch`.
12. ``draws NO block when the build does not carry `byDimension` at all`` — el sujeto es justamente la
    AUSENCIA de `byDimension`, con `lint({ findingCount: 3 })`: el caso más inerte de los doce.

CITA RESOLUBLE O NADA. Toda cita `path:line` de esta bitácora tiene que resolver en la revisión en la
que se lee: una cita que apunta a otra cosa es peor que ninguna, porque el próximo lector sigue el
número, encuentra otro fixture y concluye que la afirmación es falsa —o, peor, que es verdadera por el
test equivocado—. Por eso los doce se nombran por título y no por línea: los títulos envejecen mejor
que los números, que se corren con cada edición del archivo. La prueba está en la lista que esta
entrada usaba antes —alrededor de L179, 213, 226, 258, 278, 346, 432, 653, 870, 896, 919 y 1204—: esos
números ya no resuelven, y no por un corrimiento del archivo sino porque nunca fueron exactos. En el
archivo actual L213 y L870 son líneas en blanco (L870 cae justo antes del `describe`), L226 y L258 son
comentarios dentro de tests vecinos, L346 y L278 caen dentro del cuerpo del test anterior, L896 es el
cierre de un `it` ajeno y L919 un `try`. Una lista así obliga a adivinar cuál era el fixture.

LA REGLA QUE SE SIGUE, Y ES LA QUE JUSTIFICA LA MUESTRA. Un dato declarado y un dato supuesto se ven
idénticos en un diff; lo único que los distingue es la CONSTRUCCIÓN. Por eso la muestra —y no la
aserción— es lo que hace que la afirmación de «sin debilitar nada» valga la pena de creerse: la
aserción no puede saber si el cero se lee, y el fixture solo lo dice si alguien mira cómo está hecho.

SUITE AL CERRAR ESTA ENTRADA. `cd web && npx vitest run` → 27 archivos, 788 tests, 788 passed
(14.96s). Sin cambios de código en este commit: la entrada documenta una taxonomía ya adoptada.

CORRECCIÓN DE LAS DOCE CITAS (commit doc-only). `cd web && npx vitest run` en el árbol corregido →
27 archivos, 788 tests, 788 passed (14.77s). Los doce títulos se verificaron inertes contra el archivo
actual, que es byte a byte igual al de la base medida (`3e5639c`): ningún fixture cambió de estado, así
que lo único que se reescribió es la forma de nombrarlos.

L37 — LA OMISIÓN TAMBIÉN ES UNA AFIRMACIÓN: `lintRuns` AUSENTE no es `lintRuns: []` (base `1ae6176`).

CORRECCIÓN DE UNA CLASIFICACIÓN ANTERIOR. Esta bitácora había registrado el caso como **una decisión
y no un defecto** —A10, viñeta «0 corridas no dibuja NADA»— y en L10(b) con el argumento de que **una
lista que no llega no se puede narrar**. Ese razonamiento valía SOLO mientras el wire no podía
expresar la diferencia. Puede: el productor afirma deliberadamente que `lintRuns: []` significa «hay
un registro y está vacío», que es una afirmación DISTINTA de un `lintRuns` AUSENTE, que significa
«este registro no lo dice». Dos afirmaciones distintas dibujadas idénticas (nada) borraban una
distinción que el wire paga por llevar, y eso es un defecto del renderer, no una decisión de diseño.

LA REGLA, EN PALABRAS DEL OWNER: **la omisión también es una afirmación**. Omitir un miembro dice
«esto no se puede informar»; `[]` dice «no hay ninguno»; y un renderer que dibuja las dos igual
descarta una distinción que el wire paga por llevar.

LO QUE SE TOCÓ, Y NADA MÁS.
- `web/src/components/lint-runs.tsx`: `reading.kind === "absent"` ya no devuelve `null`; devuelve UN
  párrafo dim (`dimension__hint`, `data-testid="lint-runs-not-reported"`, `gridColumn: "1 / -1"`).
  Sin `data-run-count`, sin records, sin wrapper con título: no hay filas que prometer. El `[]` y la
  lista no vacía quedan BYTE A BYTE iguales, y el lector no se toca: `lintRuns` nunca entra en un
  invariante.
- `web/src/lib/ingest-texts.ts`: clave nueva `lintRunsNotReported`, prosa en español con el
  vocabulario del wire intacto. Oración, verbatim: «Las corridas de lint no se informan para este
  trabajo: el payload no trae lintRuns, así que aquí no se sabe qué corrió. Un campo omitido no es lo
  mismo que una lista vacía.» Ni un cero, ni «ninguna», ni «no hubo»: nada legible como «no hubo
  corridas».
- `web/src/components/lint-runs.test.tsx`: el test que exigía `innerHTML === ""` con `lintRuns`
  ausente pasó a exigir la línea; el del `[]` sigue exigiendo `innerHTML === ""` y además
  `queryByTestId("lint-runs-not-reported") === null`, que es lo que vuelve DISTINGUIBLES los dos
  casos. Sin cambios en los tests de la lista no vacía.

ROJO OBSERVADO ANTES DE IMPLEMENTAR. `cd web && npx vitest run src/components/lint-runs.test.tsx` →
29 tests, 1 failed: `says the runs are NOT REPORTED when `lintRuns` is omitted...` con
`AssertionError: expected null not to be null` en `src/components/lint-runs.test.tsx:92:22` — el nodo
no existía.

MUTACIÓN, MEDIDA Y REVERTIDA. `if (reading.kind === "absent") { return null; ... }` —el renderer
volviendo a dibujar las dos igual— pone en rojo exactamente ese test con el mismo
`AssertionError: expected null not to be null` (`lint-runs.test.tsx:92`). Restaurada la línea:
29 de 29 en verde.

GATES (índice propio, `tsc` PRIMERO, en `git checkout-index -a` con `node_modules` symlinkeado).
`npx tsc --noEmit` limpio; `npx vitest run` → 27 archivos, 788 tests, 788 passed; `npm run build` OK.

LÍMITE DECLARADO. `ingest-lint-view.test.tsx` («invents NOTHING when the payload carries no run
record») afirma `queryByTestId("lint-runs")` nulo sobre un payload SIN `lintRuns`, y sigue verde porque
la línea de omisión no es el bloque `lint-runs` ni un `.lint-runs__run`: no inventa una corrida, dice
que el registro no informa. Ese archivo estaba fuera de la superficie autorizada de esta unidad.

L38 — EL CUARTO VALOR DE `skippedReason` AHORA ESTÁ TIPADO, Y LA IGNORANCIA SIGUE SIN ESTARLO
(base `326a2dc`).

LA EVIDENCIA, Y NO UNA SOSPECHA. El documento de respuestas del productor establece que en la
posición `byDimension[].skippedReason` su wire emite CUATRO valores, `not-in-route` incluido, y su
propio veredicto sobre ese valor es «observed safe today; not guaranteed by any type»: seguro solo
porque nuestro renderer caía a la oración de ignorancia declarada. Eso es un accidente de RUNTIME, no
un tipo.

EL DEFECTO. `DimensionLintSkipReason` aceptaba TRES (`disabled`, `declined`, `not-attempted`) mientras
el wire manda cuatro: la unión estaba corta por uno, y el valor que faltaba lo sostenía un `??`. El
arreglo es el TIPO, no el fallback.

QUÉ SE AGREGÓ. (a) `not-in-route` entra a la unión con su PROPIA oración y sin reusar la de las otras
tres: `disabled`, `declined` y `not-attempted` son DECISIONES (del despliegue, del caller, del
pipeline), y `not-in-route` es un hecho de TOPOLOGÍA —la dimensión no forma parte de la ruta de esta
corrida, así que no se ejecutó—. Leídas igual, mandan al operador a buscar a quién desbloquear donde
no hay nadie. El token del wire no se traduce. (b) `DIMENSION_LINT_REASON` es un `Record` sobre la
unión cerrada, así que un QUINTO valor es error de compilación donde se eligen las palabras, y no una
caja que lee `undefined`. (c) El canal de ignorancia queda EXACTAMENTE como estaba:
`data-lint-reason-unknown="<token crudo>"` más la oración de ignorancia declarada. Sigue siendo la
defensa para un quinto valor que NADIE tipó de ningún lado, y por eso los tests de ese canal ya no usan
`not-in-route` —que ahora es conocido— sino `future-reason`, fuera de los cuatro: un token real que
mañana entre a la unión convertiría esos tests en tests de razón conocida sin que nadie lo note.

DOS POSICIONES DEL WIRE QUE NO SE CIERRAN ACÁ. (1) Posición A, las razones del PASO de lint, no tiene
CONTRAPARTE en nuestro espejo: no declaramos miembro `steps`, así que no hay nada que comparar y este
cambio no la toca. (2) Posición C: el documento del productor no permite establecerla —«no se puede
establecer correspondencia» es una respuesta DISTINTA de «los valores difieren», y la primera no
autoriza ni un tipo nuevo ni un valor de más—. Ninguna de las dos entra a la unión.

LO QUE NO SE TOCÓ. Reconciliación, conteos e invariantes: ni una línea. El lector
(`readDimensionLint`) sigue llevando el token crudo y recortado, sin normalizarlo ni mapearlo.

ROJO OBSERVADO ANTES DE IMPLEMENTAR. `cd web && npx vitest run src/components/ingest-lint-view.test.tsx`
→ 130 tests, 2 failed: `names \`not-in-route\` with its own sentence...` con
`AssertionError: expected 'No se ejecutó: el payload da una razón…' to be 'No se ejecutó: undefined.'`
(la clave de texto todavía no existía) y `leaves every KNOWN reason unmarked, so the attribute is not
decoration` con `expected true to be false` (el atributo de ignorancia estaba presente para un valor
que ahora es conocido).

MUTACIÓN, MEDIDA Y REVERTIDA. Borrar la línea `"not-in-route": ingestText("lintReasonNotInRoute"),`
de `DIMENSION_LINT_REASON` → rojo exactamente en el test nuevo:
`AssertionError: expected 'No se ejecutó: el payload da una razón…' to be 'No se ejecutó: esta dimensión no form…'`
— cae a la oración genérica, que es justo el accidente que esta entrada convierte en tipo —. Restaurada
la línea: 130 de 130 en verde.

GATES (índice propio, `tsc` PRIMERO, en `git checkout-index -a` con `node_modules` symlinkeado):
`npx tsc --noEmit` limpio; `npx vitest run` → 27 archivos, 789 tests, 789 passed; `npm run build` OK.
El guard mecánico de citas (`server/test/feature-doc-citations.test.ts`) sigue en 12 de 12: la
unión crece seis líneas y ninguna cita quedó sobre una línea vacía ni sobre una llave suelta.

L39 — LA FILA DE UNA PREGUNTA DIBUJA SU TIER, EL BLOQUE NO TIENE PUERTA, Y DOS AUSENCIAS QUEDAN
REGISTRADAS (base `a5ba030`; el brazo `not-in-route` de L38 aterrizó mientras esta unidad trabajaba, y
el árbol estaba limpio al empezar la escritura).

1. GAP A — EL TIER DE UNA PREGUNTA, DIBUJADO CON EL MISMO HOOK. `questions` se leyó como "una entrada
   por HIGH" tanto tiempo que la fila se escribió SIN tier y nada lo mostraba. El productor ensanchó la
   lista a todo hallazgo adjudicable (L31: lo que se ensancha es qué hallazgos entran; la unión
   `Threat` NO se abre), y un MEDIUM viaja en las DOS listas por diseño —así que el día que llegó uno,
   la fila dibujó una pregunta sin tier: un hecho que ya teníamos y no mostrábamos. Arreglo: la fila
   lleva `data-threat={question.threat}`, con la MISMA clase (`dimension__contradictions-row`) que la
   fila de `reported`. Un solo esquema de color, nunca uno segundo para esta lista. No se agregó texto
   ni clave en `ingest-texts.ts`: el tier es el hook, exactamente como en `reported`, donde tampoco hay
   palabra; inventar una etiqueta sólo para `questions` habría acuñado una segunda manera de decir el
   tier. El lector no se toca: `threat` ya se validaba contra `THREAT_ORDER` sin estrechar, y la vista
   no filtra por tier.

2. LA CORRECCIÓN A LA FILA CONGELADA, DICHA EN VOZ ALTA. El hallazgo afirmaba que "un pin existente"
   asertaba que `data-threat` aparece SÓLO en filas `reported`, y que ese pin cambiaría de significado.
   ESE PIN NO EXISTE en `a5ba030`, y no se inventó para poder "actualizarlo". Medido por búsqueda sobre
   todo `web/src`: las únicas selecciones `[data-threat]` están en `corpus-lint-panel.test.tsx` (el
   panel de corpus, `toHaveLength(0)`, ajeno a este bloque) y en el `box("wiki")` de
   `ingest-lint-view.test.tsx` (las filas de tier de una caja de dimensión). Ningún test cuenta ni
   enumera `data-threat` dentro del bloque de contradicciones, y ningún `it` de ese bloque menciona
   `questions` junto a `threat`. Lo más parecido —`dimension-findings.test.tsx`, «the colour hook sits
   on the HEADING only»— fija que la fila de un FINDING no lleva el hook: sigue intacto y sigue siendo
   verdadero, porque una fila de `questions` no es una fila de findings ni vive en ese componente.
   Consecuencia: no se actualizó ningún pin porque no había nada que actualizar; en su lugar se agregó
   el que faltaba —la fila `reported` queda EXACTAMENTE como estaba: su `data-threat`, su clase y una
   sola fila— y el par de la pregunta (HIGH y MEDIUM), que es lo que la regla necesitaba.

3. GAP B — REGISTRADO, NO CONSTRUIDO: `omittedQuestions` NO se agrega. El campo no llega en nuestro
   espejo (L32.1: 0 ocurrencias en el repo), así que no hay slot que dibujar, y AUSENCIA DE SLOT NO
   PUEDE MORDER mientras el campo no llegue: no hay nada que leer, nada que declarar y ningún número
   que perder. EL ACOPLAMIENTO, escrito para que nadie lo redescubra por accidente: **el día que el
   campo se espeje, una lista `questions` capeada se dibujaría como completa.** Hoy `questions: N`
   cuenta lo que la lista trae, no existe línea de truncación para `questions` (sólo `reported` la
   tiene, por `omittedCount`), y el comentario del bloque afirma que "no question was ever dropped" —
   afirmación que ese día deja de ser cierta. Misma forma que (1): un hecho sobre un miembro que
   todavía no está en el espejo, registrado sin render nuevo, sin tipo nuevo y sin inventar vocabulario
   de wire. Dos caps, dos números, dos frases: el aviso de `reported` no se reusa jamás para
   `questions`.

4. Q5 — LA INERTEZ GARANTIZADA, NO CASUAL. El bloque no tiene elementos interactivos, pero ese
   comportamiento se había logrado sin la razón que se aprendió después: **un HIGH es un rechazo cuyo
   ruling NO reanuda la corrida**. El `token` es un handle sobre una corrida ya terminada: ningún
   control de este bloque puede continuarla, y un botón con la leyenda "respondé y seguimos" inventaría
   un productor que reanuda con una respuesta. Inerte-por-diseño e inerte-por-accidente son idénticos
   en un diff, así que (a) la razón quedó escrita como comentario JUNTO al render, y (b) se agregó un
   PIN NEGATIVO, `draws no control at all: no element and no acting role may ever enter this block`,
   que falla si alguna vez entra `button`, `a`, `input`, `select`, `textarea`, `form`, un rol actuante
   (`button`, `link`, `textbox`, `searchbox`, `combobox`, `checkbox`, `radio`, `switch`, `slider`,
   `spinbutton`, `menuitem`, `option`), `[contenteditable]` o `[tabindex]`. Su fixture lleva `token` a
   propósito, para que el pin esté parado justo donde está la tentación. El comentario dice por qué: el
   próximo autor que ve un token dibujado e infiere una puerta lo para un test, no una memoria.

5. PRUEBA DE QUE MUERDE, en copia scratch (`git archive HEAD` a `mktemp -d`, los dos archivos del
   worktree encima y `node_modules` symlinkeado), TRES mutaciones, cada una restaurada después:
   (i) borrar `data-threat={question.threat}` de la fila → **3 rojos**: `expected null to be 'HIGH'`,
   `expected null to be 'MEDIUM'` y `expected [ Array(251) ] to deeply equal [ 'HIGH', 'HIGH', … ]`;
   el pin de la fila `reported` queda verde, que es exactamente lo que corresponde. (ii) meter
   `<button type="button">Responder y continuar</button>` dentro del bloque → **2 rojos** con
   `expected <button type="button"></button> to have a length of +0 but got 1`: el pin nuevo y el viejo
   `offers NO resolve action…`. (iii) meter `<span role="button">Responder</span>`, sin ningún elemento
   interactivo → **1 rojo, sólo el pin nuevo**: `expected <span role="button"></span> to have a length
   of +0 but got 1` — ese canal es justo el que el pin viejo no veía, y por eso los roles van aparte.
   Restaurado: 135 de 135 en el archivo (130 antes de esta unidad; los cinco nuevos son los dos del
   tier, el de la fila `reported` intacta, el del tope sin filtro de tier y el pin negativo).

6. SUPERFICIES. Tocadas: `web/src/components/IngestJobView.tsx` (el hook en la fila, el comentario del
   tier y el de la inertez) y `web/src/components/ingest-lint-view.test.tsx` (cinco tests). NO se tocó
   `web/src/lib/ingest-texts.ts`: no hizo falta etiqueta. Ni una línea de reconciliación, de conteos, de
   invariantes ni del lector.

GATES (índice propio, `tsc` PRIMERO, en `git checkout-index -a` con `node_modules` symlinkeado):
`npx tsc --noEmit` sin salida (exit 0); `npx vitest run` → 27 archivos, 794 tests, 794 passed
(789 + los cinco nuevos); `npm run build` OK. El guard mecánico de citas
(`server/test/feature-doc-citations.test.ts`) → 12 de 12: la entrada agrega líneas y ninguna cita
quedó sobre una línea vacía.

L40 — `omittedQuestions` ENTRA AL ESPEJO: DOS CAPS, DOS NÚMEROS, DOS FRASES (base `378c051`, árbol
limpio; cierra el GAP B de L39.3, que quedó registrado sin slot). El productor publica
`contradictions.omittedQuestions`: cuántas preguntas MEDIUM retuvo el tope de `questions`. Es un
miembro DISTINTO de `omittedCount`, que cuenta sólo `reported`. Nuestro espejo no lo tenía, así que
una lista `questions` TOPADA se dibujaba como si fuera completa: la misma clase de defecto que esta
sesión viene cerrando —una lista truncada presentada como la lista entera.

1. EL LECTOR. `DimensionContradictionsReading` gana `readonly omittedQuestions?: number` en sus tres
   brazos legibles, y `readDimensionContradictions` lo valida con la MISMA guarda de familia que todo
   otro recuento: PRESENTE tiene que pasar `isMeasuredCount` (entero no negativo) o el payload entero
   es `unreadable`; AUSENTE queda `undefined` y el miembro no se escribe en la lectura (clave ausente,
   no `undefined`), porque desconocido nunca es `0`. No entra a ninguna aritmética: no se compara con
   `questions.length`, no se suma con `omittedCount` y no toca `findingCount`.

2. EL RENDER, TRES CASOS, TRES PANTALLAS. Dentro del grupo `questions`, con testid propio:
   (a) presente y `> 0` → truncación DECLARADA, frase y slot propios (`…-questions-truncation`),
   nombrando lo mostrado y el total contado (`shown + omitted`), sin reusar jamás la copia ni el nodo
   del aviso de `reported` (`…-truncation`); (b) presente y `=== 0` → ninguna línea: es un nada
   medido, y `mostrando 3 de 3` enseña a saltear la línea que importa; (c) AUSENTE → línea de "no se
   informa" (`…-questions-not-reported`), con la forma que `lintRuns` ya usa: el registro no dice
   cuántas preguntas retuvo. NO puede leerse como "no se retuvo ninguna" — eso es el caso (b).
   Las tres copias viven en `ingest-texts.ts`, prosa en español, con `questions`, `reported` y
   `omittedQuestions` como vocabulario de wire.

3. LO QUE NO SE TOCO. Reconciliación, invariantes y `findingCount`: intactos. Este número no entra en
   ninguna identidad —no es un hallazgo con tier, es una pregunta sobre dos afirmaciones— así que no
   hay ninguna suma que ajustar. El aviso de truncación de `reported` y el trabajo de `data-threat` de
   `378c051` quedan exactamente como estaban; sus tests siguen verdes sin cambios.

4. PRUEBAS (base `378c051`). Lector: cap declarado (3 preguntas + `omittedQuestions: 40`), `0` medido,
   ausente `undefined` y nunca `0`, y `-1` / `1.5` → `unreadable` con el raw adjunto. Vista: truncación
   declarada nombrando 3 y 43 en su propio testid y con la línea de `reported` AUSENTE; `0` sin línea;
   ausente con la línea de no informado y sin palabras que puedan leerse como "nada retenido"; los dos
   caps a la vez → dos líneas separadas, ninguna sumando los números de la otra. MUTACIÓN: anular la
   rama de truncación (`{false && (…)`) hace caer el primero —`Unable to find an element by:
   [data-testid="lint-dimension-contradictions-kg-questions-truncation"]`— y restaurarla lo devuelve
   verde.

GATES (índice propio, `tsc` PRIMERO): `npx tsc --noEmit` sin salida (exit 0); `npx vitest run` →
27 archivos, 803 tests, 803 passed (794 + los nueve nuevos).

L41 — EL GUARD ESTRECHO: UN RENDERER NO SACA UNA CONCLUSIÓN FAVORABLE DE UN REGISTRO CUYOS PROPIOS
CAMPOS SE CONTRADICEN (decisión del owner: UNA rama, UN test nuevo, CERO migración). Hoy
`Sin contradicciones (verificado)` exigía `questions` y `reported` vacías y no miraba
`omittedQuestions`. El estado peligroso es el registro que SE CONTRADICE A SÍ MISMO: `questions`
vacía mientras `omittedQuestions` está presente y es MAYOR QUE CERO — se retuvieron preguntas y sin
embargo no hay ninguna listada. Regla, en palabras del owner: **un renderer no debe sacar una
conclusión favorable de un registro cuyos propios campos no coinciden.** Ese estado NO puede leerse
como verificado limpio: el miembro `questions` se dibuja como desconocido/ilegible y la frase dice
que el registro se contradice sobre el tope de preguntas (su propio campo informa preguntas
retenidas mientras la lista viene vacía). TODO otro caso conserva la redacción existente, incluido
`omittedQuestions: 0` y `omittedQuestions` AUSENTE.

1. POR QUÉ ES UN GUARD Y NO UNA MIGRACIÓN. Mientras el tope del productor sea mayor que cero, el
   estado guardado es INALCANZABLE: una página `questions` vacía no se produce (la página conserva
   sus entradas y declara el resto en `omittedQuestions`). Por lo tanto NINGÚN registro existente se
   dibuja distinto. La aritmética es la misma forma que `A + U = T`: con `A = 0` y `U > 0` queda
   `T > 0` forzado, así que la rama cubre un estado alcanzable en la aritmética y no producido por el
   productor — esa forma es lo que lo hace guard y no una coartada sobre la redacción.

2. EL RENDER. Un nodo propio, con testid propio (`…-questions-self-contradiction`) y un atributo
   propio (`data-contradictions-self-contradiction="questions"`), colocado ANTES del strip
   `verified` y con `verifiedClear` excluyendo el estado: la contradicción REEMPLAZA la frase clara
   en vez de sentarse al lado, porque un `verificado` con una nota al pie sigue siendo un permiso.
   No reusa el nodo de truncación de `questions` (ese necesita una página que truncar) ni el de
   `reported`. La copia vive en `ingest-texts.ts` como clave propia.

3. PRUEBAS (base `c7d3e03`), cuatro casos. (a) `questions: []`, `reported: []`,
   `omittedQuestions: 3` → NO `verified`, sin strip `verified` y con la frase de contradicción
   citada exacta; (b) `omittedQuestions: 0` → sigue `Sin contradicciones (verificado)`; (c)
   `omittedQuestions` AUSENTE → sigue `Sin contradicciones (verificado)`; (d) `questions` NO vacía con
   `omittedQuestions: 3` → la línea de truncación de `c7d3e03` sin cambios y sin nodo nuevo.
   MUTACIÓN: `{false && questionsCapSelfContradiction && (` → cae (a) con
   `Unable to find an element by: [data-testid="lint-dimension-contradictions-kg-questions-self-contradiction"]`;
   restaurada, verde.

GATES (índice propio, `tsc` PRIMERO, sobre el índice final): `npx tsc --noEmit` sin salida
(exit 0); `npx vitest run` → 27 archivos, 807 tests, 807 passed (803 + los cuatro nuevos);
`npx vite build` → `✓ built in 2.19s`, exit 0.

L42 — LA PROPIEDAD DE COMPATIBILIDAD VIVE EN EL FALLBACK SIN TIPO, NO EN EL TIPO (sólo comentarios y
documentación: CERO cambio de comportamiento, cero aserción tocada). Owner framing: esto se registra
porque un futuro "tidy-up" borraría la propiedad en silencio y el diff parecería una mejora.

1. EL CONJUNTO ACEPTADO ES MÁS ANCHO QUE LA UNIÓN, A PROPÓSITO. `DimensionLintBox["reason"]` es
   `string` y el lector guarda CUALQUIER cadena no vacía (`skippedReason.trim()`, `ingest.ts`), sin
   validarla contra `DimensionLintSkipReason`; el dispatch de `IngestJobView.tsx` cae en una frase de
   ignorancia declarada que lleva el token crudo. Por lo tanto la propiedad de compatibilidad —"todo lo
   que el productor emite está manejado"— se sostiene POR ESE FALLBACK SIN TIPO, NO POR EL TIPO. El
   `Record` sobre la unión cerrada da completitud en COMPILACIÓN para los cuatro valores DECLARADOS, y
   eso no es la propiedad: es otra cosa y no la reemplaza.

2. POR QUÉ ESTRECHAR `reason` SERÍA UN DAÑO Y NO UNA MEJORA. Estrecharlo a la unión no crearía un bug en
   los datos de hoy: borraría la propiedad que hace seguros los datos de hoy. Un quinto valor dejaría de
   ser "un valor que esta compilación admite que no puede nombrar" y pasaría a ser un valor sobre el que
   nadie decidió. Quien estreche `reason` debe primero PROBAR que todo valor del productor está en la
   unión, y hoy no existe tal prueba de ninguno de los dos lados.

3. EL TEST NO ES UNA CORTESÍA. El test que mantiene alcanzable el fallback
   (`marks a value outside the union with the raw reason, and keeps the honest sentence`) no es una
   cortesía para un hipotético quinto valor: es la garantía para TODOS ellos. Se deja tal cual.

4. AISLAMIENTO DE LA MEDICIÓN (por qué las ocho filas de la auditoría se leyeron de `git archive HEAD`
   y NUNCA del worktree): un renderer medido contra un árbol que alguien está editando es un renderer
   medido contra un árbol que nadie liberó. Las filas son la medición; el worktree, mientras se escribe,
   no es una versión que nadie haya publicado.

GATES (índice propio, `tsc` PRIMERO, node_modules enlazado desde `git checkout-index -a --prefix=`): ver L43.

L43 — EL TIER DE UNA PREGUNTA AHORA SE VE Y SE OYE, NO SÓLO SE PINTA (`e1d9182`, corrección de
Judgment Day sobre L39). L39 puso el tier de una pregunta en `data-threat`, y eso era un gancho de
estilo: invisible para un lector de pantalla, invisible para jsdom, invisible en una copia impresa.
La aceptación decía que la fila TIENE QUE MOSTRAR su tier, así que se arreglaron las dos mitades juntas.

1. TOKEN VISIBLE, LITERAL DEL WIRE. Cada fila de pregunta dibuja un `<span
   class="dimension__contradictions-tier">` y su contenido es `question.threat` TAL CUAL — `HIGH`,
   `MEDIUM`, `LOW`, sin traducir. No hay tabla de etiquetas de por medio: el valor y las palabras son
   la MISMA cosa, así que no hay nada que pueda derivar de la unión del lector, y un cuarto tier
   llega al token sin tocar este archivo. El tono lo pone `styles.css` con la MISMA paleta de
   `.lint-tier[data-threat]` (variables `--threat-high/medium/low`), y el tono es decoración: la
   palabra está escrita a contraste pleno, así que quien no distingue los colores no pierde nada.

2. NOMBRE ACCESIBLE CON EL TIER, CALCULADO DE LO QUE SE DIBUJA. Un `listitem` NO es un rol
   name-from-content: su nombre accesible sale sólo de `aria-label`/`aria-labelledby`. Por eso la
   fila pasó a ser un `<li>` escrito a mano con `id` + `aria-labelledby` al PROPIO id (las partes
   siguen separadas por `SpacedParts`, que es donde vive la regla del separador), y el nombre de la
   fila es el texto que la fila RENDERIZA. Eso es lo que se fija: un `aria-label="... HIGH"` escrito
   a mano se leería igual hoy y seguiría nombrando el tier después de esconder el token, que es
   exactamente el modo de falla que se quiere impedir. El id es posicional (`…-question-<i>`),
   detalle de direccionamiento DOM: el `findingId` sigue siendo la identidad del wire.

3. `data-threat` NO SE TOCÓ: mismos valores, mismo atributo, misma clase de fila. Sigue siendo el
   gancho de estilo y las aserciones existentes lo siguen leyendo sin cambios. Las filas de
   `reported` y su truncación no se tocaron.

4. PRUEBAS (tres nuevas, 807 → 810). (a) una pregunta HIGH muestra `HIGH` como texto visible, con
   límites de palabra (`/(^|\s)HIGH(\s|$)/`, no un `toContain` que aceptaría `HIGHEST`); (b) una
   pregunta MEDIUM muestra `MEDIUM` y NO muestra `HIGH`; (c) el PIN DE NOMBRE ACCESIBLE:
   `getByRole("listitem", { name: /HIGH[\s\S]*kgf:41/ })` y su gemelo para MEDIUM. Se consulta POR ROL
   Y POR NOMBRE, no por testid, porque un testid sólo prueba que existe un nodo: como `listitem` no
   toma el nombre del contenido, encontrar la fila así sólo es posible si el tier entró al NOMBRE
   ACCESIBLE. El nombre se calcula de lo renderizado, así que las dos formas de volver a dejar el tier
   como decoración caen AHÍ y en ningún otro lado.

   MUTACIONES, cada una restaurada y verde después:
   (i) se borra la línea `                    <span className="dimension__contradictions-tier">{question.threat}</span>`
       → caen (a) y (b) con `AssertionError: expected '"run npm ci" contradicts "run npm ins…' to
       match /(^|\s)HIGH(\s|$)/` (y el mismo para MEDIUM), 2 failed.
   (ii) el token pasa a `aria-hidden="true"` → (a) y (b) SIGUEN VERDES (el texto está en el DOM, que
       es todo lo que miraban) y cae sólo (c) con `Unable to find an accessible element with the role
       "listitem" and name /HIGH[\s\S]*kgf:41/`, 1 failed. Esa es la prueba de que el pin guarda la
       PROPIEDAD accesible y no la existencia del elemento: un restyle que devuelva el tier al color
       solo ya no puede pasar en silencio.

GATES (índice propio, `tsc` PRIMERO, node_modules enlazado desde `git checkout-index -a --prefix=`): `npx tsc --noEmit` sin salida (exit 0); `npx vitest run` → 27 archivos, 810 tests, 810 passed
(807 + los tres nuevos); `npx vite build` → `✓ built in 2.36s`, exit 0. Las tres corridas sobre
el índice FINAL (`git checkout-index -a` a un temporal con `web/node_modules` enlazado), nunca
sobre el worktree que se estaba editando.

L44 — EL INVENTARIO REUTILIZABLE DE LA FILA DE PREGUNTA: 18 ASERCIONES, 3 ROJAS, 15 VERDES POR ANCLA
(`11933c3`, doc-only: cero código, cero aserción tocada; cubre S21 y la cola visible de L43). Owner
framing: este inventario existía SÓLO dentro de un reporte de verificación, y un reporte es una pérdida
conocida — el próximo cambio de forma de la fila lo CONSULTA, no lo re-deriva.

1. EL CONJUNTO, CON SU DEFINICIÓN, para que el 18 sea auditable y no un número recordado. Archivo
   `web/src/components/ingest-lint-view.test.tsx`: cuenta toda aserción cuyo SUJETO sea el nodo de fila
   de pregunta (`getByTestId("lint-dimension-contradictions-kg-question")`) o un descendiente suyo. NO
   cuentan las consultas de CONJUNTO ni las de AUSENCIA (`getAllByTestId(...-question).toHaveLength`,
   `queryByTestId(...-question)` → `null`, `blockOf()`): cuentan filas, no tocan un subárbol. Una línea
   por aserción — rango, ANCLA, qué pregunta:

   3133 testid → textContent ∋ `kgf:41` — la identidad que el wire publicó llega a la fila.
   3134 testid → textContent ∋ `res_9f2` — el handle, cuando el wire lo manda.
   3231 testid → textContent ∋ `kgf:91` — una HIGH ya respondida (sin token) sigue listada con su id.
   3232 testid → data-question-id = `kgf:91` — la fila es respondible por id.
   3234 testid → textContent ∌ `undefined` — ningún placeholder por campo ausente.
   3235 testid → textContent ∌ `null` — idem.
   3345 testid → querySelector(`.dimension__contradictions-token`) = `null` — una MEDIUM no inventa handle.
   3353 testid → querySelector(mismo token)?.textContent = `res_9f2` — y una con token lo dibuja.
   3369 testid → data-threat = `HIGH` — el tier del hook de estilo.
   3371-3373 testid → className == className de la fila `reported` — una sola paleta.
   3374 testid → className = `dimension__contradictions-row` — la clase de fila no se movió.
   3382 testid → data-threat = `MEDIUM` — una MEDIUM también llega a esta lista.
   3383 testid → textContent ∋ `kgf:install-ci` — su id.
   3399 testid → textContent ~ `/(^|\s)HIGH(\s|$)/` — **ROJO**: el tier como TEXTO visible.
   3406 testid → textContent ~ `/(^|\s)MEDIUM(\s|$)/` — **ROJO**: idem para MEDIUM.
   3407 testid → textContent ∌ `/HIGH/` — la fila MEDIUM no muestra el tier ajeno (verde por ancla; no ejecutada, ver 3).
   3426-3427 role+name `/HIGH[\s\S]*kgf:41/` → data-question-id — **ROJO**: el tier entra al NOMBRE accesible.
   3432-3433 role+name `/MEDIUM[\s\S]*kgf:install-ci/` → data-question-id — verde por ancla (no ejecutada: 3425 ya lanzó).

   `data-rule` existe en la fila (`contradicts-command`) y NINGUNA de las 18 lo consulta.

2. LA MEDICIÓN, medida hoy y no citada. `git archive HEAD` a un temporal con `node_modules` enlazado,
   se borra ahí la línea del token visible (`<span className="dimension__contradictions-tier">`), NUNCA
   en el worktree, y se corre el archivo: `Tests 3 failed | 143 passed (146)`. Caen exactamente los tres
   tests de `11933c3`: `shows a HIGH question's tier as VISIBLE text…` (`AssertionError: expected '"run
   npm ci" contradicts "run npm ins…' to match /(^|\s)HIGH(\s|$)/`), `shows a MEDIUM question's tier as
   VISIBLE text…` (idem con MEDIUM) y `names a question row by voice…` (`TestingLibraryElementError:
   Unable to find an accessible element with the role "listitem" and name /HIGH[\s\S]*kgf:41/`). Las
   rojas son 3399, 3406 y 3425-3426: TRES, no cuatro.

3. LAS OTRAS QUINCE SON VERDES POR ANCLA, NO POR SUERTE. Cada una ancla en el NODO fila o en un
   descendiente suyo (`querySelector` del token); ninguna usa un selector que PASE por un wrapper. El
   único nodo que el cambio agregó, `span.dimension__contradictions-parts`, no lleva `data-testid`, ni
   clase que alguna aserción consulte, ni rol: es invisible para el conjunto. Y lo que las quince leen
   —`data-threat`, `data-question-id`, `className`, el `textContent` de la fila, el token— es justo lo
   que el cambio NO tocó. Dos de las quince (3407, 3431-3432) quedan detrás del primer fallo de su
   propio test y ni se ejecutan: se declaran verdes por ANCLA, nunca como verdes observadas.

4. LA PRUEBA ESTRUCTURAL, MISMA SONDA EN LOS DOS LADOS (mismo `ONE_OF_EACH`, misma copia temporal,
   `console.log` del nodo y del bloque). `11933c3` y `11933c3^` reportan lo mismo: `tag=LI`, mismo
   `data-testid=lint-dimension-contradictions-kg-question`, `data-question-id=kgf:41`,
   `data-rule=contradicts-command`, `data-threat=HIGH`, misma clase de fila
   `dimension__contradictions-row`, `isLi=true`, `listitemCount=2` (pregunta + reported),
   `qidOnNonLi=0`, `classOnNonLi=0`. Lo único distinto es lo que el cambio QUISO cambiar:
   `aria-labelledby=…-question-0` presente en `11933c3` y `null` en `^`, y el wrapper
   `span.dimension__contradictions-parts` presente/ausente. Cambió la FORMA, no el ANCLAJE: la fila
   sigue siendo el mismo `li` con los mismos atributos, y por eso quince aserciones viejas no podían
   notar el cambio.

5. LA REGLA, EN PALABRAS DEL OWNER: **cuando la forma cambia, no alcanza con que los pines nuevos
   fallen bien — hay que NOMBRAR cuáles aserciones viejas quedan verdes y por qué.** Su complemento, y
   el motivo de que este inventario sea el instrumento: **mutá la PROPIEDAD, no el markup.** Mutar el
   markup (`aria-hidden`, un wrapper de más, un `div` en vez de `li`) sólo demuestra que algo se rompió;
   la mutación que vale borra la PROPIEDAD que el cambio vino a garantizar —acá, el texto visible del
   tier— y después muestra, ancla por ancla, qué sobrevive y por qué. Sin este inventario ese "por qué"
   se re-deriva en cada cambio de forma y se pierde junto con el reporte que lo midió.

GATES (doc-only: ningún archivo de código se tocó, así que la corrida es la suite pre-existente, sobre el
worktree limpio): `cd web && npx vitest run` → `Test Files 27 passed (27)`, `Tests 810 passed (810)`.

L45 — EL GATE DE CITAS YA PARSEA LO QUE ANTES NO VEÍA, Y SU LÍMITE SIGUE SIENDO EL MISMO: UN GATE
VERDE PORQUE NO PARSEÓ NADA ES EL GATE VACUO EN SU FORMA DE CITA (sólo test y comentarios; cero código
de producto, cero aserción tocada). `92bad7b` reescribió el guard de
`server/test/feature-doc-citations.test.ts` a partir de una medición independiente sobre este documento
—el que DOCUMENTA la decadencia de citas—: antes de ese commit una cita era, para el guard, un
`path:NNN` en un solo token, y las 18 anclas nuevas de L44 se le escapaban enteras. El guard de HOY, en
tres reglas:

1. ANCLAS EN LÍNEAS CONSECUTIVAS. Una ancla desnuda (`NNN` o `NNN-MMM`) HEREDA la ruta que declaró su
   párrafo o ítem de lista —`path:NNN` o `path` a secas— y sólo dentro de ese bloque, y sólo si la
   declaración viene ANTES: escanear el documento entero convierte cada año y cada conteo de la prosa
   en un número de línea. El ancla tiene que ABRIR su línea (tras un marcador de lista opcional) y no
   ser la continuación partida de la línea anterior: `la suite de web pasa de` / `498 a 502 tests` es
   un conteo, no una cita, y al regex que sólo mira el número se le lee igual. Se rechazan además el
   rango de AÑO (`2026-12` es diciembre) y el porcentaje.
2. EL FINAL DEL RANGO RECIBE LAS MISMAS TRES PREGUNTAS QUE EL INICIO. El lector aterriza donde el rango
   termina, así que el final se valida por CONTENIDO: ¿está en el archivo?, ¿está en blanco?, ¿es una
   llave de cierre sola? Antes `unresolvedReason` preguntaba sólo si el final existía, y `path:3132-3145`
   pasaba con 3145 en blanco. Eso cambia una decisión previa y hay que decirlo: un rango que TERMINABA
   en `}` se declaraba honesto ("nombrar una función"); ahora es rojo, porque una llave suelta es justo
   lo que deja la deriva cuando la construcción se mudó.
3. ANCLAS SIN LÍNEA (NAME-ONLY). Un `ingest-lint-view.test.tsx` suelto ahora ES cita y se exige que la
   ruta EXISTA, y nada más: sin línea no hay contenido que mirar, y el mensaje lo dice —
   "a name-only anchor carries no line, so its PATH is all that could be checked"—. Antes no se
   parseaba, así que el documento podía citar un archivo inexistente y seguir verde. De paso, la
   alternancia `ts|tsx` le comía la `x` final al nombre y dejaba una ruta que no existe, así que TODA
   cita `.tsx` era invisible; ordenada de más larga a más corta, entra.

EXCUSAS DECLARADAS, NUNCA SILENCIOS: `ABSENT_BY_DESIGN` es una lista declarada en el test
—`dimension-run-header.tsx` y su test, RENOMBRADOS en `369af9a` y `8d91fc9`, y
`odd/tasks/per-dimension-compile-lint.md`, spec de OTRA feature en una rama que no aterrizó acá— y una
entrada excusa una cita SÓLO mientras la ruta no resuelva a nada en este repo: el día que una aterrice,
sus citas se validan como cualquier otra.

EL LÍMITE QUE SIGUE EN PIE, dicho sin maquillaje: ninguna de las tres reglas mira la SENTENCIA. Una cita
que aterriza en una línea real, no vacía y que no es llave, pero que no tiene NADA que ver con lo que la
oración afirma, sigue verde. El guard comprueba que el ancla exista y que su línea diga algo; no
comprueba que ese algo sea lo citado.

MEDICIÓN sobre este documento: ANTES 34 citas parseadas (0 anclas del inventario, 0 anclas sin línea),
verde. DESPUÉS 241 (54 con línea, 187 sin línea), las 18 anclas del inventario resueltas una por una
contra `web/src/components/ingest-lint-view.test.tsx` (3133, 3134, 3231, 3232, 3234, 3235, 3345, 3353,
3369, 3371-3373, 3374, 3382, 3383, 3399, 3406, 3407, 3425-3426, 3431-3432), 0 fallos. ROJO POR
MUTACIÓN, tres copias de descarte, cada fix revertido solo: (1) sin herencia de ruta → caen "a bare
anchor inherits the path…" y "a bare range whose END is a blank line…", 2 failed; (2) final del rango
sólo contra EOF → caen "a range's END is held to the same content rules as its start" e idem, 2 failed;
(3) ancla sin línea no parseada → cae "a name-only anchor is checked for existence…", 1 failed. 17/17
verdes con el fix.

GATES de esta corrida doc-only, worktree limpio: `cd web && npx vitest run` → `Test Files 27 passed
(27)`, `Tests 810 passed (810)`; `node --test server/test/feature-doc-citations.test.ts` → `# tests 17`,
`# pass 17`, `# fail 0`.

LA REGLA, para el próximo guard: un gate que pasa porque no parseó nada es el gate vacuo en su forma
de cita. Contar lo que el guard ENCONTRÓ, no lo que el guard aceptó, es lo único que distingue "todo
resuelve" de "no miré nada"; acá la diferencia eran 34 citas contra 241.

L46 — EL GATE DE CITAS APRENDE A MIRARSE A SÍ MISMO, Y CADA EXCUSA DECLARA QUÉ LA LEVANTA (sólo el
test del gate y este documento).

EL CANARIO, y por qué hacía falta: la alternancia `ts|tsx` le comía la `x` a toda ancla sin línea con
extensión de TypeScript con JSX, y el gate llevaba su vida entera sin verlas — con la salida IDÉNTICA a
la de un gate que pasa. Un gate ciego y un gate verde no se distinguen por fuera: la única salida de esa
clase es un self-test que le dé al PARSER una cita de cada forma que el gate dice ver y afirme las
TUPLAS parseadas —ruta, línea inicial, línea final, línea del documento—, no el "no falló". Y esto se
dice en el propio test porque es la trampa siguiente: un canario que sólo afirmara "no hubo fallo"
pasaría con un parse VACÍO, que es exactamente el vacío que existe para impedir. Las formas afirmadas:
archivo plano con línea, archivo con JSX con línea (explícita y sin línea, la forma que el shadowing
mataba), rango `ruta:A-B` con sus dos extremos disponibles, ancla numérica suelta que hereda la ruta
declarada antes en su bloque, rango suelto que hereda igual, ancla sin línea, y el negativo: `2026-12` y
`80%` NO son citas.

ROJO POR MUTACIÓN del canario, en una copia de descarte: alternancia revertida a `ts|tsx` → cae "the
parser still sees every citation form this gate claims to check", y lo que la delata no es una cita
faltante sino una tupla EXTRA, el nombre truncado sin línea donde se esperaba sólo la cita explícita; y
caen también el gate sobre este documento y dos casos más: `# tests 19`, `# pass 15`, `# fail 4`.

LAS EXCUSAS AHORA TIENEN VENCIMIENTO: `ABSENT_BY_DESIGN` pasa de una lista de nombres a entradas
`{ path, why, lifts }`, y `lifts` dice QUÉ HARÍA REAPARECER la ruta —"el rename revertido", "la otra rama
mergeada"—. Sin ese campo una excusa es un freeze sin vencimiento: el motivo deja de valer, nadie se
entera y la exención sobrevive al motivo, que es justo lo que este proyecto sacó de otros lados. Se exige
ESTRUCTURALMENTE, no por convención: `absentByDesignProblems` corre DENTRO del gate, y como aserción
propia, y falla si `lifts` —o `why`, o `path`— falta o está en blanco; el tipo lo pide y el chequeo lo
cobra, porque `node --experimental-strip-types` borra tipos sin verificarlos. ROJO POR MUTACIÓN: borrado
el `lifts` de una entrada real, el gate falla nombrando
`ABSENT_BY_DESIGN[1] (web/src/components/dimension-run-header.tsx): no lifts — an excuse with no lifting
condition is a freeze with no expiry…`, y con él cae su propia aserción: `# pass 17`, `# fail 2`; el `tsc`
del servidor además rechaza el árbol.

L47 — EL KG TIENE UN ÍNDICE ARRIBA Y SU DETALLE ABAJO, Y LA IDENTIDAD TODAVÍA NO ES CLAVE (base
`304436c`; `web/src/components/IngestJobView.tsx`, `web/src/lib/ingest-texts.ts`, `web/src/styles.css`,
este documento y la suite).

LA MEDICIÓN, QUE ES LO QUE MANDA. El KG publica el mismo hallazgo en TRES superficies
(`contradictions.questions[]`, `contradictions.reported[]`, `findingsByDimension.kg`) y la pantalla
las pintaba en CINCO sitios: tres filas de tier en la caja, la página de findings en su bloque con su
propia puerta, y `questions`/`reported` en un bloque de contradicciones más abajo. Un HIGH que vivía
sólo en `questions[]` SÍ se dibujaba —debajo de los tiers, en una tercera forma— mientras la lista que
el operador lee como índice estaba en OTRO bloque, colapsada por defecto. No faltaba nada; no estaba
junto nada. Y un MEDIUM en las tres superficies pintaba tres filas y dos contadores, cada uno leyendo
`MEDIUM: 1`: nada se deduplicaba.

EL DISEÑO, EN DOS SECCIONES, Y EL CORTE ES EL PUNTO. ARRIBA, un índice: UNA fila por hallazgo, con la
superficie que lo publicó (`questions`, `reported`, `findings`, vocabulario del wire y sin traducir,
más `data-source`), su identidad y su tier. ABAJO, el bloque de contradicciones, que es la EXPANSIÓN de
esas filas y no un segundo dibujo de lo mismo: la fila es un ANCLA al `id` del detalle y el detalle
—mensaje que cita las dos afirmaciones, `data-threat` y el nodo del token— se dibuja UNA vez. La fila
lleva identidad, superficie, tier y handle; no copia la prosa. La página de findings conserva su
sección, su puerta, sus filas y sus números: es otra población y NO se une al bloque de
contradicciones.

EL TIER ES DE LA FILA, NUNCA UNA SECCIÓN. `threat` entra en la fila y la lista se ORDENA por
`THREAT_ORDER` (HIGH, después MEDIUM), con orden estable por llegada dentro del tier: no hay encabezados
`HIGH`/`MEDIUM`, porque un encabezado por tier sería un segundo dueño de un hecho de fila y dos dueños
derivan. Prueba: una fixture que llega MEDIUM primero y se dibuja `["HIGH","MEDIUM"]`; y la sección
tiene UN `ul` y UN encabezado (el título).

UN MEDIUM LLEGA POR DOS SUPERFICIES, Y ES UN HALLAZGO. `findingId` es la ÚNICA identidad que colapsa:
dos filas con el mismo id son una, y el colapso se declara en la línea explicativa. Las filas que NO
traen id —`reported[]` y la página todavía no lo publican— se dibujan TODAS, cada una con su
superficie, y esa es la lectura que muestra que es un hallazgo informado dos veces y no un defecto
repetido. Nada se colapsa por texto, jamás: descartar una fila porque su mensaje coincide borraría la
superficie que la informó, que es lo único que estas filas existen para mostrar. La línea, verbatim:

  «Un hallazgo informado por dos superficies es UN hallazgo, no dos. Cuando las filas comparten
  findingId se colapsan en una sola; cuando no lo traen -reported y la lista de findings todavía no lo
  publican- se dibujan todas, cada una con su superficie. Esta línea no dice cuáles de estas filas son
  el mismo hallazgo.»

POR QUÉ LA IDENTIDAD TODAVÍA NO ES CLAVE: sólo `questions[]` publica `findingId` (obligatorio, porque
una respuesta tiene que ser atribuible a un hallazgo). `reported[]` y las entradas de la página no lo
traen, así que una fila de esas se nombra por su ORDINAL (`reported #2`, `findings #3`) y su detalle se
direcciona por posición. Eso es INTERINO y está dicho en el código y en los `data-detail-key`
(`question:<findingId>` contra `reported:<ordinal>`). El paso 2 es un JOIN EXACTO por `findingId` cuando
el productor lo mande, y no hay rework: la fila ya sabe de qué superficie viene y cuál es su id cuando
lo tiene, así que el día que llegue el campo cambian dos líneas del constructor de filas y nada más.

HIGH Y MEDIUM NO SON LA MISMA CLASE DE COSA, Y LA FILA NO LOS PINTA IGUAL. Un HIGH puede bloquear una
corrida y viaja con un handle `res_…`; un MEDIUM es informativo y no lleva ninguno. Dibujados igual, un
MEDIUM se lee como un HIGH al que le falta un campo. Así que la fila los separa por FORMA —chip de tier
sólido contra chip punteado y fino, y `handle res_…` contra la frase `informativo, sin handle`— y lo
dice UNA vez arriba, en la leyenda (`lintKgIndexLegend`), que además avisa que el handle NO es una
acción. Un HIGH sin handle (pregunta ya respondida: el token se va y la pregunta queda) declara
`sin handle`: un estado dicho, nunca una columna en blanco.

ESTADO POR DEFECTO, PARA QUE NADIE TENGA QUE ABRIR EL DOM. El índice está ABIERTO (no tiene control, no
tiene estado: sus filas están en el DOM al montar). El bloque de contradicciones está ABIERTO (es texto:
strips de veredicto, filas de detalle, los tres topes declarados). La página de findings sigue COLAPSADA
por defecto detrás de su control, que ya lleva su total en el rótulo: es otra población y su detalle es
de ella, así que las filas `findings` del índice apuntan a la SECCIÓN (el `id` de su envoltorio), no a
una fila que no existe mientras esté cerrada. Por eso el defecto de la página no vuelve a ser el defecto
de antes: el índice de arriba ya dice cuántos hay, de qué superficie y de qué tier sin abrir nada.

LO QUE NO SE TOCÓ: `findingCount`, los buckets, `lintReconciliation`, el guard de autocontradicción de
`omittedQuestions` y todo contador. Prueba: el mismo payload con y sin `contradictions` dibuja los
mismos textos de caja, los mismos tiers, el mismo `untieredCount`, un solo contador `MEDIUM`, y
`lintReconciliation` devuelve lo mismo; el índice agrega cero números propios. Los tres topes siguen
siendo tres frases y tres nodos (preguntas, `reported`, página) y no se suman.

EL PIN DE INERCIA, RE-ENCUADRADO Y NO BORRADO. Antes decía «ningún control puede entrar en este
bloque». La regla real es otra: lo que no puede existir es un control que ACTÚE sobre un hallazgo —un
resolve/answer/submit que pretenda que una respuesta continúa una corrida terminada—; navegar al
detalle no es actuar. Nuevo texto: «draws no control that ACTS on a finding: a link to the detail is
allowed, a ruling is not», y su cuerpo exige que todo `button` declare `aria-expanded` + `aria-controls`
(es decir, sea un disclosure puro), que todo `a` apunte dentro del documento (`href="#…"`) y que el
bloque de detalle no tenga `button`, `a` ni `[tabindex]`. ROJO POR MUTACIÓN: un `<button>Resolver esta
contradicción</button>` dentro del bloque pone 3 tests rojos (`offers NO resolve action…`, `keeps the
detail block text-only…`, y el pin nuevo, que falla en `aria-expanded` nulo); un disclosure puro
agregado al índice deja la suite en 160/160.

INVENTARIO DE VACUIDAD, por mutación en una copia de descarte. Quitado el índice entero: 12 tests
nuevos rojos y los 148 previos VERDES, así que ningún pin viejo dependía de la sección nueva. Quitada la
fila de detalle del mensaje en `questions`: rojos «(d) draws the lists the durability arm published…» y
el pin nuevo «POINTS at the detail instead of copying it»; y NOMBRADO UNO QUE PASA POR OTRA RAZÓN:
«(b) draws the question with its `kgf:` id and token…» sigue verde porque busca el mensaje en
`blockText()` y la fila de `reported` cita la misma frase — el defecto es previo a este cambio (una
aserción sobre el bloque entero no puede distinguir dos filas con el mismo mensaje) y queda dicho acá
en vez de tapado. Quitada la misma pieza en `reported`: rojos «(b)» y «(d)». Quitado `data-source`: 3
rojos. Quitado el `sort` por `THREAT_ORDER`: rojo el pin del orden. Ninguna aserción de fila perdió su
nodo: las filas de detalle no se movieron de bloque, y la única fila que cambió de forma (`reported`,
ahora `<li>` propio con `SpacedParts` adentro, por el `id` que el ancla necesita) conserva clase,
`data-testid`, `data-threat` y sus partes.

GATES (sobre el índice del commit): `npx tsc --noEmit` → exit 0; `npx vitest run` → `Test Files 27
passed (27)`, `Tests 824 passed (824)`; `npm run build` → built. Sin push, sin amend, sin stash.

L48 — UN NODO REAL NO ES UN NODO VISIBLE: EL ANCLA ABRE SU SECCIÓN ANTES DE ATERRIZAR, Y LA FILA LO
DICE MIENTRAS ESTÁ CERRADA (base `facf5e1`; `web/src/components/IngestJobView.tsx`,
`web/src/lib/ingest-texts.ts`, `web/src/styles.css`, este documento y la suite).

EL DEFECTO, EN UNA FRASE: real no es visible. La página de findings vive detrás de su control, que
arranca cerrado, y las filas `findings` del índice apuntan al `id` de su ENVOLTORIO. Ese envoltorio está
en el DOM desde el montaje; las filas de adentro, no. Así que el ancla aterrizaba en un nodo real y
vacío: el clic parecía no hacer nada, porque lo que señalaba no estaba en pantalla. El siguiente bug que
iba a reportar el humano era exactamente ése.

LAS DOS MITADES, Y CADA UNA RESPONDE A UN MOMENTO DISTINTO. (1) AL HACER CLIC, el ancla EXPANDE su
sección antes de aterrizar: `revealThroughControl` busca dentro de la sección el control que dice
`aria-expanded="false"` y lo activa con `.click()`. El control es el ÚNICO dueño de «está abierto», así
que activarlo es la única manera de cambiarlo sin abrir una segunda fuente de verdad al lado; un booleano
propio que la sección no lee sería una segunda verdad con un scroll encima. Una fila cuyo detalle ya está
visible no tiene rama propia: el selector no encuentra control cerrado y no hace nada. (2) ANTES DEL
CLIC, la fila DICE que su detalle está en una sección colapsada, con el texto «detalle en una sección
colapsada, el clic la abre», y lo deja de decir en el instante en que la sección se abre: es un ESTADO de
la sección, no una etiqueta de la fila, y una insignia permanente desinformaría tanto como su ausencia.
El marcador se lee del `aria-expanded` del propio control (`useSectionOpen`, con un `MutationObserver`
sobre ese atributo y sin observar `childList`): abrir desde el ancla y abrir desde el botón son el MISMO
evento, y por eso ninguna de las dos rutas puede dejar el marcador mintiendo.

ESCANEABILIDAD, NO TRUNCAMIENTO. `questions[]` está sin tope a propósito: 250 filas HIGH son la
fotografía honesta de un job con 250 preguntas bloqueantes, y esconder filas para que se vea prolijo
escondería lo único que nunca se puede esconder. Así que acá no se recorta NADA — ni `slice`, ni tope, ni
frase de truncamiento, porque no hay truncamiento. La respuesta al largo es: (a) un ENCABEZADO PEGAJOSO
(`position: sticky`, declarado inline para que la suite pueda contradecirlo: jsdom no aplica la hoja
externa y una regla que ningún test puede leer es una regla cuya desaparición nadie notaría) con el
título y el CONTEO ARRIBA —«N filas en el índice, una por hallazgo» más el desglose por superficie
(`questions: N`, `reported: N`, `findings: N`), sólo las superficies que publicaron algo— repetido como
`data-row-count`; (b) UNA sola lista ordenada por `THREAT_ORDER`, con el chip de tier en cada fila y SIN
secciones `HIGH`/`MEDIUM`, que serían un segundo dueño de un hecho de fila. La regla que queda escrita
para el futuro: si algún día se agrega un tope, llega con NÚMERO + CUÁNTOS SE RETUVIERON + FRASE, las
tres juntas, nunca el número solo.

LOS PINS Y SUS ROJOS. Cuatro tests nuevos: (1) clic en una fila `findings` → el control de la sección
declara `aria-expanded="true"` Y el nodo de destino existe y lleva el `data-detail-key` que la fila
declara, y las filas que la puerta ocultaba ya están dibujadas; (2) el marcador está mientras está
cerrada y DESAPARECE al abrir, tanto por el ancla como por el control; (3) una fila con el detalle ya
visible no lleva marcador y el clic igual aterriza; (4) encabezado pegajoso + conteo arriba, con 250
filas que se dibujan 250 (y `data-row-count === 250`), sin frase de truncamiento. Los pins previos del
`ul` único y el encabezado único siguen verdes. ROJOS POR MUTACIÓN, en una copia de descarte: (i) quitado
el `click()` sobre el control, rojos el test (1) y la ruta-ancla del (2); (ii) sacado el `!sectionOpen`
del marcador, rojo el test (2); (iii) `rows.slice(0, 200)`, rojo el test (4). Y en el árbol BASE
(`facf5e1`) con la suite nueva: 3 de los 4 tests nuevos en rojo (el (3) pasa, porque fija el
comportamiento que ya era correcto), 161 previos verdes.

EL CONTRATO DEL DETALLE, DICHO. La fila `findings` matchea la SECCIÓN y no una fila de la página, porque
la página todavía no publica `findingId`: `data-detail-key="findings"` está en el envoltorio y en cada
una de esas filas, y por eso la fila lleva además una `renderKey` propia (`findings:<n>`) — una mitad de
match que se repite no puede hacer de key de React.

GATES (sobre el índice del commit, `git checkout-index -a` a un directorio temporal con
`node_modules` symlinkado): `npx tsc --noEmit` → exit 0; `npx vitest run` → `Test Files 27 passed
(27)`, `Tests 828 passed (828)`; `npm run build` → built (302 modules, `dist/assets`)
escrito. Sin push, sin amend, sin stash.

L49 — EL ANCLA ATA EL CONTROL DE SU SECCIÓN POR IDENTIDAD, NO POR ATRIBUTO, Y UN SEÑUELO LO PRUEBA
(`web/src/components/IngestJobView.tsx`, `web/src/components/dimension-findings.tsx`,
`web/src/components/ingest-lint-view.test.tsx` y este documento).

CORRECCIÓN A L48: el ancla ya NO busca el control con `[aria-expanded="false"]`. Ese selector era una
dependencia de vecinos del DOM que el ancla no posee: cualquier control colapsable que alguien renderice
más adelante dentro de la sección —y lo va a haber— se come el clic, y el síntoma que se reporta es «el
ancla no hace nada», que no nombra ni la fila ni el señuelo. Un selector laxo no falla: elige otra cosa y
se disfraza de enlace muerto. Ahora el ancla resuelve el control por su test id
(`dimensionFindingsToggleTestId`), o sea por la identidad del control y no por un atributo que cualquiera
puede llevar.

SIGUE HABIENDO UNA SOLA FUENTE DE VERDAD, y ahora es literalmente el mismo resolutor: `sectionControl`
busca ese control y lo usan LAS DOS MITADES —`revealThroughControl` lo activa, `useSectionOpen` lee su
`aria-expanded`—, así que no hay un segundo booleano de «está abierto» ni dos selectores que puedan
divergir. «Ya está abierto» sigue siendo un no-op, pero ahora la guarda es el `aria-expanded` DEL PROPIO
CONTROL: activar un control abierto lo cerraría, y un `[aria-expanded="false"]` que no encuentra nada ya
no es lo que decide.

EL TEST ID ES UN CONTRATO ENTRE DOS ARCHIVOS, ASÍ QUE TIENE UNA SOLA CASA. El control lo dibuja
`dimension-findings.tsx` y lo resuelve `IngestJobView.tsx`: un literal en ambos lados sería el mismo
acoplamiento laxo una capa más abajo, sólo que fallaría en RUNTIME, en un clic, en vez de en el
compilador. Se exporta `dimensionFindingsToggleTestId(dimension)` desde el archivo que dibuja el control,
los dos lados la importan, y la declaración dice que renombrarla tiene que romper `tsc` y nunca un clic.

EL TEST DEL SEÑUELO, Y POR QUÉ EXISTE. El fixture mete un `<button aria-expanded="false">` POSTIZO dentro
de la sección, PRIMERO en orden de documento (o sea, es exactamente a quien resuelve el selector viejo), y
afirma las TRES cosas juntas, en el único orden que significa algo: (1) el control de la sección lee
`aria-expanded="true"`, (2) el señuelo sigue en `"false"` —leído de su propio atributo, no de un spy— y
(3) el nodo de detalle de esa fila existe y lleva el `data-detail-key` que la fila declara. La (1) es lo
que convierte la (2) en un hecho en vez de una ausencia: «no se clickeó el señuelo» también pasaría si el
ancla no hubiera clickeado NADA, que es justo el enlace muerto que este arreglo evita. El test existe
porque un selector laxo rompe en silencio y se lee como «el link no anda».

ROJOS POR MUTACIÓN. (i) Vuelto el lookup al selector por atributo
(`section.querySelector('[aria-expanded="false"]')?.click()`, lanzado desde la copia de descarte):
`× clicks the section's own control, not a decoy inside it that also declares aria-expanded` →
`AssertionError: expected 'false' to be 'true'`; restaurado el lookup por identidad, verde otra vez.
(ii) Renombrada la constante en UN solo lado (`dimensionFindingsToggleId` en `dimension-findings.tsx`,
import intacto en `IngestJobView.tsx`): `tsc --noEmit` falla con
`src/components/IngestJobView.tsx(34,29): error TS2724: '"./dimension-findings.tsx"' has no exported
member named 'dimensionFindingsToggleTestId'` — el contrato rompe en el compilador, no en el clic.

LOS PINS PREVIOS SIGUEN VERDES: el ancla expande su sección y aterriza; el marcador desaparece al abrir,
tanto por el ancla como por el control; una fila con el detalle ya visible no lleva marcador y el clic
igual aterriza.

GATES (sobre el índice del commit): `npx tsc --noEmit` → exit 0; `npx vitest run` → `Test Files 27
passed (27)`, `Tests 829 passed (829)`; `npm run build` → built (302 módulos, `dist/assets`). Sin push,
sin amend, sin stash.
