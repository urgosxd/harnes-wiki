import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { grantedTools } from "../src/pi/tenant-runtime.ts";
import {
  MCP_ALL_TOOLS,
  MCP_READ_TOOLS,
  MCP_STACK_TOOLS,
  MCP_WRITE_TOOLS,
} from "../src/pi/mcp-tools.ts";
import { resolveMcpProvisioning } from "../src/pi/mcp-provision.ts";

/**
 * The rule this file pins
 *
 * The shipped read-only grant names every page read except the one that lists pages, so
 * `list_pages` was intersected away before a session could ever be handed it: the agent
 * could read a page it already knew about and could not discover one it did not. The
 * grant is a product decision written down in `mcp-tools.ts`; the host's published
 * surface is not, and it can never widen the grant on its own.
 *
 * This file pins the grant's direction: provisioning selects the shipped read-only set
 * verbatim; the intersection keeps the grant's names in the GRANT's order; and a
 * granted-but-unpublished name disappears rather than becoming a broken definition.
 * Every test in this file needs no database, no credentials, no ModelRuntime and no
 * network. The direction test is that second property, and it is why the intersection
 * iterates the grant list instead of the host's.
 *
 * There is deliberately NO fourth derived-surface test. Provisioning pins
 * `row == MCP_READ_TOOLS` whenever `MCP_GRANT_ALL_TOOLS` is unset, so
 * `filter(literal, published) == filter(row, published)` follows by transitivity: a
 * fourth assertion would restate that equivalence instead of adding evidence.
 *
 * The last test in the file is a LINT, not evidence, and it says so.
 */

/** What a fully publishing host advertises: every name this product knows, writes included. */
const PUBLISHED = [...MCP_ALL_TOOLS];

test("provisioning selects the shipped read-only set", () => {
  const provisioning = resolveMcpProvisioning({ MCP_SERVER_URL: "http://host.test/mcp" });
  assert.ok(provisioning, "an absolute MCP_SERVER_URL must resolve to a provisioning value");
  assert.deepEqual(
    provisioning.tools,
    [...MCP_READ_TOOLS],
    "the default grant is the shipped read-only set, name for name and in its order",
  );
  assert.ok(
    provisioning.tools.includes("list_pages"),
    "the shipped read-only set must grant list_pages, or a read-only agent cannot list pages",
  );

  const allTools = resolveMcpProvisioning({
    MCP_SERVER_URL: "http://host.test/mcp",
    MCP_GRANT_ALL_TOOLS: "true",
  });
  assert.ok(allTools, "MCP_GRANT_ALL_TOOLS must not disable provisioning");
  assert.deepEqual(
    allTools.tools,
    [...MCP_ALL_TOOLS],
    "the opt-in grant is every tool this product knows, writes included",
  );
});

test("the grant reaches the runtime tool surface, list_pages included", () => {
  const derived = grantedTools(MCP_READ_TOOLS, PUBLISHED);
  assert.ok(
    derived.includes("list_pages"),
    "the runtime tool surface must contain list_pages: the host publishes it, so only a missing grant removes it",
  );

  assert.deepEqual(
    [...new Set(derived)].sort(),
    [...new Set(MCP_READ_TOOLS)].sort(),
    "every shipped read name survives a host that publishes all of them",
  );

  assert.deepEqual(
    grantedTools(["z_tool", "a_tool", "a_tool"], ["a_tool", "z_tool"]),
    ["z_tool", "a_tool", "a_tool"],
    "the result follows the GRANT list's order and duplicates; a host-first swap would reorder it",
  );
});

test("the filter decides, not the host: a grant without list_pages does not gain it", () => {
  // The permanent negative control: this host publishes list_pages, and the grant does
  // not. The name must stay out. It is green before and after the fix by design.
  const derived = grantedTools(
    MCP_READ_TOOLS.filter((name) => name !== "list_pages"),
    PUBLISHED,
  );
  assert.ok(
    !derived.includes("list_pages"),
    "a published tool nobody granted is not a capability: list_pages must not appear when the grant omits it",
  );
});

test("the derived surface is not empty and names both page reads", () => {
  const derived = grantedTools(MCP_READ_TOOLS, PUBLISHED);
  assert.ok(derived.length > 0, "the default grant against a full host must yield a non-empty surface");
  assert.ok(derived.includes("read_page"), "a read-only agent must be able to read a page");
  assert.ok(
    derived.includes("list_pages"),
    "list_pages must reach the tool surface, or the agent cannot discover pages it was not told about",
  );
});

