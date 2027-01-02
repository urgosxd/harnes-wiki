import { test } from "node:test";
import assert from "node:assert/strict";
import { checkHostGrants, STACK_TOOLS, TOOLS } from "../scripts/provision-mcp.mjs";
import { MCP_STACK_TOOLS, MCP_READ_TOOLS, MCP_WRITE_TOOLS, MCP_ALL_TOOLS } from "../src/pi/mcp-tools.ts";
import { grantedTools } from "../src/pi/tenant-runtime.ts";

test("S4: provisioning has no pending tolerance; compile_job_create is an ordinary granted write", () => {
  assert.deepEqual([...STACK_TOOLS], [...MCP_STACK_TOOLS]);
  assert.match("compile_job_create", /^[a-z][a-z0-9_]*$/);
  assert.ok((MCP_WRITE_TOOLS as readonly string[]).includes("compile_job_create"));
  assert.ok((MCP_ALL_TOOLS as readonly string[]).includes("compile_job_create"));
  assert.ok(!(MCP_STACK_TOOLS as readonly string[]).includes("compile_job_create"));
  assert.ok(!(MCP_READ_TOOLS as readonly string[]).includes("compile_job_create"));
});

test("S1/S4: a host that omits a granted tool refuses; a host publishing every granted tool passes", () => {
  const all = [...MCP_ALL_TOOLS];
  const published = all.filter((name) => name !== "compile_job_create");
  assert.throws(
    () => checkHostGrants(published, { url: "http://hub.test/mcp", granted: all }),
    /does not publish compile_job_create/,
  );
  const report = checkHostGrants(all, { url: "u", granted: all });
  assert.equal(report.granted, all.length);
  assert.deepEqual(report.dropped, []);
  assert.equal("pending" in report, false);
  // The Phase 1-B read pair is published: absent refuses like any other name.
  for (const name of ["compile_jobs_list", "compile_job_status"]) {
    const missing = all.filter((n) => n !== name);
    assert.throws(() => checkHostGrants(missing, { url: "u", granted: all }), new RegExp(`does not publish ${name}`));
  }
  assert.throws(
    () => checkHostGrants(published, { url: "u", granted: [...all, "verify_artifact"] }),
    (e: Error) => /does not publish compile_job_create, verify_artifact/.test(e.message) && /Nothing was written/.test(e.message),
  );
  assert.throws(
    () => checkHostGrants(all, { url: "u", granted: [...all, "compile_job_create_v2"] }),
    /does not publish compile_job_create_v2/,
  );
  // Default read grant with a missing read tool still refuses as before.
  assert.throws(() => checkHostGrants(TOOLS.filter((n) => n !== "search_pages"), { url: "u" }),
    /does not publish search_pages/);
});

test("S2/S4: runtime intersection drops an unpublished granted tool and keeps the rest", () => {
  const all = [...MCP_ALL_TOOLS];
  const published = all.filter((n) => n !== "compile_job_create");
  const surface = grantedTools(MCP_ALL_TOOLS, published);
  assert.equal(surface.length, 25);
  assert.ok(!surface.includes("compile_job_create"));
  assert.ok(surface.includes("compile_wiki") && surface.includes("compile_jobs_list"));
  for (const list of [MCP_STACK_TOOLS, MCP_READ_TOOLS, MCP_WRITE_TOOLS, MCP_ALL_TOOLS] as readonly (readonly string[])[]) assert.ok(!list.includes("replace_document"));
});
