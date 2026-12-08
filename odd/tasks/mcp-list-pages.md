# Feature: list_pages in the read-only MCP grant

The shipped read-only grant names every page read except the one that lists pages, so
`list_pages` was intersected away before any session could activate it. This record grants
it and pins the mechanism with an ungated test.

Status: in progress
Branch: feat/mcp-list-pages
Base: 25a40b93196f55ded5d260b2ba089dbbe6311bc5
Created: 2025-12-08
Requester: Chief, through the environment Manager (consumer component of the mcp-list-pages pair)
RUN_ID: mcp-list-pages-consumer

## Specs

S1. The claim under protection, verbatim: "a read-only agent holding only the shipped read-only grant set can call list_pages and receive the page list". The bound on that evidence, verbatim: "This evidence proves that the grant reaches the runtime's tool-definition set. It does not prove that a live model session can invoke list_pages end to end." The change: exactly ONE literal `"list_pages",` added to `MCP_READ_ONLY_WIKI_TOOLS` in `server/src/pi/mcp-tools.ts` (the array at :26-33), placed after `"search_pages"` (:28). Nothing else in that file changes; `MCP_STACK_TOOLS` (:16-23) and `MCP_WRITE_TOOLS` (:49-55) stay untouched.

S2. The intersection at `server/src/pi/tenant-runtime.ts:230` becomes an exported pure helper `grantedTools(exposed, published)` — a literal move with identical semantics and the identical direction: it iterates the GRANT list and keeps the names the host publishes. No new guard, no new branch, no third argument, no new module, no new dependency; budget +9/-1 in that file and nothing else under `server/src/`. The `create()` path keeps calling it, so the helper is wired where the tools are actually built, and the `proxyMcpTools` call above it keeps the full descriptor lookup.

S3. The duplicate-looking rule in `server/scripts/provision-mcp.mjs:305` (`checkHostGrants`) is NOT collapsed with this helper: it answers the opposite direction — a granted name the host withholds is an operator error — and `server/test/provision-mcp.test.ts:305-313` pins that deliberately. `server/test/mcp-request-timeout.test.ts` is credential-gated and off-topic here; it is never cited as evidence.

S4. A new ungated `server/test/mcp-tool-grants.test.ts` (node:test, neighbour style, no ModelRuntime, no credentials, no DB, no network) carries these checks, every one driven by the real `MCP_READ_TOOLS` literal and never by a hand-written array:
  T4. `resolveMcpProvisioning({ MCP_SERVER_URL: "http://host.test/mcp" }).tools` deep-equals `[...MCP_READ_TOOLS]` and contains `list_pages`; with `MCP_GRANT_ALL_TOOLS: "true"` it deep-equals `[...MCP_ALL_TOOLS]`. It imports from `server/src/pi/mcp-provision.ts`, whose db import is `import type`, so no pool opens; the URL must be absolute http(s) and not 0.0.0.0, which throws by design.
  T1. `grantedTools(MCP_READ_TOOLS, publishedHostNames)` contains `list_pages`, and every shipped name survives a fully publishing host.
  T2. Permanent NEGATIVE CONTROL: `grantedTools(MCP_READ_TOOLS.filter((n) => n !== "list_pages"), publishedHostNames)` does NOT contain `list_pages` — the filter decides, not the host.
  T3. Derived runtime-surface floors: the derived set is non-empty, `read_page` present by name, `list_pages` present by name. No hardcoded twelve- or thirteen-name fixture.
  T3-LINT. A text guard that `server/src/pi/tenant-runtime.ts` contains `grantedTools(tenant.exposedMcpTools`. It is labelled in the test as a LINT and never as evidence: it stays green if that line is commented out or moved into dead code.
  There is no fourth derived-surface test on purpose: T4 pins row == `MCP_READ_TOOLS` when `MCP_GRANT_ALL_TOOLS` is unset, so `filter(literal, published) == filter(row, published)` follows by transitivity, and a fourth assertion would restate that equivalence instead of adding evidence.

S5. RED before GREEN, in this order: the tests are written against the pre-edit literal and run first (`cd server && node --experimental-strip-types --test test/mcp-tool-grants.test.ts`), the failing assertion is the NAMED one and its message names `list_pages`; only then the S1 literal is added and the same command captures GREEN. A compile, import or missing-symbol red is reported plainly as the WEAKER proof, never as the named assertion.

S6. Docs, with no restructuring and no new sections, and exactly four lines considered: `list_pages` joins the existing GRANT enumeration at `README.md:1425-1426`, one entry, and no numeral; the count is REMOVED from `README.md:1417` — "It grants twelve tools, all of them reads:" becomes "It grants only read tools:" (the Chief-approved wording), bullet list unchanged, and no numeral replaces it anywhere in this repository: "thirteen" is forbidden, because a prose count no test pins goes stale on the next addition, so the defect CLASS goes, not just this instance; `server/scripts/provision-mcp.mjs:286` loses its number and says the operator sees a green "provisioned N tool(s)", leaving the derived print at :442 untouched. `README.md:256-258` is NOT edited: it enumerates the names the shipped role body uses, not the grant, so `list_pages` is correctly absent from it, and editing `server/agents/wiki-agentic-search.md` is FORBIDDEN — that changes what the model is told to do, a prompt change beyond the one added read capability; a tool is offered to the model whether or not the prompt names it. `README.md:1375-1379`, the sample block carrying 12 / 12 / 5, is HELD byte-identical pending a Chief ruling, so this change leaves it numerically stale and that is reported as a pending item, never silently corrected. `server/skills/llm-wiki-mcp/SKILL.md:3` is NOT edited — it is the provider's host-surface document; `odd/tasks/role-by-volume.md` is a historical record and stays untouched; and every other numeral in the tree is HISTORY and stays: `README.md:1383`'s "provisioned 11 tool(s)", `provision-mcp.mjs:110-112`, `:227`, `:445-446`, and `provision-mcp.test.ts:205`, `:219`, `:222` narrate defects that were real when they were written and are not to be tidied.