test("compile_kg joins the write grant only: absent from reads, present in writes and all, gated by MCP_GRANT_ALL_TOOLS (S1/S3/S7)", () => {
  assert.equal(
    (MCP_WRITE_TOOLS as readonly string[]).includes("compile_kg"),
    true,
    "compile_kg belongs to the write grant: it compiles the knowledge graph",
  );
  assert.equal(
    (MCP_READ_TOOLS as readonly string[]).includes("compile_kg"),
    false,
    "the shipped read-only grant must never carry a write tool",
  );
  assert.equal(
    (MCP_ALL_TOOLS as readonly string[]).includes("compile_kg"),
    true,
    "the opt-in grant publishes compile_kg because it derives from the read and write lists",
  );

  const readOnly = resolveMcpProvisioning({ MCP_SERVER_URL: "http://host.test/mcp" });
  const grantedAll = resolveMcpProvisioning({
    MCP_SERVER_URL: "http://host.test/mcp",
    MCP_GRANT_ALL_TOOLS: "true",
  });
  assert.equal(
    readOnly?.tools.includes("compile_kg"),
    false,
    "a read-only deployment must not provision compile_kg",
  );
  assert.equal(readOnly?.tools.length, MCP_READ_TOOLS.length, "the default provisioning list is the read grant verbatim");
  assert.equal(
    grantedAll?.tools.includes("compile_kg"),
    true,
    "MCP_GRANT_ALL_TOOLS=true must provision compile_kg",
  );
  assert.deepEqual(grantedAll?.tools, [...MCP_ALL_TOOLS], "the opt-in grant is the full published list, compile_kg included");

  assert.equal(
    grantedTools(MCP_READ_TOOLS, PUBLISHED).includes("compile_kg"),
    false,
    "the runtime surface built from the read-only grant must not contain compile_kg",
  );
  assert.equal(
    grantedTools(MCP_ALL_TOOLS, PUBLISHED).includes("compile_kg"),
    true,
    "the runtime surface built from the opt-in grant must contain compile_kg",
  );
});

test("compile_job_create joins the write grant only: absent from reads, present in writes and all, gated by MCP_GRANT_ALL_TOOLS (S2/S5)", () => {
  assert.equal(
    (MCP_WRITE_TOOLS as readonly string[]).includes("compile_job_create"),
    true,
    "compile_job_create belongs to the write grant: it creates an engine compile job",
  );
  assert.equal(
    (MCP_READ_TOOLS as readonly string[]).includes("compile_job_create"),
    false,
    "the shipped read-only grant must never carry the compile_job_create write tool",
  );
  assert.equal(
    (MCP_ALL_TOOLS as readonly string[]).includes("compile_job_create"),
    true,
    "the opt-in grant publishes compile_job_create because it derives from the read and write lists",
  );

  const readOnly = resolveMcpProvisioning({ MCP_SERVER_URL: "http://host.test/mcp" });
  const grantedAll = resolveMcpProvisioning({
    MCP_SERVER_URL: "http://host.test/mcp",
    MCP_GRANT_ALL_TOOLS: "true",
  });
  assert.equal(
    readOnly?.tools.includes("compile_job_create"),
    false,
    "a read-only deployment must not provision compile_job_create",
  );
  assert.equal(readOnly?.tools.length, MCP_READ_TOOLS.length, "the default provisioning list is the read grant verbatim");
  assert.equal(
    grantedAll?.tools.includes("compile_job_create"),
    true,
    "MCP_GRANT_ALL_TOOLS=true must provision compile_job_create",
  );
  assert.deepEqual(grantedAll?.tools, [...MCP_ALL_TOOLS], "the opt-in grant is the full published list, compile_job_create included");

  assert.equal(
    grantedTools(MCP_READ_TOOLS, PUBLISHED).includes("compile_job_create"),
    false,
    "the runtime surface built from the read-only grant must not contain compile_job_create",
  );
  assert.equal(
    grantedTools(MCP_ALL_TOOLS, PUBLISHED).includes("compile_job_create"),
    true,
    "the runtime surface built from the opt-in grant must contain compile_job_create",
  );
});

