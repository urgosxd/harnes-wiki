# Feature: ui-recompile

A UI surface in the web client to re-compile a document and see its state and result.

Status: complete
Branch: feat/ui-recompile
Base: main = eb5a430c5dcd68713ef4dcd4f37d42cf91194cb5
Created: 2026-12-19
Requester: Manager (project assignment)

## Specs

S1 (verbatim from the project assignment). "Trigger a compile for a document or a stack FROM THE WEB, with visible state (idle/running/done/failed) and visible RESULT (what the compile returned: job id, status, counts, or the error the backend gave)."

S2 (verbatim). "If a findings/contradictions view already exists, make the recompile result reflect there; if it does not exist, do NOT invent a whole new subsystem - keep the minimum coherent with what the repo has."

S3 (verbatim). "The backend (llm-wiki-compiler) already has: POST /api/ingest -> POST /api/compile, ontology_contract=strict, contradictions findings/verdicts/blocks, resolution and supersede events. If the consumer lacks an endpoint or a contract field you need, DO NOT cross repos: STOP and report the exact contract you need (path, method, request/response shape, field names) so the Manager can coordinate it with the backend Manager. Prefer the existing consumer ingest routes over inventing new ones."

S4 (verbatim). "Ambiguity is expected (per-document button? per-stack? re-run after resolving/superseding?). Implement the minimal version coherent with what exists, and LIST the open questions in your report instead of guessing wide."

S5 (verbatim). "One scenario exercising the recompile flow through the UI: happy path plus one rejection/error path if applicable, in the tech the repo uses (vitest + testing-library for web if that is what is there; if playwright is configured, use it). Evidence: the command run and its raw output, RED before GREEN for the new behaviour, and pass/fail/skip counts. A skip is not a pass."

S6 (verbatim). "Create odd/tasks/ui-recompile.md (header, ## Specs with numbered S# quoting the user request verbatim, ## Tasks table | ID | Task | Spec | Route | Commit |, ## Log last with L1 = the user request verbatim) and ADD its filename to the census array in server/test/feature-doc.test.ts (~line 328) in the SAME commit or that test fails."

S7 (verbatim). "TDD where applicable: observe RED, then GREEN. Run the repo's own checks: server suite (cd server && node --experimental-strip-types --test test/*.test.ts), server typecheck (npm run typecheck), web tests (cd web && npm test), web typecheck (npm run typecheck). Report counts including skips."

S8 (verbatim). "NEVER touch the primary checkout /home/urgosxd/Desktop/ofk/AgentDocumentor: it must stay clean at eb5a430c (dirty=no, untracked=0) because four pair records pin that tree to that SHA. Work only in your linked worktree."

S9 (verbatim). "Note in the report: moving the frontend means an integration to main will require RE-CERTIFICATION of the pair (the four records pin eb5a430c)."

## Tasks

| ID | Task | Spec | Route | Commit |
| --- | --- | --- | --- | --- |
| T1 | Feature document `odd/tasks/ui-recompile.md` and its census entry in `server/test/feature-doc.test.ts` | S6 | worker | 7381c834b8cb9722db3e9fe39bd774e2594a45a8 |
| T2 | Web re-compile surface: per-document re-compile trigger with visible idle/running/done/failed state and visible result, reflected in the existing findings view, with UI scenario tests | S1, S2, S3, S4, S5, S7 | worker | 76f70881501a281213f1535596d4fecbb92742d8 |

## Log

