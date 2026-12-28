# Feature: refuted-resolve-contract

Make the AgentDocumentor BFF accept and forward the provider's seventh resolve verdict, `refuted`, end to end: BFF enum, conditional body validation, ingest client types and forwarding, plus tests that pin the new status, the upstream refusals and the web/BFF enum parity so the desync cannot recur.

Status: done
Branch: fix/refuted-resolve-contract
Created: 2026-12-28
Requester: Manager (project assignment, branch fix/refuted-resolve-contract off main 1662fd6a175b913d6251a583eb62ecac4aa11470)

## Specs

S1 (BFF resolve endpoint, `server/src/api/contradiction-routes.ts`). `RESOLVE_STATUSES` gains `"refuted"` and is exported for the parity test. Body validation is conditional: for `status === "refuted"`, `reason` and `actor` are required non-blank strings and `refutedBy` is an optional array of strings; for the other six statuses the behaviour is IDENTICAL to today (only `{status}` forwarded, unknown keys dropped as pinned today). The forwarded body is `{status, reason?, actor?, refutedBy?}` with conditional spread (never `key: undefined`). Upstream refusals keep the provider's published HTTP status and body: `forward()` already sends 4xx bodies verbatim and 200 bare, so no re-mapping layer is added. The 200 response to the web carries `refutedRelationshipIds` and every other provider key without breaking existing keys. Local BFF errors follow the existing convention `HttpError(status, "invalid_<snake_case wire key>", message)`: `invalid_status`, `invalid_reason`, `invalid_actor`, `invalid_refuted_by`.

S2 (ingest client, `server/src/ingest/client.ts`). `ContradictionResolveStatus` gains `"refuted"`; `ResolveContradictionInput` gains `reason?: string`, `actor?: string`, `refutedBy?: readonly string[]`; `resolveContradiction` sends `{status, reason?, actor?, refutedBy?}` with conditional spread; the comments that say "six literals" / "`status` ALONE" are updated so the file's prose matches its type.

S3 (provider contract, copied verbatim from llm-wiki-compiler @ e4ae36f7b39c03f61d9527da604f8c6f5cdb4d55 — full quotes in "## Provider contract"). The provider exposes `POST /stacks/:stackId/contradictions/:findingId/resolve` with seven `RESOLUTION_STATUSES` (the seventh is `"refuted"`); the body is `{status, reason?, actor?, refutedBy?}`; `reason` and `actor` must be non-blank only when `status === "refuted"`; `refutedBy` is an optional array of strings; domain refusals are 422 `not_an_affected_relationship` / `refuted_by_required` and 409 `no_refutable_claim` / `already_resolved` with `{ detail: "<sentence containing the code>" }`; the 200 payload keys are `outcome, findingId, status, reason, resolvedAt, message, refutedRelationshipIds`.

S4 (server tests, `server/test/contradiction-actions.test.ts`). Test-first: updated enum + local rejections (invalid status, missing/blank reason, missing/blank actor, malformed refutedBy) + `refuted` with and without `refutedBy` (exact forwarded body) + upstream refusals preserved (422 `not_an_affected_relationship` / `refuted_by_required`, 409 `no_refutable_claim` / `already_resolved`, 404 `stack_not_found` / `finding_not_found`) + real flow POST `{status:"refuted",reason,actor}` -> BFF -> mock upstream -> 200 whose body carries `refutedRelationshipIds` and the remaining provider keys.

S5 (enum parity contract test). Compares web `CONTRADICTION_RESOLVE_STATUSES` (`web/src/lib/contradictions.ts`) against the BFF `RESOLVE_STATUSES` (exported from `server/src/api/contradiction-routes.ts`). Placement: server-side test reading the web file with `CI_REPO_ROOT ?? join(dirname(fileURLToPath(import.meta.url)), "..", "..")` + `existsSync` skip, the repo's established cross-tree contract pattern (`server/test/feature-doc.test.ts:30-33`). Rationale: there is no root workspace, and the web CI image is built from `./web` only (`web/Dockerfile:3-26`, `scripts/ci.sh:117,161`) while server tests get the whole checkout mounted (`scripts/ci.sh:147-156`); a web test reading `server/` would fail in CI, and a cross-package TS import contradicts the two-independent-packages layout.