S7. Non-goals: no tool renamed, no schema changed, no behaviour beyond the one added read capability, no unrelated defect fixed (reported instead), no credential-shaped file fabricated.

## Tasks

| ID | Task | Spec | Route | Commit |
| --- | --- | --- | --- | --- |
| T1 | Open this record and declare it in the feature-document census | S6 | gentle-ai-worker | pending |
| T2 | Extract `grantedTools` from the runtime intersection, a literal move | S2 | gentle-ai-worker | pending |
| T3 | RED-first test file, the `list_pages` literal, the README lines and the count-agnostic wording | S1, S4, S5, S6 | gentle-ai-worker | pending |
| T4 | Close the record: real SHAs, verdicts, every failed and skipped check | S1-S7 | gentle-ai-worker | pending |

## Log

L1 (request, verbatim): claim under protection — "a read-only agent holding only the shipped read-only grant set can call list_pages and receive the page list"; limiter, verbatim and character for character — "This evidence proves that the grant reaches the runtime's tool-definition set. It does not prove that a live model session can invoke list_pages end to end." Branch feat/mcp-list-pages from base 25a40b93196f55ded5d260b2ba089dbbe6311bc5, RUN_ID mcp-list-pages-consumer, consumer (harness) component of the pair. Three slices: C0 this record plus the census line, C1 the grantedTools extraction, C2 the literal plus tests plus docs. The limiter sentence is held verbatim for the PR body, which this branch does not create.

L2 (C0 evidence, observed, cwd `server`): `node --experimental-strip-types --test test/feature-doc.test.ts` -> tests 60, pass 56, fail 4, skipped 0. The four are `chat-mermaid-codeblocks.md: the rows and the header agree about what is pending`, `every task-shaped table is evaluated, so a new shape cannot slip in unread`, `every feature document satisfies the structural rules it is subject to`, `the declared legacy exemption is exactly the corpus, in both directions`. All four fail identically at base 25a40b9 in an isolated `git archive` copy (tests 58, pass 54, fail 4, same names); the census delta is `chat-mermaid-codeblocks.md` alone, so `mcp-list-pages.md` was accepted as declared and its two generated structural subtests pass (58 -> 60). `node --experimental-strip-types --test test/*.test.ts` -> tests 368, pass 331, fail 37, cancelled 0, skipped 0, todo 0; the 37 failing names are identical, name for name, to base (same isolated copy: tests 366, pass 325, fail 37, skipped 4, the 4 skips being the `needs the git checkout` guards that only skip outside a checkout, which accounts exactly for the +6 pass and +2 tests). `npm run typecheck` -> `sh: 1: tsc: not found`: this worktree carries no `node_modules` and there is no `tsc` on PATH, so the typecheck runner is unavailable here, identically at base; nothing was installed, since dependency mutation is not authorized in this task. `git status --short` -> `M server/test/feature-doc.test.ts` and `?? odd/tasks/mcp-list-pages.md`, nothing else. TDD is not applicable to C0: one markdown record plus one line of a declared census array, with no behaviour to observe RED. T1 stays `pending` until the C0 commit exists; this task made no commit.

L3 (Manager ruling R1 / Q1): the count at `README.md:1417` is REMOVED, not re-derived. Chief-approved wording: "It grants only read tools:" with the unchanged bullet list. No numeral replaces it anywhere in this repository; "thirteen" is forbidden. Reason: a prose count that no test pins goes stale on the next addition, so the defect class is retired, not moved — the same criterion already applied to `provision-mcp.mjs:286`.

L4 (Manager ruling R2 / Q2): `README.md:257-258` describes the role body's tool names, not the grant; `list_pages` is correctly absent; the role body does not name it. The entry is dropped from S6 and the file stays untouched. Editing `server/agents/wiki-agentic-search.md` is FORBIDDEN rather than merely unauthorised: it changes what the model is told to do, and the brief's non-goal is that the only capability change is adding one read-only tool to the read-only grant set.

L5 (correction, our line-number error): the Lead reported and the Manager repeated that `README.md:1426` says twelve. That is false and it is corrected here from the file itself: `README.md:1426` carries no numeral ("`wiki_status`, `lint_wiki`."), and the only count in that region is `README.md:1417` — "It grants twelve tools, all of them reads:". Verified line by line at 25a40b9 and recorded so the record does not inherit the mistake. Every line number in this document was re-read from the file before this entry was written.

L6 (F11, the category distinction the Chief requires): exactly ONE count defect is INHERITED, and exactly TWO lines are FALSIFIED by this change. INHERITED: `server/scripts/provision-mcp.mjs:286` said 11 while the literal yields 12 at 25a40b93196f55ded5d260b2ba089dbbe6311bc5 — pre-existing, not caused here. FALSIFIED by the added tool: `README.md:1417` (a numeral this change would make wrong, hence its removal) and the `README.md:1376-1378` sample block, which is held pending a Chief ruling. Everything else that carries a numeral is history and stays. No line is corrected "for tidiness".
