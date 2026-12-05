import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { errorMessage, SymphonyError } from "./errors.ts";
import { noopLogger } from "./logger.ts";
import type {
  AgentEvent,
  AgentRunInput,
  AgentRunResult,
  AppServerMessage,
  EffectiveConfig,
  LiveSession,
  Logger,
} from "./types.ts";

const MAX_LINE_BYTES = 10 * 1024 * 1024;
const CONTINUATION_GUIDANCE = "Continue working on the issue. Review the current workspace and issue state, finish any remaining work, and leave the task at the workflow-defined handoff state.";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function asRecord(value: unknown): Record<string, unknown> {
  return isRecord(value) ? value : {};
}

function textId(value: unknown): string | null {
  return typeof value === "string" && value ? value : typeof value === "number" ? String(value) : null;
}

function messageName(message: AppServerMessage): string {
  return textId(message.method ?? message.type) ?? "";
}

function lowerMessageName(message: AppServerMessage): string {
  return messageName(message).toLowerCase().replaceAll("_", "/");
}

function compactPayload(value: unknown, maxLength = 1_000): string {
  try {
    const text = JSON.stringify(value);
    return text.length > maxLength ? `${text.slice(0, maxLength)}…` : text;
  } catch {
    return String(value);
  }
}

function extractThreadId(message: AppServerMessage): string | null {
  const result = asRecord(message.result);
  const thread = asRecord(result.thread ?? asRecord(message.params).thread);
  return textId(thread.id ?? result.threadId ?? result.thread_id ?? asRecord(message.params).threadId);
}

function extractTurnId(message: AppServerMessage): string | null {
  const result = asRecord(message.result);
  const turn = asRecord(result.turn ?? asRecord(message.params).turn);
  return textId(turn.id ?? result.turnId ?? result.turn_id ?? asRecord(message.params).turnId);
}

function approvalResponse(method: string): Record<string, unknown> {
  const lower = method.toLowerCase();
  if (lower.includes("commandexecution") || lower.includes("execcommand")) return { decision: "acceptForSession" };
  if (lower.includes("filechange") || lower.includes("applypatch")) return { decision: "acceptForSession" };
  return { approved: true };
}

function numberValue(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isFinite(value) && value >= 0) return value;
  if (typeof value === "string" && /^\d+(?:\.\d+)?$/.test(value)) return Number(value);
  return undefined;
}

function findUsage(message: AppServerMessage): { inputTokens?: number; outputTokens?: number; totalTokens?: number; absolute: boolean } | null {
  const method = lowerMessageName(message);
  if (!method.includes("usage") && !method.includes("token")) return null;
  const roots: unknown[] = [
    asRecord(message.params).total_token_usage,
    asRecord(message.params).totalTokenUsage,
    asRecord(message.params).tokenUsage,
    asRecord(message.params).token_usage,
    asRecord(message.result).total_token_usage,
    asRecord(message.result).totalTokenUsage,
    asRecord(message.result).tokenUsage,
  ];
  const candidate = roots.find(isRecord);
  if (!candidate) return null;
  const record = candidate;
  const inputTokens = numberValue(record.input_tokens ?? record.inputTokens ?? record.input);
  const outputTokens = numberValue(record.output_tokens ?? record.outputTokens ?? record.output);
  const totalTokens = numberValue(record.total_tokens ?? record.totalTokens ?? record.total);
  if (inputTokens === undefined && outputTokens === undefined && totalTokens === undefined) return null;
  return { inputTokens, outputTokens, totalTokens, absolute: !method.includes("last_token_usage") && !method.includes("delta") };
}

function findRateLimits(message: AppServerMessage): unknown | undefined {
  const params = asRecord(message.params);
  return params.rateLimits ?? params.rate_limits ?? params.accountRateLimits ?? params.account_rate_limits;
}

class NdjsonAppServerClient {
  private readonly child: ChildProcessWithoutNullStreams;
  private readonly readTimeoutMs: number;
  private readonly logger: Logger;
  private lineBuffer = "";
  private readonly messages: AppServerMessage[] = [];
  private readonly waiters: Array<{ resolve: (message: AppServerMessage) => void; reject: (error: unknown) => void; timer: ReturnType<typeof setTimeout> }> = [];
  private readonly pending = new Map<string, { resolve: (message: AppServerMessage) => void; reject: (error: unknown) => void; timer: ReturnType<typeof setTimeout> }>();
  private closePromise: Promise<void>;
  private closeResolve!: () => void;
  private closed = false;
  private fatalError: Error | null = null;
  private onRequest: ((message: AppServerMessage) => void) | null = null;