test("compile_jobs_list and compile_job_status join the Stack read grant only: absent from writes, gated by MCP_GRANT_ALL_TOOLS (S5)", () => {
  const readSurface = grantedTools(MCP_READ_TOOLS, PUBLISHED);
  const allSurface = grantedTools(MCP_ALL_TOOLS, PUBLISHED);
  const writeSurface = grantedTools(MCP_WRITE_TOOLS, PUBLISHED);
  const readOnly = resolveMcpProvisioning({ MCP_SERVER_URL: "http://host.test/mcp" });
  const grantedAll = resolveMcpProvisioning({
    MCP_SERVER_URL: "http://host.test/mcp",
    MCP_GRANT_ALL_TOOLS: "true",
  });

  for (const name of ["compile_jobs_list", "compile_job_status"]) {
    assert.equal((MCP_STACK_TOOLS as readonly string[]).includes(name), true, `${name} belongs to MCP_STACK_TOOLS`);
    assert.equal((MCP_READ_TOOLS as readonly string[]).includes(name), true, `${name} belongs to the read-only grant`);
    assert.equal((MCP_ALL_TOOLS as readonly string[]).includes(name), true, `${name} belongs to the opt-in grant`);
    assert.equal((MCP_WRITE_TOOLS as readonly string[]).includes(name), false, `${name} is read-only and must never be in the write grant`);
    assert.ok(readSurface.includes(name), `the read-only runtime surface must contain ${name}`);
    assert.ok(allSurface.includes(name), `the opt-in runtime surface must contain ${name}`);
    assert.equal(writeSurface.includes(name), false, `the write runtime surface must not contain ${name}`);
    assert.ok(readOnly?.tools.includes(name), `the default provisioning must grant ${name}`);
    assert.ok(grantedAll?.tools.includes(name), `the opt-in provisioning must grant ${name}`);
  }

  assert.deepEqual(
    grantedTools(["compile_jobs_list", "compile_job_status", "list_pages"], ["list_pages"]),
    ["list_pages"],
    "an unpublished engine job-state read is dropped by the intersection without breaking the rest of the grant",
  );
});

test("allowlist parity: reads are 19, writes become 7, all is their union (S2/S5/S10/S13)", () => {
  assert.deepEqual(
    [...MCP_READ_TOOLS],
    [
      "list_stacks",
      "query_stack",
      "traverse_stack",
      "get_entities",
      "ingest_jobs_list",
      "ingest_job_status",
      "compile_jobs_list",
      "compile_job_status",
      "list_contradictions",
      "list_contradiction_verdicts",
      "list_contradiction_blocks",
      "contradiction_veracity",
      "query_wiki",
      "search_pages",
      "list_pages",
      "read_page",
      "get_context_pack",
      "wiki_status",
      "lint_wiki",
    ],
    "the read-only allowlist appends the compile job reads and the four contradiction reads to the Stack reads, name for name and in its order",
  );
  assert.deepEqual(
    [...MCP_WRITE_TOOLS],
    ["ingest_source", "compile_wiki", "compile_kg", "compile_job_create", "export_okf", "run_eval", "ingest_job_delete"],
    "the write allowlist gains compile_job_create after compile_kg and no contradiction tool",
  );
  assert.deepEqual(
    [...MCP_ALL_TOOLS],
    [...MCP_READ_TOOLS, ...MCP_WRITE_TOOLS],
    "the opt-in allowlist is exactly the reads followed by the writes",
  );
  assert.equal(MCP_READ_TOOLS.length, 19, "MCP_READ_TOOLS is 19 tools");
  assert.equal(MCP_WRITE_TOOLS.length, 7, "MCP_WRITE_TOOLS becomes 7 tools");
  assert.equal(MCP_ALL_TOOLS.length, 26, "MCP_ALL_TOOLS is 26 tools");
});

const CONTRADICTION_READ_TOOLS = [
  "list_contradictions",
  "list_contradiction_verdicts",
  "list_contradiction_blocks",
  "contradiction_veracity",
] as const;

const CONTRADICTION_WRITE_TOOLS = [
  "resolve_contradiction",
  "resolve_contradiction_block",
  "accept_finding",
] as const;

