import { spawn } from "node:child_process";
import { lstat, mkdir, realpath, rm } from "node:fs/promises";
import { realpathSync } from "node:fs";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { errorMessage, SymphonyError } from "./errors.ts";
import { noopLogger } from "./logger.ts";
import type { EffectiveConfig, Logger, Workspace } from "./types.ts";

export function sanitizeWorkspaceKey(identifier: string): string {
  const sanitized = identifier.replace(/[^A-Za-z0-9._-]/g, "_");
  return sanitized || "_";
}

export function assertWorkspaceInsideRoot(workspaceRoot: string, workspacePath: string): void {
  const root = resolve(workspaceRoot);
  const candidate = resolve(workspacePath);
  const relativePath = relative(root, candidate);
  if (!relativePath || relativePath === ".." || relativePath.startsWith(`..${sep}`) || isAbsolute(relativePath)) {
    throw new SymphonyError("invalid_workspace_cwd", `Workspace path is outside workspace root: ${candidate}`);
  }
}

interface HookResult {
  code: number | null;
  signal: NodeJS.Signals | null;
}

async function runHook(
  hookName: string,
  script: string,
  workspacePath: string,
  timeoutMs: number,
  logger: Logger,
  issueIdentifier: string,
): Promise<HookResult> {
  logger.info("workspace_hook_started", { hook: hookName, issue_identifier: issueIdentifier, workspace_path: workspacePath });
  return new Promise<HookResult>((resolvePromise, rejectPromise) => {
    const child = spawn("sh", ["-lc", script], {
      cwd: workspacePath,
      stdio: ["ignore", "pipe", "pipe"],
      env: process.env,
    });
    let settled = false;
    let timeoutHandle: ReturnType<typeof setTimeout> | null = setTimeout(() => {
      if (settled) return;
      settled = true;
      child.kill("SIGTERM");
      logger.error("workspace_hook_timeout", { hook: hookName, issue_identifier: issueIdentifier, workspace_path: workspacePath, timeout_ms: timeoutMs });
      rejectPromise(new SymphonyError("workspace_hook_timeout", `Workspace hook timed out: ${hookName}`));
    }, timeoutMs);

    const finish = (callback: () => void): void => {
      if (settled) return;
      settled = true;
      if (timeoutHandle) clearTimeout(timeoutHandle);
      timeoutHandle = null;
      callback();
    };

    child.stdout?.on("data", (chunk: Buffer) => {
      const output = chunk.toString().trim();
      if (output) logger.info("workspace_hook_stdout", { hook: hookName, issue_identifier: issueIdentifier, output: output.slice(-4_000) });
    });
    child.stderr?.on("data", (chunk: Buffer) => {
      const output = chunk.toString().trim();
      if (output) logger.warn("workspace_hook_stderr", { hook: hookName, issue_identifier: issueIdentifier, output: output.slice(-4_000) });
    });
    child.once("error", (error) => {
      finish(() => rejectPromise(new SymphonyError("workspace_hook_failed", `Workspace hook could not start: ${hookName}`, { cause: error })));
    });
    child.once("close", (code, signal) => {
      finish(() => {
        if (code === 0) {
          logger.info("workspace_hook_completed", { hook: hookName, issue_identifier: issueIdentifier });
          resolvePromise({ code, signal });
          return;
        }
        const failure = new SymphonyError("workspace_hook_failed", `Workspace hook failed: ${hookName} (code=${code ?? "null"}, signal=${signal ?? "null"})`);
        logger.error("workspace_hook_failed", { hook: hookName, issue_identifier: issueIdentifier, error: failure.message });
        rejectPromise(failure);
      });
    });
  });
}

export class WorkspaceManager {
  private readonly logger: Logger;

  constructor(logger: Logger = noopLogger) {
    this.logger = logger;
  }

  workspacePath(identifier: string, config: EffectiveConfig): string {
    const rootPath = resolve(config.workspace.root);
    const workspacePath = resolve(rootPath, sanitizeWorkspaceKey(identifier));
    assertWorkspaceInsideRoot(rootPath, workspacePath);
    return workspacePath;
  }

