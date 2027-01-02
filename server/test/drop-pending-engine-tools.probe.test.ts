import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import * as prov from "../scripts/provision-mcp.mjs";
import { checkHostGrants, TOOLS, STACK_TOOLS } from "../scripts/provision-mcp.mjs";
import { MCP_READ_TOOLS, MCP_WRITE_TOOLS, MCP_ALL_TOOLS, MCP_STACK_TOOLS, MCP_READ_ONLY_WIKI_TOOLS } from "../src/pi/mcp-tools.ts";
import { contradictionGuideSection } from "../src/pi/system-prompt.ts";

const scriptPath = fileURLToPath(new URL("../scripts/provision-mcp.mjs", import.meta.url));
const dtsPath = fileURLToPath(new URL("../scripts/provision-mcp.d.mts", import.meta.url));

test("S1: script exports no PENDING_ENGINE_TOOLS and declares no pending field", () => {
  assert.equal("PENDING_ENGINE_TOOLS" in prov, false);
  assert.equal(Object.keys(prov).includes("PENDING_ENGINE_TOOLS"), false);
  const src = readFileSync(scriptPath, "utf8");
  const dts = readFileSync(dtsPath, "utf8");
  assert.equal(/PENDING_ENGINE_TOOLS/.test(src), false);
  assert.equal(/PENDING_ENGINE_TOOLS/.test(dts), false);
  assert.equal(/\bpending\b/i.test(src), false, "no pending word/branch in script");
  assert.equal(/\bpending\b/i.test(dts), false, "no pending field in .d.mts");
});

test("S1: absent compile_job_create refuses as ordinary absent granted tool (MCP_ALL_TOOLS grants)", () => {
  const all = [...MCP_ALL_TOOLS];
  const published = all.filter((n) => n !== "compile_job_create");
  let err: Error | undefined;
  try {
    checkHostGrants(published, { url: "http://probe.test/mcp", granted: all });
  } catch (e) { err = e as Error; }
  assert.ok(err, "must throw");
  assert.equal(
    err!.message,
    "the MCP server at http://probe.test/mcp does not publish compile_job_create. " +
      "A grant for a tool the host does not expose is dropped silently when the tools are " +
      "intersected, so writing it would record a capability nothing grants. Nothing was " +
      "written. Either this grant list is stale — the copy baked into an older server image " +
      "is the usual cause, so run provision-mcp.mjs from the checkout — or the host changed " +
      "and TOOLS needs re-measuring against its tools/list.",
  );
  assert.equal(/tolerat|awaiting publication|\bpending\b/i.test(err!.message), false);
});

test("S1: absent compile_job_create refuses when it is the only granted tool", () => {
  assert.throws(
    () => checkHostGrants([], { url: "u", granted: ["compile_job_create"] }),
    (e: Error) => /does not publish compile_job_create/.test(e.message) && /Nothing was written/.test(e.message),
  );
});

test("S1: host publishing all granted tools passes with exact shape {published,granted,dropped}", () => {
  const all = [...MCP_ALL_TOOLS];
  const report = checkHostGrants(all, { url: "u", granted: all });
  assert.deepEqual(Object.keys(report).sort(), ["dropped", "granted", "published"]);
  assert.deepEqual(report, { published: 26, granted: 26, dropped: [] });
});

test("S1: default read grant (19) passes when host publishes the read list; compile_job_create ungranted is fine", () => {
  const read = [...MCP_READ_TOOLS];
  assert.equal(read.includes("compile_job_create" as never), false);
  const report = checkHostGrants(read, { url: "u" });
  assert.deepEqual(report, { published: 19, granted: 19, dropped: [] });
  assert.equal(TOOLS.length, 19);
  assert.equal(STACK_TOOLS.length, 12);
  assert.deepEqual([...TOOLS], read);
});

