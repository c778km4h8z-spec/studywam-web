import { homedir, tmpdir } from "node:os";
import { readFile, stat } from "node:fs/promises";
import { watch, type FSWatcher } from "node:fs";
import { resolve } from "node:path";
import { parse as parseYaml } from "yaml";
import { SymphonyError } from "./errors.ts";
import { noopLogger } from "./logger.ts";
import type {
  AgentConfig,
  CodexConfig,
  EffectiveConfig,
  HooksConfig,
  Logger,
  ServerConfig,
  TrackerConfig,
  WorkflowDefinition,
} from "./types.ts";

const DEFAULT_ACTIVE_STATES = ["Todo", "In Progress"];
const DEFAULT_TERMINAL_STATES = ["Closed", "Cancelled", "Canceled", "Duplicate", "Done"];
const DEFAULT_ENDPOINT = "https://api.linear.app/graphql";
const DEFAULT_WORKFLOW_PROMPT = "You are working on an issue from Linear.";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function asRecord(value: unknown): Record<string, unknown> {
  return isRecord(value) ? value : {};
}

function asString(value: unknown, fallback = ""): string {
  return typeof value === "string" ? value : fallback;
}

function asStringArray(value: unknown, fallback: string[]): string[] {
  if (!Array.isArray(value)) return [...fallback];
  const values = value.filter((item): item is string => typeof item === "string").map((item) => item.trim()).filter(Boolean);
  return values.length > 0 ? values : [...fallback];
}

function asInteger(value: unknown, fallback: number): number {
  if (typeof value === "number" && Number.isInteger(value)) return value;
  if (typeof value === "string" && /^[-+]?\d+$/.test(value.trim())) return Number.parseInt(value, 10);
  return fallback;
}

function asPositiveInteger(value: unknown, fallback: number): number {
  const parsed = asInteger(value, fallback);
  return parsed > 0 ? parsed : fallback;
}

function envValue(name: string, env: NodeJS.ProcessEnv): string {
  return env[name] ?? "";
}

function resolveEnvToken(value: string, env: NodeJS.ProcessEnv): string {
  const exact = value.match(/^\$([A-Za-z_][A-Za-z0-9_]*)$/);
  if (exact) return envValue(exact[1], env);
  return value;
}

function expandPath(value: string, env: NodeJS.ProcessEnv): string {
  let expanded = value;
  if (expanded === "~") expanded = homedir();
  else if (expanded.startsWith("~/")) expanded = `${homedir()}${expanded.slice(1)}`;

  expanded = expanded.replace(/\$([A-Za-z_][A-Za-z0-9_]*)/g, (_, name: string) => envValue(name, env));
  return expanded;
}

function parseFrontMatter(content: string, sourcePath: string): { config: Record<string, unknown>; promptTemplate: string } {
  const lines = content.split(/\r?\n/);
  if (lines[0]?.trim() !== "---") {
    return { config: {}, promptTemplate: content.trim() };
  }

  const closingIndex = lines.slice(1).findIndex((line) => line.trim() === "---");
  if (closingIndex < 0) {
    throw new SymphonyError("workflow_parse_error", `Workflow front matter is not closed: ${sourcePath}`);
  }

  const endIndex = closingIndex + 1;
  let parsed: unknown;
  try {
    parsed = parseYaml(lines.slice(1, endIndex).join("\n"));
  } catch (error) {
    throw new SymphonyError("workflow_parse_error", `Workflow YAML could not be parsed: ${sourcePath}`, { cause: error });
  }

  if (!isRecord(parsed)) {
    throw new SymphonyError("workflow_front_matter_not_a_map", `Workflow front matter must be a YAML map: ${sourcePath}`);
  }

  return {
    config: parsed,
    promptTemplate: lines.slice(endIndex + 1).join("\n").trim(),
  };
}

export async function loadWorkflowDefinition(workflowPath: string): Promise<WorkflowDefinition> {
  const sourcePath = resolve(workflowPath);
  let content: string;
  let fileStat: Awaited<ReturnType<typeof stat>>;
  try {
    [content, fileStat] = await Promise.all([readFile(sourcePath, "utf8"), stat(sourcePath)]);
  } catch (error) {
    throw new SymphonyError("missing_workflow_file", `Workflow file could not be read: ${sourcePath}`, { cause: error });
  }

  const parsed = parseFrontMatter(content, sourcePath);
  return {
    ...parsed,
    sourcePath,
    modifiedAtMs: fileStat.mtimeMs,
    size: fileStat.size,
  };
}

