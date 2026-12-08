# Feature: list_pages in the read-only MCP grant

The shipped read-only grant names every page read except the one that lists pages, so
`list_pages` was intersected away before any session could activate it. This record grants
it and pins the mechanism with an ungated test.

Status: complete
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

S6. Docs, with no restructuring and no new sections, and exactly four lines considered: `list_pages` joins the existing GRANT enumeration at `README.md:1425-1426`, one entry, and no numeral; the count is REMOVED from `README.md:1417` — "It grants twelve tools, all of them reads:" becomes "It grants only read tools:" (the Chief-approved wording), bullet list unchanged, and no numeral replaces it anywhere in this repository: "thirteen" is forbidden, because a prose count no test pins goes stale on the next addition, so the defect CLASS goes, not just this instance; `server/scripts/provision-mcp.mjs:286` loses its number and says the operator sees a green "provisioned N tool(s)", leaving the derived print at :442 untouched. `README.md:256-258` is NOT edited: it enumerates the names the shipped role body uses, not the grant, so `list_pages` is correctly absent from it, and editing `server/agents/wiki-agentic-search.md` is FORBIDDEN — that changes what the model is told to do, a prompt change beyond the one added read capability; a tool is offered to the model whether or not the prompt names it. `README.md:1375-1379`, the sample block carrying 12 / 12 / 5, is HELD byte-identical pending a Chief ruling, so this change leaves it numerically stale and that is reported as a pending item, never silently corrected; that block's own numbers were CORRECT for the 2026-11-18 host build they were measured against (`README.md:1429`) and are FROZEN until a Chief decision (A1/A2), so it is a stale snapshot, not an arithmetic error of ours. `server/skills/llm-wiki-mcp/SKILL.md:3` is NOT edited — it is the provider's host-surface document; `odd/tasks/role-by-volume.md` is a historical record and stays untouched; and every other numeral in the tree is HISTORY and stays: `README.md:1383`'s "provisioned 11 tool(s)", `provision-mcp.mjs:110-112`, `:227`, `:445-446`, and `provision-mcp.test.ts:205`, `:219`, `:222` narrate defects that were real when they were written and are not to be tidied.

S7. Non-goals: no tool renamed, no schema changed, no behaviour beyond the one added read capability, no unrelated defect fixed (reported instead), no credential-shaped file fabricated.

## Tasks

| ID | Task | Spec | Route | Commit |
| --- | --- | --- | --- | --- |
| T1 | Open this record and declare it in the feature-document census | S6 | gentle-ai-worker | c918fe725e0c4db6aa315a683fb400261a57a8f0 |
| T2 | Extract `grantedTools` from the runtime intersection, a literal move | S2 | gentle-ai-worker | 2918049f54da73f9919858f218dbc09d227a3955 |
| T3 | RED-first test file, the `list_pages` literal, the README lines and the count-agnostic wording | S1, S4, S5, S6 | gentle-ai-worker | e2a405e8800ffd57393441fee0f6cf5f3fd68540 |
| T4 | Close the record: real SHAs, verdicts, every failed and skipped check | S1-S7 | gentle-ai-worker | this commit |

## Log

L1 (request, verbatim): claim under protection — "a read-only agent holding only the shipped read-only grant set can call list_pages and receive the page list"; limiter, verbatim and character for character — "This evidence proves that the grant reaches the runtime's tool-definition set. It does not prove that a live model session can invoke list_pages end to end." Branch feat/mcp-list-pages from base 25a40b93196f55ded5d260b2ba089dbbe6311bc5, RUN_ID mcp-list-pages-consumer, consumer (harness) component of the pair. Three slices: C0 this record plus the census line, C1 the grantedTools extraction, C2 the literal plus tests plus docs. The limiter sentence is held verbatim for the PR body, which this branch does not create.