S6 (web tests, `web/src/components/contradiction-actions.test.tsx`). The write stub validates the BFF enum before dispatching writes: an out-of-enum `status` on `/contradictions/<id>/resolve` answers 400 `{error:"invalid_status", message:...}` mirroring the BFF, and the guard is extracted into a pure function asserted directly. Plus a web-side refuted flow test (POST `{status:"refuted",reason,actor}` reaches the transport and the surface handles a response carrying `refutedRelationshipIds`). The web source needs no logic change (it already enumerates `refuted` and sends `reason`/`actor`/`refutedBy`); if the constant carries a provisional marker comment, only that comment is updated.

S7 (prohibited surfaces). Do not touch `lintStackKg`, the `GET /stacks/:id/contradictions` passthrough shape, `isNonActionableStatus`, `hasHigh`, or anything already green. Nothing in llm-wiki-compiler nor in test-wiki-agent/pairs/evidence.

S8 (gates). `cd server && npm run typecheck` + the focused test file + the full suite with failing-test-name parity vs 1662fd6a175b913d6251a583eb62ecac4aa11470; `cd web && npm test` twice (baseline 35 files / 1229 pass / 0 fail) + `cd web && npm run typecheck`. Local `node_modules` symlinks to the primary checkout are ignored and declared, since neither package has `node_modules` in this worktree.

S9 (ODD). New feature document `odd/tasks/refuted-resolve-contract.md` + its census line in `server/test/feature-doc.test.ts` in the SAME commit + a `## Pair` section (consumer; provider llm-wiki-compiler e4ae36f7 already publishes refuted with reason/actor/refutedBy, refusals and refutedRelationshipIds) + close-out with the real SHAs.

S10 (conventions selected). Mandatory skill `/home/urgosxd/.pi/agent/skills/agentdocumentor-context/SKILL.md`; `engineering-architecture` reviewed and excluded (no layer/pattern decision open). Local error shape `{error, message}` via `HttpError`; code naming `invalid_<snake_case wire key>`; upstream pass-through via `forward()` with no re-mapping; 200 forwarded bare; conditional spread for optional keys (`exactOptionalPropertyTypes`); server-side file-reading contract test; the web stub validates the imported web constant whose parity S5 pins.

## Tasks

| ID | Task | Spec | Route | Commit |
| --- | --- | --- | --- | --- |
| T1 | Create the feature document and add its census line | S3, S9 | gentle-ai-worker | 131abd43e6d27ea10280d0fbfdf9dfddf77d6baa |
| T2 | Server fix: BFF enum, conditional validation, forwarding, ingest client types, server tests and enum parity contract test | S1, S2, S3, S4, S5 | gentle-ai-worker | c250dc10fe349d87f1a2a2b9a5cbb2eae7de8d99 |
| T3 | Web tests: stub enum guard and refuted flow test | S6 | gentle-ai-worker | 0caaf148b610232ffb92bd1105316f9d7b31becc |
| T4 | Gates verification and close-out with real SHAs | S7, S8, S9 | gentle-ai-verify + gentle-ai-worker | this commit |

## Provider contract

Verbatim, from /home/urgosxd/Desktop/ofk/llm-wiki-compiler @ e4ae36f7b39c03f61d9527da604f8c6f5cdb4d55 (read-only verification, no edits there). Actual files sit under `packages/llmwiki-kg/ts/src/`.

- Route: `POST /stacks/:stackId/contradictions/:findingId/resolve` — `packages/llmwiki-kg/ts/src/routes/stacks-contradictions.ts:157-200` (handler `resolveStackContradiction` `:170-200`).
- Statuses (`packages/llmwiki-kg/ts/src/core/lint/contradiction-store.ts:170-178`):

```ts
export const RESOLUTION_STATUSES = [
  "keep_both",
  "mark_disputed",
  "supersede",
  "reject_claim",
  "request_more_evidence",
  "human_review",
  "refuted",
] as const;
```

- Body schema (`packages/llmwiki-kg/ts/src/routes/stacks-contradictions.ts:90-101`):

```ts
const ResolutionBody = z
  .object({
    status: z.enum(RESOLUTION_STATUSES),
    reason: z.string().optional(),
    actor: z.string().optional(),
    refutedBy: z.array(z.string()).optional(),
  })
  .superRefine((body, ctx) => {
    if (body.status !== "refuted") return;
    nonBlankText("reason", body.reason, ctx);
    nonBlankText("actor", body.actor, ctx);
  });
```

- `nonBlankText` (`packages/llmwiki-kg/ts/src/routes/stacks-contradictions.ts:84-88`):