  constructor(
    command: string,
    cwd: string,
    readTimeoutMs: number,
    logger: Logger,
  ) {
    this.readTimeoutMs = readTimeoutMs;
    this.logger = logger;
    this.child = spawn("bash", ["-lc", command], {
      cwd,
      stdio: ["pipe", "pipe", "pipe"],
      env: process.env,
    });
    this.closePromise = new Promise<void>((resolve) => {
      this.closeResolve = resolve;
    });

    this.child.stdout.on("data", (chunk: Buffer) => this.consumeStdout(chunk));
    this.child.stderr.on("data", (chunk: Buffer) => {
      const text = chunk.toString().trim();
      if (text) this.logger.warn("codex_app_server_stderr", { output: text.slice(-4_000), pid: this.child.pid ?? null });
    });
    this.child.once("error", (error) => {
      this.fatalError = new SymphonyError("codex_not_found", "Codex app-server process could not be started", { cause: error });
      this.finish(error);
    });
    this.child.once("close", (code, signal) => {
      if (!this.closed && !this.fatalError) {
        this.fatalError = new SymphonyError(code === 127 ? "codex_not_found" : "port_exit", `Codex app-server exited before completion (code=${code ?? "null"}, signal=${signal ?? "null"})`);
      }
      this.finish(this.fatalError ?? new SymphonyError("port_exit", "Codex app-server closed"));
      this.closeResolve();
    });
  }

  get pid(): number | null {
    return this.child.pid ?? null;
  }

  setRequestHandler(handler: (message: AppServerMessage) => void): void {
    this.onRequest = handler;
  }

  send(message: AppServerMessage): void {
    if (this.closed || this.child.stdin.destroyed) throw new SymphonyError("port_exit", "Codex app-server stdin is closed");
    this.child.stdin.write(`${JSON.stringify(message)}\n`);
  }

  notify(method: string, params: unknown): void {
    this.send({ method, params });
  }

  async request(id: number, method: string, params: unknown): Promise<AppServerMessage> {
    const key = String(id);
    const responsePromise = new Promise<AppServerMessage>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(key);
        reject(new SymphonyError("response_timeout", `Timed out waiting for app-server response: ${method}`));
      }, this.readTimeoutMs);
      this.pending.set(key, { resolve, reject, timer });
    });
    try {
      this.send({ id, method, params });
    } catch (error) {
      const pending = this.pending.get(key);
      if (pending) {
        clearTimeout(pending.timer);
        this.pending.delete(key);
        pending.reject(error);
      }
    }
    return responsePromise;
  }

  async nextMessage(timeoutMs: number): Promise<AppServerMessage> {
    if (this.messages.length > 0) return this.messages.shift()!;
    if (this.fatalError) throw this.fatalError;
    if (this.closed) throw new SymphonyError("port_exit", "Codex app-server closed");
    return new Promise<AppServerMessage>((resolve, reject) => {
      const timer = setTimeout(() => {
        const index = this.waiters.findIndex((waiter) => waiter.resolve === resolve);
        if (index >= 0) this.waiters.splice(index, 1);
        reject(new SymphonyError("turn_timeout", "Timed out waiting for app-server turn event"));
      }, timeoutMs);
      this.waiters.push({ resolve, reject, timer });
    });
  }

  async close(): Promise<void> {
    if (!this.closed) {
      this.closed = true;
      this.child.kill("SIGTERM");
    }
    await Promise.race([this.closePromise, new Promise<void>((resolve) => setTimeout(resolve, 2_000))]);
    if (this.child.exitCode === null && this.child.signalCode === null) this.child.kill("SIGKILL");
  }

  private consumeStdout(chunk: Buffer): void {
    this.lineBuffer += chunk.toString("utf8");
    if (Buffer.byteLength(this.lineBuffer) > MAX_LINE_BYTES && !this.lineBuffer.includes("\n")) {
      this.fatalError = new SymphonyError("response_error", "App-server protocol line exceeded 10 MB");
      void this.close();
      return;
    }
    let newlineIndex = this.lineBuffer.indexOf("\n");
    while (newlineIndex >= 0) {
      const line = this.lineBuffer.slice(0, newlineIndex).replace(/\r$/, "");
      this.lineBuffer = this.lineBuffer.slice(newlineIndex + 1);
      if (Buffer.byteLength(line) > MAX_LINE_BYTES) {
        this.fatalError = new SymphonyError("response_error", "App-server protocol line exceeded 10 MB");
        void this.close();
        return;
      }
      if (line.trim()) this.consumeLine(line);
      newlineIndex = this.lineBuffer.indexOf("\n");
    }
  }

  private consumeLine(line: string): void {
    let message: AppServerMessage;
    try {
      const parsed = JSON.parse(line) as unknown;
      if (!isRecord(parsed)) throw new Error("message is not an object");
      message = parsed as AppServerMessage;
    } catch (error) {
      this.logger.warn("codex_app_server_malformed", { error: errorMessage(error), line: line.slice(0, 1_000) });
      return;
    }

    if (message.id !== undefined && message.method) {
      this.onRequest?.(message);
      return;
    }
    if (message.id !== undefined && !message.method) {
      const pending = this.pending.get(String(message.id));
      if (pending) {
        clearTimeout(pending.timer);
        this.pending.delete(String(message.id));
        pending.resolve(message);
        return;
      }
    }
    const waiter = this.waiters.shift();
    if (waiter) {
      clearTimeout(waiter.timer);
      waiter.resolve(message);
    } else {
      this.messages.push(message);
    }
  }

  private finish(error: unknown): void {
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(error);
    }
    this.pending.clear();
    for (const waiter of this.waiters.splice(0)) {
      clearTimeout(waiter.timer);
      waiter.reject(error);
    }
  }
}

