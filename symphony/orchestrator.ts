import { errorMessage } from "./errors.ts";
import { ConfigManager, validateEffectiveConfig } from "./config.ts";
import { renderPrompt } from "./template.ts";
import { noopLogger } from "./logger.ts";
import { WorkspaceManager } from "./workspace.ts";
import type {
  AgentRunResult,
  AgentRunner,
  Clock,
  CodexTotals,
  EffectiveConfig,
  Issue,
  IssueStateSnapshot,
  Logger,
  OrchestratorSnapshot,
  RetryEntry,
  RunningEntry,
  TrackerClient,
} from "./types.ts";
import { createDefaultClock } from "./types.ts";

export interface ConfigProvider {
  start(): Promise<EffectiveConfig>;
  get(): EffectiveConfig;
  reloadIfChanged(): Promise<boolean>;
  dispatchAllowed?(): boolean;
  watchForChanges(): void;
  stopWatching(): void;
}

export interface OrchestratorOptions {
  config: ConfigProvider;
  tracker: TrackerClient;
  workspace: WorkspaceManager;
  agentRunner: AgentRunner;
  logger?: Logger;
  clock?: Clock;
}

function normalized(value: string | null | undefined): string {
  return (value ?? "").trim().toLowerCase();
}

function emptyResult(status: AgentRunResult["status"], error: string | null, durationMs: number): AgentRunResult {
  return { status, error, durationMs, session: null };
}

function stateSet(values: string[]): Set<string> {
  return new Set(values.map((value) => normalized(value)).filter(Boolean));
}

export class Orchestrator {
  private readonly options: OrchestratorOptions;
  private readonly logger: Logger;
  private readonly clock: Clock;
  private readonly running = new Map<string, RunningEntry>();
  private readonly claimed = new Set<string>();
  private readonly retryAttempts = new Map<string, RetryEntry>();
  private readonly completed = new Set<string>();
  private readonly codexTotals: CodexTotals = { inputTokens: 0, outputTokens: 0, totalTokens: 0, endedRuntimeSeconds: 0 };
  private latestRateLimits: unknown = null;
  private tickTimer: ReturnType<typeof setTimeout> | null = null;
  private ticking = false;
  private started = false;
  private stopping = false;

  constructor(options: OrchestratorOptions) {
    this.options = options;
    this.logger = options.logger ?? noopLogger;
    this.clock = options.clock ?? createDefaultClock();
  }

  async start(): Promise<void> {
    if (this.started) return;
    const config = await this.options.config.start();
    validateEffectiveConfig(config);
    this.started = true;
    this.stopping = false;
    this.options.config.watchForChanges();
    await this.startupTerminalCleanup(config);
    this.logger.info("orchestrator_started", { poll_interval_ms: config.polling.intervalMs, max_concurrent_agents: config.agent.maxConcurrentAgents });
    await this.tick();
  }

  async stop(): Promise<void> {
    if (!this.started && this.running.size === 0) return;
    this.stopping = true;
    this.started = false;
    if (this.tickTimer) clearTimeout(this.tickTimer);
    this.tickTimer = null;
    this.options.config.stopWatching();
    for (const retry of this.retryAttempts.values()) {
      if (retry.timerHandle) clearTimeout(retry.timerHandle);
    }
    this.retryAttempts.clear();
    const tasks: Promise<void>[] = [];
    for (const entry of this.running.values()) {
      entry.cancelReason = "inactive";
      entry.controller.abort();
      if (entry.task) tasks.push(entry.task.catch(() => undefined));
    }
    await Promise.all(tasks);
    this.logger.info("orchestrator_stopped");
  }

  async tick(): Promise<void> {
    if (this.ticking || this.stopping) return;
    this.ticking = true;
    try {
      await this.options.config.reloadIfChanged();
      const config = this.options.config.get();
      await this.reconcile(config);

      try {
        validateEffectiveConfig(config);
      } catch (error) {
        this.logger.error("dispatch_validation_failed", { error: errorMessage(error) });
        return;
      }
      if (this.options.config.dispatchAllowed && !this.options.config.dispatchAllowed()) {
        this.logger.error("dispatch_blocked_invalid_workflow");
        return;
      }

      let candidates: Issue[];
      try {
        candidates = await this.options.tracker.fetchCandidateIssues();
      } catch (error) {
        this.logger.error("candidate_fetch_failed", { error: errorMessage(error) });
        return;
      }

      candidates.sort(compareIssues);
      for (const issue of candidates) {
        if (!this.isDispatchEligible(issue, config, false)) continue;
        this.launch(issue, null, config);
      }
    } finally {
      this.ticking = false;
      if (this.started && !this.stopping) this.scheduleNext(this.options.config.get().polling.intervalMs);
    }
  }

