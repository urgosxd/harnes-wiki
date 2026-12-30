import { join } from "node:path";

/** Configuration is read once at startup and validated. Nothing here has a
 *  silent default that could point the agent at a real project directory. */
/** Which capabilities the model gets. Invisible in the UI either way. */
export interface ToolsConfig {
  /** `read`, `grep`, `find`, `ls`: reference material the model can consult. */
  readTools: boolean;
  /** The shell. Off by default: it cannot be confined to the workspace. */
  bash: boolean;
  /** `write` and `edit`. */
  writes: boolean;
  /** Skill files under the agent directory. */
  skills: boolean;
}

/**
 * An external service this deployment consumes over HTTP.
 *
 * Deliberately named for the ROLE and not for any particular product: this file
 * must not acquire knowledge about how the other service is built, started or
 * configured. Swapping the implementation is then a configuration change, not a
 * code change — which is the whole point of an adapter.
 */
export interface ExternalApiConfig {
  /** Origin only, e.g. `http://host:4173`. Never a path. */
  baseUrl: string;
  /** Deadline for one read, in milliseconds. */
  timeoutMs: number;
}

export interface Config {
  /** Empty in generate mode: the service writes its own Pi configuration. */
  agentDir: string;
  tools: ToolsConfig;
  workspaceDir: string;
  provider: string;
  modelId: string;
  thinkingLevel: ThinkingLevelName;
  databaseUrl: string | undefined;
  /** `undefined` when this deployment consumes no external ingest service. */
  ingestApi: ExternalApiConfig | undefined;
  /**
   * Whether `POST /documents/:id/retract` may ask the ingest service to DELETE a compiled
   * source, which is that service's own E7 capability.
   *
   * OFF BY DEFAULT, and the default is the honest answer while this deployment cannot
   * assume the upstream has the route: the endpoint exists and answers `503
   * source_retraction_unavailable` naming this variable, before any identity is resolved
   * and without a single upstream call. Recording a retraction that nothing performed
   * would be the one failure worse than refusing.
   */
  sourceRetractionEnabled: boolean;
  /**
   * Whether `MCP_GRANT_ALL_TOOLS` is on. Writes stay opt-in: it grants the host's write
   * tools and also exposes the local `ingest_markdown` and `replace_document` write tools.
   * Default off.
   */
  grantAllTools: boolean;
  /**
   * Deadline for ONE MCP tool request, in milliseconds.
   *
   * Ours, not the MCP client library's: its default is 30 s
   * (`pi-mcp/dist/client.js:3`), which measured too short for `query_wiki` on a large
   * Stack. Kept next to `ingestApi` because it is the same kind of fact — a deadline for
   * one call to another service — even though the two values are unrelated.
   */
  mcpRequestTimeoutMs: number;
  /**
   * Deadline for ONE synchronous stack compile (`compileStack`), in milliseconds.
   *
   * Separate from `ingestApi.timeoutMs` on purpose: the compile regenerates the whole
   * Stack synchronously and can legitimately outlive the 10 s read deadline that suits a
   * job snapshot. Parsed independently of `INGEST_API_BASE_URL`, so a misconfigured value
   * fails the boot whether or not the service is configured.
   */
  compileApiTimeoutMs: number;
  /**
   * Deadline for ONE stack-wide KG recompile (`POST /stacks/:stackId/compile-kg`), in
   * milliseconds.
   *
   * Separate from `ingestApi.timeoutMs` and from `compileApiTimeoutMs` on purpose: the
   * stack-wide KG compile runs the KG phase for every live document of the Stack inside
   * ONE synchronous request, so it legitimately outlives both the 10 s read deadline and
   * the wiki compile deadline. Parsed independently of `INGEST_API_BASE_URL`, so a
   * misconfigured value fails the boot whether or not the service is configured.
   */
  recompileKgTimeoutMs: number;
  /**
   * Absolute origin THIS server is reachable at FROM the ingest service, e.g.
   * `http://server:8080`.
   *
   * Needed because a capability URL is handed to another container: a relative path
   * means nothing to it, and the browser's origin names the wrong process.
   * `undefined` disables upload-backed ingests, since there would be no URL to hand
   * over.
   */
  publicBaseUrl: string | undefined;
  /**
   * Directory holding agent definition files (`*.md`).
   *
   * A missing directory is allowed: the agent definitions mount is optional, and a
   * deployment that ships none runs with the plain system prompt.
   */
  agentsDir: string;
  /** Name of the definition to apply. Empty means the plain system prompt. */
  agentDefinition: string;
}

export type ThinkingLevelName = "off" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max";

const THINKING_LEVELS: readonly ThinkingLevelName[] = [
  "off",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
];

export class ConfigError extends Error {}

/**
 * Truthiness of `MCP_GRANT_ALL_TOOLS`, matching `mcp-provision.ts` `truthy()`.
 *
 * `1`, `true`, `yes` and `on` (trimmed, case-insensitive) mean on; anything else —
 * absent, empty, `false`, `no`, `off` or garbage — is off. Exported so the table is
 * unit-testable and the MCP grant and the local write gate cannot drift apart.
 */
