import { test } from "node:test";
import assert from "node:assert/strict";
import {
  MCP_ALL_TOOLS,
  MCP_READ_ONLY_WIKI_TOOLS,
  MCP_READ_TOOLS,
  MCP_STACK_TOOLS,
  MCP_WRITE_TOOLS,
} from "../src/pi/mcp-tools.ts";
import { resolveMcpProvisioning } from "../src/pi/mcp-provision.ts";
import { grantedTools } from "../src/pi/tenant-runtime.ts";
import { contradictionGuideSection } from "../src/pi/system-prompt.ts";
import { checkHostGrants, PENDING_ENGINE_TOOLS, STACK_TOOLS, TOOLS } from "../scripts/provision-mcp.mjs";

/**
 * Independent verifier durable regression probe for `odd/tasks/chat-compile-job-create.md`:
 * S2 (allowlist 19 read / 7 write / 26 all, write-only `compile_job_create`, raw
 * `replace_document` absent), S3 (grant-aware guide wording and conditioning) and S4
 * (pending tolerance narrowed to exactly `compile_job_create`, published Phase 1-B reads
 * no longer tolerated). The verifier's probes ran as a script against a base checkout;
 * this file keeps the same assertions inside the committed suite, omitting only the
 * external base-path comparison of `SYSTEM_PROMPT`/`NEVER_REVEAL` that cannot resolve
 * from this repository.
 */

const backticked = (text: string) =>
  [...text.matchAll(/`([a-z][a-z0-9]*(?:_[a-z0-9]+)+)`/g)].map((match) => match[1]!);

test("S2: allowlist counts are 19 read / 7 write / 26 all and compile_job_create is write-only", () => {
  assert.equal(MCP_READ_TOOLS.length, 19);
  assert.equal(MCP_WRITE_TOOLS.length, 7);
  assert.equal(MCP_ALL_TOOLS.length, 26);
  assert.deepEqual([...MCP_ALL_TOOLS], [...MCP_READ_TOOLS, ...MCP_WRITE_TOOLS]);
  assert.ok((MCP_WRITE_TOOLS as readonly string[]).includes("compile_job_create"));
  assert.ok((MCP_ALL_TOOLS as readonly string[]).includes("compile_job_create"));
  for (const list of [MCP_READ_TOOLS, MCP_STACK_TOOLS, MCP_READ_ONLY_WIKI_TOOLS]) {
    assert.ok(
      !(list as readonly string[]).includes("compile_job_create"),
      "compile_job_create must stay out of every read allowlist",
    );
  }
});

test("S2: replace_document is absent from every allowlist, and the grants gate compile_job_create", () => {
  for (const list of [
    MCP_READ_TOOLS,
    MCP_WRITE_TOOLS,
    MCP_ALL_TOOLS,
    MCP_STACK_TOOLS,
    MCP_READ_ONLY_WIKI_TOOLS,
    TOOLS,
  ]) {
    assert.ok(
      !(list as readonly string[]).includes("replace_document"),
      "raw replace_document must stay absent from every allowlist",
    );
  }

  const readOnly = resolveMcpProvisioning({ MCP_SERVER_URL: "http://h.test/mcp" });
  const all = resolveMcpProvisioning({ MCP_SERVER_URL: "http://h.test/mcp", MCP_GRANT_ALL_TOOLS: "true" });
  assert.ok(readOnly && all);
  assert.deepEqual(readOnly.tools, [...MCP_READ_TOOLS]);
  assert.ok(!(readOnly.tools as readonly string[]).includes("compile_job_create"));
  assert.deepEqual(all.tools, [...MCP_ALL_TOOLS]);
  assert.ok(all.tools.includes("compile_job_create"));
  assert.deepEqual([...TOOLS], [...MCP_READ_TOOLS]);
  assert.deepEqual([...STACK_TOOLS], [...MCP_STACK_TOOLS]);

  const published: string[] = [...MCP_ALL_TOOLS];
  assert.ok(!(grantedTools(MCP_READ_TOOLS, published) as readonly string[]).includes("compile_job_create"));
  assert.ok((grantedTools(MCP_ALL_TOOLS, published) as readonly string[]).includes("compile_job_create"));
  assert.equal(grantedTools(MCP_READ_TOOLS, published).length, 19);
  assert.equal(grantedTools(MCP_ALL_TOOLS, published).length, 26);
});