```ts
const nonBlankText = (field: string, value: string | undefined, ctx: z.RefinementCtx): void => {
  if (value === undefined || value.trim() === "") {
    ctx.addIssue({ code: "custom", path: [field], message: `${field} must not be blank` });
  }
};
```

- Handler forwarding (`packages/llmwiki-kg/ts/src/routes/stacks-contradictions.ts:188-195`):

```ts
const args: Record<string, unknown> = {
  stackId,
  findingId: findingId.value,
  status: body.status,
};
if (body.reason !== undefined) args["reason"] = body.reason;
if (body.actor !== undefined) args["actor"] = body.actor;
if (body.refutedBy !== undefined) args["refutedBy"] = body.refutedBy;
```

- Success 200 body keys (`packages/llmwiki-kg/ts/src/mcp/resolve-contradiction.ts:98-112`, test `stacks-contradictions-resolve.test.ts:142-150`): `outcome`, `findingId`, `status`, `reason`, `resolvedAt`, `message`, `refutedRelationshipIds`.
- Refusal answer (`packages/llmwiki-kg/ts/src/routes/contradiction-block-shared.ts:97-107`): `sendResolutionAnswer` maps `payload.reason` to a status via `refusalStatus` and answers `apiError(status, payload.message)`, i.e. `{ detail: "<message sentence containing the reason code>" }`; there is no separate `code` field.
- Refusals: invalid body (status outside the enum; refuted missing/blank `reason` or `actor`; malformed `refutedBy`) → 422 FastAPI detail referencing `["body", field]` (`stacks-contradictions-resolve.test.ts:199-206, 233-257, 259-265`); 422 `not_an_affected_relationship` (`stacks-contradictions-refute.test.ts:345-350`); 422 `refuted_by_required` (`:295-298`); 409 `no_refutable_claim` (`:383-386`); 409 `already_resolved` = `Finding '<id>' is already resolved as <status>` (`stacks-contradictions-resolve.test.ts:172-175, 218-222`); 404 stack/finding not found.

## Pair

