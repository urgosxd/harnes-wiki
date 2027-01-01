import { test } from "node:test";
import assert from "node:assert/strict";
import { checkHostGrants, PENDING_ENGINE_TOOLS, STACK_TOOLS, TOOLS } from "../scripts/provision-mcp.mjs";
import { MCP_STACK_TOOLS, MCP_READ_TOOLS, MCP_WRITE_TOOLS, MCP_ALL_TOOLS } from "../src/pi/mcp-tools.ts";
import { grantedTools } from "../src/pi/tenant-runtime.ts";

const PAIR = ["compile_jobs_list", "compile_job_status"];
const noPair = (list: readonly string[]) => [...list].filter((n) => !PAIR.includes(n));

test("S5: pending tolerance is the exact fixed read-only pair", () => {
  assert.deepEqual([...PENDING_ENGINE_TOOLS], PAIR);
  assert.deepEqual([...STACK_TOOLS], [...MCP_STACK_TOOLS]);
  for (const n of PAIR) {
    assert.match(n, /^[a-z][a-z0-9_]*$/);
    assert.ok((MCP_STACK_TOOLS as readonly string[]).includes(n) && (MCP_READ_TOOLS as readonly string[]).includes(n) && (MCP_ALL_TOOLS as readonly string[]).includes(n));
    assert.ok(!(MCP_WRITE_TOOLS as readonly string[]).includes(n));
  }
});

test("S5/S6: only the pair is tolerated; any other absent tool still refuses", () => {
  const published = noPair(TOOLS);
  assert.deepEqual(checkHostGrants(published, { url: "http://hub.test/mcp" }).pending, ["compile_job_status", "compile_jobs_list"]);
  assert.deepEqual(checkHostGrants([...published, "compile_jobs_list"], { url: "u" }).pending, ["compile_job_status"]);
  process.env.PENDING_ENGINE_TOOLS = "verify_artifact";
  assert.throws(() => checkHostGrants(published, { url: "u", granted: [...TOOLS, "verify_artifact"] }),
    (e: Error) => /does not publish verify_artifact/.test(e.message) && !/compile_jobs_/.test(e.message));
  assert.throws(() => checkHostGrants(published, { url: "u", granted: [...TOOLS, "compile_jobs_list_v2"] }),
    /does not publish compile_jobs_list_v2/);
  const all = noPair(MCP_ALL_TOOLS).filter((n) => n !== "ingest_job_delete");
  assert.throws(() => checkHostGrants(all, { url: "u", granted: [...MCP_ALL_TOOLS] }),
    (e: Error) => /does not publish ingest_job_delete/.test(e.message) && !/compile_jobs_/.test(e.message));
});

test("S5/S6: runtime intersection drops the unpublished pair and keeps the rest", () => {
  const surface = grantedTools(MCP_READ_TOOLS, noPair(TOOLS));
  assert.equal(surface.length, 17);
  assert.ok(!surface.some((n) => PAIR.includes(n)));
  for (const list of [MCP_STACK_TOOLS, MCP_READ_TOOLS, MCP_WRITE_TOOLS, MCP_ALL_TOOLS] as readonly (readonly string[])[]) assert.ok(!list.includes("replace_document"));
});