function parseStateConcurrency(value: unknown): Record<string, number> {
  if (!isRecord(value)) return {};
  const result: Record<string, number> = {};
  for (const [key, raw] of Object.entries(value)) {
    const parsed = asInteger(raw, 0);
    if (parsed > 0) result[key.toLowerCase()] = parsed;
  }
  return result;
}

export function buildEffectiveConfig(
  workflow: WorkflowDefinition,
  env: NodeJS.ProcessEnv = process.env,
): EffectiveConfig {
  const root = workflow.config;
  const tracker = asRecord(root.tracker);
  const polling = asRecord(root.polling);
  const workspace = asRecord(root.workspace);
  const hooks = asRecord(root.hooks);
  const agent = asRecord(root.agent);
  const codex = asRecord(root.codex);
  const server = asRecord(root.server);

  const trackerConfig: TrackerConfig = {
    kind: asString(tracker.kind).trim(),
    endpoint: asString(tracker.endpoint, DEFAULT_ENDPOINT).trim() || DEFAULT_ENDPOINT,
    apiKey: resolveEnvToken(asString(tracker.api_key), env).trim(),
    projectSlug: asString(tracker.project_slug).trim(),
    activeStates: asStringArray(tracker.active_states, DEFAULT_ACTIVE_STATES),
    terminalStates: asStringArray(tracker.terminal_states, DEFAULT_TERMINAL_STATES),
  };

  const hooksConfig: HooksConfig = {
    afterCreate: typeof hooks.after_create === "string" ? hooks.after_create : null,
    beforeRun: typeof hooks.before_run === "string" ? hooks.before_run : null,
    afterRun: typeof hooks.after_run === "string" ? hooks.after_run : null,
    beforeRemove: typeof hooks.before_remove === "string" ? hooks.before_remove : null,
    timeoutMs: asPositiveInteger(hooks.timeout_ms, 60_000),
  };

  const agentConfig: AgentConfig = {
    maxConcurrentAgents: asPositiveInteger(agent.max_concurrent_agents, 10),
    maxTurns: asPositiveInteger(agent.max_turns, 20),
    maxRetryBackoffMs: asPositiveInteger(agent.max_retry_backoff_ms, 300_000),
    maxConcurrentAgentsByState: parseStateConcurrency(agent.max_concurrent_agents_by_state),
  };

  const codexConfig: CodexConfig = {
    command: asString(codex.command, "codex app-server").trim(),
    approvalPolicy: codex.approval_policy ?? "never",
    threadSandbox: codex.thread_sandbox ?? "workspace-write",
    turnSandboxPolicy: codex.turn_sandbox_policy,
    turnTimeoutMs: asPositiveInteger(codex.turn_timeout_ms, 3_600_000),
    readTimeoutMs: asPositiveInteger(codex.read_timeout_ms, 5_000),
    stallTimeoutMs: asInteger(codex.stall_timeout_ms, 300_000),
  };

  const configuredRoot = asString(workspace.root);
  const rootPath = configuredRoot ? expandPath(configuredRoot, env) : `${tmpdir()}/symphony_workspaces`;
  const configuredPort = asInteger(server.port, -1);
  const serverConfig: ServerConfig = {
    port: configuredPort >= 0 && configuredPort <= 65_535 ? configuredPort : null,
  };

  return {
    tracker: trackerConfig,
    polling: { intervalMs: asPositiveInteger(polling.interval_ms, 30_000) },
    workspace: { root: rootPath },
    hooks: hooksConfig,
    agent: agentConfig,
    codex: codexConfig,
    server: serverConfig,
    promptTemplate: workflow.promptTemplate || DEFAULT_WORKFLOW_PROMPT,
    workflowPath: workflow.sourcePath,
    workflowModifiedAtMs: workflow.modifiedAtMs,
    workflowSize: workflow.size,
  };
}

