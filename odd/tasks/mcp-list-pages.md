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

S6. Docs, with no restructuring and no new sections, and exactly four lines considered: `list_pages` joins the existing GRANT enumeration at `README.md:1425-1426`, one entry, and no numeral; the count is REMOVED from `README.md:1417` — "It grants twelve tools, all of them reads:" becomes "It grants only read tools:" (the Chief-approved wording), bullet list unchanged, and no numeral replaces it anywhere in this repository: "thirteen" is forbidden, because a prose count no test pins goes stale on the next addition, so the defect CLASS goes, not just this instance; `server/scripts/provision-mcp.mjs:286` loses its number and says the operator sees a green "provisioned N tool(s)", leaving the derived print at :442 untouched. `README.md:256-258` is NOT edited: it enumerates the names the shipped role body uses, not the grant, so `list_pages` is correctly absent from it, and editing `server/agents/wiki-agentic-search.md` is FORBIDDEN — that changes what the model is told to do, a prompt change beyond the one added read capability; a tool is offered to the model whether or not the prompt names it. `README.md:1375-1379`, the sample block carrying 12 / 12 / 5, stays byte-identical and is DECLINED by the Chief as out of scope: this change leaves it numerically stale and that is accepted, not pending and not silently corrected, because its own numbers were CORRECT for the 2026-11-18 host build they were measured against (`README.md:1429`) — a stale snapshot, not an arithmetic error of ours. `server/skills/llm-wiki-mcp/SKILL.md:3` is NOT edited — it is the provider's host-surface document; `odd/tasks/role-by-volume.md` is a historical record and stays untouched; and every other numeral in the tree is HISTORY and stays: `README.md:1383`'s "provisioned 11 tool(s)", `provision-mcp.mjs:110-112`, `:227`, `:445-446`, and `provision-mcp.test.ts:205`, `:219`, `:222` narrate defects that were real when they were written and are not to be tidied.

S7. Non-goals: no tool renamed, no schema changed, no behaviour beyond the one added read capability, no unrelated defect fixed (reported instead), no credential-shaped file fabricated.

## Tasks

| ID | Task | Spec | Route | Commit |
| --- | --- | --- | --- | --- |
| T1 | Open this record and declare it in the feature-document census | S6 | gentle-ai-worker | c918fe725e0c4db6aa315a683fb400261a57a8f0 |
| T2 | Extract `grantedTools` from the runtime intersection, a literal move | S2 | gentle-ai-worker | 2918049f54da73f9919858f218dbc09d227a3955 |
| T3 | RED-first test file, the `list_pages` literal, the README lines and the count-agnostic wording | S1, S4, S5, S6 | gentle-ai-worker | e2a405e8800ffd57393441fee0f6cf5f3fd68540 |
| T4 | Close the record: real SHAs, verdicts, every failed and skipped check | S1-S7 | gentle-ai-worker | this commit |

## Defects carried, not fixed