test("S1: absent other granted tools still refuse and name only absent names; extra published reported dropped", () => {
  const all = [...MCP_ALL_TOOLS];
  assert.throws(
    () => checkHostGrants(all.filter((n) => n !== "compile_jobs_list"), { url: "u", granted: all }),
    /does not publish compile_jobs_list\./,
  );
  assert.throws(
    () => checkHostGrants(all, { url: "u", granted: [...all, "verify_artifact"] }),
    /does not publish verify_artifact\./,
  );
  assert.throws(
    () => checkHostGrants(all.filter((n) => n !== "compile_job_create"), { url: "u", granted: [...all, "verify_artifact"] }),
    /does not publish compile_job_create, verify_artifact\./,
  );
  assert.throws(
    () => checkHostGrants(TOOLS.filter((n) => n !== "search_pages")),
    (e: Error) => /at \(unknown url\) does not publish search_pages\./.test(e.message),
  );
  const report = checkHostGrants([...all, "zzz_extra"], { url: "u", granted: all });
  assert.deepEqual(report, { published: 27, granted: 26, dropped: ["zzz_extra"] });
});

test("S1 boundary: empty grant passes; empty published with empty grant passes", () => {
  assert.deepEqual(checkHostGrants([], { url: "u", granted: [] }), { published: 0, granted: 0, dropped: [] });
});

test("S3: measured allowlist counts 19 read / 7 write / 26 all and compile_job_create write-only", () => {
  assert.equal(MCP_STACK_TOOLS.length, 12);
  assert.equal(MCP_READ_ONLY_WIKI_TOOLS.length, 7);
  assert.equal(MCP_READ_TOOLS.length, 19);
  assert.equal(MCP_WRITE_TOOLS.length, 7);
  assert.equal(MCP_ALL_TOOLS.length, 26);
  assert.equal(new Set(MCP_ALL_TOOLS).size, 26, "no duplicates");
  assert.deepEqual([...MCP_ALL_TOOLS], [...MCP_READ_TOOLS, ...MCP_WRITE_TOOLS]);
  assert.ok((MCP_WRITE_TOOLS as readonly string[]).includes("compile_job_create"));
  assert.equal((MCP_READ_TOOLS as readonly string[]).includes("compile_job_create" as never), false);
  assert.equal((MCP_STACK_TOOLS as readonly string[]).includes("compile_job_create" as never), false);
  assert.equal((MCP_ALL_TOOLS as readonly string[]).includes("replace_document" as never), false);
  assert.equal((MCP_WRITE_TOOLS as readonly string[]).includes("replace_document" as never), false);
});

test("S3: guide names compile_job_create only with write grant; read-only never names it or any write tool", () => {
  const readGuide = contradictionGuideSection(MCP_READ_TOOLS);
  assert.ok(typeof readGuide === "string" && readGuide.length > 0, "read guide renders");
  assert.equal(/compile_job_create/.test(readGuide!), false, "read-only guide never names compile_job_create");
  for (const write of MCP_WRITE_TOOLS) {
    assert.equal(readGuide!.includes(write), false, `read-only guide never names write tool ${write}`);
  }
  const tokens = [...readGuide!.matchAll(/`([a-z][a-z0-9_]*)`/g)].map((m) => m[1]!);
  for (const token of tokens) {
    assert.ok((MCP_READ_TOOLS as readonly string[]).includes(token), `read guide token ${token} is granted`);
  }

  const writeGuide = contradictionGuideSection(MCP_ALL_TOOLS);
  assert.ok(writeGuide!.includes("`compile_job_create`"), "full write grant names compile_job_create");
  const onlyCreate = contradictionGuideSection(["compile_job_create"]);
  assert.ok(onlyCreate!.includes("`compile_job_create`"));
  assert.equal(/`compile_wiki`|`compile_kg`|`compile_jobs_list`|`compile_job_status`/.test(onlyCreate!), false);
  const createWithJobReads = contradictionGuideSection(["compile_job_create", "compile_jobs_list", "compile_job_status"]);
  assert.ok(createWithJobReads!.includes("`compile_jobs_list`, `compile_job_status`"));
  assert.equal(contradictionGuideSection(MCP_READ_ONLY_WIKI_TOOLS), undefined);
});