export class CodexAppServerRunner {
  private readonly logger: Logger;

  constructor(logger: Logger = noopLogger) {
    this.logger = logger;
  }

  async run(input: AgentRunInput): Promise<AgentRunResult> {
    const startedAt = performance.now();
    const { issue, config } = input;
    let client: NdjsonAppServerClient | null = null;
    let session: LiveSession | null = null;
    let aborted = false;
    let inputRequired = false;

    try {
      requireAbsolutePath(input.workspacePath);
      client = new NdjsonAppServerClient(config.codex.command, input.workspacePath, config.codex.readTimeoutMs, this.logger);
      client.setRequestHandler((message) => {
        void this.handleServerRequest(client!, message, input, () => {
          aborted = true;
          inputRequired = true;
        });
      });
      const abortListener = () => {
        aborted = true;
        void client?.close();
      };
      input.signal.addEventListener("abort", abortListener, { once: true });

      const initialize = await client.request(1, "initialize", {
        clientInfo: { name: "symphony", version: "1.0" },
        capabilities: {},
      });
      ensureResponseOk(initialize, "initialize");
      client.notify("initialized", {});

      const threadResponse = await client.request(2, "thread/start", {
        approvalPolicy: config.codex.approvalPolicy,
        sandbox: config.codex.threadSandbox,
        cwd: input.workspacePath,
      });
      ensureResponseOk(threadResponse, "thread/start");
      let threadId = extractThreadId(threadResponse);
      if (!threadId) threadId = await this.findThreadId(client, config.codex.readTimeoutMs);
      if (!threadId) throw new SymphonyError("response_error", "thread/start did not return a thread id");

      let turnInput = input.prompt;
      for (let turnIndex = 0; turnIndex < config.agent.maxTurns; turnIndex += 1) {
        if (input.signal.aborted || aborted) throw new SymphonyError("turn_cancelled", "Agent run was canceled");
        const turnResponse = await client.request(3 + turnIndex, "turn/start", {
          threadId,
          input: [{ type: "text", text: turnInput }],
          cwd: input.workspacePath,
          title: `${issue.identifier}: ${issue.title}`,
          approvalPolicy: config.codex.approvalPolicy,
          sandboxPolicy: sandboxPolicy(config, input.workspacePath),
        });
        ensureResponseOk(turnResponse, "turn/start");
        let turnId = extractTurnId(turnResponse);
        if (!turnId) turnId = await this.findTurnId(client, config.codex.readTimeoutMs);
        if (!turnId) throw new SymphonyError("response_error", "turn/start did not return a turn id");

        session = session ?? createSession(threadId, turnId, client.pid);
        session.threadId = threadId;
        session.turnId = turnId;
        session.sessionId = `${threadId}-${turnId}`;
        session.codexAppServerPid = client.pid === null ? null : String(client.pid);
        session.turnCount += 1;
        this.emit(input, session, "turn_started", { turnIndex: turnIndex + 1 });

        await this.consumeTurn(client, input, session, config.codex.turnTimeoutMs);
        const continuationAvailable = turnIndex + 1 < config.agent.maxTurns && await input.shouldContinue();
        if (!continuationAvailable) {
          this.emit(input, session, "turn_completed", { turnIndex: turnIndex + 1 });
          return { status: "succeeded", error: null, durationMs: performance.now() - startedAt, session };
        }
        turnInput = CONTINUATION_GUIDANCE;
      }

      return { status: "succeeded", error: null, durationMs: performance.now() - startedAt, session };
    } catch (error) {
      const effectiveError = inputRequired ? new SymphonyError("turn_input_required", "Agent requested user input") : error;
      const canceled = !inputRequired && (input.signal.aborted || aborted || (error instanceof SymphonyError && error.code === "turn_cancelled"));
      const status = inputRequired ? "failed" : canceled ? "canceled" : effectiveError instanceof SymphonyError && effectiveError.code === "turn_timeout" ? "timed_out" : "failed";
      const event = inputRequired ? "turn_input_required" : status === "timed_out" ? "turn_timeout" : status === "canceled" ? "turn_cancelled" : "turn_failed";
      this.emit(input, session, event, undefined, errorMessage(effectiveError));
      return { status, error: errorMessage(effectiveError), durationMs: performance.now() - startedAt, session };
    } finally {
      await client?.close();
    }
  }