test("the four contradiction reads join the read-only grant, and no write joins them (S2/S10)", () => {
  const readSurface = grantedTools(MCP_READ_TOOLS, PUBLISHED);
  const allSurface = grantedTools(MCP_ALL_TOOLS, PUBLISHED);
  const readOnly = resolveMcpProvisioning({ MCP_SERVER_URL: "http://host.test/mcp" });
  const grantedAll = resolveMcpProvisioning({
    MCP_SERVER_URL: "http://host.test/mcp",
    MCP_GRANT_ALL_TOOLS: "true",
  });

  for (const name of CONTRADICTION_READ_TOOLS) {
    assert.equal((MCP_READ_TOOLS as readonly string[]).includes(name), true, `${name} must be in the read-only grant`);
    assert.equal((MCP_ALL_TOOLS as readonly string[]).includes(name), true, `${name} must be in the opt-in grant`);
    assert.ok(readSurface.includes(name), `the read-only runtime surface must contain ${name}`);
    assert.ok(readOnly?.tools.includes(name), `the default provisioning must grant ${name}`);
    assert.ok(grantedAll?.tools.includes(name), `the opt-in provisioning must grant ${name}`);
    assert.ok(allSurface.includes(name), `the opt-in runtime surface must contain ${name}`);
  }

  for (const name of CONTRADICTION_WRITE_TOOLS) {
    assert.equal((MCP_READ_TOOLS as readonly string[]).includes(name), false, `${name} must never be in the read-only grant`);
    assert.equal((MCP_WRITE_TOOLS as readonly string[]).includes(name), false, `${name} must never be in the write grant`);
    assert.equal((MCP_ALL_TOOLS as readonly string[]).includes(name), false, `${name} must never be in the opt-in grant`);
    assert.equal(readSurface.includes(name), false, `the read-only runtime surface must not contain ${name}`);
    assert.equal(readOnly?.tools.includes(name), false, `the default provisioning must not grant ${name}`);
    assert.equal(grantedAll?.tools.includes(name), false, `the opt-in provisioning must not grant raw ${name}`);
    assert.equal(allSurface.includes(name), false, `the opt-in runtime surface must not contain raw ${name}`);
  }

  assert.equal(readSurface.includes("replace_document"), false, "the read-only runtime surface never exposes replace_document");
  assert.equal(allSurface.includes("replace_document"), false, "the opt-in runtime surface never proxies raw replace_document");

  for (const name of ["ingest_source", "compile_wiki", "compile_kg", "compile_job_create", "export_okf", "run_eval", "ingest_job_delete"]) {
    assert.equal(readSurface.includes(name), false, `the read-only runtime surface must not contain write ${name}`);
    assert.ok(allSurface.includes(name), `the write grant must expose ${name} under the opt-in grant`);
  }
});

test("replace_document and raw contradiction writes stay off the MCP proxy: absent from every granted list (S2/S8/S10)", () => {
  const forbidden = ["replace_document", ...CONTRADICTION_WRITE_TOOLS];
  const readOnly = resolveMcpProvisioning({ MCP_SERVER_URL: "http://host.test/mcp" });
  const grantedAll = resolveMcpProvisioning({
    MCP_SERVER_URL: "http://host.test/mcp",
    MCP_GRANT_ALL_TOOLS: "true",
  });

  for (const name of forbidden) {
    assert.equal((MCP_STACK_TOOLS as readonly string[]).includes(name), false, `${name} must stay out of MCP_STACK_TOOLS`);
    assert.equal((MCP_READ_TOOLS as readonly string[]).includes(name), false, `${name} must stay out of MCP_READ_TOOLS`);
    assert.equal((MCP_WRITE_TOOLS as readonly string[]).includes(name), false, `${name} must stay out of MCP_WRITE_TOOLS`);
    assert.equal((MCP_ALL_TOOLS as readonly string[]).includes(name), false, `${name} must stay out of MCP_ALL_TOOLS`);
    assert.equal(readOnly?.tools.includes(name), false, `the default grant never exposes ${name}`);
    assert.equal(
      grantedAll?.tools.includes(name),
      false,
      `even the opt-in grant never proxies the raw MCP write ${name}`,
    );
  }
});

test("LINT (never evidence): create() calls the shared helper", () => {
  // LINT, NEVER EVIDENCE. This is a text match, so it cannot see reachability: it stays
  // green if the call is commented out or moved into dead code. It is here only to make
  // an accidental inline re-implementation of the intersection visible in review.
  const source = readFileSync(new URL("../src/pi/tenant-runtime.ts", import.meta.url), "utf8");
  assert.ok(
    source.includes("grantedTools(tenant.exposedMcpTools"),
    "tenant-runtime.ts must build the MCP tool surface through the shared grantedTools helper",
  );
});