test("S4: pending tolerance is exactly [compile_job_create] and the published job-state pair refuses", () => {
  assert.deepEqual([...PENDING_ENGINE_TOOLS], ["compile_job_create"]);

  const all: string[] = [...MCP_ALL_TOOLS];
  const published = all.filter((name) => name !== "compile_job_create");
  const report = checkHostGrants(published, { url: "http://h.test/mcp", granted: all });
  assert.deepEqual(report.pending, ["compile_job_create"]);
  assert.deepEqual(report.dropped, []);
  assert.equal(report.granted, all.length);

  for (const name of ["compile_jobs_list", "compile_job_status"]) {
    const missing = all.filter((n) => n !== name);
    assert.throws(
      () => checkHostGrants(missing, { url: "u", granted: all }),
      new RegExp(`does not publish ${name}`),
    );
  }
  assert.throws(
    () => checkHostGrants(published, { url: "u", granted: [...all, "verify_artifact"] }),
    (e: Error) =>
      /does not publish verify_artifact/.test(e.message) &&
      !/compile_job_create/.test(e.message) &&
      /Nothing was written/.test(e.message),
  );
  assert.throws(
    () =>
      checkHostGrants(
        all.filter((n) => n !== "compile_job_create" && n !== "verify_artifact"),
        { url: "u", granted: [...all, "verify_artifact"] },
      ),
    (e: Error) => /does not publish verify_artifact/.test(e.message) && !/compile_job_create/.test(e.message),
  );
  assert.deepEqual(
    checkHostGrants(TOOLS.filter((n) => n !== "compile_job_create"), { url: "u" }).pending,
    [],
    "a read-only grant that never names compile_job_create has nothing pending",
  );
});

test("S3: read-only grant names no compile_job_create or write tool and only granted tokens", () => {
  const granted: readonly string[] = [...MCP_READ_TOOLS];
  const section = contradictionGuideSection(granted);
  assert.ok(section);
  assert.ok(!/compile_job_create/.test(section));
  for (const write of [
    "compile_wiki",
    "compile_kg",
    "resolve_contradiction",
    "accept_finding",
    "resolve_contradiction_block",
    "replace_document",
    "ingest_markdown",
    "ingest_source",
  ]) {
    assert.ok(!new RegExp(`\\b${write}\\b`).test(section), `read-only guide names ${write}`);
  }
  for (const token of backticked(section)) {
    assert.ok(granted.includes(token), `read-only guide names unprovisioned ${token}`);
  }
});

test("S3: full write guide names compile_job_create, job-state reads, sync sentences and mode line", () => {
  const granted = [
    ...MCP_ALL_TOOLS,
    "ingest_markdown",
    "replace_document",
    "resolve_contradiction",
    "accept_finding",
    "resolve_contradiction_block",
  ];
  const section = contradictionGuideSection(granted);
  assert.ok(section);
  assert.match(
    section,
    /To recompile the Stack, call `compile_job_create` with the Stack's stackId and an optional mode \("changed" or "all", default "changed"\); it creates a compile job visible in the UI\./,
  );
  assert.match(section, /The compile job state is queryable with `compile_jobs_list`, `compile_job_status`\./);
  assert.match(section, /`compile_wiki` is synchronous and wiki-only and does NOT create a job/);
  assert.match(section, /`compile_kg` is synchronous and kg-only and does NOT create a job/);
  const mode = section.split("\n").find((line) => line.startsWith("Compile mode:")) ?? "";
  assert.match(
    mode,
    /`compile_wiki`, `compile_kg`, `compile_job_create` default to mode:"changed" \(incremental\); mode:"all" is a full recompile\./,
  );
  assert.ok(!/compile_jobs_list|compile_job_status/.test(mode), "job-state reads stay out of the mode sentence");
  for (const token of backticked(section)) {
    assert.ok(granted.includes(token), `full write guide names unprovisioned ${token}`);
  }
});

test("S3: compile_job_create-only grant renders standalone with tokens exactly [compile_job_create]", () => {
  const section = contradictionGuideSection(["compile_job_create"]);
  assert.ok(section);
  assert.match(section, /compile_job_create/);
  assert.match(section, /stackId/);
  assert.match(section, /"changed" or "all", default "changed"/);
  assert.match(section, /visible in the UI/);
  assert.deepEqual([...new Set(backticked(section))], ["compile_job_create"]);
  for (const absent of [
    "compile_wiki",
    "compile_kg",
    "compile_jobs_list",
    "compile_job_status",
    "replace_document",
    "ingest_markdown",
  ]) {
    assert.ok(!new RegExp(`\\b${absent}\\b`).test(section), `compile_job_create-only guide names absent ${absent}`);
  }
});

test("S3: job-state reads are named only when each is granted", () => {
  const withStatus = contradictionGuideSection(["compile_job_create", "compile_job_status"]);
  assert.ok(withStatus);
  assert.match(withStatus, /The compile job state is queryable with `compile_job_status`\./);
  assert.ok(!/compile_jobs_list/.test(withStatus));

  const withList = contradictionGuideSection(["compile_job_create", "compile_jobs_list"]);
  assert.ok(withList);
  assert.match(withList, /The compile job state is queryable with `compile_jobs_list`\./);
  assert.ok(!/compile_job_status/.test(withList));
});

