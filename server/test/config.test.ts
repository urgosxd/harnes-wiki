import { test } from "node:test";
import assert from "node:assert/strict";
import {
  loadConfig,
  ConfigError,
  DEFAULT_COMPILE_API_TIMEOUT_MS,
  DEFAULT_RECOMPILE_KG_TIMEOUT_MS,
  parseCompileApiTimeoutMs,
  parseRecompileKgTimeoutMs,
} from "../src/config.ts";

const base = {
  PI_AGENT_DIR: "/pi/agent",
  PI_WORKSPACE_DIR: "/var/lib/chat/workspace",
  CHAT_PROVIDER: "synthetic",
  CHAT_MODEL: "syn:large:text",
} satisfies NodeJS.ProcessEnv;

test("loads a valid configuration", () => {
  const cfg = loadConfig({ ...base });
  assert.equal(cfg.agentDir, "/pi/agent");
  assert.equal(cfg.workspaceDir, "/var/lib/chat/workspace");
  assert.equal(cfg.provider, "synthetic");
  assert.equal(cfg.modelId, "syn:large:text");
  assert.equal(cfg.thinkingLevel, "medium");
  assert.equal(cfg.databaseUrl, undefined);
});

test("rejects a missing required value", () => {
  const { CHAT_MODEL: _omitted, ...withoutModel } = base;
  assert.throws(() => loadConfig(withoutModel), (e: unknown) => {
    assert.ok(e instanceof ConfigError);
    assert.match(e.message, /CHAT_MODEL is required/);
    return true;
  });
});

test("rejects an unknown thinking level", () => {
  assert.throws(
    () => loadConfig({ ...base, CHAT_THINKING_LEVEL: "turbo" }),
    /CHAT_THINKING_LEVEL must be one of/,
  );
});

test("generate mode does not require an agent directory", () => {
  const { PI_AGENT_DIR: _omitted, ...withoutAgentDir } = base;
  const cfg = loadConfig({ ...withoutAgentDir, PI_AGENT_CONFIG_MODE: "generate" });
  assert.equal(cfg.agentDir, "", "generate mode writes its own configuration");
});

test("mounted mode still requires an agent directory", () => {
  const { PI_AGENT_DIR: _omitted, ...withoutAgentDir } = base;
  assert.throws(() => loadConfig(withoutAgentDir), /PI_AGENT_DIR is required/);
});

test("refuses a workspace that is the filesystem root", () => {
  assert.throws(
    () => loadConfig({ ...base, PI_WORKSPACE_DIR: "/" }),
    /must be a dedicated directory/,
  );
});

test("refuses a workspace that is the home directory", () => {
  assert.throws(
    () => loadConfig({ ...base, PI_WORKSPACE_DIR: "/home/someone", HOME: "/home/someone" }),
    /must be a dedicated directory/,
  );
});

// ---------------------------------------------------------------------------
// COMPILE_API_TIMEOUT_MS (S8/S10)
// ---------------------------------------------------------------------------

test("the compile timeout defaults to 180 s when unset or blank", () => {
  assert.equal(DEFAULT_COMPILE_API_TIMEOUT_MS, 180_000);
  assert.equal(loadConfig({ ...base }).compileApiTimeoutMs, 180_000);
  for (const blank of ["", "   "]) {
    assert.equal(
      loadConfig({ ...base, COMPILE_API_TIMEOUT_MS: blank }).compileApiTimeoutMs,
      180_000,
      `blank ${JSON.stringify(blank)} means unset`,
    );
    assert.equal(parseCompileApiTimeoutMs(blank), 180_000);
  }
});

test("COMPILE_API_TIMEOUT_MS sets the compile deadline, trimmed", () => {
  assert.equal(loadConfig({ ...base, COMPILE_API_TIMEOUT_MS: "240000" }).compileApiTimeoutMs, 240_000);
  assert.equal(
    loadConfig({ ...base, COMPILE_API_TIMEOUT_MS: "  240000  " }).compileApiTimeoutMs,
    240_000,
  );
});

test("an invalid COMPILE_API_TIMEOUT_MS is refused, never silently defaulted", () => {
  for (const value of ["abc", "180s", "0", "-1", "NaN", "Infinity"]) {
    assert.throws(
      () => loadConfig({ ...base, COMPILE_API_TIMEOUT_MS: value }),
      (error: unknown) => {
        assert.ok(error instanceof ConfigError, `${value}: must be a ConfigError`);
        assert.match(error.message, /COMPILE_API_TIMEOUT_MS must be a positive number/);
        assert.ok(
          error.message.includes(`"${value}"`),
          `${value}: the message must quote the offending value, got "${error.message}"`,
        );
        return true;
      },
    );
  }
});