export function parseGrantAllTools(raw: string | undefined): boolean {
  const value = raw?.trim().toLowerCase();
  return value === "1" || value === "true" || value === "yes" || value === "on";
}

/**
 * The MCP request deadline when nothing is configured.
 *
 * 120 s, and a DEFAULT rather than a constant: how long a wiki query legitimately takes
 * depends on the Stack, so the number has to be changeable from the environment. Exported
 * because `TenantRuntime.create` uses it as its own fallback — one number, one place, so an
 * omitted argument cannot quietly restore the library's 30 s.
 */
export const DEFAULT_MCP_REQUEST_TIMEOUT_MS = 120_000;

/**
 * Read the MCP request deadline from the environment.
 *
 * Unset, empty and whitespace-only mean "use the default", the way every other optional
 * value here is read. Anything else must be a positive finite number, and an invalid value
 * FAILS the boot instead of falling back: a fallback would leave an operator believing they
 * had set 300 s while every tool died at 120 s, which is the same invisible-default class of
 * failure this value exists to remove. It also follows the rule this file opens with —
 * "Configuration is read once at startup and validated. Nothing here has a silent default" —
 * and matches `INGEST_API_TIMEOUT_MS`, which throws for the same reason.
 */
export function parseMcpRequestTimeoutMs(raw: string | undefined): number {
  const value = raw?.trim();
  if (!value) return DEFAULT_MCP_REQUEST_TIMEOUT_MS;

  const timeoutMs = Number(value);
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    throw new ConfigError(`MCP_REQUEST_TIMEOUT_MS must be a positive number, got "${value}"`);
  }
  return timeoutMs;
}

/**
 * The synchronous stack compile deadline when nothing is configured.
 *
 * 180 s: a full Stack compile is not a snapshot read, and the 10 s general ingest default
 * measured too short for it. A DEFAULT rather than a constant, changeable from the
 * environment, and exported so the adapter's fallback and the config share one number.
 */
export const DEFAULT_COMPILE_API_TIMEOUT_MS = 180_000;

/**
 * Read the stack compile deadline from the environment.
 *
 * Same rules as `parseMcpRequestTimeoutMs`: unset, empty and whitespace-only mean "use the
 * default"; anything else must be a positive finite number, and an invalid value FAILS the
 * boot quoting the offending value instead of silently falling back.
 */
export function parseCompileApiTimeoutMs(raw: string | undefined): number {
  const value = raw?.trim();
  if (!value) return DEFAULT_COMPILE_API_TIMEOUT_MS;

  const timeoutMs = Number(value);
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    throw new ConfigError(`COMPILE_API_TIMEOUT_MS must be a positive number, got "${value}"`);
  }
  return timeoutMs;
}

/**
 * The stack-wide KG recompile deadline when nothing is configured.
 *
 * 300 s: one request runs the KG compile phase for EVERY live document of the Stack
 * sequentially, so it is strictly heavier than the wiki stack compile (180 s). A DEFAULT
 * rather than a constant, changeable from the environment, and exported so the adapter's
 * fallback and the config share one number.
 */
export const DEFAULT_RECOMPILE_KG_TIMEOUT_MS = 300_000;

/**
 * Read the stack-wide KG recompile deadline from the environment.
 *
 * Same rules as `parseCompileApiTimeoutMs`: unset, empty and whitespace-only mean "use the
 * default"; anything else must be a positive finite number, and an invalid value FAILS the
 * boot quoting the offending value instead of silently falling back.
 */
export function parseRecompileKgTimeoutMs(raw: string | undefined): number {
  const value = raw?.trim();
  if (!value) return DEFAULT_RECOMPILE_KG_TIMEOUT_MS;

  const timeoutMs = Number(value);
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    throw new ConfigError(`RECOMPILE_KG_TIMEOUT_MS must be a positive number, got "${value}"`);
  }
  return timeoutMs;
}

function required(env: NodeJS.ProcessEnv, name: string): string {
  const value = env[name]?.trim();
  if (!value) throw new ConfigError(`${name} is required`);
  return value;
}

/**
 * Validate the address other CONTAINERS reach this server at.
 *
 * Same origin rules as any other address here (absolute, http(s), no path), because
 * it is used to build URLs that go on the wire. Empty is allowed and means "no
 * upload-backed ingest", which is a real deployment: a service can still be handed
 * a plain URL or path the operator typed.
 */
export function parsePublicBaseUrl(raw: string | undefined): string | undefined {
  const value = raw?.trim();
  if (!value) return undefined;

  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new ConfigError(`PUBLIC_BASE_URL must be an absolute URL, got "${value}"`);
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new ConfigError(`PUBLIC_BASE_URL must be http or https, got "${url.protocol}"`);
  }
  if (url.pathname !== "/" || url.search !== "" || url.hash !== "") {
    throw new ConfigError(
      `PUBLIC_BASE_URL must be an origin with no path, query or fragment, got "${value}"`,
    );
  }
  return `${url.protocol}//${url.host}`;
}