  getSnapshot(): OrchestratorSnapshot {
    const now = this.clock.nowMs();
    const running = [...this.running.values()]
      .map((entry) => ({
        issueId: entry.issue.id,
        issueIdentifier: entry.issue.identifier,
        issueTitle: entry.issue.title,
        state: entry.issue.state,
        attempt: entry.attempt,
        workspacePath: entry.workspacePath ?? "",
        startedAt: entry.startedAt,
        durationSeconds: Math.max(0, now - entry.startedAtMs) / 1_000,
        session: entry.session ? { ...entry.session } : null,
      }))
      .sort((left, right) => left.issueIdentifier.localeCompare(right.issueIdentifier));
    const retrying = [...this.retryAttempts.values()]
      .map((entry) => ({
        issueId: entry.issueId,
        identifier: entry.identifier,
        attempt: entry.attempt,
        dueAtMs: entry.dueAtMs,
        error: entry.error,
      }))
      .sort((left, right) => left.dueAtMs - right.dueAtMs);
    const activeSeconds = [...this.running.values()].reduce((sum, entry) => sum + Math.max(0, now - entry.startedAtMs) / 1_000, 0);
    return {
      running,
      retrying,
      codexTotals: { ...this.codexTotals, secondsRunning: this.codexTotals.endedRuntimeSeconds + activeSeconds },
      rateLimits: this.latestRateLimits,
    };
  }

  private scheduleNext(delayMs: number): void {
    if (this.tickTimer) clearTimeout(this.tickTimer);
    this.tickTimer = setTimeout(() => {
      this.tickTimer = null;
      void this.tick();
    }, Math.max(0, delayMs));
  }

  private async startupTerminalCleanup(config: EffectiveConfig): Promise<void> {
    let terminalIssues: Issue[];
    try {
      terminalIssues = await this.options.tracker.fetchIssuesByStates(config.tracker.terminalStates);
    } catch (error) {
      this.logger.warn("startup_terminal_cleanup_fetch_failed", { error: errorMessage(error) });
      return;
    }

    for (const issue of terminalIssues) {
      try {
        const workspacePath = this.options.workspace.workspacePath(issue.identifier, config);
        await this.options.workspace.removeWorkspace(issue.identifier, config, workspacePath);
      } catch (error) {
        this.logger.warn("startup_terminal_cleanup_failed", { issue_id: issue.id, issue_identifier: issue.identifier, error: errorMessage(error) });
      }
    }
  }

  private async reconcile(config: EffectiveConfig): Promise<void> {
    const snapshot = [...this.running.values()];
    const stalled = snapshot.filter((entry) => {
      if (config.codex.stallTimeoutMs <= 0) return false;
      const lastEvent = entry.session?.lastCodexTimestamp ?? entry.startedAtMs;
      return this.clock.nowMs() - lastEvent > config.codex.stallTimeoutMs;
    });
    await Promise.all(stalled.map((entry) => this.cancelEntry(entry, "stalled")));

    const remaining = [...this.running.values()];
    if (remaining.length === 0) return;
    let states: IssueStateSnapshot[];
    try {
      states = await this.options.tracker.fetchIssueStatesByIds(remaining.map((entry) => entry.issue.id));
    } catch (error) {
      this.logger.warn("running_state_refresh_failed", { error: errorMessage(error), running_count: remaining.length });
      return;
    }

    const byId = new Map(states.map((state) => [state.id, state]));
    const active = stateSet(config.tracker.activeStates);
    const terminal = stateSet(config.tracker.terminalStates);
    await Promise.all([...this.running.values()].map(async (entry) => {
      const state = byId.get(entry.issue.id);
      const normalizedState = normalized(state?.state);
      if (terminal.has(normalizedState)) {
        await this.cancelEntry(entry, "terminal");
        if (entry.workspacePath) await this.options.workspace.removeWorkspace(entry.issue.identifier, entry.config, entry.workspacePath);
        return;
      }
      if (!state || !active.has(normalizedState)) {
        await this.cancelEntry(entry, "inactive");
        return;
      }
      entry.issue = {
        ...entry.issue,
        state: state.state ?? entry.issue.state,
        updated_at: state.updated_at ?? entry.issue.updated_at,
      };
    }));
  }

  private async cancelEntry(entry: RunningEntry, reason: RunningEntry["cancelReason"]): Promise<void> {
    if (this.running.get(entry.issue.id) !== entry) return;
    entry.cancelReason = reason;
    entry.controller.abort();
    try {
      await entry.task;
    } catch (error) {
      this.logger.warn("worker_cancellation_failed", { issue_id: entry.issue.id, issue_identifier: entry.issue.identifier, error: errorMessage(error) });
    }
  }