  private async consumeTurn(client: NdjsonAppServerClient, input: AgentRunInput, session: LiveSession, timeoutMs: number): Promise<void> {
    const deadline = performance.now() + timeoutMs;
    while (true) {
      const remaining = Math.max(1, deadline - performance.now());
      const message = await client.nextMessage(remaining);
      const method = lowerMessageName(message);
      const usage = findUsage(message);
      if (usage) {
        applyUsage(session, usage);
        this.emit(input, session, "token_usage_updated", undefined, undefined, usage);
      }
      const rateLimits = findRateLimits(message);
      if (rateLimits !== undefined) this.emit(input, session, "rate_limits_updated", undefined, undefined, undefined, rateLimits);
      session.lastCodexTimestamp = performance.now();
      session.lastCodexEvent = messageName(message) || null;
      session.lastCodexMessage = compactPayload(message);
      this.emit(input, session, messageName(message) || "notification", message);

      if (method.endsWith("turn/completed")) return;
      if (method.endsWith("turn/failed") || method.endsWith("turn/ended/with/error")) {
        throw new SymphonyError("turn_failed", `Agent turn failed: ${compactPayload(message)}`);
      }
      if (method.endsWith("turn/cancelled") || method.endsWith("turn/aborted")) {
        throw new SymphonyError("turn_cancelled", "Agent turn was canceled by app-server");
      }
      if (performance.now() >= deadline) throw new SymphonyError("turn_timeout", "Agent turn timed out");
    }
  }

  private async findThreadId(client: NdjsonAppServerClient, timeoutMs: number): Promise<string | null> {
    const deadline = performance.now() + timeoutMs;
    while (performance.now() < deadline) {
      const message = await client.nextMessage(Math.max(1, deadline - performance.now()));
      if (lowerMessageName(message).includes("thread/started")) return extractThreadId(message);
    }
    return null;
  }

  private async findTurnId(client: NdjsonAppServerClient, timeoutMs: number): Promise<string | null> {
    const deadline = performance.now() + timeoutMs;
    while (performance.now() < deadline) {
      const message = await client.nextMessage(Math.max(1, deadline - performance.now()));
      if (lowerMessageName(message).includes("turn/started")) return extractTurnId(message);
    }
    return null;
  }