/**
 * Validate the address of the external ingest service.
 *
 * Only rules that hold for ANY http service are enforced here:
 *
 *  - it must be an absolute http(s) origin, because a path or query here would
 *    silently change every request this adapter builds;
 *  - it must not be `0.0.0.0`, which is a bind address rather than a destination:
 *    no service accepts it as the `Host` of a request, so the failure would look
 *    like an upstream bug instead of a configuration mistake.
 *
 * Nothing here encodes how the other service is built or started. If it moves, or
 * is replaced, the fix belongs in the deployment's environment, not in this file.
 */
export function parseExternalApiConfig(
  env: NodeJS.ProcessEnv,
  options: { urlVar: string; timeoutVar: string; timeoutDefault?: number },
): ExternalApiConfig | undefined {
  const raw = env[options.urlVar]?.trim();
  if (!raw) return undefined;

  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new ConfigError(`${options.urlVar} must be an absolute URL, got "${raw}"`);
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new ConfigError(`${options.urlVar} must be http or https, got "${url.protocol}"`);
  }
  if (url.pathname !== "/" || url.search !== "" || url.hash !== "") {
    throw new ConfigError(
      `${options.urlVar} must be an origin with no path, query or fragment, got "${raw}"`,
    );
  }
  if (url.hostname === "0.0.0.0") {
    throw new ConfigError(
      `${options.urlVar} must be a reachable address, not 0.0.0.0: that is a bind ` +
        "address, so no service accepts it as a request host and every call would fail.",
    );
  }

  const timeoutValue = env[options.timeoutVar]?.trim();
  const timeoutMs = timeoutValue ? Number(timeoutValue) : (options.timeoutDefault ?? 10_000);
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    throw new ConfigError(`${options.timeoutVar} must be a positive number, got "${timeoutValue}"`);
  }

  return { baseUrl: `${url.protocol}//${url.host}`, timeoutMs };
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const thinkingLevel = (env.CHAT_THINKING_LEVEL?.trim() || "medium") as ThinkingLevelName;
  if (!THINKING_LEVELS.includes(thinkingLevel)) {
    throw new ConfigError(
      `CHAT_THINKING_LEVEL must be one of ${THINKING_LEVELS.join(", ")}, got "${thinkingLevel}"`,
    );
  }

  const workspaceDir = required(env, "PI_WORKSPACE_DIR");
  // Pi appends a <cwd> section to the system prompt even with an override, so the
  // workspace must be a dedicated directory rather than someone's project.
  if (workspaceDir === "/" || workspaceDir === env.HOME) {
    throw new ConfigError(
      "PI_WORKSPACE_DIR must be a dedicated directory, not / or the home directory",
    );
  }

  // An agent directory is only needed when credentials come from a mount. In
  // generate mode the service writes models.json itself, so demanding a path here
  // would fail a configuration that is complete.
  const mode = env.PI_AGENT_CONFIG_MODE?.trim() || "mounted";
  const agentDir = mode === "generate" ? (env.PI_AGENT_DIR?.trim() ?? "") : required(env, "PI_AGENT_DIR");

  const flag = (name: string, fallback: boolean): boolean => {
    const value = env[name]?.trim().toLowerCase();
    if (value === undefined || value === "") return fallback;
    return value === "1" || value === "true" || value === "yes";
  };

  return {
    agentDir,
    tools: {
      readTools: flag("AGENT_READ_TOOLS", true),
      // Default off: measured, a shell reads the provider key with one `cat`.
      bash: flag("AGENT_BASH", false),
      writes: flag("AGENT_WRITES", false),
      skills: flag("AGENT_SKILLS", true),
    },
    workspaceDir,
    provider: required(env, "CHAT_PROVIDER"),
    modelId: required(env, "CHAT_MODEL"),
    thinkingLevel,
    databaseUrl: env.DATABASE_URL?.trim() || undefined,
    ingestApi: parseExternalApiConfig(env, {
      urlVar: "INGEST_API_BASE_URL",
      timeoutVar: "INGEST_API_TIMEOUT_MS",
    }),
    sourceRetractionEnabled: flag("SOURCE_RETRACTION_ENABLED", false),
    grantAllTools: parseGrantAllTools(env.MCP_GRANT_ALL_TOOLS),
    mcpRequestTimeoutMs: parseMcpRequestTimeoutMs(env.MCP_REQUEST_TIMEOUT_MS),
    compileApiTimeoutMs: parseCompileApiTimeoutMs(env.COMPILE_API_TIMEOUT_MS),
    recompileKgTimeoutMs: parseRecompileKgTimeoutMs(env.RECOMPILE_KG_TIMEOUT_MS),
    publicBaseUrl: parsePublicBaseUrl(env.PUBLIC_BASE_URL),
    // Pi resolves user-scope resources from $HOME/.agents, so the agents directory
    // sits beside the skills one the image ships. An explicit path wins, which is
    // what a bind mount and a local run both need.
    agentsDir: env.PI_AGENTS_DIR?.trim() || join(env.HOME ?? "", ".agents", "agents"),
    agentDefinition: env.AGENT_DEFINITION?.trim() ?? "",
  };
}