  private isDispatchEligible(issue: Issue, config: EffectiveConfig, allowClaimedIssue: boolean): boolean {
    if (!issue.id || !issue.identifier || !issue.title || !issue.state) return false;
    const state = normalized(issue.state);
    const active = stateSet(config.tracker.activeStates);
    const terminal = stateSet(config.tracker.terminalStates);
    if (!active.has(state) || terminal.has(state)) return false;
    if (this.running.has(issue.id)) return false;
    if (!allowClaimedIssue && this.claimed.has(issue.id)) return false;
    if (this.running.size >= config.agent.maxConcurrentAgents) return false;

    const perStateLimit = config.agent.maxConcurrentAgentsByState[state] ?? config.agent.maxConcurrentAgents;
    const stateRunning = [...this.running.values()].filter((entry) => normalized(entry.issue.state) === state).length;
    if (stateRunning >= perStateLimit) return false;

    if (state === "todo") {
      const terminalStates = stateSet(config.tracker.terminalStates);
      if (issue.blocked_by.some((blocker) => !terminalStates.has(normalized(blocker.state)))) return false;
    }
    return true;
  }

  private launch(issue: Issue, attempt: number | null, config: EffectiveConfig): void {
    const controller = new AbortController();
    const entry: RunningEntry = {
      issue,
      attempt,
      config,
      workspacePath: null,
      startedAt: this.clock.nowIso(),
      startedAtMs: this.clock.nowMs(),
      controller,
      session: null,
      cancelReason: null,
      task: null,
    };
    this.claimed.add(issue.id);
    this.running.set(issue.id, entry);
    entry.task = this.execute(entry);
    this.logger.info("issue_dispatched", { issue_id: issue.id, issue_identifier: issue.identifier, state: issue.state, attempt });
  }

  private async execute(entry: RunningEntry): Promise<void> {
    const startedAtMs = this.clock.nowMs();
    let result = emptyResult("failed", "worker did not produce a result", 0);
    try {
      const workspace = await this.options.workspace.ensureWorkspace(entry.issue.identifier, entry.config);
      entry.workspacePath = workspace.path;
      await this.options.workspace.beforeRun(entry.issue.identifier, workspace.path, entry.config);
      const prompt = await renderPrompt(entry.config.promptTemplate, entry.issue, entry.attempt);
      result = await this.options.agentRunner.run({
        issue: entry.issue,
        prompt,
        attempt: entry.attempt,
        workspacePath: workspace.path,
        config: entry.config,
        signal: entry.controller.signal,
        onEvent: (event) => this.handleAgentEvent(entry, event),
        shouldContinue: () => this.shouldContinue(entry),
      });
    } catch (error) {
      result = emptyResult(entry.controller.signal.aborted ? "canceled" : "failed", errorMessage(error), this.clock.nowMs() - startedAtMs);
      this.logger.error("worker_attempt_failed", { issue_id: entry.issue.id, issue_identifier: entry.issue.identifier, error: errorMessage(error) });
    } finally {
      if (entry.workspacePath) await this.options.workspace.afterRun(entry.issue.identifier, entry.workspacePath, entry.config);
      const durationMs = result.durationMs > 0 ? result.durationMs : this.clock.nowMs() - startedAtMs;
      this.codexTotals.endedRuntimeSeconds += Math.max(0, durationMs) / 1_000;
      if (result.session) {
        this.codexTotals.inputTokens += Math.max(0, result.session.codexInputTokens);
        this.codexTotals.outputTokens += Math.max(0, result.session.codexOutputTokens);
        this.codexTotals.totalTokens += Math.max(0, result.session.codexTotalTokens);
      }

      if (this.running.get(entry.issue.id) === entry) this.running.delete(entry.issue.id);
      if (this.stopping || entry.cancelReason === "terminal" || entry.cancelReason === "inactive") {
        this.releaseClaim(entry.issue.id);
      } else if (entry.cancelReason === "stalled") {
        this.scheduleFailureRetry(entry.issue, entry.attempt, result.error ?? "agent stalled", entry.config);
      } else if (result.status === "succeeded") {
        this.completed.add(entry.issue.id);
        this.scheduleRetry(entry.issue.id, entry.issue.identifier, 1, null, 1_000);
        this.logger.info("worker_completed", { issue_id: entry.issue.id, issue_identifier: entry.issue.identifier, outcome: "completed", retry_in_ms: 1_000 });
      } else {
        this.scheduleFailureRetry(entry.issue, entry.attempt, result.error ?? result.status, entry.config);
      }
    }
  }