L2 (C0 evidence, observed, cwd `server`): `node --experimental-strip-types --test test/feature-doc.test.ts` -> tests 60, pass 56, fail 4, skipped 0. The four are `chat-mermaid-codeblocks.md: the rows and the header agree about what is pending`, `every task-shaped table is evaluated, so a new shape cannot slip in unread`, `every feature document satisfies the structural rules it is subject to`, `the declared legacy exemption is exactly the corpus, in both directions`. All four fail identically at base 25a40b93196f55ded5d260b2ba089dbbe6311bc5 in an isolated `git archive` copy (tests 58, pass 54, fail 4, same names); the census delta is `chat-mermaid-codeblocks.md` alone, so `mcp-list-pages.md` was accepted as declared and its two generated structural subtests pass (58 -> 60). `node --experimental-strip-types --test test/*.test.ts` -> tests 368, pass 331, fail 37, cancelled 0, skipped 0, todo 0; the 37 failing names are identical, name for name, to base (same isolated copy: tests 366, pass 325, fail 37, skipped 4, the 4 skips being the `needs the git checkout` guards that only skip outside a checkout, which accounts exactly for the +6 pass and +2 tests). `npm run typecheck` -> `sh: 1: tsc: not found`: this worktree carries no `node_modules` and there is no `tsc` on PATH, so the typecheck runner is unavailable here, identically at base; nothing was installed, since dependency mutation is not authorized in this task. `git status --short` -> `M server/test/feature-doc.test.ts` and `?? odd/tasks/mcp-list-pages.md`, nothing else. TDD is not applicable to C0: one markdown record plus one line of a declared census array, with no behaviour to observe RED. T1 stays `pending` until the C0 commit exists; this task made no commit.

L3 (Manager ruling R1 / Q1): the count at `README.md:1417` is REMOVED, not re-derived. Chief-approved wording: "It grants only read tools:" with the unchanged bullet list. No numeral replaces it anywhere in this repository; "thirteen" is forbidden. Reason: a prose count that no test pins goes stale on the next addition, so the defect class is retired, not moved — the same criterion already applied to `provision-mcp.mjs:286`.

L4 (Manager ruling R2 / Q2): `README.md:257-258` describes the role body's tool names, not the grant; `list_pages` is correctly absent; the role body does not name it. The entry is dropped from S6 and the file stays untouched. Editing `server/agents/wiki-agentic-search.md` is FORBIDDEN rather than merely unauthorised: it changes what the model is told to do, and the brief's non-goal is that the only capability change is adding one read-only tool to the read-only grant set.

L5 (correction, our line-number error): the Lead reported and the Manager repeated that `README.md:1426` says twelve. That is false and it is corrected here from the file itself: `README.md:1426` carries no numeral ("`wiki_status`, `lint_wiki`."), and the only count in that region is `README.md:1417` — "It grants twelve tools, all of them reads:". Verified line by line at 25a40b93196f55ded5d260b2ba089dbbe6311bc5 and recorded so the record does not inherit the mistake. Every line number in this document was re-read from the file before this entry was written.

L6 (F11, the category distinction the Chief requires): exactly ONE count defect is INHERITED, and exactly TWO lines are FALSIFIED by this change. INHERITED: `server/scripts/provision-mcp.mjs:286` said 11 while the literal yields 12 at 25a40b93196f55ded5d260b2ba089dbbe6311bc5 — pre-existing, not caused here. FALSIFIED by the added tool: `README.md:1417` (a numeral this change would make wrong, hence its removal) and the `README.md:1376-1378` sample block, which is held pending a Chief ruling. Everything else that carries a numeral is history and stays. No line is corrected "for tidiness".

L7 (C0 verification, re-run by the Lead, observed, cwd `server`): `node --experimental-strip-types --test test/feature-doc.test.ts` -> tests 60, pass 56, fail 4, cancelled 0, skipped 0, todo 0; transcript captured at /tmp/lead-focused-c0.txt, sha256 ae15845c2cf4f4e070f59adf55e68ed824a9625ba5f2fb74c9af37e9979a2432. `node --experimental-strip-types --test test/*.test.ts` -> tests 368, suites 15, pass 331, fail 37, cancelled 0, skipped 0, todo 0; transcript /tmp/lead-suite-c0.txt, sha256 dc6efd9f53efb2cfbf8c3de42443edb52d1b6acc9c7a3b6a880d20ff754b5570. The Lead's OWN base run, from `git archive 25a40b93196f55ded5d260b2ba089dbbe6311bc5` extracted to /tmp/lead-base-c0, same command -> tests 366, suites 15, pass 325, fail 37, cancelled 0, skipped 4, todo 0; transcript /tmp/lead-base-suite-c0.txt, sha256 feb939b86e4fffb23bac68ecdc55873ca8173a8d0b0ee187ae6de77c79e2f5ca; the 37 `not ok` names are identical, name for name, to the branch's 37 (a `diff` of the sorted name sets is empty), and the 4 base skips are the `needs the git checkout` guards that only skip outside a real checkout, which is exactly the +6 pass and +2 tests. `npm run typecheck` -> PASS, no diagnostics; this worktree has no `node_modules`, so the Lead ran it against the sibling checkout's installed toolchain (/home/urgosxd/Desktop/ofk/AgentDocumentor) through a transient `node_modules` symlink removed in the same command, and `git status --short` was clean afterwards; recorded because it is not the default runner. `git status --short` before the C0 commit: `M server/test/feature-doc.test.ts` plus `?? odd/tasks/mcp-list-pages.md`, nothing else. C0 was committed by the Lead as c918fe725e0c4db6aa315a683fb400261a57a8f0.