  async ensureWorkspace(identifier: string, config: EffectiveConfig): Promise<Workspace> {
    const rootPath = resolve(config.workspace.root);
    await mkdir(rootPath, { recursive: true });
    const canonicalRoot = await realpath(rootPath);
    const workspaceKey = sanitizeWorkspaceKey(identifier);
    const workspacePath = resolve(canonicalRoot, workspaceKey);
    assertWorkspaceInsideRoot(canonicalRoot, workspacePath);

    let createdNow = false;
    try {
      const existing = await lstat(workspacePath);
      if (existing.isSymbolicLink()) {
        throw new SymphonyError("invalid_workspace_cwd", `Workspace path must not be a symbolic link: ${workspacePath}`);
      }
      if (!existing.isDirectory()) {
        throw new SymphonyError("invalid_workspace_cwd", `Workspace path is not a directory: ${workspacePath}`);
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      await mkdir(workspacePath, { recursive: false });
      createdNow = true;
    }

    const workspace: Workspace = { path: workspacePath, workspaceKey, createdNow };
    if (createdNow && config.hooks.afterCreate) {
      try {
        await runHook("after_create", config.hooks.afterCreate, workspacePath, config.hooks.timeoutMs, this.logger, identifier);
      } catch (error) {
        await rm(workspacePath, { recursive: true, force: true }).catch((cleanupError) => {
          this.logger.error("workspace_after_create_cleanup_failed", { issue_identifier: identifier, workspace_path: workspacePath, error: errorMessage(cleanupError) });
        });
        throw error;
      }
    }
    return workspace;
  }

  async beforeRun(identifier: string, workspacePath: string, config: EffectiveConfig): Promise<void> {
    this.assertWorkspace(config, workspacePath);
    if (config.hooks.beforeRun) await runHook("before_run", config.hooks.beforeRun, workspacePath, config.hooks.timeoutMs, this.logger, identifier);
  }

  async afterRun(identifier: string, workspacePath: string, config: EffectiveConfig): Promise<void> {
    this.assertWorkspace(config, workspacePath);
    if (!config.hooks.afterRun) return;
    try {
      await runHook("after_run", config.hooks.afterRun, workspacePath, config.hooks.timeoutMs, this.logger, identifier);
    } catch (error) {
      this.logger.warn("workspace_after_run_ignored_failure", { issue_identifier: identifier, workspace_path: workspacePath, error: errorMessage(error) });
    }
  }

  async removeWorkspace(identifier: string, config: EffectiveConfig, workspacePath: string): Promise<void> {
    this.assertWorkspace(config, workspacePath);
    let existing;
    try {
      existing = await lstat(workspacePath);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
      throw error;
    }
    if (existing.isSymbolicLink() || !existing.isDirectory()) {
      throw new SymphonyError("invalid_workspace_cwd", `Refusing to remove non-directory workspace: ${workspacePath}`);
    }

    if (config.hooks.beforeRemove) {
      try {
        await runHook("before_remove", config.hooks.beforeRemove, workspacePath, config.hooks.timeoutMs, this.logger, identifier);
      } catch (error) {
        this.logger.warn("workspace_before_remove_ignored_failure", { issue_identifier: identifier, workspace_path: workspacePath, error: errorMessage(error) });
      }
    }
    await rm(workspacePath, { recursive: true, force: true });
    this.logger.info("workspace_removed", { issue_identifier: identifier, workspace_path: workspacePath });
  }

  private assertWorkspace(config: EffectiveConfig, workspacePath: string): void {
    const rootPath = resolve(config.workspace.root);
    let lexicalInside = true;
    try {
      assertWorkspaceInsideRoot(rootPath, workspacePath);
    } catch {
      lexicalInside = false;
    }
    try {
      const canonicalRoot = realpathSync(rootPath);
      const canonicalWorkspace = realpathSync(workspacePath);
      assertWorkspaceInsideRoot(canonicalRoot, canonicalWorkspace);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      if (!lexicalInside) throw new SymphonyError("invalid_workspace_cwd", `Workspace path is outside workspace root: ${workspacePath}`);
    }
    if (resolve(workspacePath) === rootPath) {
      throw new SymphonyError("invalid_workspace_cwd", `Workspace path cannot be the workspace root: ${workspacePath}`);
    }
  }
}