  private handleAgentEvent(entry: RunningEntry, event: { event: string; session: RunningEntry["session"]; rateLimits?: unknown }): void {
    if (event.session) entry.session = { ...event.session };
    if (event.rateLimits !== undefined) this.latestRateLimits = event.rateLimits;
    this.logger.info("codex_event", {
      issue_id: entry.issue.id,
      issue_identifier: entry.issue.identifier,
      session_id: entry.session?.sessionId ?? null,
      event: event.event,
    });
  }

  private async shouldContinue(entry: RunningEntry): Promise<boolean> {
    try {
      const states = await this.options.tracker.fetchIssueStatesByIds([entry.issue.id]);
      const state = states[0];
      if (!state?.state) return false;
      entry.issue = { ...entry.issue, state: state.state, updated_at: state.updated_at ?? entry.issue.updated_at };
      const config = this.options.config.get();
      return stateSet(config.tracker.activeStates).has(normalized(state.state)) && !stateSet(config.tracker.terminalStates).has(normalized(state.state));
    } catch (error) {
      this.logger.warn("continuation_state_refresh_failed", { issue_id: entry.issue.id, issue_identifier: entry.issue.identifier, error: errorMessage(error) });
      return false;
    }
  }

  private scheduleFailureRetry(issue: Issue, previousAttempt: number | null, error: string, config: EffectiveConfig): void {
    const attempt = previousAttempt === null ? 1 : previousAttempt + 1;
    const delay = Math.min(10_000 * 2 ** Math.max(0, attempt - 1), config.agent.maxRetryBackoffMs);
    this.scheduleRetry(issue.id, issue.identifier, attempt, error, delay);
    this.logger.warn("worker_retry_scheduled", { issue_id: issue.id, issue_identifier: issue.identifier, attempt, delay_ms: delay, error });
  }

  private scheduleRetry(issueId: string, identifier: string, attempt: number, error: string | null, delayMs: number): void {
    const existing = this.retryAttempts.get(issueId);
    if (existing?.timerHandle) clearTimeout(existing.timerHandle);
    const retry: RetryEntry = {
      issueId,
      identifier,
      attempt,
      dueAtMs: this.clock.nowMs() + delayMs,
      timerHandle: null,
      error,
    };
    retry.timerHandle = setTimeout(() => {
      retry.timerHandle = null;
      void this.handleRetry(retry);
    }, Math.max(0, delayMs));
    this.retryAttempts.set(issueId, retry);
  }

  private async handleRetry(retry: RetryEntry): Promise<void> {
    if (this.retryAttempts.get(retry.issueId) !== retry || this.stopping) return;
    this.retryAttempts.delete(retry.issueId);
    let config: EffectiveConfig;
    try {
      await this.options.config.reloadIfChanged();
      config = this.options.config.get();
    } catch (error) {
      this.scheduleRetry(retry.issueId, retry.identifier, retry.attempt, errorMessage(error), 1_000);
      return;
    }

    let candidates: Issue[];
    try {
      candidates = await this.options.tracker.fetchCandidateIssues();
    } catch (error) {
      this.scheduleRetry(retry.issueId, retry.identifier, retry.attempt, errorMessage(error), 1_000);
      return;
    }
    const issue = candidates.find((candidate) => candidate.id === retry.issueId);
    if (!issue) {
      this.releaseClaim(retry.issueId);
      return;
    }
    if (!this.isDispatchEligible(issue, config, true)) {
      const stillActive = stateSet(config.tracker.activeStates).has(normalized(issue.state));
      if (!stillActive) this.releaseClaim(retry.issueId);
      else this.scheduleRetry(retry.issueId, issue.identifier, retry.attempt, "no available orchestrator slots", 1_000);
      return;
    }
    this.launch(issue, retry.attempt, config);
  }

  private releaseClaim(issueId: string): void {
    const retry = this.retryAttempts.get(issueId);
    if (retry?.timerHandle) clearTimeout(retry.timerHandle);
    this.retryAttempts.delete(issueId);
    this.claimed.delete(issueId);
  }
}

function compareIssues(left: Issue, right: Issue): number {
  const leftPriority = left.priority !== null && left.priority >= 1 && left.priority <= 4 ? left.priority : 5;
  const rightPriority = right.priority !== null && right.priority >= 1 && right.priority <= 4 ? right.priority : 5;
  if (leftPriority !== rightPriority) return leftPriority - rightPriority;
  const leftCreated = left.created_at ? Date.parse(left.created_at) : Number.POSITIVE_INFINITY;
  const rightCreated = right.created_at ? Date.parse(right.created_at) : Number.POSITIVE_INFINITY;
  if (leftCreated !== rightCreated) return leftCreated - rightCreated;
  return left.identifier.localeCompare(right.identifier);
}

export function createConfigManager(workflowPath: string, logger?: Logger): ConfigManager {
  return new ConfigManager(workflowPath, process.env, logger);
}
