# The UI request surface, as evidence

Reference artifact for the `llm-wiki-compiler` Manager: this is the surface the UI actually
has, and it supersedes their member table wherever the two disagree.
Repo `AgentDocumentor`, `main` HEAD `8f5ddee`. Every claim carries a `path:line` read at that
commit; where the spec's line did not resolve, the verified line is the one written here.

## 1. Transport

One client, one base, one helper. Every ingest call goes through it.

- Base: `web/src/lib/api.ts:129` — `this.baseUrl = options.baseUrl ?? "/api";`
- URL composition and the JSON content type: `web/src/lib/api.ts:578-582` —
  ``const response = await this.doFetch(`${this.baseUrl}${path}`, {`` … and
  ``...(hasRaw ? {} : body === undefined ? {} : { "content-type": "application/json" }),``
  The content type is added ONLY when a plain JSON body exists; a raw `Blob` keeps its own.
- `json<T>` helper: `web/src/lib/api.ts:597-618` — `:617`
  ``if (response.status === 204) return undefined as T;`` and `:618`
  ``return (await response.json()) as T;`` (`204` yields `undefined`, never a parse error).
- Stack query: `web/src/lib/api.ts:690-693` — `stackQuery` renders `?stackId=` or nothing.
- The two `POST /ingest/jobs` call sites: `web/src/lib/api.ts:291-303` (`startIngest`, body
  carries `source`) and `web/src/lib/api.ts:407-417` (`startIngestForDocument`, body carries
  `documentId`). Both pass `async`-free bodies and the ingest error mapper.

## 2. Casts and types

The job payload is cast exactly once, in the poll loop.

- Single job cast: `web/src/lib/ingest.ts:2482` — `const job = (await response.json()) as IngestJob;`
- Generic body cast: `web/src/lib/api.ts:618` — `return (await response.json()) as T;`
- A named-field cast of the same family: `web/src/lib/api.ts:364-365` —
  ``return Array.isArray(body?.stackIds) ? (body.stackIds as string[]) : [];``

`IngestJob` (`web/src/lib/ingest.ts:264-312`):

| member | type | required/optional | nesting |
| --- | --- | --- | --- |
| `id` | `string` | required | flat |
| `source` | `string` | required | flat |
| `createdAt` | `string` | required | flat |
| `updatedAt` | `string` | required | flat |
| `ingest` | `IngestDimensionState` | required | nested object |
| `compile` | `CompileDimensionState` | required | nested object |
| `lint` | `JobLintState` | OPTIONAL | nested object |
| `dimensions` | `readonly DimensionOutcome[]` | OPTIONAL | array of a closed union |
| `statusReason` | `{ reason: string; kind: "observed" \| "derived" }` | OPTIONAL | nested, never read |
| `stalledSince` | `string` | OPTIONAL | flat, never read |
| `abandonedAt` | `string` | OPTIONAL | flat, never read |

Nested summaries:

- `ingest` — `IngestDimensionState`, `web/src/lib/ingest.ts:150-178`: `status: IngestStatus`
  required; `stage?` optional; `startedAt?` optional and NEVER written; `endedAt?` optional;
  `attempts: readonly AttemptRecord[]` required; `message?` / `error?` optional.
- `compile` — `CompileDimensionState`, `web/src/lib/ingest.ts:198-245`: `status: CompileStatus`
  required; `stage?` optional; `startedAt?` optional and NEVER written; `endedAt?` optional;
  `progress: JobProgress | null` REQUIRED; `detail?: CompileDetail` (`chunks?`, `requests?`);
  `message?`, `error?`, `retryable?` optional.
- `lint` — `JobLintState`, `web/src/lib/ingest.ts:726-788`: REQUIRED are `verdict: LintDecision`,
  `findingsByThreat: Readonly<Partial<Record<Threat, number>>>`, `findingCount: number`,
  `blocked: boolean`. OPTIONAL are `untieredCount?`, `byDimension?`, `findingsByDimension?`,
  `unstampedCount?`, `lintRuns?`. Each optional's absence is its own fact — `web/src/lib/ingest.ts:722-724`:
  "The four aggregate fields are all required … The two per-dimension fields are OPTIONAL, and
  each absence is a fact of its own."

> **CALLOUT — `documentsOutcome` is NOT a member of `IngestJob`.** A grep for it over
> `web/src/lib/ingest.ts` (the file that defines `IngestJob`) returns NOTHING. It lives only in
> the hook and its consumers, as derived UI state: `web/src/lib/use-ingest.ts:249`
> (`documentsOutcome?: DocumentRemovalOutcome | null;`), set at `:321`, returned at `:862`, and
> rendered at `web/src/components/IngestJobsPanel.tsx:271`. It is **derived UI state and must NOT
> be requested from the backend** — an invented requirement in a fix is the defect class that
> escapes the diff.

## 3. Consumer and missing-member behaviour

An absent member becomes a NAMED state, never a silent `undefined`.

- The presence guard: `web/src/lib/ingest.ts:861-871` (`jobLintPresence`) — unreadable first,
  then `absent` split into `"pending"` / `"not-run"` by `SETTLED_INGEST.has(job.ingest.status)`.
- The absence reader: `web/src/lib/ingest.ts:903-905` — `readJobLint` returns
  `{ kind: "absent" }` for `undefined` and `{ kind: "unreadable", raw }` for garbage; the two are
  never collapsed (`web/src/lib/ingest.ts:877-879`).
- The three lint readers: `readJobLint` (`web/src/lib/ingest.ts:903`), `readDimensionLint`
  (`:1081`), `readLintRuns` (`:1491`). A fourth guards contradictions:
  `readDimensionContradictions` (`:1267`).
- Declared but NEVER read: `statusReason` (`web/src/lib/ingest.ts:296`), `stalledSince` (`:304`),
  `abandonedAt` (`:311`), and `IngestDimensionState.startedAt` (`:167`) — the only `.startedAt`
  readers in `web/src` are `LintRun.startedAt` in `web/src/components/lint-runs.tsx:270-271`.
  The comment on the unread stamp, `web/src/lib/ingest.ts:160`:
  "Declared by the contract and NEVER written — not by the producer, not by this module."

## 4. No runtime validation

`grep -rniE 'zod|io-ts|valibot|ajv|openapi' web/src` and the same over `web/package.json` both
exit 1 — no validator and no OpenAPI, and no generated client exists in `web/src`. The contract
is a TypeScript annotation that does not execute; only the hand-written readers validate at
runtime (`:903`, `:1081`, `:1267`, `:1491`).

## 5. Stack identity — four attachment mechanisms

| mechanism | where | value |
| --- | --- | --- |
| client-wide header | `web/src/App.tsx:136` | `headers: () => (stackId ? { "x-stack-id": stackId } : {})` |
| per-call header | `web/src/lib/api.ts:392-397` (`retractDocument`), `:441-447` (`lintCorpus`) | `{ "x-stack-id": stackId.trim() }` |
| query | `web/src/lib/api.ts:690-693` (`stackQuery`) | `?stackId=<encoded>` |
| body | `web/src/lib/api.ts:299`, `:413` | `...(options.stackId ? { stackId: options.stackId } : {})` |

Origin is the URL and nothing else: `web/src/App.tsx:46-49` reads `window.location.search` once
at mount through `parseStackId` (`web/src/lib/tenant.ts:56-58`) — no env var, no picker, no
remembered value. Fail-closed: `web/src/lib/use-ingest.ts:433`, `:486-487`, `:634-637` all
return or refuse before the request when the Stack is unresolved.

## 6. Consequences for the backend

- (i) The request surface is ONE function with FOUR identity carriers — a member added to the
  wrong carrier is invisible to the others.
- (ii) A renamed member does not break the build: it renders an honest `absent` state (§3),
  which is why green tests missed three defects today.
- (iii) Members the backend sends that nobody reads (`statusReason`, `stalledSince`,
  `abandonedAt`) are OUR debt, not theirs.

## 7. Risks carried by this artifact

**`Risk: item 2`** — `X-Content-Type-Options: nosniff` is ABSENT from `server/src`. Verified:
`grep -rn 'nosniff' server/src` exits 1 with empty output. Meanwhile the capability route writes
`"content-type": found.contentType` (`server/src/api/document-routes.ts:239`) and
`"content-disposition": 'inline; filename="…"'` (`:244`). A user-uploaded `.html` is therefore
served `inline`, from our own origin, with a browser-honoured content type and no `nosniff`.
This is our open security item, recorded here so it is not a footnote.

## 8. Not measured

1. Whether the wiki actually fetches the capability URL — only its published contract doc was read.
2. Whether the wiki's ingest service runs on the SAME docker network as `server`, or arrives from
   another machine (pending the WSL bridge topology check).
3. The operator's real `PUBLIC_BASE_URL` / `INGEST_API_BASE_URL` — only compose/env templates were
   read; no `.env` was opened.
4. Which members the producer's payload ACTUALLY emits at runtime — only its published member
   contract was read.
5. Whether an external proxy or CDN in front of the deployment adds `nosniff` or rewrites
   `content-type` on the capability path.

## 9. Scope boundary

The executable surface is the single cast (`web/src/lib/ingest.ts:2482`) plus the readers
(`:903`, `:1081`, `:1267`, `:1491`). Adding runtime validation or a generated client is a
SEPARATE decision and is not part of this work.