L1 (requester's original request, verbatim):

Project assignment for branch feat/ui-recompile:

Lead for the CONSUMER repo /home/urgosxd/Desktop/ofk/AgentDocumentor. New feature, new branch, new run. Base: main = eb5a430c5dcd68713ef4dcd4f37d42cf91194cb5. Suggested branch: feat/ui-recompile (create a LINKED worktree from that base; if your tooling needs a branch name, use exactly that).

HARD BOUNDARIES (a violation invalidates the pair's records):
- NEVER touch the primary checkout /home/urgosxd/Desktop/ofk/AgentDocumentor: it must stay clean at eb5a430c (dirty=no, untracked=0) because four pair records pin that tree to that SHA. Work only in your linked worktree.
- No push, no merge, no make, no testenv. Do NOT touch llm-wiki-compiler or test-wiki-agent. Do NOT touch pairs/llmwiki-agentdoc, evidence/, or the frozen core 5322f43.

PHASE 1 - RECON (read-only, report with file:line BEFORE writing):
- What exists today for ingest/compile in the consumer: server/src/api/ingest-routes.ts, /api/ingest/jobs, /api/compile (grep the real paths; do not assume these exist), server/src/ingest/client.ts, and the web views under web/src (components, lib/api.ts, use-ingest.ts).
- What the web shows today about contradictions/findings/verdicts/blocks/resolutions, if anything.
- Whether any re-compile or compile trigger exists from the UI already (routes, components, buttons).
- What test tech the repo actually uses (web: vitest/jsdom? any playwright config? server: node:test) and what gates exist (package.json scripts, scripts/ci.sh).
Report the recon first, then proceed.

PHASE 2 - FEATURE: a UI surface to RE-COMPILE.
- Trigger a compile for a document or a stack FROM THE WEB, with visible state (idle/running/done/failed) and visible RESULT (what the compile returned: job id, status, counts, or the error the backend gave).
- If a findings/contradictions view already exists, make the recompile result reflect there; if it does not exist, do NOT invent a whole new subsystem - keep the minimum coherent with what the repo has.
- The backend (llm-wiki-compiler) already has: POST /api/ingest -> POST /api/compile, ontology_contract=strict, contradictions findings/verdicts/blocks, resolution and supersede events. If the consumer lacks an endpoint or a contract field you need, DO NOT cross repos: STOP and report the exact contract you need (path, method, request/response shape, field names) so the Manager can coordinate it with the backend Manager. Prefer the existing consumer ingest routes over inventing new ones.
- Ambiguity is expected (per-document button? per-stack? re-run after resolving/superseding?). Implement the minimal version coherent with what exists, and LIST the open questions in your report instead of guessing wide.

PHASE 3 - UI SCENARIO with evidence:
- One scenario exercising the recompile flow through the UI: happy path plus one rejection/error path if applicable, in the tech the repo uses (vitest + testing-library for web if that is what is there; if playwright is configured, use it). Evidence: the command run and its raw output, RED before GREEN for the new behaviour, and pass/fail/skip counts. A skip is not a pass.

PHASE 4 - ODD + CHECKS:
- Create odd/tasks/ui-recompile.md (header, ## Specs with numbered S# quoting the user request verbatim, ## Tasks table | ID | Task | Spec | Route | Commit |, ## Log last with L1 = the user request verbatim) and ADD its filename to the census array in server/test/feature-doc.test.ts (~line 328) in the SAME commit or that test fails.
- TDD where applicable: observe RED, then GREEN. Run the repo's own checks: server suite (cd server && node --experimental-strip-types --test test/*.test.ts), server typecheck (npm run typecheck), web tests (cd web && npm test), web typecheck (npm run typecheck). Report counts including skips.
- Note in the report: moving the frontend means an integration to main will require RE-CERTIFICATION of the pair (the four records pin eb5a430c).

RETURN: recon with file:line; what you built and the diff stat; the UI scenario and its raw evidence; RED/GREEN; every FAILED/SKIPPED/UNPROVEN check; the exact backend contract gap if any; open questions for the user; commit SHAs (full 40); and whether integration needs re-certification. Do not write "ready to merge".

L2 (worker T1 evidence, 2026-12-19): Closed T1 (feature document + census entry; no slice boundary beyond T1). Added `odd/tasks/ui-recompile.md` and inserted `"ui-recompile.md"` after `"ui-improve.md"` in the census array of `server/test/feature-doc.test.ts`. Observed RED before the census edit: the census test flagged `ui-recompile.md` alongside pre-existing `chat-mermaid-codeblocks.md`. After the edit, `cd server && node --experimental-strip-types --test test/feature-doc.test.ts` exits 1 with `# tests 62 / # pass 58 / # fail 4 / # skipped 0`: the 4 failures are pre-existing at base `eb5a430c` (same 4 failures observed on a base archive copy: `chat-mermaid-codeblocks.md` pending-row mismatch, `chat-mermaid-codeblocks.md` missing from the census, 3 legacy documents missing header/tasks, legacy exemption list mismatch). No failure names `ui-recompile.md`; its two per-document tests pass.

L3 (worker T2 evidence, 2026-12-19). Closed T2 (this work unit is the whole web re-compile surface; no slice boundary inside it — T1 holds the feature document, T2 holds code + tests, and no further task slice was cut). Convention: user-facing copy lives only in `web/src/lib/ingest-texts.ts` (`INGEST_TEXTS.es`, neutral Spanish, wire vocabulary untranslated) and is read through `ingestText(key)`; the settled per-document result is the discriminated union `DocumentRecompileOutcome` (kind `done` | `failed`) rendered through the exhaustive `Record<DocumentRecompileOutcome["kind"], ...>` table `DOCUMENT_RECOMPILE_TEXT` and the exported `documentRecompileText`, never an overload of `DocumentRemovalOutcome`; in-flight markers are `ReadonlySet<string>` (`recompilingIds`); the hook action is verb-first `recompileDocument`, resolving its Stack through the single `effectiveStackId` helper, reusing `client.startIngestForDocument(id, { compile: true, stackId })` (the existing `POST /api/ingest/jobs`, Stack in the JSON body, no new server endpoint) and the existing `follow` loop (refactored into one shared internal `followJob` so no second poller is created for the same job); all three hand-built `UseIngestResult` `fakeIngest` literals were updated (`web/src/components/corpus-lint-panel.test.tsx`, `web/src/components/ingest-jobs.test.tsx`, `web/src/components/ingest-panel-controls.test.tsx`) and the new fields stay REQUIRED on `UseIngestResult`. TDD: RED before implementation with `cd web && npx vitest run src/lib/use-ingest.test.ts src/components/ingest-jobs.test.tsx src/components/ingest-panel-controls.test.tsx` -> 15 failed / 144 passed (159) with `recompileDocument is not a function` and missing row-state/button queries; GREEN after implementation with the same command -> 4 files, 159 passed. Checks after the final `fakeIngest` edit: `cd web && npm run typecheck` exit 0; `cd web && npm test` 28 files / 864 tests passed, 0 failed, 0 skipped (exit 0); `cd server && npm run typecheck` exit 0. Server suite `cd server && node --experimental-strip-types --test test/*.test.ts`: `# tests 584 / # pass 507 / # fail 6 / # skipped 71`, the 4 pre-existing failures named in L2 plus 2 further base failures reproduced on an isolated `git archive eb5a430c` copy (`every citation in the feature document resolves to a real, non-empty line` and `no AGENTS.md content reaches the system prompt`); the 71 skips are DB/model-credential gated. Commit: pending close-out.

L4 (worker T2 follow-up, 2026-12-19): Independent verifier `t2-verify` returned NO blockers for T2 and handed two S1/S3 boundary probes, which were folded into the existing `web/src/lib/use-ingest.test.ts` (no separate probe file, adapted to the file's own `job`/`harness`/`renderIngest` fixtures): (a) a compile that settles `busy` records kind `failed` — never `done` — with the followed job id and a non-empty message; (b) a refused POST answering `502` with an EMPTY body still yields a non-empty failed message with `jobId: null`, no poll of `/ingest/jobs/job_recompile_1`, and an empty `recompilingIds`. Both probes PASSED against the existing T2 implementation with no source change. Evidence: `cd web && npx vitest run src/lib/use-ingest.test.ts` exit 0 (2 matched files / 51 tests passed — 9 in `use-ingest.test.ts`); `cd web && npm run typecheck` exit 0; `cd web && npm test` 28 files / 866 tests passed, 0 failed, 0 skipped (exit 0). No Specs, Tasks or other Log entries were touched.

L5 (close-out, 2026-12-19): Independent feature-close verifier `close-verify` (did not implement the change) returned no blockers: S1, S2, S3, S4, S5, S6, S7, S8 MET; S9 is a report duty — integrating this branch to main requires RE-CERTIFICATION of the pair because the four pair records pin eb5a430c. Checks on commit 76f70881 (verifier isolated archive copy): `cd web && npm run typecheck` exit 0; `cd web && npm test` 28 files / 866 tests passed, 0 failed, 0 skipped (exit 0); `cd server && npm run typecheck` exit 0; `cd server && node --experimental-strip-types --test test/*.test.ts` exit 1 — `# tests 584 / # pass 484 / # fail 5 / # skipped 95` in the verifier environment (worker environment: 507 pass / 6 fail / 71 skip). Every failure is pre-existing at base eb5a430c (verified on a base archive: same failing names): `every citation in the feature document resolves to a real, non-empty line`, `chat-mermaid-codeblocks.md: the rows and the header agree about what is pending`, `every task-shaped table is evaluated, so a new shape cannot slip in unread`, `every feature document satisfies the structural rules it is subject to`, `the declared legacy exemption is exactly the corpus, in both directions`; the worker-env sixth failure `no AGENTS.md content reaches the system prompt` is credential-gated and skipped without Pi credentials. Skips are Postgres/DB-gated and Pi-credential-gated (plus 4 git-checkout-gated in the archive env); a skip is not a pass. Independent RED/GREEN: RED with the three pre-T2 implementation files restored to 7381c834 -> 17 failed / 144 passed (161); GREEN on 76f70881 -> 4 files / 161 passed. gentle_review assess limitation: native assess failed on the untracked-file declaration (the new untracked test file); the returned RDD-off plan is writer self-verification with no independent verifier because no Task Size high-risk item applies (Risk: none). Commits: T1 7381c834b8cb9722db3e9fe39bd774e2594a45a8; T2 76f70881501a281213f1535596d4fecbb92742d8. Backend contract gap reported to the Manager: the consumer has no /api/compile or stack-wide compile route, sends no ontology_contract field, and has no contradictions findings/verdicts/blocks or resolution/supersede event contract. This close-out is a docs-only commit.
