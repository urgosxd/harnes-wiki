import { test } from "node:test";
import assert from "node:assert/strict";
import { checkHostGrants, PENDING_ENGINE_TOOLS, STACK_TOOLS, TOOLS } from "../scripts/provision-mcp.mjs";
import { MCP_STACK_TOOLS, MCP_READ_TOOLS, MCP_WRITE_TOOLS, MCP_ALL_TOOLS } from "../src/pi/mcp-tools.ts";
import { grantedTools } from "../src/pi/tenant-runtime.ts";

const TOLERATED = ["compile_job_create"];
const withoutTolerated = (list: readonly string[]) => [...list].filter((n) => !TOLERATED.includes(n));

test("S4: pending tolerance is exactly compile_job_create", () => {
  assert.deepEqual([...PENDING_ENGINE_TOOLS], TOLERATED);
  assert.deepEqual([...STACK_TOOLS], [...MCP_STACK_TOOLS]);
  for (const n of TOLERATED) {
    assert.match(n, /^[a-z][a-z0-9_]*$/);
    assert.ok((MCP_WRITE_TOOLS as readonly string[]).includes(n) && (MCP_ALL_TOOLS as readonly string[]).includes(n));
    assert.ok(!(MCP_STACK_TOOLS as readonly string[]).includes(n));
    assert.ok(!(MCP_READ_TOOLS as readonly string[]).includes(n));
  }
});

test("S4/S5: only compile_job_create is tolerated; any other absent granted tool still refuses", () => {
  const all = [...MCP_ALL_TOOLS];
  const published = withoutTolerated(all);
  assert.deepEqual(checkHostGrants(published, { url: "http://hub.test/mcp", granted: all }).pending, ["compile_job_create"]);
  assert.deepEqual(checkHostGrants(all, { url: "u", granted: all }).pending, []);
  // The Phase 1-B read pair is published now: no longer tolerated, absent refuses.
  for (const name of ["compile_jobs_list", "compile_job_status"]) {
    const missing = all.filter((n) => n !== name);
    assert.throws(() => checkHostGrants(missing, { url: "u", granted: all }), new RegExp(`does not publish ${name}`));
  }
  process.env.PENDING_ENGINE_TOOLS = "verify_artifact";
  assert.throws(() => checkHostGrants(published, { url: "u", granted: [...all, "verify_artifact"] }),
    (e: Error) => /does not publish verify_artifact/.test(e.message) && !/compile_job_create/.test(e.message));
  assert.throws(() => checkHostGrants(published, { url: "u", granted: [...all, "compile_job_create_v2"] }),
    /does not publish compile_job_create_v2/);
  // Default read grant with a missing read tool still refuses as before.
  assert.throws(() => checkHostGrants(withoutTolerated(TOOLS).filter((n) => n !== "search_pages"), { url: "u" }),
    /does not publish search_pages/);
});

test("S2/S4: runtime intersection drops the unpublished tolerated tool and keeps the rest", () => {
  const surface = grantedTools(MCP_ALL_TOOLS, withoutTolerated(MCP_ALL_TOOLS));
  assert.equal(surface.length, 25);
  assert.ok(!surface.includes("compile_job_create"));
  assert.ok(surface.includes("compile_wiki") && surface.includes("compile_jobs_list"));
  for (const list of [MCP_STACK_TOOLS, MCP_READ_TOOLS, MCP_WRITE_TOOLS, MCP_ALL_TOOLS] as readonly (readonly string[])[]) assert.ok(!list.includes("replace_document"));
});
