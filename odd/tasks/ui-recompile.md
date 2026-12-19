# Feature: ui-recompile

A UI surface in the web client to re-compile a document and see its state and result.

Status: in progress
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
| T1 | Feature document `odd/tasks/ui-recompile.md` and its census entry in `server/test/feature-doc.test.ts` | S6 | worker | pending |
| T2 | Web re-compile surface: per-document re-compile trigger with visible idle/running/done/failed state and visible result, reflected in the existing findings view, with UI scenario tests | S1, S2, S3, S4, S5, S7 | worker | pending |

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