export function validateEffectiveConfig(config: EffectiveConfig): void {
  if (config.tracker.kind.toLowerCase() !== "linear") {
    throw new SymphonyError("unsupported_tracker_kind", `Unsupported tracker.kind: ${config.tracker.kind || "<missing>"}`);
  }
  if (!config.tracker.apiKey) {
    throw new SymphonyError("missing_tracker_api_key", "tracker.api_key is missing after environment resolution");
  }
  if (!config.tracker.projectSlug) {
    throw new SymphonyError("missing_tracker_project_slug", "tracker.project_slug is required for Linear");
  }
  if (!config.codex.command) {
    throw new SymphonyError("invalid_codex_command", "codex.command must be non-empty");
  }
}

export class ConfigManager {
  private currentConfig: EffectiveConfig | null = null;
  private reloadError: unknown = null;
  private watcher: FSWatcher | null = null;
  private reloadTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly workflowPath: string;
  private readonly env: NodeJS.ProcessEnv;
  private readonly logger: Logger;

  constructor(
    workflowPath: string,
    env: NodeJS.ProcessEnv = process.env,
    logger: Logger = noopLogger,
  ) {
    this.workflowPath = workflowPath;
    this.env = env;
    this.logger = logger;
  }

  async start(): Promise<EffectiveConfig> {
    const config = await this.loadAndValidate();
    this.currentConfig = config;
    this.reloadError = null;
    return config;
  }

  dispatchAllowed(): boolean {
    return this.reloadError === null;
  }

  get(): EffectiveConfig {
    if (!this.currentConfig) {
      throw new Error("Symphony configuration has not been loaded");
    }
    return this.currentConfig;
  }

  async reloadIfChanged(): Promise<boolean> {
    let fileStat: Awaited<ReturnType<typeof stat>>;
    try {
      fileStat = await stat(resolve(this.workflowPath));
    } catch (error) {
      if (!this.currentConfig) throw new SymphonyError("missing_workflow_file", `Workflow file could not be read: ${this.workflowPath}`, { cause: error });
      this.reloadError = error;
      this.logger.error("workflow_reload_failed", { error: error instanceof Error ? error.message : String(error), workflow_path: this.workflowPath });
      return false;
    }

    if (this.currentConfig && fileStat.mtimeMs === this.currentConfig.workflowModifiedAtMs && fileStat.size === this.currentConfig.workflowSize) return false;

    try {
      const next = await this.loadAndValidate();
      this.currentConfig = next;
      this.reloadError = null;
      this.logger.info("workflow_reloaded", { workflow_path: next.workflowPath });
      return true;
    } catch (error) {
      if (!this.currentConfig) throw error;
      this.reloadError = error;
      this.logger.error("workflow_reload_failed", { error: error instanceof Error ? error.message : String(error), workflow_path: this.workflowPath });
      return false;
    }
  }

  watchForChanges(): void {
    if (this.watcher) return;
    try {
      this.watcher = watch(resolve(this.workflowPath), () => {
        if (this.reloadTimer) clearTimeout(this.reloadTimer);
        this.reloadTimer = setTimeout(() => {
          this.reloadTimer = null;
          void this.reloadIfChanged().catch((error) => {
            this.logger.error("workflow_reload_failed", { error: error instanceof Error ? error.message : String(error) });
          });
        }, 100);
      });
      this.watcher.on("error", (error) => {
        this.logger.error("workflow_watch_failed", { error: error.message, workflow_path: this.workflowPath });
      });
    } catch (error) {
      this.logger.error("workflow_watch_failed", { error: error instanceof Error ? error.message : String(error), workflow_path: this.workflowPath });
    }
  }

  stopWatching(): void {
    if (this.reloadTimer) clearTimeout(this.reloadTimer);
    this.reloadTimer = null;
    this.watcher?.close();
    this.watcher = null;
  }

  private async loadAndValidate(): Promise<EffectiveConfig> {
    const workflow = await loadWorkflowDefinition(this.workflowPath);
    const config = buildEffectiveConfig(workflow, this.env);
    validateEffectiveConfig(config);
    return config;
  }
}

export { DEFAULT_WORKFLOW_PROMPT };