test("COMPILE_API_TIMEOUT_MS rejects every non-finite or non-positive form, including -0 and Infinity", () => {
  for (const bad of ["-0", "Infinity", "-Infinity", "1e309", "1.5e3x"]) {
    assert.throws(
      () => parseCompileApiTimeoutMs(bad),
      (error: unknown) => {
        assert.ok(error instanceof ConfigError, `${bad}: must be a ConfigError`);
        assert.ok(
          error.message.includes(`"${bad}"`),
          `${bad}: the message must quote the offending value, got "${error.message}"`,
        );
        return true;
      },
    );
  }
  // A fractional positive number is still a positive finite number, not an error.
  assert.equal(parseCompileApiTimeoutMs("1500.5"), 1500.5);
});

test("COMPILE_API_TIMEOUT_MS is parsed even without INGEST_API_BASE_URL", () => {
  const cfg = loadConfig({ ...base, COMPILE_API_TIMEOUT_MS: "  90000 " });
  assert.equal(cfg.ingestApi, undefined, "no ingest service is configured");
  assert.equal(cfg.compileApiTimeoutMs, 90_000, "the compile deadline is independent of ingest");
});

// ---------------------------------------------------------------------------
// RECOMPILE_KG_TIMEOUT_MS (S2)
// ---------------------------------------------------------------------------

test("the recompile KG timeout defaults to 300 s when unset or blank", () => {
  assert.equal(DEFAULT_RECOMPILE_KG_TIMEOUT_MS, 300_000);
  assert.equal(loadConfig({ ...base }).recompileKgTimeoutMs, 300_000);
  for (const blank of ["", "   "]) {
    assert.equal(
      loadConfig({ ...base, RECOMPILE_KG_TIMEOUT_MS: blank }).recompileKgTimeoutMs,
      300_000,
      `blank ${JSON.stringify(blank)} means unset`,
    );
    assert.equal(parseRecompileKgTimeoutMs(blank), 300_000);
  }
});

test("RECOMPILE_KG_TIMEOUT_MS sets the recompile deadline, trimmed", () => {
  assert.equal(
    loadConfig({ ...base, RECOMPILE_KG_TIMEOUT_MS: "600000" }).recompileKgTimeoutMs,
    600_000,
  );
  assert.equal(
    loadConfig({ ...base, RECOMPILE_KG_TIMEOUT_MS: "  600000  " }).recompileKgTimeoutMs,
    600_000,
  );
});

test("an invalid RECOMPILE_KG_TIMEOUT_MS is refused, never silently defaulted", () => {
  for (const value of ["abc", "180s", "0", "-1", "NaN", "Infinity"]) {
    assert.throws(
      () => loadConfig({ ...base, RECOMPILE_KG_TIMEOUT_MS: value }),
      (error: unknown) => {
        assert.ok(error instanceof ConfigError, `${value}: must be a ConfigError`);
        assert.match(error.message, /RECOMPILE_KG_TIMEOUT_MS must be a positive number/);
        assert.ok(
          error.message.includes(`"${value}"`),
          `${value}: the message must quote the offending value, got "${error.message}"`,
        );
        return true;
      },
    );
  }
});

test("RECOMPILE_KG_TIMEOUT_MS rejects every non-finite or non-positive form, including -0 and Infinity", () => {
  for (const bad of ["-0", "Infinity", "-Infinity", "1e309", "1.5e3x"]) {
    assert.throws(
      () => parseRecompileKgTimeoutMs(bad),
      (error: unknown) => {
        assert.ok(error instanceof ConfigError, `${bad}: must be a ConfigError`);
        assert.match(error.message, /RECOMPILE_KG_TIMEOUT_MS must be a positive number/);
        assert.ok(
          error.message.includes(`"${bad}"`),
          `${bad}: the message must quote the offending value, got "${error.message}"`,
        );
        return true;
      },
    );
  }
  // A fractional positive number is still a positive finite number, not an error.
  assert.equal(parseRecompileKgTimeoutMs("1500.5"), 1500.5);
});

test("RECOMPILE_KG_TIMEOUT_MS is parsed even without INGEST_API_BASE_URL", () => {
  const cfg = loadConfig({ ...base, RECOMPILE_KG_TIMEOUT_MS: "  90000 " });
  assert.equal(cfg.ingestApi, undefined, "no ingest service is configured");
  assert.equal(cfg.recompileKgTimeoutMs, 90_000, "the recompile deadline is independent of ingest");
});