  private async handleServerRequest(
    client: NdjsonAppServerClient,
    message: AppServerMessage,
    input: AgentRunInput,
    markAborted: () => void,
  ): Promise<void> {
    if (message.id === undefined) return;
    const method = messageName(message);
    const lower = method.toLowerCase();
    if (lower.includes("requestuserinput") || lower.includes("request_user_input") || lower.includes("elicitation")) {
      this.emit(input, null, "turn_input_required", message, "Agent requested user input");
      client.send({ id: message.id, result: { answers: {} } });
      markAborted();
      await client.close();
      return;
    }
    if (lower.includes("approval") || lower.includes("requestapproval")) {
      client.send({ id: message.id, result: approvalResponse(method) });
      this.emit(input, null, "approval_auto_approved", message);
      return;
    }
    if (lower.includes("tool/call") || lower.includes("dynamictool")) {
      client.send({ id: message.id, result: { success: false, error: "unsupported_tool_call", contentItems: [] } });
      this.emit(input, null, "unsupported_tool_call", message, "unsupported_tool_call");
      return;
    }
    client.send({ id: message.id, result: { success: false, error: "unsupported_request" } });
    this.emit(input, null, "unsupported_tool_call", message, "unsupported_request");
  }

  private emit(
    input: AgentRunInput,
    session: LiveSession | null,
    event: string,
    payload?: unknown,
    message?: string,
    usage?: { inputTokens?: number; outputTokens?: number; totalTokens?: number; absolute?: boolean },
    rateLimits?: unknown,
  ): void {
    const agentEvent: AgentEvent = {
      event,
      timestamp: new Date().toISOString(),
      codexAppServerPid: session?.codexAppServerPid ?? null,
      session: session ? { ...session } : null,
      payload,
      message,
      usage,
      rateLimits,
    };
    input.onEvent(agentEvent);
  }
}

function requireAbsolutePath(path: string): string {
  if (!path.startsWith("/")) throw new SymphonyError("invalid_workspace_cwd", `Workspace path is not absolute: ${path}`);
  return path;
}

function ensureResponseOk(response: AppServerMessage, method: string): void {
  if (response.error !== undefined) throw new SymphonyError("response_error", `App-server ${method} failed: ${compactPayload(response.error)}`);
}

function sandboxPolicy(config: EffectiveConfig, workspacePath: string): unknown {
  if (config.codex.turnSandboxPolicy !== undefined && config.codex.turnSandboxPolicy !== null) {
    if (typeof config.codex.turnSandboxPolicy === "string") return { type: config.codex.turnSandboxPolicy };
    return config.codex.turnSandboxPolicy;
  }
  return { type: "workspaceWrite", writableRoots: [workspacePath], networkAccess: false };
}

function createSession(threadId: string, turnId: string, pid: number | null): LiveSession {
  return {
    sessionId: `${threadId}-${turnId}`,
    threadId,
    turnId,
    codexAppServerPid: pid === null ? null : String(pid),
    lastCodexEvent: null,
    lastCodexTimestamp: performance.now(),
    lastCodexMessage: null,
    codexInputTokens: 0,
    codexOutputTokens: 0,
    codexTotalTokens: 0,
    lastReportedInputTokens: 0,
    lastReportedOutputTokens: 0,
    lastReportedTotalTokens: 0,
    turnCount: 0,
  };
}

function applyUsage(session: LiveSession, usage: { inputTokens?: number; outputTokens?: number; totalTokens?: number; absolute: boolean }): void {
  if (!usage.absolute) return;
  if (usage.inputTokens !== undefined) {
    session.codexInputTokens = usage.inputTokens;
    session.lastReportedInputTokens = usage.inputTokens;
  }
  if (usage.outputTokens !== undefined) {
    session.codexOutputTokens = usage.outputTokens;
    session.lastReportedOutputTokens = usage.outputTokens;
  }
  if (usage.totalTokens !== undefined) {
    session.codexTotalTokens = usage.totalTokens;
    session.lastReportedTotalTokens = usage.totalTokens;
  } else {
    session.codexTotalTokens = session.codexInputTokens + session.codexOutputTokens;
    session.lastReportedTotalTokens = session.codexTotalTokens;
  }
}