test("S3: replace_document and ingest flows point at compile_job_create when granted", () => {
  const replaceOnly = contradictionGuideSection(["replace_document", "compile_job_create"]);
  assert.ok(replaceOnly);
  assert.match(replaceOnly, /afterwards recompile the Stack with `compile_job_create`\./);
  assert.ok(!/compile_wiki|compile_kg/.test(replaceOnly));
  assert.deepEqual([...new Set(backticked(replaceOnly))].sort(), ["compile_job_create", "replace_document"]);

  const ingestOnly = contradictionGuideSection(["ingest_markdown", "compile_job_create"]);
  assert.ok(ingestOnly);
  assert.match(ingestOnly, /Then compile the Stack with `compile_job_create`\./);
  assert.ok(!/compile_wiki|compile_kg/.test(ingestOnly));
  assert.deepEqual([...new Set(backticked(ingestOnly))].sort(), ["compile_job_create", "ingest_markdown"]);
});

test("S3: a grant without compile_job_create keeps the legacy ' and ' sync compile wording", () => {
  const case1 = contradictionGuideSection(["replace_document", "compile_wiki", "compile_kg"]);
  assert.ok(case1);
  assert.match(
    case1,
    /; afterwards recompile the wiki with `compile_wiki` and the knowledge graph with `compile_kg`\./,
  );
  assert.ok(!/compile_job_create/.test(case1));

  const case2 = contradictionGuideSection(["ingest_markdown", "compile_wiki", "compile_kg"]);
  assert.ok(case2);
  assert.match(
    case2,
    / Then compile the wiki with `compile_wiki` and the knowledge graph with `compile_kg`\./,
  );
  assert.ok(!/compile_job_create/.test(case2));
});

test("S3: sync compile grants keep their own sentences and never name compile_job_create", () => {
  const wikiOnly = contradictionGuideSection(["compile_wiki"]);
  assert.ok(wikiOnly);
  assert.match(wikiOnly, /`compile_wiki` is synchronous and wiki-only and does NOT create a job\./);
  for (const absent of ["compile_kg", "compile_job_create", "compile_jobs_list", "compile_job_status"]) {
    assert.ok(!new RegExp(`\\b${absent}\\b`).test(wikiOnly), `compile_wiki-only guide names absent ${absent}`);
  }
  assert.match(wikiOnly, /Compile mode: `compile_wiki` default to mode:"changed"/);

  const kgOnly = contradictionGuideSection(["compile_kg"]);
  assert.ok(kgOnly);
  assert.match(kgOnly, /`compile_kg` is synchronous and kg-only and does NOT create a job\./);
  for (const absent of ["compile_wiki", "compile_job_create", "compile_jobs_list", "compile_job_status"]) {
    assert.ok(!new RegExp(`\\b${absent}\\b`).test(kgOnly), `compile_kg-only guide names absent ${absent}`);
  }

  const both = contradictionGuideSection(["compile_wiki", "compile_kg"]);
  assert.ok(both);
  assert.match(
    both,
    /`compile_wiki` is synchronous and wiki-only and does NOT create a job; `compile_kg` is synchronous and kg-only and does NOT create a job\./,
  );
  assert.ok(!/compile_job_create/.test(both));
  assert.match(both, /Compile mode: `compile_wiki`, `compile_kg` default to mode:"changed"/);
});

test("S3: every subset of guide-relevant tools plus job reads names only granted tools", () => {
  const relevant = [
    "replace_document",
    "ingest_markdown",
    "ingest_source",
    "compile_wiki",
    "compile_kg",
    "compile_job_create",
    "list_contradictions",
    "list_contradiction_verdicts",
    "list_contradiction_blocks",
    "contradiction_veracity",
    "resolve_contradiction",
    "accept_finding",
    "resolve_contradiction_block",
  ];
  const extras = ["compile_jobs_list", "compile_job_status"];
  for (let mask = 0; mask < 1 << relevant.length; mask += 1) {
    const granted = relevant.filter((_name, index) => (mask & (1 << index)) !== 0);
    for (let extraMask = 0; extraMask < 4; extraMask += 1) {
      const withExtras = [...granted, ...extras.filter((_name, index) => (extraMask & (1 << index)) !== 0)];
      const section = contradictionGuideSection(withExtras);
      if (granted.length === 0) {
        assert.equal(section, undefined);
        continue;
      }
      assert.ok(section);
      for (const token of backticked(section)) {
        assert.ok(withExtras.includes(token), `grant [${withExtras.join(",")}] leaks token ${token}`);
      }
      for (const absent of [
        "compile_wiki",
        "compile_kg",
        "compile_job_create",
        "compile_jobs_list",
        "compile_job_status",
      ]) {
        if (withExtras.includes(absent)) continue;
        assert.ok(
          !new RegExp(`\\b${absent}\\b`).test(section),
          `grant [${withExtras.join(",")}] names ungranted ${absent}`,
        );
      }
    }
  }
});
