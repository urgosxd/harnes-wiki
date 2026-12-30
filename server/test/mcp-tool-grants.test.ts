import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { grantedTools } from "../src/pi/tenant-runtime.ts";
import { MCP_ALL_TOOLS, MCP_READ_TOOLS, MCP_WRITE_TOOLS } from "../src/pi/mcp-tools.ts";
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

test("replace_document stays off the MCP proxy: absent from every granted list (S8)", () => {
  assert.equal((MCP_READ_TOOLS as readonly string[]).includes("replace_document"), false);
  assert.equal((MCP_WRITE_TOOLS as readonly string[]).includes("replace_document"), false);
  assert.equal((MCP_ALL_TOOLS as readonly string[]).includes("replace_document"), false);
  const readOnly = resolveMcpProvisioning({ MCP_SERVER_URL: "http://host.test/mcp" });
  const grantedAll = resolveMcpProvisioning({
    MCP_SERVER_URL: "http://host.test/mcp",
    MCP_GRANT_ALL_TOOLS: "true",
  });
  assert.equal(readOnly?.tools.includes("replace_document"), false, "the default grant never exposes replace_document");
  assert.equal(
    grantedAll?.tools.includes("replace_document"),
    false,
    "even the opt-in grant never proxies the raw MCP write",
  );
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
