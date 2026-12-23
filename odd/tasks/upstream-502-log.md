# Feature: upstream-502-log

Server-side observability for a non-503 upstream 5xx that becomes `502 ingest_service_error`:
one stable, parseable, single-line stderr record with the upstream status and a truncated,
sanitized, redacted view of the upstream body. The client-visible 502 and the passthrough rule
do not change. Scope: one new api helper, the four throw sites that share the rule, server tests,
this document and the census line.

Status: complete
Branch: feat/log-upstream-502
Created: 2026-12-23
Requester: the Manager (project assignment)

## Specs

S1 (verbatim, the request):

> UNIT CHICA DE OBSERVABILIDAD: loguear server-side el 5xx upstream en la rama 502 ingest_service_error. Base: main 432a33222e5f4f2ce1078f01594cdbe63623a423 (tu worktree ya esta ahi). Sin push, sin amend, checkout primario intacto, nada en llm-wiki-compiler ni core/par/evidence.

> CONTEXTO MEDIDO: server/src/api/contradiction-routes.ts:253 y server/src/api/ingest-routes.ts:420 (variante de una linea) emiten throw new HttpError(502, "ingest_service_error", `the ingest service answered ${upstream.status}`); lint-routes.ts:136 usa el mismo code. La condicion de passthrough es (upstream.status < 500 || upstream.status === 503) -> reenvia body tal cual; otro 5xx (500/502/504) cae en 502 y HOY se descarta el body upstream sin loguear nada.

> DECISION DEL CHIEF: (a) SI — loguear server-side status + body upstream, TRUNCADO y SANEADO; (b) NO — no se propaga el body crudo al usuario: el 502 ingest_service_error y su message quedan EXACTAMENTE iguales, el body de la respuesta al cliente no cambia.

