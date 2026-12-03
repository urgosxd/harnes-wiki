# Feature: ingest-retract

Marcar los documentos ya ingeridos y hacer que Remove retire el contenido via compilacion.

## Specs

S1 — Check en los documentos ingeridos. User said: "quisiera un check en los items ya ingestados".
S2 — Saber que hace Remove hoy. User said: "y quiero saber que hacer remove".
S3 — Remove dispara una compilacion que borra. User said: "me gustaria que dispare una compilacion que haga delete".
S4 — Contrato de backend. User said: "dime que requieres del backend , que enpoints".
S5 — La marca es vigente por contenido: si el archivo cambia, la marca se cae sola. (Decision humana, L2.)
S6 — Remove no decide nada del lado nuestro: el panel solo llama a retract y llm-wiki posee la semantica. Sin gating por `current` en cliente ni en handler. (Decision humana, L2.)
S7 — Retraccion reversible: re-ingerir el mismo contenido restaura `source_hash` y marca. Sin tombstone permanente. (Decision humana, L2.)
S8 — Un documento, N estados de ingesta, uno por stack. (Decision humana, L2.)

## Contract

- `GET /api/documents` carries `contentHash` and `ingest { jobId, requestedAt, ingestedAt, current, known }`; the stack comes from the `x-stack-id` header, not a query parameter.
- `current` = the document's `content_hash` matches a `source_hash` in the wiki's `GET /stacks/:stackId/documents`. `known:false` when the wiki cannot be read; the UI must render "no data", never "not ingested".
- `POST /api/documents/:id/retract` -> 202 `{ jobId }`, 404 `document_not_found`, 409 `document_not_ingested` (no `document_ingests` row for that document+stack), 409 `busy`, 503 `source_retraction_unavailable` while E7 is not deployed. It never inspects `current`.
- Upstream `404 source_not_found` maps to our `409 document_not_ingested`: one client-visible code for "there was nothing to retract".
- `DELETE /api/documents/:id` -> 409 `document_ingested` when a `document_ingests` row exists with `last_status <> 'retracted'`; local state only, no external call.
- Upstream contract (E7): `DELETE /stacks/:stackId/sources/:identity`, identity = `storage_path` of the wiki row, deletion + compile atomic in one call, 202 `{ deleted, jobId }`, 404 `source_not_found`, stackId no default.

## Tasks

- S0 — feature document. Route: worker.
- S1 — migration 007: `documents.content_hash`, `document_ingests.stack_id`, composite PK. Route: worker.
- S2 — wire `recordIngest`. Route: worker. Commit `cff8f25`.
- S3 — `GET /api/documents` contract with `current`. Route: worker. Commit `4a5dfc4`.
- S4 — UI mark, three states. Route: worker. Commit `fba2f0c`.
- S5 — `POST /:id/retract` (503 while E7 pending). Route: worker. Commit `e6ef89f`.
- S6 — `DELETE` 409 guard. Route: worker. Commit `5aebe6b`.
- S7 — `Remove` consume `POST /:id/retract` AHORA (el humano adelantó el gate de E7) y un `404` de ruta desconocida deja de leerse como "nada que retraer". Route: worker. Commits `a24ae13` (server) + `dfe069a` (web).

## Open risks