- Role: consumer (AgentDocumentor BFF consumes the provider's resolve contract).
- Provider: llm-wiki-compiler @ e4ae36f7b39c03f61d9527da604f8c6f5cdb4d55 already publishes `"refuted"` with `reason`, `actor` and optional `refutedBy`, its refusals (422 `not_an_affected_relationship` / `refuted_by_required`, 409 `no_refutable_claim` / `already_resolved`, 404 not-found, 422 body validation) with `{ detail: <message> }` bodies, and `refutedRelationshipIds` in the 200 payload.
- This branch only changes AgentDocumentor. Nothing is edited in llm-wiki-compiler nor in test-wiki-agent/pairs/evidence.
- Divergences from the pre-existing assumptions, recorded for the record: provider files live under `packages/llmwiki-kg/ts/src/` (not `core/lint/` and `routes/` at repo root); the HTTP refusal body is `{ detail: "<sentence containing the code>" }` rather than `{code, message}`; the provider answers 422 (not 400) for a status outside its enum; `no_refutable_claim` is 409.

## Log

L1 (requester request, verbatim):

```text
IMPLEMENTAR FIX (Opcion A: el provider SI tiene 'refuted' en su contrato de resolve) en AgentDocumentor, rama nueva off main 1662fd6a175b913d6251a583eb62ecac4aa11470 (tu worktree ya ahi). Sin push, sin amend, checkout primario intacto.

PASO 0 OBLIGATORIO (read-only en el otro repo): verificar el contrato exacto del provider en /home/urgosxd/Desktop/ofk/llm-wiki-compiler (main e4ae36f7b39c03f61d9527da604f8c6f5cdb4d55) leyendo core/lint/contradiction-store.ts, routes/stacks-contradictions.ts, core/lint/contradiction-refutation.ts y docs del contrato (docs/kg-mcp.md / findings). COPIAR sin inventar: literal del status, keys aceptadas del body (status, reason?, actor?, refutedBy?), que es obligatorio para refuted, validaciones y refusals con sus codigos y HTTP (422 not_an_affected_relationship / refuted_by_required, 409 no_refutable_claim / already_resolved, otros), y keys de la respuesta (refutedRelationshipIds y el resto). Si algo difiere de lo que asumimos, reportalo y adaptate al provider. NO edites nada en llm-wiki-compiler.

CONTEXTO MEDIDO (bug vivo confirmado): web/src/lib/contradictions.ts:69-77 CONTRADICTION_RESOLVE_STATUSES = 6 + "refuted" PROVISIONAL; contradiction-actions.tsx:416-468 submitRefute manda POST .../contradictions/:findingId/resolve con {status:"refuted", reason, actor, refutedBy?}; el BFF server/src/api/contradiction-routes.ts:211-218 tiene RESOLVE_STATUSES con solo 6 y :391 requireEnumField(... "invalid_status") -> 400 invalid_status antes del forward (:393). ResolveContradictionInput en server/src/ingest/client.ts:153-156 declara solo status; el enum del cliente ingest (:144-151) son los 6; el forwarding (:544-554) manda solo {status}. Los tests web usan un stub que no valida el enum (por eso no se detecto).

ALCANCE MINIMO:
1) server/src/api/contradiction-routes.ts: RESOLVE_STATUSES + "refuted"; validacion CONDICIONAL del body (para status === "refuted": reason y actor requeridos no-blank, refutedBy opcional array de strings; para los otros 6 el comportamiento actual IDENTICO); forward de {status, reason?, actor?, refutedBy?}; mapear los refusals del upstream a los HTTP publicados conservando el codigo/mensaje del provider (422/409/404/200 y los que el provider publique); respuesta hacia la web con refutedRelationshipIds y lo que devuelva el provider SIN romper las keys actuales. Errores locales del BFF con sus codigos coherentes con la convencion existente (invalid_status, invalid_reason, invalid_actor, invalid_refuted_by si hace falta).
2) server/src/ingest/client.ts: ContradictionResolveStatus (+refuted), ResolveContradictionInput con reason?/actor?/refutedBy?, y el body forwardeado en resolveContradiction (:544-554).
3) TESTS (test-first, RED antes / GREEN despues):
   · server/test/contradiction-actions.test.ts: enum actualizado + rechazos + caso refuted con y sin refutedBy + refusals del upstream.
   · el stub web (web/src/components/contradiction-actions.test.tsx) debe VALIDAR el enum del BFF (un status fuera del enum del server falla en el stub) para que este desacople no pueda repetirse; test de contrato que compare CONTRADICTION_RESOLVE_STATUSES (web) contra el enum del BFF (server) — si requiere importar de un lado al otro, usar la forma que ya use el repo para constantes compartidas o un test que lea el archivo; explicar la eleccion.
   · test del flujo web real: POST {status:"refuted",reason,actor} -> BFF -> mock upstream -> 200, con la respuesta llevando refutedRelationshipIds.
4) PROHIBIDO tocar: lintStackKg (api.ts:1055-1059), la forma del GET /stacks/:id/contradictions (passthrough), isNonActionableStatus, hasHigh, y todo lo que ya esta verde. Nada en llm-wiki-compiler ni en test-wiki-agent/pairs/evidence.
GATES: cd server && npm run typecheck + focales + suite completa con PARIDAD de nombres de fallo vs 1662fd6a; cd web && npm test x2 (baseline actual 35 files / 1229 pass / 0 fail) + npm run typecheck. Si falta node_modules, symlink local ignorado y declaralo.
ODD: feature doc nueva odd/tasks/<slug>.md + linea del censo en server/test/feature-doc.test.ts en el MISMO commit + seccion "## Pair" (consumidor; provider llm-wiki-compiler e4ae36f7 ya publica refuted con reason/actor/refutedBy, refusals y refutedRelationshipIds) + close-out con SHAs reales.
REPORTA: branch, commits 40-char, diff stat, contrato exacto copiado del provider (con archivo:linea), RED/GREEN crudo, gates, y cualquier divergencia entre lo asumido y el provider.
```

L2 (T1 close - feature document and census line; slice boundary: T1 only, T2-T4 untouched; real SHA pending close-out):

- T1 closed: created `odd/tasks/refuted-resolve-contract.md` with the requester-supplied content verbatim (Specs S1-S10, Tasks T1-T4, Provider contract, Pair, L1), T1 Commit cell left `pending close-out`. Added its census line in `server/test/feature-doc.test.ts` literal array: `"refuted-resolve-contract.md"` inserted in JS alphabetical position between `"refute-claim-ui.md"` and `"role-by-volume.md"` (declared index 21, measured index 22; the offset is the pre-existing `chat-mermaid-codeblocks.md` drift). Nothing else in the test changed.
- TDD: inapplicable for T1 (documentation-only); ordinary structural verification used instead.
- Verification (`cd server && node --experimental-strip-types --test test/feature-doc.test.ts`): baseline before edits exited 1 with 94 tests / 90 pass / 4 fail — `chat-mermaid-codeblocks.md: the rows and the header agree about what is pending`, `every task-shaped table is evaluated, so a new shape cannot slip in unread`, `every feature document satisfies the structural rules it is subject to`, `the declared legacy exemption is exactly the corpus, in both directions`. After the doc creation + census edit it exited 1 with 96 tests / 92 pass / 4 fail — the exact same four failing test names, no new failing test name. Both new per-file tests for `refuted-resolve-contract.md` pass (`no task with a commit is still pending`, `the rows and the header agree about what is pending`); the structural-rules failure lists only `ingest-documents-contract-for-wiki.md`, `ingest-verification-design.md` and `ui-wire-evidence.md` (no violation for `refuted-resolve-contract.md`); the census diff is solely the pre-existing `chat-mermaid-codeblocks.md`.
- Local `node_modules` symlinks were NOT created: the authorized verification command needs only Node built-ins.

L3 (T1 defect fix - stale file:line citations in `## Provider contract`; quotes untouched, T1 Commit cell stays `pending close-out`):

- Verified every file:line citation in `## Provider contract` read-only against llm-wiki-compiler @ e4ae36f7b39c03f61d9527da604f8c6f5cdb4d55 with `git -C /home/urgosxd/Desktop/ofk/llm-wiki-compiler show e4ae36f7b39c03f61d9527da604f8c6f5cdb4d55:<path> | nl -ba | sed -n 'A,Bp'` (plus `git -C ... grep -n` to locate the route registration). Corrected only line numbers/ranges; all quoted code blocks and prose stayed unchanged.
- Corrected citation list (all verified at e4ae36f7):
  - Route: `packages/llmwiki-kg/ts/src/routes/stacks-contradictions.ts:157-200` (was `:144-219`; file has 200 lines), handler `resolveStackContradiction` `:170-200` (was `:169-219`).
  - Statuses: `packages/llmwiki-kg/ts/src/core/lint/contradiction-store.ts:170-178` (was `:316-325`).
  - Body schema: `packages/llmwiki-kg/ts/src/routes/stacks-contradictions.ts:90-101` (was `:51-63`).
  - `nonBlankText`: `packages/llmwiki-kg/ts/src/routes/stacks-contradictions.ts:84-88` (was `:33-41`).
  - Handler forwarding: `packages/llmwiki-kg/ts/src/routes/stacks-contradictions.ts:188-195` (was `:177-185`).
  - Success 200 body keys: `packages/llmwiki-kg/ts/src/mcp/resolve-contradiction.ts:98-112` (was `:72-89`), test `stacks-contradictions-resolve.test.ts:142-150` (was `:95-100`, which held only helper code).
  - Refusal answer: `packages/llmwiki-kg/ts/src/routes/contradiction-block-shared.ts:97-107` (was `:97-109`).
  - Refusals tests: invalid body `stacks-contradictions-resolve.test.ts:199-206, 233-257, 259-265` (was `:128-132, 247-254, 263-271`); `not_an_affected_relationship` `stacks-contradictions-refute.test.ts:345-350` (was `:345-347`); `refuted_by_required` `:295-298` (was `:297`); `no_refutable_claim` `:383-386` (was `:383-384`); `already_resolved` `stacks-contradictions-resolve.test.ts:172-175, 218-222` (was `:173-174, 210-216`, which stopped before the message assertion at `:220-222`).
- Verification (`cd server && node --experimental-strip-types --test test/feature-doc.test.ts`): remained 96 tests / 92 pass / 4 fail with the same four pre-existing failing names.

L4 (T2 close - server fix and parity contract test; slice boundary: T2 only, S1-S5; T1's document and census, T3's web work and T4's gates untouched; no commit, so the T2 cell stays `pending close-out`):

- S# covered: **S1** (`server/src/api/contradiction-routes.ts`: `RESOLVE_STATUSES` exported with `"refuted"` appended last in the provider's order; R2 handler validates `status` first, then ONLY for `refuted` requires non-blank `reason` (`invalid_reason`, "reason must be a non-blank string") and non-blank `actor` (`invalid_actor`, "actor must be a non-blank string") and admits optional `refutedBy` (`invalid_refuted_by`, "refutedBy must be an array of strings"; non-array or non-string element rejected, `undefined` stays absent, empty array passes through); all local validation runs before `forward()` so a 400 reaches zero upstream requests; for the other six statuses the body is `{ status }` alone with unknown keys dropped as before; valid values forwarded raw untrimmed; `forward()` and the 200 path untouched so 4xx `{ detail }` bodies and the 200 payload including `refutedRelationshipIds` pass through byte-identical); **S2** (`server/src/ingest/client.ts`: `ContradictionResolveStatus` gains "refuted" as the seventh literal; `ResolveContradictionInput` gains `reason?: string`, `actor?: string`, `refutedBy?: readonly string[]`; `resolveContradiction` sends `{ status, reason?, actor?, refutedBy? }` with conditional spread under `exactOptionalPropertyTypes`; the stale "six literals" and "`status` ALONE" comments updated); **S3** (provider contract honored as recorded in `## Provider contract`; no re-mapping layer added); **S4** (`server/test/contradiction-actions.test.ts`: new R2 tests for the status outside the seven naming all literals incl. `refuted`, the refuted local rejections, the six-status preserve case, refuted minimal / with `refutedBy` / empty array / raw untrimmed strings, the real refuted flow with the full provider 200 incl. `refutedRelationshipIds`, and the six upstream refusals preserved verbatim); **S5** (enum parity contract test in the same file: reads `web/src/lib/contradictions.ts` from `REPO_ROOT = process.env.CI_REPO_ROOT ?? join(dirname(fileURLToPath(import.meta.url)), "..", "..")` with an `existsSync` skip guard, extracts the `CONTRADICTION_RESOLVE_STATUSES` literals in order and deep-equals them against the exported `RESOLVE_STATUSES`). Nothing in S7's prohibited surfaces was touched (`lintStackKg`, GET passthrough shape, `isNonActionableStatus`, `hasHigh`, web sources, llm-wiki-compiler, test-wiki-agent/pairs/evidence).
- Convention: mandatory skill `/home/urgosxd/.pi/agent/skills/agentdocumentor-context/SKILL.md` (engineering-architecture excluded: no layer/pattern decision open); local errors `HttpError(400, "invalid_<snake_case wire key>", "<label> must be ...")`; upstream refusals stay pass-through via `forward()` (no re-mapping); 200 forwarded bare; conditional spread for optional keys; parity contract test server-side file-reading (web CI image has no server tree).
- TDD RED (focused, before any source edit): `cd server && node --experimental-strip-types --test test/contradiction-actions.test.ts` exited 1 with `# tests 42 / # pass 36 / # fail 6 / # skipped 0`: `not ok 9 - R2 refuses a status outside the seven literals, naming refuted, with zero upstream calls` (`error: 'message quotes refuted'`, expected true / actual false), `not ok 10 - R2 refuted refusals are local 400s with zero upstream calls` (expected `'invalid_reason'`, actual `'invalid_status'`), `not ok 12 - R2 refuted forwards {status, reason, actor} with no refutedBy key when absent` (expected 200, actual 400), `not ok 13 - R2 refuted forwards refutedBy when present, preserving the array and an empty one` (expected 200, actual 400), `not ok 14 - R2 refuted real flow: 200 keeps every provider key including refutedRelationshipIds` (expected 200, actual 400), `not ok 15 - R2 refuted upstream refusals pass through verbatim, never wrapped into {error, message}` (expected 422, actual 400). The six-status preserve test (`R2 keeps the other six statuses unchanged...`) passed at RED as expected. Second RED after adding the S5 parity test (imports the not-yet-exported `RESOLVE_STATUSES`): exited 1 with `SyntaxError: The requested module '../src/api/contradiction-routes.ts' does not provide an export named 'RESOLVE_STATUSES'`, `# tests 1 / # suites 0 / # pass 0 / # fail 1`.
- TDD GREEN (focused, after implementation): same command exited 0 with `# tests 43 / # suites 1 / # pass 43 / # fail 0 / # skipped 0`; the existing six-status test `R2 accepts all six literal statuses and forwards each raw` and the existing `R2 forwards {status} and nothing else, dropping unknown body keys` both pass unchanged.
- Validation: baseline captured before any source edit (only the declared symlinks created): `cd server && node --experimental-strip-types --test test/*.test.ts` exited 1 with `# tests 867 / # suites 47 / # pass 790 / # fail 6 / # skipped 71`, failing names: `every citation in the feature document resolves to a real, non-empty line`, `chat-mermaid-codeblocks.md: the rows and the header agree about what is pending`, `every task-shaped table is evaluated, so a new shape cannot slip in unread`, `every feature document satisfies the structural rules it is subject to`, `the declared legacy exemption is exactly the corpus, in both directions`, `no AGENTS.md content reaches the system prompt`. After implementation the same command exited 1 with `# tests 875 / # suites 47 / # pass 798 / # fail 6 / # skipped 71`: the EXACT same six failing names (name-for-name identical) and the skip-name set is identical (`diff` empty); delta +8 tests / +8 pass (the 7 new R2 tests plus the S5 parity test). `cd server && npm run typecheck` exited 0.
- Declared environment links (not source, git-ignored, never committed): created `server/node_modules` -> `/home/urgosxd/Desktop/ofk/AgentDocumentor/server/node_modules` and `web/node_modules` -> `/home/urgosxd/Desktop/ofk/AgentDocumentor/web/node_modules`; `git status --short` shows only the three modified files (`server/src/api/contradiction-routes.ts`, `server/src/ingest/client.ts`, `server/test/contradiction-actions.test.ts`) plus this doc edit, no tool cache or scratch path.
- Risk: none. Scratch files outside the worktree (not deleted): `/tmp/baseline-suite.log`, `/tmp/t2-red1.log`, `/tmp/t2-red2.log`, `/tmp/t2-green.log`, `/tmp/t2-after-suite.log`, `/tmp/skip-base.txt`, `/tmp/skip-after.txt`.
- T2 row left as `| T2 | Server fix: BFF enum, conditional validation, forwarding, ingest client types, server tests and enum parity contract test | S1, S2, S3, S4, S5 | gentle-ai-worker | pending close-out |`; no commit, no push, no amend, no SHA invented. Verifier-probe follow-up (same work unit, no new scope): the independent verifier's two probes `Verify: non-object bodies, object refutedBy and tab-only blanks stay local 400s (S1)` and `Verify: IngestClient omits explicitly undefined optional keys (S2)` were appended verbatim to `server/test/contradiction-actions.test.ts` before the R3 section; `cd server && npm run typecheck && node --experimental-strip-types --test test/contradiction-actions.test.ts` exited 0 with `# tests 45 / # pass 45 / # fail 0 / # skipped 0`; no source file changed and the T2 row stays `pending close-out`.

L5 (T3 close - web tests: stub enum guard and refuted flow test; slice boundary: T3 only, S6; T1's document/census, T2's server work and T4's gates verification untouched; no commit, so the T3 cell stays `pending close-out`):

- S# covered: **S6** (`web/src/components/contradiction-actions.test.tsx`: extracted the pure guard `invalidResolveStatus(body: unknown)` returning `{error: "invalid_status", message}` when `body.status` is not one of the seven literals in the imported `CONTRADICTION_RESOLVE_STATUSES` (or `null` otherwise), with the message naming all seven quoted literals mirrored from the BFF; wired `surface()`'s write dispatch so `POST /contradictions/<findingId>/resolve` (regex `/\/contradictions\/[^/]+\/resolve$/`, distinct from R5's `/contradiction-blocks/<token>/resolve`) answers 400 `invalid_status` without calling `onWrite`, leaving the R5 path untouched; direct guard assertion over all seven literals incl. `refuted` and the out-of-enum `reported`/`bogus`; stub-wiring assertion driving a bogus status through the real `ApiClient` against `surface()` (`ApiError` status 400, code `invalid_status`, message names every literal, `onWrite` never called); explicit preserve test that the R5 `/contradiction-blocks/<token>/resolve` write still reaches `onWrite`; web-side refuted flow test through the real component + real `ApiClient` against the guarded stub asserting the transport receives POST `{status:"refuted",reason,actor}` with no `refutedBy` key and consuming a stub 200 provider payload carrying `refutedRelationshipIds` without error. `web/src/lib/contradictions.ts` touched only in the comment that called `refuted` the "PROVISIONAL seventh literal" (now states the provider publishes it and the BFF forwards it); constant, order and logic untouched. Nothing in S7's prohibited surfaces was touched (`contradiction-actions.tsx`, `api.ts`, BFF, `lintStackKg`, GET passthrough, `isNonActionableStatus`, `hasHigh`, llm-wiki-compiler, test-wiki-agent/pairs/evidence).
- Convention: the stub validates the imported web constant `CONTRADICTION_RESOLVE_STATUSES` whose parity with the BFF enum is pinned server-side by the S5 contract test in `server/test/contradiction-actions.test.ts` (web CI image has no server tree, so the parity test cannot live here).
- TDD RED (focused, before implementing the guard): `cd web && npx vitest run src/components/contradiction-actions.test.tsx` exited 1 with `Test Files 1 failed (1)` / `Tests 2 failed | 67 passed (69)`: `accepts each of the seven literals, refuted included, and rejects an out-of-enum status directly` failed with `ReferenceError: invalidResolveStatus is not defined`; `answers 400 invalid_status for an out-of-enum status on /contradictions/<id>/resolve and never calls onWrite` failed with `AssertionError: expected 500 to be 400` (the unguarded stub called `onWrite`). The new R5 preserve test and the refuted flow test passed at RED as expected.
- TDD GREEN (focused, after implementing the guard and wiring `surface()`): same command exited 0 with `Test Files 1 passed (1)` / `Tests 69 passed (69)`.
- Validation: `cd web && npm test` exited 0 with `Test Files 35 passed (35)` / `Tests 1233 passed (1233)` (baseline 35 files / 1229 pass / 0 fail; delta +4 new tests, no new failure); `cd web && npm run typecheck` exited 0.
- `web/node_modules` symlink to `/home/urgosxd/Desktop/ofk/AgentDocumentor/web/node_modules` already existed, is git-ignored and was never committed; `git status --short` shows only `M web/src/components/contradiction-actions.test.tsx`, `M web/src/lib/contradictions.ts` and this doc edit, no tool cache or scratch path.
- Risk: none. Scratch files outside the worktree (not deleted): `/tmp/t3-red.log`, `/tmp/t3-green.log`, `/tmp/t3-suite.log`, `/tmp/t3-typecheck.log`.
- T3 row left as `| T3 | Web tests: stub enum guard and refuted flow test | S6 | gentle-ai-worker | pending close-out |`; no commit, no push, no amend, no SHA invented.

L6 (T4 close - whole-feature independent verification and close-out; slice boundary: docs-only close-out, no source changes; final feature head 0caaf148b610232ffb92bd1105316f9d7b31becc):

- T4 closed: Commit cells filled with the real ship SHAs - T1 `131abd43e6d27ea10280d0fbfdf9dfddf77d6baa`, T2 `c250dc10fe349d87f1a2a2b9a5cbb2eae7de8d99`, T3 `0caaf148b610232ffb92bd1105316f9d7b31becc`; T4 is this docs-only close-out commit (`Commit: this commit`); header `Status:` set to `done`.
- Independent verification (gentle-ai-verify, not the implementer) over the whole document and every S1-S10 on commit range `1662fd6a175b913d6251a583eb62ecac4aa11470..0caaf148b610232ffb92bd1105316f9d7b31becc`: verdicts S1 MET, S2 MET, S3 MET (provider quotes and citations re-checked against llm-wiki-compiler @ e4ae36f7b39c03f61d9527da604f8c6f5cdb4d55, no divergence), S4 MET, S5 MET (parity test ran, not skipped; a scratch mutation of the web enum made it fail, proving it catches drift), S6 MET, S7 MET, S8 MET, S9 MET, S10 MET. Blockers: none.
- Gates observed (isolated scratch copies; `server/node_modules` and `web/node_modules` symlinked from the primary checkout, git-ignored and never committed): `cd server && npm run typecheck` exit 0; `cd server && node --experimental-strip-types --test test/contradiction-actions.test.ts` exit 0 (45/45); `cd server && node --experimental-strip-types --test test/*.test.ts` exit 1 with 6 failing names and 95 skipped, IDENTICAL failing-name set and skip-name set to the `1662fd6a` baseline run under the same scratch conditions (delta +12 tests / +12 pass); `cd web && npm test` twice, exit 0 both runs (35 files / 1233 pass / 0 fail; baseline 35 files / 1229 pass / 0 fail); `cd web && npm run typecheck` exit 0.
- Pre-existing failures (present identically at 1662fd6a, not caused by this change): `every citation in the feature document resolves to a real, non-empty line`, `chat-mermaid-codeblocks.md: the rows and the header agree about what is pending`, `every task-shaped table is evaluated, so a new shape cannot slip in unread`, `every feature document satisfies the structural rules it is subject to`, `the declared legacy exemption is exactly the corpus, in both directions`, `a turn whose model step throws reports the real message`. Skipped tests: 95 in scratch baseline and HEAD alike. No failed or pending check attributable to this feature.
- Not performed by design: no push, no PR, no merge; llm-wiki-compiler left untouched at e4ae36f7b39c03f61d9527da604f8c6f5cdb4d55; test-wiki-agent/pairs/evidence untouched.