L8 (Manager ruling, correction to L6's category statement): exactly ONE inherited count defect — `provision-mcp.mjs:286` says 11 while the literal yields 12 at 25a40b93196f55ded5d260b2ba089dbbe6311bc5; exactly TWO lines our change falsifies — `README.md:1417` and, later, the held `:1375-1379` block if the Chief rules A1; and the README block's own numbers were CORRECT for the host build they were measured against (`README.md:1429`), so it is a stale snapshot, not an inherited arithmetic error. The block is FROZEN byte-identical until the Manager says otherwise, and it is never described as wrong at base. L6 keeps its wording as the record of what was believed when it was written; this entry is the correction.

L9 (RED, run by the Lead before this task, observed): the RED was run by the Lead, not by a worker, against the pre-edit literal at HEAD 2918049f54da73f9919858f218dbc09d227a3955, where `grep -c list_pages server/src/pi/mcp-tools.ts` -> `0`. It is the NAMED ASSERTION, not a cascade: three assertions failed and each failure message names `list_pages` — the provisioning includes ("the shipped read-only set must grant list_pages, or a read-only agent cannot list pages"), the runtime surface includes ("the runtime tool surface must contain list_pages: the host publishes it, so only a missing grant removes it"), and the derived floors ("list_pages must reach the tool surface, or the agent cannot discover pages it was not told about") — while the negative control and the LINT passed as designed. The complete transcript, verbatim and byte for byte from /tmp/lead-red-c2.txt:

```text
TAP version 13
# Subtest: provisioning selects the shipped read-only set
not ok 1 - provisioning selects the shipped read-only set
  ---
  duration_ms: 1.551949
  type: 'test'
  location: '/home/urgosxd/.herdr/worktrees/AgentDocumentor/feat-mcp-list-pages/server/test/mcp-tool-grants.test.ts:35:1'
  failureType: 'testCodeFailure'
  error: 'the shipped read-only set must grant list_pages, or a read-only agent cannot list pages'
  code: 'ERR_ASSERTION'
  name: 'AssertionError'
  expected: true
  actual: false
  operator: '=='
  stack: |-
    TestContext.<anonymous> (file:///home/urgosxd/.herdr/worktrees/AgentDocumentor/feat-mcp-list-pages/server/test/mcp-tool-grants.test.ts:43:10)
    Test.runInAsyncScope (node:async_hooks:214:14)
    Test.run (node:internal/test_runner/test:1047:25)
    Test.start (node:internal/test_runner/test:944:17)
    startSubtestAfterBootstrap (node:internal/test_runner/harness:296:17)
  ...
# Subtest: the grant reaches the runtime tool surface, list_pages included
not ok 2 - the grant reaches the runtime tool surface, list_pages included
  ---
  duration_ms: 0.236483
  type: 'test'
  location: '/home/urgosxd/.herdr/worktrees/AgentDocumentor/feat-mcp-list-pages/server/test/mcp-tool-grants.test.ts:60:1'
  failureType: 'testCodeFailure'
  error: 'the runtime tool surface must contain list_pages: the host publishes it, so only a missing grant removes it'
  code: 'ERR_ASSERTION'
  name: 'AssertionError'
  expected: true
  actual: false
  operator: '=='
  stack: |-
    TestContext.<anonymous> (file:///home/urgosxd/.herdr/worktrees/AgentDocumentor/feat-mcp-list-pages/server/test/mcp-tool-grants.test.ts:62:10)
    Test.runInAsyncScope (node:async_hooks:214:14)
    Test.run (node:internal/test_runner/test:1047:25)
    Test.processPendingSubtests (node:internal/test_runner/test:744:18)
    Test.postRun (node:internal/test_runner/test:1173:19)
    Test.run (node:internal/test_runner/test:1101:12)
    async startSubtestAfterBootstrap (node:internal/test_runner/harness:296:3)
  ...
# Subtest: the filter decides, not the host: a grant without list_pages does not gain it
ok 3 - the filter decides, not the host: a grant without list_pages does not gain it
  ---
  duration_ms: 0.188852
  type: 'test'
  ...
# Subtest: the derived surface is not empty and names both page reads
not ok 4 - the derived surface is not empty and names both page reads
  ---
  duration_ms: 0.140102
  type: 'test'
  location: '/home/urgosxd/.herdr/worktrees/AgentDocumentor/feat-mcp-list-pages/server/test/mcp-tool-grants.test.ts:93:1'
  failureType: 'testCodeFailure'
  error: 'list_pages must reach the tool surface, or the agent cannot discover pages it was not told about'
  code: 'ERR_ASSERTION'
  name: 'AssertionError'
  expected: true
  actual: false
  operator: '=='
  stack: |-
    TestContext.<anonymous> (file:///home/urgosxd/.herdr/worktrees/AgentDocumentor/feat-mcp-list-pages/server/test/mcp-tool-grants.test.ts:97:10)
    Test.runInAsyncScope (node:async_hooks:214:14)
    Test.run (node:internal/test_runner/test:1047:25)
    Test.processPendingSubtests (node:internal/test_runner/test:744:18)
    Test.postRun (node:internal/test_runner/test:1173:19)
    Test.run (node:internal/test_runner/test:1101:12)
    async Test.processPendingSubtests (node:internal/test_runner/test:744:7)
  ...
# Subtest: LINT (never evidence): create() calls the shared helper
ok 5 - LINT (never evidence): create() calls the shared helper
  ---
  duration_ms: 0.2207
  type: 'test'
  ...
1..5
# tests 5
# suites 0
# pass 2
# fail 3
# cancelled 0
# skipped 0
# todo 0
# duration_ms 808.454378
```

Transcript sha256, observed with `sha256sum /tmp/lead-red-c2.txt`: 9d5534be1ab18c97be0e98e658352954f2a92f8579411344096e34f3d7b91239.

L10 (C1 verification, plus corrections to the suite evidence in L2 and L7 and to S2's budget): C1 is committed as `2918049f54da73f9919858f218dbc09d227a3955`. Independent verifier verdict for it: PASS, no blockers — it extracted the helper from the source and diffed it against the replaced expression over 3000 randomized differential cases with zero mismatches, probed the argument direction against a swap (observably different ordering), and confirmed the `byName.keys()` iterator is consumed exactly once. Its one substantive finding is why `server/test/mcp-tool-grants.test.ts` now carries the order/duplicate direction probe: set-membership assertions like "contains list_pages" are invariant under an argument swap and would not have caught that class of regression.

Correction to the suite evidence in L2 and L7: those runs were measured WITHOUT the repository's installed toolchain, so 96 `ERR_MODULE_NOT_FOUND` killed whole test files — including every file that imports `tenant-runtime.ts` — and that run proved nothing about the changed line. Re-measured with the toolchain reachable, base 25a40b93196f55ded5d260b2ba089dbbe6311bc5 is tests 575 / suites 26 / pass 494 / fail 6 / skipped 75 and the branch at C1 is tests 577 / suites 26 / pass 500 / fail 6 / skipped 71, with the six failing names IDENTICAL base and branch; the delta closes exactly: the 4 base skips are the `needs the git checkout` guards that only skip outside a checkout, and the 2 extra tests are C0's feature-document subtests. Transcripts: /tmp/lead-suite-c1-modules.txt sha256 `1ba69149ba7fc36d8c445726af8f0938a75aa92354f0638efebb5d1c411402f1`, /tmp/lead-base-suite-modules.txt sha256 `7f367fa0c13c8214cb5f53c33f84c8fc33cb678a304268211dff8b6bd51b73eb`. The 71 skips are NOT passes: they are the credential- and database-gated tests this machine cannot run.

Budget discrepancy, stated rather than smoothed: S2 says `+9/-1`; the mandated doc comment plus body is `+12/-1`, which is what `git diff --numstat` and the verifier both measured (`12	1	server/src/pi/tenant-runtime.ts` at 2918049f54da73f9919858f218dbc09d227a3955), so the spec figure is arithmetically unachievable. S2 is not rewritten mid-flight; the observed figure is the record.

L11 (GREEN, full suite and typecheck, run by the Lead after the S1 literal landed, observed): GREEN was run by the Lead with `grep -n list_pages server/src/pi/mcp-tools.ts` showing `server/src/pi/mcp-tools.ts:29:  "list_pages",`. `node --experimental-strip-types --test test/mcp-tool-grants.test.ts` -> all five tests pass, `# tests 5`, `# pass 5`, `# fail 0`, `# cancelled 0`, `# skipped 0`, `# todo 0`, exit 0. The RED of L9 and this GREEN are the same five tests: the three named assertions that named `list_pages` turned green, and the negative control and the LINT were green before and after, by design. The complete transcript, verbatim and byte for byte from /tmp/lead-green-c2.txt:

```text
TAP version 13
# Subtest: provisioning selects the shipped read-only set
ok 1 - provisioning selects the shipped read-only set
  ---
  duration_ms: 1.75442
  type: 'test'
  ...
# Subtest: the grant reaches the runtime tool surface, list_pages included
ok 2 - the grant reaches the runtime tool surface, list_pages included
  ---
  duration_ms: 0.209595
  type: 'test'
  ...
# Subtest: the filter decides, not the host: a grant without list_pages does not gain it
ok 3 - the filter decides, not the host: a grant without list_pages does not gain it
  ---
  duration_ms: 0.141219
  type: 'test'
  ...
# Subtest: the derived surface is not empty and names both page reads
ok 4 - the derived surface is not empty and names both page reads
  ---
  duration_ms: 0.143524
  type: 'test'
  ...
# Subtest: LINT (never evidence): create() calls the shared helper
ok 5 - LINT (never evidence): create() calls the shared helper
  ---
  duration_ms: 0.330141
  type: 'test'
  ...
1..5
# tests 5
# suites 0
# pass 5
# fail 0
# cancelled 0
# skipped 0
# todo 0
# duration_ms 1042.411417
```

Green transcript sha256, observed with `sha256sum /tmp/lead-green-c2.txt`: 43c23781151fb0c230ce91da10cab978efd7a509b7a91c2dca28a1e11683c08a.

Full suite, run by the Lead with the toolchain reachable: `node --experimental-strip-types --test test/*.test.ts` -> `# tests 582`, `# suites 26`, `# pass 505`, `# fail 6`, `# cancelled 0`, `# skipped 71`, `# todo 0`, exit 1 because of the six pre-existing failures. The six failing names are IDENTICAL to base 25a40b93196f55ded5d260b2ba089dbbe6311bc5's six — a `diff` of the sorted `not ok` name sets against /tmp/lead-base-suite-modules.txt is empty (re-confirmed here, not quoted): `chat-mermaid-codeblocks.md: the rows and the header agree about what is pending`, `every citation in the feature document resolves to a real, non-empty line`, `every feature document satisfies the structural rules it is subject to`, `every task-shaped table is evaluated, so a new shape cannot slip in unread`, `no AGENTS.md content reaches the system prompt`, `the declared legacy exemption is exactly the corpus, in both directions`. The delta against the C1 run recorded in L10 is exactly +5 tests and +5 passes — 577 -> 582 tests, 500 -> 505 passes, with fail 6 and skipped 71 unchanged — which is the new file. The 71 skips are NOT passes: they are the credential- and database-gated tests this machine cannot run. Transcript /tmp/lead-suite-c2.txt, sha256 `b955e760833ed285010a9d5d166915f9ad48cf03418e9f55fb636b0ead1dae05`.

Typecheck: `cd server && npm run typecheck` -> `tsc --noEmit`, exit 0, no diagnostics; transcript /tmp/lead-typecheck-c2.txt, sha256 `3fc230421193f51b58a6f1b66651dac6ff2f37fe67233ece5209927c1649ed86`.

The focused GREEN is the claim-level evidence for S5 and S4: it proves the grant reaches the runtime's tool-definition set — provisioning selects the shipped set with `list_pages` in it, the intersection keeps it, and the negative control proves the filter decides rather than the host. It does not prove that a live model session can invoke `list_pages` end to end; the bound from S1 is unchanged by a green run, and a green unit test speaks about a definition set, never about a session.

L12 (close-out): the feature is three commits plus this record edit. C0 `c918fe725e0c4db6aa315a683fb400261a57a8f0` opened the record and declared it in the census; C1 `2918049f54da73f9919858f218dbc09d227a3955` extracted `grantedTools`; C2 `e2a405e8800ffd57393441fee0f6cf5f3fd68540` added the `list_pages` literal, the ungated test file and the three doc lines; T4 is recorded as `this commit` because a commit cannot name its own SHA. Feature-close verification verdict: PASS, no blockers, per S1-S7 — the RED was re-derived on a scratch copy with the literal deleted (tests 1, 2 and 4 red with the same three messages naming `list_pages`, the negative control and the LINT green, failure structure identical to L9), the GREEN is 5 pass / 0 fail / 0 skipped, `tsc --noEmit` is clean, and every frozen line diffs empty against base 25a40b93196f55ded5d260b2ba089dbbe6311bc5. Open items carried rather than fixed, all reported: (a) `README.md:1375-1379` stays byte-identical and is now numerically stale by one, frozen pending the Chief's A1/A2 decision — its 12/12/5 was a CORRECT snapshot of the 2026-11-18 host build documented at `README.md:1429`, so it is stale, not wrong; (b) `server/skills/llm-wiki-mcp/SKILL.md:3` is untouched and drifts two ways: it lists `import_okf`, which this grant never had, and it omits `ingest_job_delete`, which `server/src/pi/mcp-tools.ts` `MCP_WRITE_TOOLS` (:50-56) does grant; (c) the record bounds the claim at session invocation, and the payload half of the claim — "receive the page list" — is the provider's contract, not tested here, so nothing in this record asserts what the tool returns; (d) the suite reports 71 skips that are credential- and database-gated and are NOT passes, with its six failures pre-existing and name-for-name identical to base. The branch is not merged, not pushed and not certified: the environment Manager certifies the pair, and for this claim the pair certificate is necessary but not sufficient.

L13 (correction, OURS and not inherited): `server/test/mcp-tool-grants.test.ts:17-18` reads "So three things are pinned here, and the first two need no database, no credentials, no ModelRuntime and no network". The qualifier is false and it is this branch's own defect — worker-authored in C2 and committed at e2a405e8800ffd57393441fee0f6cf5f3fd68540 — not something inherited from base 25a40b93196f55ded5d260b2ba089dbbe6311bc5, and it is the first self-inflicted prose defect on this branch. Nothing in that file needs a database, credentials, a ModelRuntime or a network: all five tests are ungated (`:35`, `:60`, `:80`, `:93`, `:103`, none skipped), and the only filesystem read is the LINT that reads `server/src/pi/tenant-runtime.ts` as text (`:107`). The count "three things" is defensible as three PROPERTIES; the false part is "the first two", which implies the third does need one of them — inside the header of the file whose entire value is being ungated. Chief's ruling: report-only, so the file stays byte-identical on this branch and the fix belongs to a later change. Recorded rather than quietly repaired, and not reclassified as inherited. Evidence read before this entry was written, at HEAD 03683dd9432bc955de99c4abfc8a4174d42c0a38: the quoted sentence re-read verbatim from `:17-18`; `git cat-file -e 25a40b93...:server/test/mcp-tool-grants.test.ts` -> "exists on disk, but not in 25a40b93...", so the whole file and therefore the sentence are ours; `sha256sum server/test/mcp-tool-grants.test.ts` -> `e5b52b8e7165fe70768a898aa00f5fef7d109937147d61600f22c4604f87d5fe`, unchanged by this record edit. This entry changes no `Status`, no Commit cell, no spec paragraph and no L1-L12.