> TAREA:
> 1) Un helper unico (p.ej. en server/src/api/ o donde vivan los helpers de passthrough) que loguee por stderr (console.error) con un prefijo estable y parseable, en UNA linea: el status upstream, el path/metodo de la request upstream si lo tenes a mano, y el body upstream TRUNCADO a un tope fijo (p.ej. 2048 chars, con sufijo "...[truncated N bytes]") y SANEADO: quitar saltos de linea/control chars, y redactar cualquier cosa que parezca credencial (Authorization/Bearer, x-api-key, password, secret, token) reemplazando el valor por [redacted]. Si el body es binario o no-UTF8, loguear solo el length y un marcador.
> 2) Llamar al helper en los tres puntos (contradiction-routes.ts:253, ingest-routes.ts:420, lint-routes.ts:136 si comparte la misma rama; si lint-routes tiene su propio helper, usalo igual).
> 3) NO cambiar: status, code, message, ni el body de la respuesta al cliente; tampoco la condicion de passthrough.
> 4) TESTS server con stub upstream que devuelve 500/502/504 con un body conocido: (i) la respuesta al cliente sigue siendo 502 {error:"ingest_service_error", message:"the ingest service answered 500"} (byte-igual a antes), (ii) el log se emitio con el status y el body truncado/saneado (capturando console.error o el sink que uses), (iii) un body con un secreto conocido (p.ej. "Authorization: Bearer abc123" o "x-api-key: SECRET") sale redactado, (iv) un body largo sale truncado al tope, (v) 503 y 4xx NO loguean (siguen pasando tal cual). RED antes / GREEN despues.
> GATES: cd server && npm run typecheck + node --experimental-strip-types --test test/*.test.ts con paridad de fallos preexistentes contra 432a3322; cd web && npm run typecheck (y npm test si tocaste algo de web, no deberia).
> ODD: nueva feature doc odd/tasks/<slug>.md + linea del censo en server/test/feature-doc.test.ts en el MISMO commit. Si hay doc de la convencion de passthrough (odd/tasks/ingest-operator-controls.md) agregar una entrada de Log nueva documentando el log de observabilidad.
> Reporta: commit(s) 40-char, diff stat, RED/GREEN crudo, counts, y el formato EXACTO de la linea de log (para que el usuario sepa que buscar).

S2 (helper module and API). One new module `server/src/api/upstream-502-log.ts` exports:
`Upstream502Entry { status: number; body: unknown; method?: string; path?: string }`, the pure
`formatUpstream502Line(entry): string` (no I/O), and
`logUpstream502(entry, sink: (line: string) => void = console.error): void`, which emits exactly
one line to the default sink `console.error` (stderr). Serialization and the sink call are both
wrapped so nothing propagates: a throwing sink or an unserializable body can never turn the 502
into a 500. The default sink reads `console.error` at call time so tests can capture it.
`method` and `path` are emitted as `-` when the call site genuinely does not know them; no path is
ever fabricated (the adapter's `UpstreamResponse` is only `{ status, body }`).

S3 (exact log line format). Keys are always present in this order, on ONE physical line:

`[ingest-upstream-502] status=<int> method=<METHOD|-> path=<path|-> bytes=<n> truncated=<true|false> body=<value>`

`bytes` is the length of the serialized body as received, in UTF-16 code units (JavaScript
`String.prototype.length`), BEFORE sanitization, redaction and truncation.
`truncated` is `true` exactly when the body was cut at the cap. `body` is the processed payload
(or `[binary]`). A real captured example line:

`[ingest-upstream-502] status=500 method=- path=- bytes=66 truncated=false body={"error":{"code":"internal_error","message":"boom-from-upstream"}}`

S4 (sanitize / redact / truncate pipeline). In this exact order: (1) serialize —
`typeof body === "string" ? body : JSON.stringify(body)`, and if stringify throws use the literal
`[unserializable]`; (2) binary check (S5); (3) sanitize — replace every C0/C1 control character
(0x00-0x1F, 0x7F-0x9F) with a single space so the emitted line can never contain a newline or
other control character; (4) REDACT THE FULL SANITIZED TEXT, replacing only the secret part with the literal
`[redacted]` according to this CLOSED credential surface (R1-R5). No left word-boundary
requirement anywhere: a key may be preceded by anything, including the escapes `\n`, `\r`, `\t`,
`\"`.
- R1: credential KEY whose NAME contains (case-insensitive) one of `token`, `secret`,
  `password`, `passwd`, `api-key`, `api_key`, `apikey`, `authorization`, `credential`, `auth`,
  `cookie`, `session`. Accepted shapes: `key: value`, `key = value`, `"key":"value"`,
  `"key": "value"`, `\"key\":\"value\"`, `key=value`. The value may be quoted or unquoted;
  an unquoted value runs to the next terminator — `"`, `,`, `;`, `}`, `&`, a backslash escape, or
  end of text (so `password: correct horse` redacts the whole tail and `?token=abc&user=bob` keeps
  `user=bob`). A bracketed/array/object value (`key:[...]`, `"key":{...}`, `"key":[...]`) is
  replaced whole with `[redacted]`.
- R2: Authorization scheme values (`Authorization: Bearer abc`, `authorization: bearer abc`,
  `Authorization: Basic dXNlcjpwYXNz`, `Authorization: Token abc`) keep the scheme word and redact
  everything that follows it, to the same terminators as R1.
- R3: bare `Bearer <x>` becomes `Bearer [redacted]` when `<x>` matches
  `[A-Za-z0-9._~+/=-]{6,}` (length/alphabet only, no non-letter requirement; `the Bearer of bad
  news` stays byte-identical because `of` is 2 characters).
- R4: bare JWT `eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]*` becomes `[redacted]`.
- R5: URL userinfo `(scheme)://user:pass@` becomes `scheme://[redacted]@`.

A body with NO secret is logged UNCHANGED, with no false-positive mangling of ordinary words;
(5) truncate the redacted
text to 2048 characters (redaction before truncation means no partial secret can survive at the
boundary); (6) if truncation happened append the suffix `...[truncated N bytes]` where N is the
length of the sanitized serialized body minus 2048.

S5 (binary handling and the measured limitation). True byte-level detection is not available at
the route layer: `parseBody` in `server/src/ingest/client.ts` JSON-parses the upstream answer and
wraps non-JSON text as `{error:{code:"invalid_upstream_body", message: text.slice(0,500)}}`, and
`UpstreamResponse` is `{ status, body }` already parsed. Binary is therefore detected on the
serialized string: it contains U+FFFD (the replacement character `response.text()` produces for
non-UTF8 bytes) OR more than 10% of its first 512 characters are C0 control characters other than
tab/newline/CR. A binary body emits `bytes=<serialized length> truncated=false body=[binary]` and
nothing else of the payload. This is a measured limitation, not an implied capability.

S6 (the four wired sites, and what must NOT change). `logUpstream502(...)` is called immediately
before each of the four `throw new HttpError(502, "ingest_service_error", ...)` sites:
`server/src/api/contradiction-routes.ts` (forward closure), `server/src/api/ingest-routes.ts`
(two copies of the same branch: the `forward()` closure for reads/delete/retry/get-job and the
`POST /ingest/jobs` create path), and `server/src/api/lint-routes.ts` (its own deliberately
duplicated copy). The helper is called ONLY on the branch that throws the 502, never on the
passthrough branch. `server/src/api/document-retraction.ts` is left untouched (out of scope; its
502 sites are a separate follow-up). Nothing else changes: status 502, code
`ingest_service_error`, the message template `the ingest service answered ${upstream.status}`,
the response body, the passthrough condition `upstream.status < 500 || upstream.status === 503`,
and the unreachable-service mapping (`ingest_service_<timeout|network>`) all stay exactly as they
were.

S7 (tests). `server/test/upstream-502-log.test.ts` (node:test), modeled on the repo's route-test
idiom: a real `node:http` stub upstream on port 0 with a mutable `{status, text/bytes}`, the real
routers via `createRouter` + `register*Routes` with a real `IngestClient`, listening on
`127.0.0.1:0`, and `console.error` captured/restored in a `finally`. It covers: (i) upstream
500/502/504 -> client gets exactly 502 with byte-identical body `{"error":"ingest_service_error","message":"the ingest service answered <status>"}`;
(ii) exactly one log line with the full stable shape and known body; (iii) known secrets logged
redacted with `abc123`/`SECRET` absent; (iv) a body over 2048 chars truncated with `truncated=true`,
the exact `...[truncated N bytes]` suffix and a bounded body portion; (v) 503 and 4xx emit zero
log lines and pass the upstream body through byte for byte; (vi) non-UTF8 body logs
`body=[binary]` with the byte count only; (vii) newlines/tabs log on one line with no control
characters; (viii) each of the four wired sites emits the line; (ix) a throwing sink still yields
the 502 response; (x) the pure formatter's truncation/redaction/binary/sanitization rules directly.

S8 (documentation and census). This feature document is created with the repo's shape (header,
`## Specs`, `## Tasks`, `## Log`); `"upstream-502-log.md"` is added in sorted position to the
declared census literal in `server/test/feature-doc.test.ts` (no other assertion touched); one
new `L#` entry is appended at the end of `odd/tasks/ingest-operator-controls.md` documenting the
observability log, its exact line format, truncation and redaction, the unchanged client-visible
502 and passthrough rule, and a pointer to this document. No `README.md` or `web/**` change.

S9 (gates and baseline parity). `cd server && npm run typecheck` exits 0; the focused test is
observed RED before implementation and GREEN after; the full server suite adds zero new failures
against baseline 432a3322. Parity is qualitative rather than a universal fail/skip count,
because those counts are environment-dependent (Postgres/pi-mcp availability and AGENTS.md
presence). The six environment-stable pre-existing failure names are: feature-doc-citations
"every citation in the feature document resolves to a real, non-empty line"; feature-doc
"chat-mermaid-codeblocks.md: the rows and the header agree about what is pending"; feature-doc
"every task-shaped table is evaluated, so a new shape cannot slip in unread"; feature-doc
"every feature document satisfies the structural rules it is subject to"; feature-doc "the
declared legacy exemption is exactly the corpus, in both directions"; turn-error-reporting "a
turn whose model step throws reports the real message". `no-dev-surface` ("no AGENTS.md content
reaches the system prompt") is environment-dependent: it fails in this worktree where AGENTS.md
is present and passes on a clean verifier copy. Measured in this worktree with deps present the
full server suite is `# tests 711, # pass 633, # fail 7, # skipped 71` (independent verifiers
measured a clean 432a3322 copy at `# tests 682, # pass 585, # fail 6, # skipped 91`, with the
same six stable names and `no-dev-surface` passing); no specific fail count is claimed as
universal. `cd web && npm run typecheck` exits 0; `git status --short` shows only the authorized
paths.

## Tasks

| ID | Task | Spec | Route | Commit |
| --- | --- | --- | --- | --- |
| T1 | Helper module `server/src/api/upstream-502-log.ts`: entry type, pure formatter, safe `logUpstream502` sink | S2-S5 | gentle-ai-worker | 885f4cf7adfbb21e93628d69c70b3a32c121a42d |
| T2 | Wire the four 502 throw sites (contradiction-routes, two in ingest-routes, lint-routes) without changing response or passthrough | S6 | gentle-ai-worker | 885f4cf7adfbb21e93628d69c70b3a32c121a42d |
| T3 | Route-level and pure tests in `server/test/upstream-502-log.test.ts` (RED before, GREEN after) | S7 | gentle-ai-worker | 885f4cf7adfbb21e93628d69c70b3a32c121a42d |
| T4 | Feature document, census line in `server/test/feature-doc.test.ts`, and the appended `ingest-operator-controls.md` log entry | S8-S9 | gentle-ai-worker | 885f4cf7adfbb21e93628d69c70b3a32c121a42d |

## Log

L1 (verbatim, the request):

> UNIT CHICA DE OBSERVABILIDAD: loguear server-side el 5xx upstream en la rama 502 ingest_service_error. Base: main 432a33222e5f4f2ce1078f01594cdbe63623a423 (tu worktree ya esta ahi). Sin push, sin amend, checkout primario intacto, nada en llm-wiki-compiler ni core/par/evidence.

> CONTEXTO MEDIDO: server/src/api/contradiction-routes.ts:253 y server/src/api/ingest-routes.ts:420 (variante de una linea) emiten throw new HttpError(502, "ingest_service_error", `the ingest service answered ${upstream.status}`); lint-routes.ts:136 usa el mismo code. La condicion de passthrough es (upstream.status < 500 || upstream.status === 503) -> reenvia body tal cual; otro 5xx (500/502/504) cae en 502 y HOY se descarta el body upstream sin loguear nada.

> DECISION DEL CHIEF: (a) SI — loguear server-side status + body upstream, TRUNCADO y SANEADO; (b) NO — no se propaga el body crudo al usuario: el 502 ingest_service_error y su message quedan EXACTAMENTE iguales, el body de la respuesta al cliente no cambia.

> TAREA:
> 1) Un helper unico (p.ej. en server/src/api/ o donde vivan los helpers de passthrough) que loguee por stderr (console.error) con un prefijo estable y parseable, en UNA linea: el status upstream, el path/metodo de la request upstream si lo tenes a mano, y el body upstream TRUNCADO a un tope fijo (p.ej. 2048 chars, con sufijo "...[truncated N bytes]") y SANEADO: quitar saltos de linea/control chars, y redactar cualquier cosa que parezca credencial (Authorization/Bearer, x-api-key, password, secret, token) reemplazando el valor por [redacted]. Si el body es binario o no-UTF8, loguear solo el length y un marcador.
> 2) Llamar al helper en los tres puntos (contradiction-routes.ts:253, ingest-routes.ts:420, lint-routes.ts:136 si comparte la misma rama; si lint-routes tiene su propio helper, usalo igual).
> 3) NO cambiar: status, code, message, ni el body de la respuesta al cliente; tampoco la condicion de passthrough.
> 4) TESTS server con stub upstream que devuelve 500/502/504 con un body conocido: (i) la respuesta al cliente sigue siendo 502 {error:"ingest_service_error", message:"the ingest service answered 500"} (byte-igual a antes), (ii) el log se emitio con el status y el body truncado/saneado (capturando console.error o el sink que uses), (iii) un body con un secreto conocido (p.ej. "Authorization: Bearer abc123" o "x-api-key: SECRET") sale redactado, (iv) un body largo sale truncado al tope, (v) 503 y 4xx NO loguean (siguen pasando tal cual). RED antes / GREEN despues.
> GATES: cd server && npm run typecheck + node --experimental-strip-types --test test/*.test.ts con paridad de fallos preexistentes contra 432a3322; cd web && npm run typecheck (y npm test si tocaste algo de web, no deberia).
> ODD: nueva feature doc odd/tasks/<slug>.md + linea del censo en server/test/feature-doc.test.ts en el MISMO commit. Si hay doc de la convencion de passthrough (odd/tasks/ingest-operator-controls.md) agregar una entrada de Log nueva documentando el log de observabilidad.
> Reporta: commit(s) 40-char, diff stat, RED/GREEN crudo, counts, y el formato EXACTO de la linea de log (para que el usuario sepa que buscar).

L2 (decisions: sink, adapter contract, wired sites).

- **Sink.** The requester asked for stderr (`console.error`), so `logUpstream502` defaults to
  `console.error`. That diverges from this repo's existing structured `Logger`, which writes one
  JSON object per line to **stdout** (`server/src/log.ts:22,58-64`). The divergence is recorded
  here and flagged for a later route through `Logger`; the helper takes an injectable `sink` so
  that migration stays mechanical and the tests can capture the default.
- **Adapter contract unchanged.** `UpstreamResponse` is `{ status, body }` and `parseBody` already
  parsed the answer (or wrapped non-JSON text as `{error:{code:"invalid_upstream_body", message:
  text.slice(0,500)}}`). No field was added to the adapter contract, so truncation and binary
  detection operate on what is actually held at the route layer. That is a measured limitation
  (S5), not an implied capability.
- **Four wired sites, not three.** The requester named three sites; `ingest-routes.ts` carries
  two copies of the same throw branch — the `forward()` closure for reads/delete/retry/get-job and
  the `POST /ingest/jobs` create path — so all four are wired and each is pinned by a test.
  `server/src/api/document-retraction.ts` (its own 502 site near line 255) is left untouched as
  out of scope; its 502 sites are a separate follow-up.

L3 (gaps, proof record, closure of T1-T4).

Gaps found while implementing, named rather than papered over: there was no existing convention in
this repository for **value-level** redaction inside a free-form string (`Logger.redact` matches
key NAMES and states that values are the caller's responsibility), and no convention for capturing
`console.*` in server tests (this test file replaces `console.error` temporarily and restores it
in a `finally`).

Proof record: `server/test/upstream-502-log.test.ts` was observed RED before the helper existed
(module resolution failure for `src/api/upstream-502-log.ts`) and GREEN after (16/16), and
`cd server && npm run typecheck` exits 0. This work unit closes T1, T2, T3 and T4 with
the close-out commit recorded in L6; no commit was created in that round.

L4 (fix round: independent verifier BLOCKER on credentials; redaction before truncation and
substring key matching).

The independent verifier returned a BLOCKER on risk item 2 and observed four leak shapes plus one
false positive in the first implementation: `{"access_token": "abc"}` logged verbatim;
`{"error":{"headers":{"authorization":"Basic dXNlcjpwYXNz"}}}` and
`{"error":{"headers":{"x-api-key":"SECRET"}}}` logged verbatim; a body cut at the 2048
boundary (`"a".repeat(2030) + '"password": "hunter2"'`) left the partial secret `hunte`; the
adapter's escaped wrapper
`{"error":{"code":"invalid_upstream_body","message":"oops \"password\":\"hunter2\" trailing"}}`
logged verbatim; and secret-free prose `the Bearer of bad news` was mangled to
`the Bearer [redacted] bad news`.

Three causes: (a) the JSON-quoted key regex matched only an exact key list, so substring keys
like `access_token` escaped; (b) the named key:value regex required `:`/`=` directly after a bare
word, so quoted JSON headers (`"authorization":"..."`, `"x-api-key":"..."`) escaped and the
backslash-escaped quotes inside the adapter wrapper were not matched; (c) truncation ran before
redaction, cutting through a credential value at the boundary. In addition the bare `Bearer <x>`
rule accepted any token, mangling ordinary prose.

Fix: the pipeline order is now serialize -> binary check -> sanitize -> REDACT THE FULL SANITIZED
TEXT -> truncate to 2048 -> append `...[truncated N bytes]` (N still the sanitized serialized
length minus 2048). Credential keys match by substring (`token`, `secret`, `password`, `passwd`,
`api-key`, `api_key`, `apikey`, `authorization`, `credential`, `auth`) across plain JSON pairs,
backslash-escaped JSON pairs, unquoted `key: value` / `key=value`, Authorization scheme values
and bare `Bearer <token>`; a bare `Bearer <token>` is redacted only when the token has length >= 6
and at least one digit or one of `- _ . + / =`. S3 now states that `bytes` is the serialized
length in UTF-16 code units.

Re-run evidence: the new tests were observed RED on the previous implementation (3 new subtests
failing: the JSON/escaped credential shapes, the 2048 boundary partial-secret case, and the
Bearer prose false positive) and GREEN after the fix (20/20 in
`server/test/upstream-502-log.test.ts`), `cd server && npm run typecheck` exits 0, and the full
server suite has the same seven pre-existing failures with zero new ones. This work unit still
closes T1-T4 in the work-unit commit recorded in L6; no commit was created in that round.

L5 (second fix round: independent verifier BLOCKER on the credential surface; closed R1-R5 rules).

Round-2 verification found three more leaks in the round-1 implementation: (1) the left `\b`
boundary before `(?:proxy-)?authorization` failed when the key followed the adapter's literal `\n`
escape (`\nAuthorization: Bearer abc123\nmore`), and the generic key rule then captured
`nAuthorization` and redacted only the scheme word, letting the token survive; (2) array/object
values of a credential key (`{"authorization":["Basic dXNlcjpwYXNz"]}`,
`{"authorization":["Bearer abc"]}`) were logged verbatim; (3) an unquoted multi-word value
leaked its tail (`password: correct horse` -> `password: [redacted] horse`).

Fix: the redaction surface is now CLOSED and declared in S4 (R1-R5). No left word-boundary
requirement anywhere; credential key names match by substring including `cookie` and `session`;
quoted, escaped-quoted, bracketed/array/object and unquoted values are handled with the declared
terminators (`"`, `,`, `;`, `}`, `&`, a backslash escape, end of text); Authorization keeps its
scheme word; bare `Bearer <x>` is length/alphabet-based (`[A-Za-z0-9._~+/=-]{6,}`, no non-letter
requirement); bare JWT and URL userinfo have their own rules. The pipeline order (sanitize ->
redact full -> truncate) and every other line-format rule are unchanged.

Re-run evidence: the six new tests were observed RED on the previous implementation (`# tests
26, # pass 20, # fail 6`: escaped-newline Authorization leaks, array/value and multi-word
password leaks, bare JWT, URL userinfo, and cookie/session/Bearer/query-token shapes) and GREEN
after the fix (`server/test/upstream-502-log.test.ts` 26/26, `cd server && npm run typecheck` exit
0). `the Bearer of bad news` remains byte-identical. This work unit still closes T1-T4 in the
work-unit commit recorded in L6; no commit was created in that round.

Round-3 verification returned PASS (no blocker) and supplied one durable regression test for the
closed R1-R5 surface and clean-prose byte-identity, now added to
`server/test/upstream-502-log.test.ts` (focused file 27/27, `cd server && npm run typecheck` exit
0). Documentation correction on gate parity: fail/skip counts are environment-dependent
(Postgres/pi-mcp availability and AGENTS.md presence) and are not claimed as universal. The six
environment-stable pre-existing failure names are feature-doc-citations "every citation in the
feature document resolves to a real, non-empty line"; feature-doc "chat-mermaid-codeblocks.md:
the rows and the header agree about what is pending"; feature-doc "every task-shaped table is
evaluated, so a new shape cannot slip in unread"; feature-doc "every feature document satisfies
the structural rules it is subject to"; feature-doc "the declared legacy exemption is exactly
the corpus, in both directions"; turn-error-reporting "a turn whose model step throws reports
the real message". `no-dev-surface` ("no AGENTS.md content reaches the system prompt") is
environment-dependent (fails in this worktree with AGENTS.md present; passes in a clean verifier
copy). Measured in this worktree with deps present: `# tests 711, # pass 633, # fail 7, # skipped
71`; independent verifiers measured a clean 432a3322 copy at `# tests 682, # pass 585, # fail 6,
# skipped 91` with the same six stable names. This supersedes the earlier `682/604/7/71`
baseline wording; T1-T4 were still open at that point and no commit was created in that round.

L6 (close-out: work unit committed as `885f4cf7adfbb21e93628d69c70b3a32c121a42d`).

All four tasks (T1-T4) were delivered in the single work-unit commit
`885f4cf7adfbb21e93628d69c70b3a32c121a42d`: the helper module and never-throwing sink (T1), the
four wired 502 throw sites (T2), the route-level and pure tests (T3), and the feature document,
census line and `odd/tasks/ingest-operator-controls.md` log entry (T4).

Verifier verdicts in sequence: round 1 BLOCKER on risk item 2 with four credential leak shapes
(JSON `access_token` key, JSON `authorization`/`x-api-key` header values, a partial secret cut
at the 2048 truncation boundary, and JSON-escaped quotes inside the adapter's
`invalid_upstream_body` wrapper) plus the `the Bearer of bad news` false positive; round 2
BLOCKER on the same risk item with the escaped-newline `\nAuthorization` leak, array/object
values of credential keys logged verbatim, and a multi-word unquoted password tail leak; round 3
PASS (no blocker) with no leak inside the declared closed R1-R5 credential surface.

Gate results observed at close-out: `cd server && npm run typecheck` exit 0;
`node --experimental-strip-types --test test/upstream-502-log.test.ts` 27 tests / 27 pass /
0 fail; `node --experimental-strip-types --test test/*.test.ts` 711 tests / 633 pass / 7 fail /
71 skipped with the same seven pre-existing failing names (feature-doc-citations "every citation
in the feature document resolves to a real, non-empty line"; feature-doc
"chat-mermaid-codeblocks.md: the rows and the header agree about what is pending"; feature-doc
"every task-shaped table is evaluated, so a new shape cannot slip in unread"; feature-doc
"every feature document satisfies the structural rules it is subject to"; feature-doc "the
declared legacy exemption is exactly the corpus, in both directions"; `no-dev-surface` "no
AGENTS.md content reaches the system prompt" is environment-dependent and passed in the
verifiers' environment, where the counts were 682/585/6/91 with the same six other names;
turn-error-reporting "a turn whose model step throws reports the real message");
`cd web && npm run typecheck` exit 0; `git status --short` was clean after the commit (this
close-out edit is the only working-tree change).

The FAILED/PENDING items are exactly those pre-existing suite failures and nothing from this
work unit; all four tasks are complete at the commit above.