- **ACCEPTED LIMITATION, owner decision pending: `retracted` is written on ACCEPT, not on
  settlement.** `POST /documents/:id/retract` sets `document_ingests.last_status =
  'retracted'` as soon as the wiki ACCEPTS the deletion, because the answer is `202 { jobId }`
  and this deployment follows no job (E7's deletion and its compile are one call upstream, and
  job settlement is the wiki's). Consequence: if the compile that follows the deletion FAILS,
  our row still reads `'retracted'` while the wiki still holds the content — so `DELETE
  /documents/:id` (S6) is allowed for a document whose compiled source upstream never really
  went away. The mark is also what S4's listing reports as `current: false`, which is a second
  place the same optimism is visible. Fixing it properly means job-settlement tracking (poll
  the returned jobId to a terminal state, and only then write `'retracted'` — or write it and
  revert on a failed compile), which is a bigger change than this step and is NOT in it. Named
  here so the owner can accept it or ask for it. A re-ingest resets the row either way, so the
  damage is bounded and reversible.

- **Wiki envelope assumed, not recorded; NOT closed in S5.** The
  `GET /stacks/:stackId/documents` body used by S3's fixture
  (`server/test/documents-ingest-state.test.ts`) is derived from the same service's
  `{ jobs: [...] }` collection convention, not observed: the wiki was not running when S3
  landed, and its contract document
  (`/home/urgosxd/Desktop/ofk/llm-wiki-compiler/docs/guides/http-ingest-jobs.mdx`) is
  outside this project root and needs the human's grant to read. The reader is tolerant
  (bare array; `documents`/`sources`/`items`/`data`; snake or camel fields) and an
  unrecognised envelope fails closed to `known: false` with no `current` key, so a wrong
  guess shows as "no data" and never as "not ingested". One read of that document settles
  it; the fix would be the fixture plus `readWikiRows` in
  `server/src/api/document-ingest-state.ts`.

## Log

L13 (fix agent, Judgment Day round 1 of 2): THE SELECTOR IS THE CAPABILITY PATH NOW, not the
  content hash, and the panel learned to name TWO removal outcomes instead of one. This entry
  records the branch as it stands, including the one unit this agent did not author.
  THE WIRING, `20fe6d7` (`feat(api): select the retraction source by its capability path, not
  by content hash`): `document-retraction.ts` calls
  `selectSourceByCapability(listing, documentId, secret)` and no longer calls
  `matchingWikiSource`; `POST /documents/:id/retract` threads `owned.secret` instead of
  `contentHash`; and the wiki call moved to `GET /stacks/:id/sources`, the resource that
  actually carries `storagePath`. The commit body names its PRE-STATE `54f628d`, so a rollback
  is a named commit and not something remembered.
  THE TWO UNRESOLVED SHAPES, both `503 source_identity_unresolved` and both ending "No
  deletion was sent.": AMBIGUITY names the candidate COUNT and never picks one — `{count}
  sources in Stack "{stackId}" carry the capability path of document "{documentId}", so we
  cannot tell which of them to delete for it` — because picking by position would be a rule
  invented in this codebase. ABSENCE speaks about OUR SEARCH and says outright that it does
  NOT establish that the wiki holds no source for the document; zero matches is UNKNOWN, not
  absence, because the selector has no axis that could establish absence. That distinction is
  the whole difference between the old sentence and these two.
  EVIDENCE FOR THE FILE: the retraction tests were RED 7 pass / 14 fail against `54f628d`, and
  GREEN 21/21 at `20fe6d7`.
  FORCED DEVIATION, recorded so it is not rediscovered as a bug: `selectSourceByCapability`
  receives the RAW listing body, because `readWikiRows` drops every row without a
  `source_hash` and `/sources` rows do not carry one. With the old reader in the middle the
  good row vanished and the happy path answered `503` — that reader was part of the
  false-503 cause, not a neutral filter. `readWikiRows` is retained only as the cause-1/cause-2
  readability gate: did we receive a listing at all, and could it be read as sources.
  THE OUTCOME UNIT, `dd4c482` (`feat(web): adopt document removal outcomes and honest selector
  wording`): the panel now distinguishes `retracted` from `deleted`, and the failure paths say
  which one happened instead of sharing one sentence. ADOPTED FROM AN UNCOMMITTED WORKING
  TREE — provenance UNKNOWN, not authored by this agent. One writer only, by the mtime ladder
  18:32:40 -> 18:34:48, monotone in dependency order; 259 insertions / 17 deletions across 5
  files. It entered through a three-rule review on entry — no text dedupe, no hash-prefix
  normalisation, no cross-surface counts — all three PASS, so it entered UNMODIFIED. Preserved
  diff sha256 `60c7bb11f25fc784ecaaa59a25c2cbd548f21056139f98d21bcfef4e848566e1`.
  ALSO ON THE BRANCH, each with what it is actually worth: `bc2910f` — the new module
  `server/src/ingest/source-capability.ts` plus its tests, carrying 333 inherited reader lines
  it did not author; additive-only, proven by `git archive 76e8e29` + tsc 0. `118649b` — the 29
  selection cases, RED ON ITS OWN INDEX because it was created before its gate ran; `0b59b7c`
  is the `listStackSources` client call that repairs it. `54f628d` — the empty-vs-unreadable
  pin: an EMPTY listing and a FAILED READ are different outcomes, proven by mutation.
  GATE ON THE HEAD `dd4c482`'S OWN INDEX, once, both surfaces TOGETHER: `git checkout-index -a`
  into one scratch dir, `node_modules` symlinked for `server/` and `web/`, then in fixed order
  `npx tsc --noEmit` (server) exit 0; `docker build --target test ./server` exit 0 (layers
  cached, same content); the server suite `# tests 639 / # pass 635 / # fail 0 / # skipped 4`
  exit 0; `npx tsc --noEmit` (web) exit 0; `npm run build` (web) exit 0; `npx vitest run` (web)
  `Test Files 27 passed (27)` / `Tests 839 passed (839)` exit 0. Scratch dir deleted.
  STILL OPEN, named rather than closed: the panel reads `state` as an OPAQUE `string | null` —
  no union, no validation — so a producer change to that field's type or name would be SILENT;
  and `sourceIdentity`/`source_identity` is read but never used to select. Neither is a defect
  proven today; both are places where a future contract change fails quietly instead of loudly.

L12 (fix agent, Judgment Day round 1 of 2): THE FALSE SENTENCES ARE THE DEFECT, not the
  missing codes, and this entry records each one that stopped lying.
  THE SPLIT. `POST /documents/:id/retract` answered ONE `503 source_retraction_unavailable`
  for every unavailable path, and the identity path used one sentence for FOUR causes; in
  two of them that sentence — "the wiki lists no source in Stack … that holds the content of
  document …" — was a claim about a listing that was never read. Additive only, nothing
  renamed away, one code per cause, and `source_retraction_unavailable` survives with the
  only meaning it earns: the listing WAS read and holds no source for these bytes.
  The four identity causes, with the sentences that replaced the false one:
  1. the listing call failed (non-answer, timeout, throw) -> `503 source_listing_unreachable`,
     "we could not reach the ingest service to list the sources in Stack "X", so whether it
     holds a source for the content of document "D" is NOT established: a listing we never
     received is not an empty one";
  2. it answered and the answer could not be read as sources -> `503
     source_listing_unreadable`, "the ingest service answered N to the source listing for
     Stack "X", and that answer could not be read as sources, so whether it holds a source
     for the content of document "D" is NOT established: an unread answer is not an
     absence";
  3. the Stack lists no rows -> `503 source_retraction_unavailable` (the original sentence,
     now true of this cause only);
  4. rows exist and none matches the hash (including a null `contentHash`) -> same code,
     same sentence, also earned; and a matched row with a blank `storage_path` says the
     other true thing: "the wiki lists a source in Stack "X" holding the content of
     document "D" but names no storage path for it, so there is no identity to delete".
  The three capability `503`s got codes of their own under the same rule: no
  `INGEST_API_BASE_URL` and a router with no retraction wired -> `retraction_not_configured`;
  `SOURCE_RETRACTION_ENABLED` off -> `retraction_disabled`; the wiki not serving the
  deletion (a `404` with no missing-source marker) -> `retraction_route_not_served`. The web
  copy table (`RETRACTION_FALLBACKS` in `use-ingest.ts`) maps every one of the six, because
  a correct new code reaching the old branch fell through to "this host does not track
  jobs" — a third fact nobody established.
  THE POLL AND `busy` AS TERMINAL. The panel already follows the job the route returns
  (`retractDocument` -> `follow(jobId, { stackId })`, the ONE job-status surface: `GET
  /ingest/jobs/:id`), and `busy` is already encoded TERMINAL in
  `SETTLED_COMPILE` (`web/src/lib/ingest.ts`), which is the rule that stops the loop: a
  `busy` compile is a correct, complete answer (the source is on disk, only the compile
  needs a retry), so a panel waiting for a better state would hang forever on it. Pinned by
  `isJobSettled`/`compile.busy` tests and the component's `data-settled="true"`, and by the
  panel test that a poll whose reads never succeed ends as `error` naming the wait instead of
  spinning (`use-ingest.test.tsx`, "stops with `error` naming the wait once no read succeeds
  for the stall window"). NOT ADDED HERE: a poll-SEQUENCE-ends-`busy` test and a
  retract-follow test, because those files (`web/src/lib/ingest.test.ts`,
  `web/src/lib/use-ingest.test.tsx`) are outside this batch's authorized edit surfaces.
  THE REFUSED NORMALISATION, and why it is refused. The mismatch may be `sha256:<hex>` on
  the wiki side against a bare `<hex>` on ours. Adding prefix normalisation would make our
  GUESS succeed silently and look like an identity — worse than failing loudly as an
  absence — so `matchingWikiSource` is left exactly as it is, with the reason written beside
  it, and a NEGATIVE PIN in `server/test/documents-retract.test.ts`: a wiki row whose
  `source_hash` is `sha256:<the same hex>` must NOT match and the retraction must report the
  absence. The durable fix is a PUBLISHED identity both sides agree on (one hash format,
  written down), not a smarter reader here; we spent the day on a guess that looked like an
  identity, and this is the same mistake one layer over.

L11 (delivery): the feature is MERGED into `main`, and the flag that would make it
  retract anything is still OFF. The human authorized the merge, verbatim: "mergea", after
  the implementation and its tests were green; `main` received
  `Merge feature/ingest-retract: mark ingested documents and retract via compilation` at
  `ee53feb` (--no-ff, the 18 work-unit commits intact, nothing pushed). Counts observed on
  the merged `main`, not inherited from any prior entry: `server` `npm test` 554/554, `web`
  `npx vitest run` 388/388 in 22 files, `npx tsc --noEmit` clean in both, `web` `npm run
  build` clean.
  WHAT IS LIVE ON `main` TODAY: the mark (S1 `content_hash`, S2 per-stack ingest state, S3
  the listing contract, S4 the three-state check in the panel) and the `DELETE
  /documents/:id` guard (S6 `409 document_ingested`) — both answer without any wiki call and
  are active the moment this commit is deployed. The retract endpoint itself
  (`POST /documents/:id/retract`, S5) is PRESENT but GATED, and the panel's `Remove from
  wiki` call (S7) is LIVE and wired to it: with the flag off that click is answered `503
  source_retraction_unavailable` and changes NOTHING — no job, no `last_status` write, the
  row still listed — which is the shape L10 item 3 already recorded.
  WHAT STAYS INERT, AND THE ONE ACTION THAT ACTIVATES IT: `SOURCE_RETRACTION_ENABLED` keeps
  its OFF default in code. Enabling it is a DEPLOYMENT action, not a code change, and it
  requires E7 (`DELETE /stacks/:stackId/sources/:identity`) to actually be served by the
  wiki; setting the flag against a deployment that does not serve that route turns the same
  click into a `503` that says the deployment does not offer retraction instead of claiming
  there was nothing to ingest (L10 item 2). No code change is needed to enable it: set the
  variable and serve E7.
  SLICE BOUNDARY — THE DISPOSITION OF THE HOOK'S WARNING, recorded so it is not
  re-litigated: the branch carried ~4,170 authored changed lines (4,104 insertions, 68
  deletions across 21 files) in 18 commits, deliberately ONE COMMIT PER TASK rather than one
  per ~400-line slice. That shape was chosen so each `S#` is reviewable and reverts alone;
  the warning was seen, and this is its answer, not an oversight left for a later step to
  re-open.
  STILL OPEN, and NOT closed by delivery: the risks in `## Open risks` above — the
  `'retracted'`-written-on-ACCEPT limitation (owner decision pending) and the wiki envelope
  that is assumed rather than observed. Nothing in this feature was verified against a
  running wiki: every wiki answer was exercised through fixtures, so a live deployment is
  the first place those two risk items are really tested.

L10 (worker): S7 is done, in TWO commits, because the two halves answer different
questions and either one alone leaves a lie on screen.

  1. THE HUMAN OVERRODE THE E7 GATE, verbatim: "pero porque no borra solo debes consumer el
     enpoint ?". Until this step `Remove` called `DELETE /documents/:id` — local cleanup —
     so an ingested document was refused there, and the row carried a hint saying removal
     needed a retraction the panel could not ask for yet. That hint was the truth about the
     old wiring and is now gone: the control calls `POST /documents/:id/retract`, reads
     `Remove from wiki`, and states the action instead of its absence. The accessible name
     stays the byte-identical historical `Delete <filename>`: the owner approved the visible
     change and asked for the key to stay, and both are pinned as two literals.
  2. THE DEFECT THIS STEP EXISTS FOR, in `a24ae13`
     (`fix(api): stop reading an unknown-route 404 as 'nothing to retract'`): every upstream
     `404` from the source deletion was mapped to our `409 document_not_ingested`. That is
     only true when the wiki says the SOURCE is gone. A `404` is also what a route the
     deployment does not serve answers, and reporting THAT as "there was nothing to
     retract" states something false about the caller's data, about a deletion nobody
     attempted. The mapping is now conditional on a marker in the body: the
     `source_not_found` code (any separator or case), or a message that NAMES a source and
     says it is not there. An unrecognised `404` becomes `503
     source_retraction_unavailable`, naming `SOURCE_RETRACTION_ENABLED` and stating that
     this deployment does not offer retraction. Neither answer creates a job or touches
     `last_status`. Two details are load-bearing and were not obvious: the message
     recogniser is a CLOSED list (a framework's route-not-found body names the path it could
     not match — `.../sources/:identity not found` — and "source ... not found" proximity
     alone would fire on it), and `\bsource\b` there is SINGULAR on purpose, because a route
     template uses the plural. `busy`, the gate `409`, the flag-off `503`, the happy path
     and the identity encoding are untouched and still green.
  3. THE FLAG STAYS OFF. `SOURCE_RETRACTION_ENABLED` keeps its OFF default here — flipping
     it is a deployment action, not this step's — so TODAY the button's live behaviour is:
     one `POST /api/documents/<id>/retract`, answered `503
     source_retraction_unavailable`, shown to the operator in the server's own words
     ("source retraction is not enabled in this deployment: set
     SOURCE_RETRACTION_ENABLED=true …"), row still listed, nothing retracted, no second
     request. The moment a deployment sets `SOURCE_RETRACTION_ENABLED=1` (and E7's deletion
     route is served) the same click resolves the wiki identity, deletes the compiled source
     and recompiles, and the panel follows the returned job id and re-reads the list — no
     client change, no second flag. If the route is NOT served there, the new `503` says
     exactly that instead of claiming there was nothing to ingest.
  4. `noticeFor` HAD TO GROW: a `503 source_retraction_unavailable` was reported as "The
     ingest service does not track jobs", which names a different deployment gap and drops
     the variable the operator must set. The retraction refusal now passes the service's own
     sentence through, and the "heard nothing" rule (empty body, or the client's own
     `request failed with <status>`) became one helper, `serviceSaid`, shared with the
     document refusals instead of duplicated. No other notice sentence moved.
  Evidence: RED first, on both halves, against the previous commit — server
  `documents-retract.test.ts` 12/13 with the new unknown-route case failing `409 !== 503`
  (the marker case passed there only because every `404` was already a `409`; it was made
  non-vacuous by MUTATION: deleting the clause pattern from `MISSING_SOURCE_TEXT` fails it
  alone, then restored and sha256-verified); web `ingest-jobs.test.tsx` 70 passed / 9 failed
  against `fff8b47` — the 8 new S7 cases (Remove still issued a `DELETE`, so no retraction
  appeared) plus the updated S4 mark case (the hint it asserted is gone). GREEN after:
  server 554/554 (+2), web 388/388 (+6 net: 2 obsolete cases replaced, 8 added), both
  `npx tsc --noEmit` clean, `npm run build` clean, `npm test` in `server` 554/554.
  TWO WEB CASES WERE REPLACED, not deleted silently: `keeps the row and shows the refusal
  verbatim when Remove is refused (S4)` and `puts a document_not_ingested refusal on the
  notice whole` both pinned `Remove` → `DELETE`, which is the behaviour this step removes.
  Their substance survives: the 409 notice path is covered end to end by the new cases, and
  the `document_not_ingested` mapping (including its empty-body fallback) stays pinned
  character-for-character by the two pure cases L8/L9 added. A third end-to-end case now
  covers that code through the retraction endpoint, which is the call that really produces
  it.
  ONE FILE OUTSIDE THE ORIGINAL SURFACES, with the owner's explicit grant, and nothing else:
  `web/src/components/ingest-panel-controls.test.tsx` needed its hand-built
  `UseIngestResult` double to learn the two new members (`retractDocument`,
  `retractingIds`) — two lines, no reformatting. Loosening the contract to satisfy a double
  was considered and REJECTED by the owner on principle: an optional `retractDocument` would
  let the panel render a Remove control that silently does nothing. It is the only other
  double of that type in the repository (`grep` for `: UseIngestResult`), so no other file
  inherits the change.
  Slice note for the transaction controller: the branch is at 4096 authored changed lines in
  17 commits since `main`, past the ~400-line work-unit slice. Delivery slicing of the
  feature branch is NOT this step's decision and was not taken here; recorded so the
  boundary is not lost.

L9 (worker): L8's item 4, the empty-body fallback of `409 document_not_ingested`, is CLOSED
— fixed in this commit (`fix(web): give the not-ingested refusal its own sentence`), not left
as an observation for S7. It was a copy defect, not a test gap: `documentRefusalMessage` had
ONE fallback for both document refusals, and it was the delete guard's sentence, so a
not-ingested refusal that arrived with no body told the operator the opposite fact.
  Before: `This document is ingested; retract it before it can be deleted.`
  After:  `There is no ingest of this document in this Stack, so there is nothing to retract.`
What changed, and the shape that keeps it from recurring:
  1. Each document refusal now carries its OWN fallback. `DOCUMENT_REFUSAL_FALLBACKS` is a
     code→sentence table and `DOCUMENT_REFUSAL_CODES` is DERIVED from its keys, so a new
     document refusal cannot be registered without a sentence of its own, and cannot inherit
     a neighbour's. That was the actual bug shape: the set and the sentence were declared in
     two places, and only the set grew.
  2. The verbatim pass-through is untouched and still first: when the service sends a message,
     the service's words win and no fallback is reachable. Only the empty-body path (and the
     client's own `request failed with 409`) changed.
  3. Stated as a FACT, not an instruction. The delete guard's sentence is advice ("retract it
     before it can be deleted"); this one reports the state, because there is nothing here
     the operator can be told to do.
  No other refusal sentence moved, verified byte-wise against `2d341e7`: the delete guard's
  sentence (moved verbatim into the table, still one occurrence), `Another ingest is running.
  That is a retry signal, not a failure.`, `job_still_working`, `job_changed` and `busy` all
  occur the same number of times before and after, and their literal-equality tests are
  unchanged and green.
  Evidence: RED first — the updated pin in `web/src/components/ingest-jobs.test.tsx` fails
  alone against `2d341e7` (1 failed / 72 passed, expected the new sentence, received the
  delete guard's); GREEN after the change in `use-ingest.ts` 73/73. `cd web && npx vitest run`
  382/382 (unchanged: this replaces a string, it adds no case), `npx tsc --noEmit` clean,
  `cd server && npm test` 552/552 unchanged. Files: `web/src/lib/use-ingest.ts`,
  `web/src/components/ingest-jobs.test.tsx`, this document. Nothing else — no panel, no
  endpoint, no server change.

L8 (worker): the web half of S5 is now PINNED by a committed test, in `241c70c`
(`test(web): pin the document refusal notices`) — one file, `web/src/components/ingest-jobs.test.tsx`,
+86 lines, no product code touched. L7 proved the mapping `document_not_ingested` → the
server's sentence with a throwaway out-of-worktree probe, because that file was outside its
surfaces; a probe leaves nothing behind, so a later edit could have dropped the code from
`DOCUMENT_REFUSAL_CODES` with every test still green. What is now pinned, and why in these
places:
  1. TWO PURE CASES in a new block next to the delete guard's
     (`noticeFor: 409 document_not_ingested is a document fact too`): the server's sentence
     reaches the notice VERBATIM and WHOLE (`toEqual` on the full string, no code prefix, and
     explicitly not the concurrency sentence), and the empty body falls back to our own
     sentence asserted character for character, so a later edit to that fallback is a visible
     diff. `document_not_ingested` is reachable from every documents call, so the mapping is
     the right thing to pin; the two cases issue no request, which is why the request
     assertion lives in the third.
  2. ONE END-TO-END CASE in the panel block, next to S4's `document_ingested` case: the same
     code driven through the REAL hook and REAL client over the recording transport, the
     alert's WHOLE text compared to the server's sentence, and every recorded wire asserted to
     carry no `x-user-id` / `x-dev-token`. The wire answer carries the code on purpose — no
     client call asks for it until S7 wires the retraction button, so which endpoint produces
     it is S7's business and what the notice says is this file's.
  3. THE FOUR NEIGHBOURS ALREADY PINNED, verified rather than duplicated: `job_still_working`
     and `job_changed` (code-prefixed, exact) and `busy` plus the code-less lock (the byte-for-
     byte concurrency sentence) are all asserted with literal equality in
     `describe("noticeFor: a 409 is two different facts")`. Nothing was added there.
  4. OBSERVATION FOR S7, not changed here: with an empty body, `document_not_ingested` falls
     back to the DELETE guard's sentence — "This document is ingested; retract it before it can
     be deleted." For a document with NO ingest that sentence states the opposite fact. It is
     pinned exactly as it behaves today (this step preserves, it does not fix), and it becomes
     user-visible the moment S7 calls the retract endpoint and it answers without a body. One
     line in `documentRefusalMessage` would give that code its own fallback; that is a copy
     decision for the owner, not a defect a test should silence.
  Evidence: `npx vitest run src/components/ingest-jobs.test.tsx` 73/73 (70 before, +3),
  `cd web && npx vitest run` 382/382, `npx tsc --noEmit` clean, `cd server && npm test` 552/552
  unchanged. No RED is claimed — this is a PRESERVE step and the behavior already existed — so
  the test's non-vacuity was proven by MUTATION instead: with `"document_not_ingested"` removed
  from `DOCUMENT_REFUSAL_CODES` in `use-ingest.ts`, exactly the three new cases fail (the two
  pure ones on the deep-equality of the sentence, the end-to-end one on
  `'Another ingest is running. That is a …'` where the server's sentence was expected) and the
  other 70 pass; restored, `sha256sum -c` on the saved copy is OK, `git diff` for
  `use-ingest.ts` is empty, and the file re-runs 73/73. Which sentences a `409` carries is
  therefore load-bearing in versioned evidence, not in a probe.
  Slice note for the transaction controller: the branch is at 3532 authored changed lines in
  13 commits since `main`, past the ~400-line work-unit slice, and `241c70c` is a 86-line
  addition on top. Delivery slicing of the feature branch is NOT this step's decision and was
  not taken here; recorded so the boundary is not lost.

L7 (worker): S5 landed in `e6ef89f` (`feat(api): add document retraction gated on an enable
flag`) — `server/src/api/document-retraction.ts` (new), `server/src/api/document-routes.ts`,
`server/src/ingest/client.ts`, `server/src/db/document-store.ts`, `server/src/config.ts`,
`server/src/main.ts`, `server/test/documents-retract.test.ts` (new), `web/src/lib/use-ingest.ts`,
`README.md`. What it is, and the decisions that are not obvious from the diff:
  1. THE ORDER OF THE ANSWERS. `findOwned` first (a `409`/`400`/`503` for a foreign document
     would confirm it exists; the foreign answer stays the byte-identical `404 { error:
     "not_found", message: "no such document" }`), then `x-stack-id` (`400 invalid_stack_id`:
     a retraction deletes and recompiles ONE Stack, so "no Stack" has no default), then the
     deployment capability (`503 source_retraction_unavailable`), then the local gate, then the
     identity, then the upstream call. The capability check sits BEFORE the local gate on
     purpose: a deployment that can never retract must not answer `409 document_not_ingested`
     and send a client down a path that cannot work there.
  2. NEVER INSPECTS `current`, in the handler or in the adapter. The only local gate is the
     presence of a `document_ingests` row for (document, Stack). The hash comparison that
     remains — `matchingWikiSource` from `document-ingest-state.ts` — answers a DIFFERENT
     question: which of the wiki's sources ARE these bytes, i.e. the identity a deletion must
     address. Finding no row there is not "there was nothing to retract"; it is "no identity to
     address", answered `503` with zero upstream DELETEs and never guessed or sent blank.
  3. THE IDENTITY IS THE WIKI'S `storage_path`, read fresh from `/stacks/<id>/documents` (no
     cache: a retraction happens right after a compile and a 5 s stale listing may not carry the
     source it just wrote), and sent as ONE encoded path segment. Proven on the wire with
     `wiki/sources/informe final.md` → `/stacks/<s>/sources/wiki%2Fsources%2Finforme%20final.md`.
     `IngestClient.deleteSource` documents why this family uses PATH segments while the job API
     keeps `?stackId=`.
  4. ONE CODE FOR "THERE WAS NOTHING TO RETRACT". An upstream `404` (whatever it calls it)
     becomes our `409 document_not_ingested` carrying the wiki's own sentence verbatim; an
     upstream `409` becomes our `409 busy` with its sentence; any other status is `502
     ingest_service_error`, and an unreachable service is `502 ingest_service_<reason>` — the
     vocabulary `ingest-routes.ts` already answers with.
  5. `markRetracted` is a dedicated statement, not `recordIngest(..., 'retracted')`: the upsert
     RESETS `job_id`, and a retraction is not a job — overwriting the ingest job id would make
     the listing report a job the panel cannot follow. It updates and never inserts: no row is
     the gate, so a row that vanished mid-flight is a document that was deleted, not a state to
     invent.
  6. CONTRACT-vs-TEST CONFLICT, resolved toward the test: the Contract above says `404
     document_not_found`, and this step's test contract says the foreign answer must be
     byte-identical to the existing `404`. Byte-identical wins — the existing shape leaks
     nothing and a distinct code would be an observable difference nobody asked for. So
     `document_not_found` is realized as `{ error: "not_found", message: "no such document" }`.
     Recorded here rather than silently: if the owner wants the distinct code, it is one line.
  7. ENABLE FLAG, this is how S5 ships without E7: `SOURCE_RETRACTION_ENABLED`, default OFF,
     parsed with the same `flag()` helper as every other boolean in `config.ts`, carried by
     `main.ts` into `DocumentRetraction` and documented in the README config table. Off means
     `503` naming the variable, no identity resolved, no upstream call, row untouched. No second
     flag. `IngestClient.deleteSource` exists and is exercised by the enabled path, so the day
     E7 deploys the switch is configuration and nothing else.
  8. NO BUTTON WAS WIRED: `IngestJobsPanel.tsx` is untouched and `Remove` still calls
     `DELETE /documents/:id`. The one web change is `document_not_ingested` joining
     `DOCUMENT_REFUSAL_CODES` in `use-ingest.ts`: without it, S5's new code would fall through
     to "Another ingest is running…" the moment S7 wires the button.
  Evidence: `server/test/documents-retract.test.ts` 11/11 (RED first: the file failed to load
  against `427994d` — `document-retraction.ts` absent — and the mutation pass below is what
  makes that count), `cd server && npm test` 552/552, `npx tsc --noEmit` clean, `cd web && npx
  vitest run` 379/379, `npx tsc --noEmit` clean. Mutation-checked once, three mutations at once,
  exactly the intended cases failing and no others: the `x-stack-id` guard disabled → case 3
  fails; the `SOURCE_RETRACTION_ENABLED` branch disabled → case 4 fails; the identity sent
  un-encoded → cases 5 and 10 fail (both assert the raw path). Reverted and re-run 11/11.
  Proven by execution: every status and body above, the zero-upstream-call property of all five
  refusals, the DELETE path and its encoding, the row transitions (`requested` → `retracted`),
  the reversibility through `recordIngest`, and the scope of the gate to (document, Stack).
  Read from code, not executed: the `main.ts` wiring (the retraction is constructed there and
  exercised in tests through the same constructor), and the web mapping of
  `document_not_ingested`, which was proven by a throwaway out-of-worktree probe (the sentence
  reaches the notice verbatim while `busy` keeps the concurrency sentence) because
  `web/src/components/ingest-jobs.test.tsx` is outside this step's edit surfaces.
  Still open, for the owner: the accepted `retracted`-on-ACCEPT limitation in `## Open risks`,
  and the wiki envelope risk, which S5 did NOT close (the upstream service was not running and
  its contract document is outside this project root; `readWikiRows` remains the single tolerant
  reader, now also feeding identity resolution).

L6 (worker): S4 landed in `fba2f0c` (`feat(web): mark ingested documents and show the delete
refusal`) — `web/src/lib/api.ts`, `web/src/lib/use-ingest.ts`,
`web/src/components/IngestJobsPanel.tsx`, `web/src/components/ingest-jobs.test.tsx`. S1, S4
and S5's UI half are what this covers; S3/S6 (the retract endpoint) are not the UI's and stay
open.
  1. The mark has THREE states, and `current?: boolean` is how the third one survives the
type system. `DocumentIngestState` declares `current` optional because the server omits the
key when `known: false`; a required `boolean` would force the surface to invent "not
ingested" out of "could not look". `documentMark()` in the panel maps: `contentHash: null`
→ nothing (no content identity, no error tooltip either); `known: false` → a `data-ingest-state="unknown"`
mark reading `no data` with a tooltip naming the unread wiki; `current: true` → `data-ingest-state="current"`
with `✓`; `current: false` → nothing at all. "Not ingested" is therefore silence, never a
claim.
  2. `ListedDocument extends UploadedDocument` instead of widening `UploadedDocument`. The
upload answer (`POST /documents`, 201) carries neither `contentHash` nor `ingest`, so putting
those on the shared type would have made every upload look already checked against the wiki.
Only `listDocuments()` answers `ListedDocument[]`.
  3. THE DEFECT S4 EXISTS FOR: `noticeFor` mapped every `409` without a job-control code to
"Another ingest is running", so S6's `document_ingested` delete refusal would have been
reported as a concurrency lock — false, and it would have dropped the one part of the answer
that names the fix. There are now two allow-lists, `JOB_CONTROL_REFUSAL_CODES` and
`DOCUMENT_REFUSAL_CODES`, so the next refusal (S5's `document_not_ingested`) is added in one
place. A document refusal reaches the screen VERBATIM (no code prefix), because the sentence
itself names `POST /documents/<id>/retract`; only a body that says nothing falls back to our
own "retract it before it can be deleted". The lock and both job-control sentences are
byte-identical to before.
  4. `Remove` is untouched as an ACTION: it still calls `removeDocument` → `deleteDocument` →
`DELETE /api/documents/:id` (S7 owns retracting). What changed is that the row now says
BEFORE the click that removing an ingested document needs a retraction this panel cannot ask
for yet, and the refusal itself reaches the existing `documentsNotice` channel so the row
stays listed.
  5. CORRECTION TO THE S6 REPORT, recorded because a false claim left standing is worse than
the bug it hides: "no `web/` DELETE caller exists (`grep` for `method: \"DELETE\"` is empty)" is
WRONG. A `web/` DELETE caller exists and always did: `web/src/lib/api.ts:350`
(`deleteDocument` → `this.request("DELETE", /documents/<id>)`), reached from
`web/src/components/IngestJobsPanel.tsx:304` (`Remove`) through `web/src/lib/use-ingest.ts:391`
(`removeDocument`). The grep was empty because this client passes the VERB as a positional
argument (`request("DELETE", path)`, `web/src/lib/api.ts:442`); `method: "DELETE"` appears
only in test wire assertions, never in product code. So S6's guard protects a path the UI
already uses, which is what makes this step's refusal copy load-bearing rather than
defensive.
  Evidence: `npx vitest run src/components/ingest-jobs.test.tsx` 70/70 (RED first: 6 of the 8
new cases failing against `5aebe6b` — every case that needed a mark or the document notice;
the two negative cases, "no mark for a not-ingested row" and "no mark for a legacy row",
passed before the change and still do, which is what they are for), `cd web && npx vitest run`
379/379, `npx tsc --noEmit` clean, `npm run build` clean, `cd server && npm test` 541/541.
Proven by execution: the three rendered states, the single listing read, the verbatim refusal
on a real 409 through the real hook and client, exactly one DELETE, the row surviving it, and
no `x-user-id`/`x-dev-token` on any request. Read from code, not executed: nothing — the
mark's data arrives from the S3 listing already pinned server-side.

L5 (worker): S6 landed in `5aebe6b` (`feat(api): refuse deleting an ingested document`) —
`server/src/api/document-routes.ts`, `server/src/db/document-store.ts`,
`server/test/documents-delete-guard.test.ts`. What the guard is, and the two decisions that
make it survive its own edge cases:
  1. `DELETE /documents/:id` refuses with `409 document_ingested` when ANY row in
     `document_ingests` for the document has `last_status <> 'retracted'`, REGARDLESS of
     `stack_id`. Scoping it to the request's `x-stack-id` would make "omit the header" (or
     naming an unrelated Stack) the way to delete a document another Stack still compiles,
     and the delete would cascade that live state with no retraction behind it. The query is
     `DocumentStore.hasActiveIngest(documentId)` — in the store, not inlined in the route,
     matching how `ingestFor` is placed.
  2. Ownership is checked FIRST (`findOwned`), then the guard, then the `DELETE`. A guard
     that answered first would return `409` for somebody else's document, confirming both
     that it exists and that it was ingested; a foreign document keeps the byte-identical
     `404 { error: "not_found", message: "no such document" }` it answers today. The final
     `DELETE` re-asserts ownership because it is the statement that actually decides.
  3. Local state only: the route never touches the wiki (the test registers a counting
     `DocumentIngestState` and asserts zero calls on every delete), and the message names
     the retraction endpoint rather than performing one — `POST /:id/retract` is S5.
  4. `retracted` is the only unblocking status, which is the S7 half: a retracted row
     describes content the wiki no longer holds, and a re-ingest resets the row, so
     everything-retracted deletes normally with its cascade.
  Evidence: `server/test/documents-delete-guard.test.ts` 7/7 (RED first: 4 of 7 failing
  against `bbe8593` — the three live-state `409` cases and the mixed retracted/requested
  one; the three preserve cases — all-retracted delete, no-rows delete, foreign `404` —
  passed before the change and still do), `cd server && npm test` 541/541,
  `npx tsc --noEmit` clean. Proven by execution: the guard, its non-Stack scope, the
  ownership ordering, the cascade on success, and the absence of an upstream call. Read
  from code, not executed: nothing about this path depends on the wiki envelope left open
  in `## Open risks` — the guard answers from our own rows.
  `server/test/documents.test.ts` stayed green unchanged, so no contract conflict: its
  delete case removes a document with no ingest rows, which is the split the guard needs.

L4 (worker): S3 landed — `content_hash` is written at upload and the listing answers the
ingest state. What changed and why:
  1. `POST /documents` hashes the stored bytes with `node:crypto` (`sha256`, plain lowercase
     hex, no prefix) and passes it into `DocumentStore.create`, so the column is written by
     the same statement as the bytes; a later `UPDATE` would leave rows with no identity and
     a second place deciding what the hash is. `DocumentRecord` gained `contentHash`, and
     every read that builds one now selects it.
  2. `IngestClient.listStackDocuments(stackId)` reads `/stacks/<id>/documents` — the Stack is a
     PATH segment there, unlike the job API's `?stackId=`, because one base URL serves both
     resource families.
  3. `server/src/api/document-ingest-state.ts` (new) holds the ONE comparison,
     `matchingWikiSource`, plus a 5 s per-Stack cache of the wiki listing and `readWikiRows`.
     `GET /documents` answers `contentHash` and `ingest { jobId, requestedAt, ingestedAt,
     current, known }`, `ingest: null` with no Stack or no `document_ingests` row, and
     `known: false` with NO `current` key when the wiki cannot be read (an unreadable answer is
     never cached, so a failure cannot be inherited as a stale success).
  4. `server/src/main.ts` passes the ingest client into `registerDocumentRoutes` only when a
     service is configured; otherwise every document answers `ingest: null` and nothing is
     called upstream.
  OPEN RISK, named in `## Open risks`: the wiki envelope in the test fixture is ASSUMED, not
  recorded (the service was not running, and its contract document is outside this project
  root). Fail-closed is proven by two unrecognised-envelope cases, and closing this is one
  read in S5.
  Evidence: `server/test/documents-ingest-state.test.ts` 11/11 (RED first: 9 of 10 failing
  against `8a85763`, the module absent; the unrecognised-envelope case was mutation-checked by
  adding `rows` to `COLLECTION_KEYS`, which failed it alone, then reverted),
  `cd server && npm test` 534/534, `npx tsc --noEmit` clean. Proven by execution: the whole
  listing contract, the cache window, the fail-closed paths and the hash of a known vector.
  Read from code, not executed: the production wiring in `main.ts`.

L1 (user, verbatim): "en la ui de ingest , hay botones en cada recurso para ingent hay ingest y remove ademas quisiera un check en los items ya ingestados, y quiero saber que hacer remove me gustaria que dispare una compilacion que haga delete, asi que dime que requieres del backend , que enpoints"

L2 (human, relayed by the Chief): (a) marking = ingested and current by hash, a changed file drops the mark by itself; (b) Remove decides nothing on our side, the panel only calls the retraction endpoint and llm-wiki owns the rest, no conditional branch on `current` in the client or the handler; (c) reversible: re-ingesting the same file restores the content, no permanent tombstone; (d) data model 1:N, one document with one ingest state per stack.

L3 (worker): S2 landed in `cff8f25` (`feat(api): record document ingests per stack`) — `server/src/db/document-store.ts`, `server/src/api/ingest-routes.ts`, `server/src/main.ts`, `server/test/document-ingest-record.test.ts`. Three defects/incomplete facts fixed, not just wired:
  1. `recordIngest` upserted `ON CONFLICT (document_id)`, a unique constraint migration 007 removed when it made the key `(document_id, stack_id)`. Postgres raises on a conflict target with no matching constraint, so the write would have failed on its first call, exactly as it failed silently before it had callers. It now names the composite key and RESETS `last_status` on re-ingest (the data half of S7, no tombstone).
  2. `ingestFor` filtered on `document_id + user_id` and returned `rows[0]`, which with N stacks answered with another Stack's job id. It now requires the stack and filters on it.
  3. The route records only after the upstream answers 2xx WITH a job id, and never for a source-kind job or a job that names no Stack. `server/src/main.ts` gained the one line that gives the seam its production call site (`ingests: documents`), approved by the Lead: the previous `recordIngest` had no callers and nobody noticed.
  Evidence: `server/test/document-ingest-record.test.ts` 10/10 (RED first: 6 of 8 failing), `cd server && npm test` 523/523 passing, `npx tsc --noEmit` clean. The store and route behaviour is proven by execution; the production wiring in `main.ts` is read from code, not executed by any test.
  Open for S3: `requested_at` keeps the FIRST request on re-ingest (documented in the store), and a document ingest with no named Stack writes no row.