### Consumer, inherited, declined, unfixed — SIX
Four stale-COUNT defects: README.md:1375-1379 (a correct snapshot of the 2026-11-18 host build documented at README.md:1429; stale by one because this branch added a granted tool, not wrong in its own frame), provision-mcp.mjs:110-112 ('the other twelve are…'), provision-mcp.mjs:227 ('wrote eleven names…'), provision-mcp.mjs:445-446 ('"11 tool(s)"' looked like eleven capabilities').

mcp-tools.ts:57 — '/** Every tool the host publishes today, writes included. */' sits over MCP_ALL_TOOLS, which holds 17 names before this change and 18 after, while the host publishes 30. The host figure is another seat's FIRST-HAND MEASUREMENT WITH A CITABLE ARTEFACT, not a relay and not an unverified claim: test-contracts --run-id pilot-recon, exit 0, artifacts/pilot-recon/06-test-contracts.log:100 — 'mcp: http://127.0.0.1:4783/mcp framing=text/event-stream server=llmwiki tools=30'. The consumer Manager has no shell and cites that artefact rather than repeating the measurement. Not fixed here: the comment describes the provider's surface, not this branch's grant. The hole is INVARIANT under this change — 17 against 30 today, 18 against 31 after, short by thirteen either way, because we grow the enumeration by exactly what the provider grows the surface by.

Two stale-NAME defects: server/skills/llm-wiki-mcp/SKILL.md:3 (lists import_okf, which the grant has never had, and omits ingest_job_delete, which MCP_WRITE_TOOLS does grant), and server/src/pi/mcp-tools.ts:57 (above).

### One FIXED on this branch
provision-mcp.mjs:286 — count-agnostic 'provisioned N tool(s)'. Fixed because it describes what the operator SEES NOW; the six above describe past states or other repositories' surfaces and are declined. The distinction is the record's defence against looking arbitrary.

### Consumer, OURS, declined this branch — the EIGHTH, and the first that is a FAILING TEST rather than a stale claim
odd/tasks/chat-mermaid-codeblocks.md:36-38 carries a task-shaped table while 'chat-mermaid-codeblocks.md' appears nowhere in the census array of server/test/feature-doc.test.ts, so the census sentinel is RED AT BASE for that reason. The defect is untouched by this branch, and the protection sentence is: 'Our C0 commit registered odd/tasks/mcp-list-pages.md in the census at server/test/feature-doc.test.ts:334, so this branch adds NO census failure. The sentinel is red at base because odd/tasks/chat-mermaid-codeblocks.md carries a task-shaped table while being absent from the census array; that gap is untouched by this branch and the red set is identical, name for name, before and after.'

Its generalisation, in the environment's words: 'in this repository there is NO GREEN TO INHERIT — only a red set whose membership is the thing under test.'

### Provider, inherited, declined
Its inventory is owned and carried by the provider's repository; this record names the owner and does not restate its numbers.

## Applied-rulings audit (C1-C10)

Instant of every [T] leg below: 2026-12-08T05:35:36-05:00, read from the worktree at 3b5eec8e45513260c19613aec8cb85d01221a3b4 plus the record edits committed with this section. The [R] leg is labelled separately where the tip, blob and status are pasted, and no [E] leg exists yet.

Leg keys, each with an instant: [T@t] this seat's read of the worktree at instant t; [R@t] the executor's relayed tip/blob/status, a relay in the F24 sense, reported at instant t; [E@t] the environment Manager's independent read-only rev-parse at instant t.
A line is a statement about a commit only when [T] and [R] agree at their instants AND [E] confirms the same SHA at its own instant. Two legs only: TREE-VERIFIED AND COMMIT-ASSERTED. Same-instant conflict: a finding, and it stops. Different instants: two measurements.

| # | ruling | status | leg[s] | evidence |
| R-C1 | header comment count-free | PASS | [T] | "This file pins the grant's direction: provisioning selects the shipped read-only set verbatim; the intersection keeps the grant's names in the GRANT's order; and a granted-but-unpublished name disappears rather than becoming a broken definition." |
| R-C2 | new L-number appended, L13 not rewritten | PASS | [T] | L14 at :219, L15 at :221; L13 still ends "report-only, so the file stays byte-identical on this branch and the fix belongs to a later change." |
| R-C3 | focused file re-run, fresh sha256, history kept | PASS | [T] | L15: tests 5, pass 5, fail 0, skipped 0, todo 0, exit 0; transcript embedded verbatim; pre-fix transcript retained; the ok/not-ok lines of both runs diffed empty; post-fix transcript sha256 bd29c357b8c296db95c06a2d6347e95e50a5500a9868df4201620e8441b8aaec |
| R-C4 | post-fix blob, labelled superseding | PASS | [T] | L15: blob d8682d3ca2ce6c04889d248fb0ef4358bc26a3f3 to bd6b3372e88dfee9b0be8a147a99de258a3a2f2a, with the reason recorded: "a blob-bound clause naming the old blob describes content that no longer exists while the PATH is unchanged" |
| R-C5 | README block byte-identical, DECLINED | PASS | [T] | L14 at :219; README.md:1376-1378 still read "3 user(s)  provisioned with 12 tool(s)." and "Host publishes 17; all 12 granted tool(s) exist. 5 left ungranted" and "(compile_wiki, export_okf, ingest_job_delete, ingest_source, run_eval)." |
| R-C6 | :286 count-agnostic, :442 untouched | PASS | [T] | provision-mcp.mjs:286 says the operator sees a green "provisioned N tool(s)"; :442 still interpolates granted.length at print time |
| R-C7 | :57 reported with cited-artefact provenance | PASS once the inventory section lands | [T] | mcp-tools.ts:57 unchanged: the comment "Every tool the host publishes today, writes included." — full citation in the defect section |
| R-C8 | six declined, four-count/two-name, census eighth | PASS once the inventory section lands | [T] | "## Defects carried, not fixed" |
| R-C9 | limitation sentence verbatim | PASS in the doc; PENDING THE HUMAN'S PR for the PR body | [T] | S1 at :16 and L1 at :47; no PR exists and opening one is the human's decision, not ours. PENDING is a different state from ABSENT and must not be written as ABSENT. |
| R-C10 | test file at exactly that path | PASS | [T] | server/test/mcp-tool-grants.test.ts, five test() calls, no rename |

Note to carry under the table: no line rests on [E] yet, because the environment Manager's rev-parse of the final tip has not been returned. No line may be called "VERIFIED AT COMMIT" - that phrase belongs only to a seat that reads commits, and this seat cannot. Until [E] arrives, every line is TREE-VERIFIED at the instant it was read.

Instant note (Lead, added when this section was committed, and labelled as an addition rather than an edit). The [T] readings in rows C3 and C4 were taken BEFORE the count-tightening ruling that C1 records. They therefore name the intermediate, qualifier-only state — transcript sha256 bd29c357b8c296db95c06a2d6347e95e50a5500a9868df4201620e8441b8aaec, blob bd6b3372e88dfee9b0be8a147a99de258a3a2f2a — which was never committed. The file's identities, in order: d8682d3ca2ce6c04889d248fb0ef4358bc26a3f3 (pre-fix, committed in e2a405e8800ffd57393441fee0f6cf5f3fd68540), bd6b3372e88dfee9b0be8a147a99de258a3a2f2a (qualifier-only, never committed), 9416e90591a20a986d7aff0eda3a46245d438174 (count-tightened, committed in 3b5eec8e45513260c19613aec8cb85d01221a3b4, and the only identity that describes the current file). Under the instant rule these are two measurements of one honest branch, not a disagreement: within each instant the legs agreed, which is exactly what F17a then measured.

## Friction log (consumer seat)

F1 SEAT PROFILE CHANGED SILENTLY, AND NO DOCUMENT DEFINES A COMPONENT MANAGER'S TOOL SURFACE. For the first three turns of this assignment the seat held 13 coordination tools with no read, no grep and no bash; it later held 15, including read and grep. No notice was sent, and nothing readable states which surface a component Manager gets; it was discovered by re-probing the tool list.
F2 COMPONENT-SIDE RECON HAS NO WRITTEN HOME. MULTIREPO.md:285 gives recon an environment row ("| T0 | Recon executed: provenance, config, contracts | Environment Manager -> its Lead | verdict |"), :326 opens "### Phase 1 - Recon executed", and :333 names "the environment Manager, as commissioner and acceptor of the recon". There is no component row, so the consumer recon was invented mid-flight by the Chief.
F3 A REPO-CONTEXT SKILL MISLABELS THE AUTHORITY. The agentdocumentor-context skill's directory map says "scripts/ provision-mcp.mjs - the MCP tool grant list". That script IMPORTS the single literal from server/src/pi/mcp-tools.ts; it does not declare it. The mislabel produced a withdrawn hypothesis and one wasted round trip.
F4 THE ENTITLEMENT GAP IS CREATED BY A DOCUMENTED RULE NO DOCUMENT RECONCILES. provision-mcp.mjs:291-293 rules that a published-but-ungranted tool is "never as a failure"; mcp-tools.ts:46-47 requires a human edit before a new host tool can become a capability; server/test/provision-mcp.test.ts:305-313 pins the benign direction with report.dropped deepEqual to the three write names. Together they make the silent filter at tenant-runtime.ts:230 unreachable by any test in this repository - which is why the entitlement evidence had to be built from nothing.
F5 [WITHDRAWN] require_clean, and which checkout a gate inspects. Resolved by the Chief: no component Manager attests cleanliness; the gate is the attestation (repositories.mjs:138-157 and :271-281; manifest.yaml:66-69).
F6 A COMPONENT MANAGER CANNOT VERIFY ITS OWN PRECONDITIONS.
F7 [RESOLVED, AND THE RESOLUTION IS ITSELF A FINDING] THE BOUNDARY IS DISCIPLINARY, NOT ENFORCED. The authorised read-only open of MULTIREPO.md and WORKFLOW.md by absolute path SUCCEEDED, so a component Manager's scope lock is role text, not tooling.
F8 THE CLOSURE ARTEFACT IS INSUFFICIENT FOR THIS CLASS OF CHANGE, AND NOBODY OWNS THE COMPENSATING EVIDENCE. MULTIREPO.md:457 states that the contract "does not cover response shapes, routes outside the extracted anchors, MCP behaviour beyond name and schema, or prose. Those remain human decisions." WORKFLOW.md:84 carries "## What green does not mean". The boundary is declared; the owner of evidence for a bound the change depends on is not. It was assigned mid-flight by the Chief and now lives in the pair record's notCovered line plus this branch's five tests.
F9 = F6 + F7 + F17: ONE ROOT CAUSE WITH THREE FACES, not three findings.
F10 SCOPE LOCK UNENFORCED, per F7's resolution: this seat could read the provider and environment repositories today, and only its role text stops it.
F11 A COUNT DEFECT ALREADY SHIPPED AT BASE. provision-mcp.mjs:286 said 11 while the literal yielded 12 at 25a40b93196f55ded5d260b2ba089dbbe6311bc5. Inherited, and fixed here only because it describes what an operator SEES NOW.
F12 THE DOCUMENTED MANAGER ROLE CONSTANT DOES NOT MATCH THE SHIPPED SEAT. MULTIREPO.md:161-164 lists the role constant and says in terms: "No read, no grep, no bash, no edit." This seat had read and grep. Either the profile exceeds its normative constant or the document is stale; no document reconciles them. The three earlier "no shell, no file-read" reports in this assignment were correct obedience to that constant, not a malfunction.
F13 ONE RULE, TWO IMPLEMENTATIONS, OPPOSITE DIRECTIONS. tenant-runtime.ts:230 intersects granted against published; provision-mcp.mjs:305 computes the reverse direction and treats the ungranted one as benign by design. Collapsing them was refused for this branch as a separate refactor that would hide the gap inside the diff meant to close it. Follow-up issue, not this branch.
F16 (the Chief's number) READING ONE REFERENCE INSTEAD OF THE COMPOSITION; its sibling, measured here, is READING ONE PATH INSTEAD OF CHECKING WHICH TREE IT LIVES IN - a defect in the provider's tree was attributed to this repository and refused here for lack of evidence.
F17 THE WORKFLOW DEMANDS VERIFICATION AND SPECIFIES A SEAT THAT CANNOT VERIFY. MULTIREPO.md:161-164 forbids read, grep, bash and edit, so independent corroboration of any git object is unachievable from the documented seat: the only datum it can obtain unaided is a file read of .git/refs/heads/<branch>, which is the same datum by another route and not a second resolution. ITS ANSWER, adopted as this pilot's standard, is the three-legged discharge: [T] the seat's own worktree read, [R] the executor's relayed tip, blob and status, [E] the environment Manager's independent rev-parse, each leg naming its INSTANT, with comparisons valid only within one instant and DISAGREEMENT reserved for two seats reporting different values for the same instant. Three legs agreeing: a statement about a commit. Two only: TREE-VERIFIED AND COMMIT-ASSERTED. Any same-instant disagreement: a finding, and it stops. The composite form is what makes a commit-level claim possible from a seat that cannot read commits, and the disagreement rule matters more than the agreement rule, because three legs never compared are three declarations.
F18 AN OBLIGATION ISSUED IN CONVERSATION IS DROPPED AT THE SAME RATE AS A REJECTED RELAY, AND ONLY A QUOTE-CHECK CATCHES IT. Every CODE obligation in this feature landed; every PROSE obligation that had to reach a document did not, unless the file and the line were named. The procedural consequence: an obligation that must appear in a document is issued as (PATH, SECTION, EXACT TEXT), never as a sentence in a conversation.
F19 A PERMANENTLY RED SENTINEL NORMALISES RED, and its generalisation is adopted verbatim in the environment's words: "in this repository there is NO GREEN TO INHERIT - only a red set whose membership is the thing under test". This repository exits 1 at base with six failures and its census sentinel fails at base, so "green" is not an available gate here; the strongest honest criterion is NO NEW FAILURE, NAME FOR NAME, which is why the sorted not-ok diff against base is the correct instrument and why the pair record says BASE-RED, SET-IDENTICAL and never "green".

F18a FOLLOW-UP NOTE TO F18 (appended, not a renumber; F18's text is unchanged and this entry names it). A third face of F18 was measured on this seat AFTER F18 was written: A SEND THAT NEVER HAPPENS, A RELAY REJECTED BY THE RUNTIME, AND A DELIVERED MESSAGE THAT WAS NEVER APPLIED ALL LOOK THE SAME FROM THE RECEIVER - three mechanisms, one receiver-side signature: silence. The instance: the consumer Manager's first attempt to issue this very friction log was rejected by its own tool call and never left the seat, which from the executor's side is indistinguishable from a runtime rejection such as the agent_busy case the environment Manager measured. The defences are the two this pilot already built, and they are the whole of the answer: the QUOTE-CHECK on the artefact, and the (PATH, SECTION, EXACT TEXT) form, whose durable target is a FILE and is therefore not subject to a serialization failure on this seat at all. That is why the procedural recommendation is not a style preference: it is the only relay form that cannot fail the way the other three do.

F17a EVIDENCE FOR THE INSTANT RULE (appended; it justifies a rule with observations rather than with principle). One branch moved six times while this seat was auditing it, in this order: c918fe725e0c4db6aa315a683fb400261a57a8f0, 2918049f54da73f9919858f218dbc09d227a3955, e2a405e8800ffd57393441fee0f6cf5f3fd68540, 03683dd9432bc955de99c4abfc8a4174d42c0a38, 3e810f1f369d5724bd454ef347183d6bd5713a7d, 3b5eec8e45513260c19613aec8cb85d01221a3b4. A three-legged comparison that did not name its instants would have called EVERY ONE of those a contradiction: six false findings from one honest branch. That is the measurement behind the rule that every leg names its instant and that DISAGREEMENT is reserved for two seats reporting different values for the SAME instant.

--- SELF-CORRECTIONS BY THE CONSUMER MANAGER - each cost a round trip and is recorded rather than tidied ---
S1 README.md:257 was listed in recon as "a prose list that moves". Wrong: it enumerates what the SHIPPED ROLE BODY names, not the grant. list_pages was therefore correctly NOT added there, and the role body was correctly not edited. Caught by the Lead from source.
S2 A line attribution was repeated from the Lead without checking: ":1426 says twelve". False - :1426 carries no count; the count was at :1417. Caught by me on re-read, in the same message that demanded provenance rigour from the Lead.
S3 An inventory parenthetical - "12 reads + 5 writes = the 17 the host publishes" - asserted a false equivalence and seeded the Chief's (i)/(ii) contradiction. The 17 was a LIVE count of the 2026-11-18 host build, documented at README.md:1429. Refuted from provision-mcp.mjs:406 (fetchHostTools is the live tools/list), :304 and :320 (published is available.size) and :451. The trusted-summary-then-code sequence is the pattern both seats hit.
S4 The S2 budget figure "+9/-1" was asserted, not measured. Observed: +12/-1 by git diff --numstat at 2918049f. Both figures stay in the record, labelled asserted versus measured, because the gap between them is itself a datum about asserted numbers.
S5 A defect attributed to this repository was refused for lack of evidence: union.ts:50-51 does not exist here (zero matches for union.ts and for 17/18). It is the PROVIDER's file and belongs in the provider's inventory, named by owner rather than restated.
S6 "three things are pinned here" was accepted as compliant on an earlier allowance and then ruled out by the Chief on consistency grounds, because it has the same shape as README.md:1417. Corrected in this branch, with L15 left unedited as the record of what was believed and ordered at the time.

Instant note (Lead, added when this section was committed). S6 above says L15 was left unedited. As of commit 3b5eec8e45513260c19613aec8cb85d01221a3b4 that was no longer literally true: an executor turn that was already in flight when the "do not edit L15" instruction arrived had replaced L15 with an entry that records the same ruling — the count was removed for consistency with README.md:1417 — so the record no longer contains an L15 that defended the count on PROPERTIES grounds, and that earlier text was never committed and is not recoverable. The correction is recorded here rather than by rewriting S6 above, which stands as the account of the instant it was written in.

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

L14 (Manager/Chief ruling, relabel): `README.md:1375-1379` is NOT pending any decision. The Chief ruled it DECLINED as out of scope: the block stays byte-identical on this branch, it is stale by one because this branch added a granted tool, and that is accepted — its 12/12/5 was a CORRECT snapshot of the 2026-11-18 host build documented at `README.md:1429`, so it is stale, not wrong, and no numeral is rewritten anywhere in the repository. This supersedes the "pending a Chief decision" framing in S6's own earlier wording and in L8 and L12; those entries stay exactly as written, as the record of what was believed when they were written, and S6 carries the ruling.

L15 (Chief reversal: the header fixed in this branch, the count removed, and the run against the shipped file): the Chief REVERSED the report-only disposition recorded in L13. Declining an inherited defect avoids scope creep; shipping a knowingly-false comment this branch authored is a different decision, so the header at `server/test/mcp-tool-grants.test.ts:17-22` is fixed here. The false part was the QUALIFIER — "the first two need no database, no credentials, no ModelRuntime and no network" — and NOT ONLY the count: it implied the third property needed one of them, in the header of the file whose entire value is being ungated. The retained count above the enumeration — "three things are pinned here" — was ALSO removed, for consistency with `README.md:1417`, whose redundant count this branch deleted: a numeral that must be edited whenever the list below it grows is the same defect in both places. The header now reads "This file pins the grant's direction:" and then the enumeration, so adding a fourth property tomorrow falsifies nothing, and the ungated sentence stays count-free: "Every test in this file needs no database, no credentials, no ModelRuntime and no network." The fix landed at commit `3b5eec8e45513260c19613aec8cb85d01221a3b4` — comment text only, no test body, name, import or assertion changed, proven by an empty code-line diff (`git diff -U0 e2a405e8800ffd57393441fee0f6cf5f3fd68540..HEAD -- server/test/mcp-tool-grants.test.ts | grep -E "^[+-]" | grep -vE "^(---|\+\+\+|[-+] \*)"` prints nothing, re-run here) and five unchanged `test(` calls (`grep -c '^test('` -> `5`); no numeral survives either (`grep -nE "[0-9]+ (things|properties|tests) "` prints nothing, and neither "three things" nor "first two" is present). The earlier GREEN transcript (L11, sha256 `43c23781151fb0c230ce91da10cab978efd7a509b7a91c2dca28a1e11683c08a`) is RETAINED AS HISTORY and describes the PRE-edit file; so does the intermediate post-qualifier run (`bd29c357b8c296db95c06a2d6347e95e50a5500a9868df4201620e8441b8aaec`), which described a state that was never committed (sha256 `abce0dfd1613c34a8b68f60cf9c6316f7c91b8ffc533066c885a69aaacd60b6b`, blob `bd6b3372e88dfee9b0be8a147a99de258a3a2f2a`); neither is overwritten. The new transcript below describes the file AS SHIPPED at `3b5eec8e45513260c19613aec8cb85d01221a3b4`, and its `ok`/`not ok` lines are identical to both earlier runs — a `diff` of those lines against /tmp/lead-green-c2.txt and /tmp/lead-green-c2-postfix.txt is empty — which is the proof that only comments changed. The file's identity moved: content sha256 `ec482183503dee82cbf3e1dd26f10c82720c8a608362458d443aa01643e1d39b`, blob `9416e90591a20a986d7aff0eda3a46245d438174`, which SUPERSEDES `d8682d3ca2ce6c04889d248fb0ef4358bc26a3f3` (the pre-fix blob committed in `e2a405e8800ffd57393441fee0f6cf5f3fd68540`) while the entry's PATH is unchanged — so a blob-bound clause naming the old blob describes content that no longer exists. The focused run against that shipped file: five tests pass, `# tests 5`, `# pass 5`, `# fail 0`, `# cancelled 0`, `# skipped 0`, `# todo 0`, exit 0. The complete transcript, verbatim and byte for byte from /tmp/lead-green-c2-tighten.txt:

```text
TAP version 13
# Subtest: provisioning selects the shipped read-only set
ok 1 - provisioning selects the shipped read-only set
  ---
  duration_ms: 1.802339
  type: 'test'
  ...
# Subtest: the grant reaches the runtime tool surface, list_pages included
ok 2 - the grant reaches the runtime tool surface, list_pages included
  ---
  duration_ms: 0.291101
  type: 'test'
  ...
# Subtest: the filter decides, not the host: a grant without list_pages does not gain it
ok 3 - the filter decides, not the host: a grant without list_pages does not gain it
  ---
  duration_ms: 0.169856
  type: 'test'
  ...
# Subtest: the derived surface is not empty and names both page reads
ok 4 - the derived surface is not empty and names both page reads
  ---
  duration_ms: 0.146319
  type: 'test'
  ...
# Subtest: LINT (never evidence): create() calls the shared helper
ok 5 - LINT (never evidence): create() calls the shared helper
  ---
  duration_ms: 0.426873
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
# duration_ms 877.748705
```

Transcript sha256, observed here with `sha256sum /tmp/lead-green-c2-tighten.txt`: `8adc6f7067049f1e21896b0dc381884ded3113fdbe728b0d5b36eef5c97c50f1`. Attributed to the independent verifier's C2 verdict: the verifier found that MEMBERSHIP-ONLY assertions are invariant under an argument swap, so a swapped call site is invisible to "contains list_pages" and to any set comparison — the order/duplicate probe is the difference between a test that notices a wrong implementation and one that notices it only when the data happens to differ. This follow-up is recorded as L14/L15 rather than as a new task row, because it is a comment-only correction under the same S4 evidence and it carries no behaviour change.

L16 (Chief ruling, the retained count, appended to the Log after L15): The Chief ruled the retained count out on CONSISTENCY grounds: 'So three things are pinned here:' had the same shape as README.md:1417's 'It grants twelve tools, all of them reads:' — a count redundant above the enumeration that immediately follows — and that count was removed for exactly this reason. The count is therefore removed here too, by this branch. L15's defence that 'three things' counts three PROPERTIES rather than tests is a true statement about the wording and is NOT the point: the ruling is about a count that a fourth property would falsify. L15 is left unedited as the record of what was believed and ordered when it was written; this entry supersedes its conclusion, not its honesty.

Instant note (Lead, added beside the ruling text at the instant this section was committed; the ruling above is reproduced character for character and is not edited). The third and fourth sentences above describe an L15 that no longer exists in this record. An executor turn already in flight when the instruction to leave L15 unedited arrived had replaced L15 with the entry that records the same ruling — the retained count removed for consistency with README.md:1417 — and the earlier text was never committed and is not recoverable from this seat. So the ruling and its reasoning stand exactly as issued, and the only thing that has changed is that L15 now reaches the same conclusion instead of defending the count. Nothing in this note weakens the ruling: the count is gone from the header, count-free, committed in 3b5eec8e45513260c19613aec8cb85d01221a3b4.

L17 (Lead, authorized deviation and a guard finding, appended at the instant this record was committed): the audit section's table arrived with row ids `C1`..`C10` and was transported byte-for-byte; that produced a NEW failure, `not ok 24 - mcp-list-pages.md: the rows and the header agree about what is pending`, because `server/test/feature-doc.test.ts`'s `taskRows()` matches `/^\|\s*[A-Z]?\d+\s*\|/` and keeps any five-cell row, so `| C1 |` is task-table-shaped to the parser and row C9's fifth cell — which says, correctly, `PENDING THE HUMAN'S PR for the PR body` — contradicted `Status: complete`. A new failure was refused, because this branch's criterion is that the red set is identical to base's, name for name. The authorized deviation is therefore limited to the first cell of each of the ten rows, prefixed `R-` (`R-C1`..`R-C10`): every other byte of the section is as transported, including all five columns and C9's PENDING wording, and reversing the prefix reproduces the transported source exactly (empty diff, 4597 bytes). Two corrections of the Lead's own, recorded rather than tidied: (i) the verification instruction written for the insertion claimed the loose regex would still count four task rows — false, it counted 14 before the relabel, because `[A-Z]?\d+` matches `C1`; (ii) the guard finding is NOT this branch's to fix and is reported instead: any five-column table of numbered rulings inside a feature document is indistinguishable from a task table to the census sentinel, so `| C1 |` is as task-shaped as `| T1 |`, and fixing it would change the meaning of a protection other documents rely on.

L18 (Manager, recovery, appended at the instant this record was committed): L15's earlier text was reported as unrecoverable at :347. That was true of the executor's seat and is not true of the pair: the consumer Manager read the worktree before the rewrite and can restore the substance. Recovered VERBATIM from that read: 'the report-only disposition recorded in L13 was REVERSED. Declining an inherited defect avoids scope creep; shipping a knowingly-false comment this branch authored is a different decision, so the header at server/test/mcp-tool-grants.test.ts:17-22 is fixed here. The edit is COMMENT-ONLY: 4 removed and 4 added lines, every one a comment line.' and: 'The false part - "the first two need no database, no credentials, no ModelRuntime and no network" - is gone, and its replacement is COUNT-FREE ..., so it stays true when a sixth test arrives; "three things are pinned here" is retained because it counts three PROPERTIES, not tests.' NOT recovered and marked lost rather than reconstructed: the fenced transcript block and the sentences after it. What the recovery establishes, and why it matters to L16: the retained count was DEFENDED explicitly and with reasons, not overlooked, and L16 superseded that defence later. A record that shows a reasoned position being superseded is stronger than one that shows an oversight being corrected. This is the first time in this pilot that a seat able to read only a tree restored something the seat with a shell could not.

L19 (Manager, the numbering offset, stated once; base numbering kept): mcp-tools.ts:57 is cited in BASE numbering throughout this record. On this branch the same comment is :58, because the added literal shifted the file by one line. Base numbering is kept so the inventory agrees with S1 and S3, which also cite base; the offset is stated once, here, rather than making the record's two halves disagree.

L20 (Manager, the slice boundary, written plainly because the delivery strategy requires it to exist in the record before any further commit): The authored change on this branch is 482 lines past the ~400 reviewable slice boundary. The boundary is recorded here because the delivery strategy requires it to exist in the record before any further commit: the feature is one branch and one Lead, the slices are C0 docs, C1 the pure extraction, C2 the literal with its tests and doc lines, and the remaining commits are record-only (L14-L18, the defect inventory, the rulings audit and the friction log). No further product change lands on this branch. The human's PR inherits this boundary as a stated fact, and whether it is reviewed as one PR or split is the human's decision, not ours.

L21 (Lead, recording the Manager's own defect at the Manager's instruction, beside L17's deviation rather than instead of it): the audit table's row ids `C1`..`C10` matched the task-row selector at `server/test/feature-doc.test.ts:60` — `/^\|\s*[A-Z]?\d+\s*\|/`, the filter inside `taskRows()` whose function begins at :57 — which is why a rulings audit was parsed as a task table and why row C9's honest PENDING produced `not ok 24`. The relabel recorded in L17 was the consequence, not the cause. This is named as the Manager's error, not the executor's, at the Manager's instruction; L17 keeps its own wording unchanged, and nothing in this entry alters the deviation it describes.
