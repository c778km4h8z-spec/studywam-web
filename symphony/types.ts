import type { ChildProcess } from "node:child_process";

export type JsonObject = { [key: string]: JsonValue };
export type JsonValue = null | boolean | number | string | JsonValue[] | JsonObject;

export interface BlockerRef {
  id: string | null;
  identifier: string | null;
  state: string | null;
}

export interface Issue {
  id: string;
  identifier: string;
  title: string;
  description: string | null;
  priority: number | null;
  state: string;
  branch_name: string | null;
  url: string | null;
  labels: string[];
  blocked_by: BlockerRef[];
  created_at: string | null;
  updated_at: string | null;
}

export interface IssueStateSnapshot {
  id: string;
  identifier: string | null;
  state: string | null;
  updated_at: string | null;
}

export interface WorkflowDefinition {
  config: Record<string, unknown>;
  promptTemplate: string;
  sourcePath: string;
  modifiedAtMs: number;
  size: number;
}

export interface TrackerConfig {
  kind: string;
  endpoint: string;
  apiKey: string;
  projectSlug: string;
  activeStates: string[];
  terminalStates: string[];
}

export interface PollingConfig {
  intervalMs: number;
}

export interface WorkspaceConfig {
  root: string;
}

export interface HooksConfig {
  afterCreate: string | null;
  beforeRun: string | null;
  afterRun: string | null;
  beforeRemove: string | null;
  timeoutMs: number;
}

export interface AgentConfig {
  maxConcurrentAgents: number;
  maxTurns: number;
  maxRetryBackoffMs: number;
  maxConcurrentAgentsByState: Record<string, number>;
}

export interface CodexConfig {
  command: string;
  approvalPolicy: unknown;
  threadSandbox: unknown;
  turnSandboxPolicy: unknown;
  turnTimeoutMs: number;
  readTimeoutMs: number;
  stallTimeoutMs: number;
}

export interface ServerConfig {
  port: number | null;
}

export interface EffectiveConfig {
  tracker: TrackerConfig;
  polling: PollingConfig;
  workspace: WorkspaceConfig;
  hooks: HooksConfig;
  agent: AgentConfig;
  codex: CodexConfig;
  server: ServerConfig;
  promptTemplate: string;
  workflowPath: string;
  workflowModifiedAtMs: number;
  workflowSize: number;
}

export interface Workspace {
  path: string;
  workspaceKey: string;
  createdNow: boolean;
}

export interface RetryEntry {
  issueId: string;
  identifier: string;
  attempt: number;
  dueAtMs: number;
  timerHandle: ReturnType<typeof setTimeout> | null;
  error: string | null;
}

export interface LiveSession {
  sessionId: string;
  threadId: string;
  turnId: string;
  codexAppServerPid: string | null;
  lastCodexEvent: string | null;
  lastCodexTimestamp: number | null;
  lastCodexMessage: string | null;
  codexInputTokens: number;
  codexOutputTokens: number;
  codexTotalTokens: number;
  lastReportedInputTokens: number;
  lastReportedOutputTokens: number;
  lastReportedTotalTokens: number;
  turnCount: number;
}

export interface AgentEvent {
  event: string;
  timestamp: string;
  codexAppServerPid: string | null;
  session: LiveSession | null;
  usage?: {
    inputTokens?: number;
    outputTokens?: number;
    totalTokens?: number;
    absolute?: boolean;
  };
  rateLimits?: unknown;
  message?: string;
  payload?: unknown;
}

export type AgentRunStatus =
  | "succeeded"
  | "failed"
  | "timed_out"
  | "stalled"
  | "canceled";

export interface AgentRunResult {
  status: AgentRunStatus;
  error: string | null;
  durationMs: number;
  session: LiveSession | null;
}

export interface AgentRunInput {
  issue: Issue;
  prompt: string;
  attempt: number | null;
  workspacePath: string;
  config: EffectiveConfig;
  signal: AbortSignal;
  onEvent: (event: AgentEvent) => void;
  shouldContinue: () => Promise<boolean>;
}

export interface TrackerClient {
  fetchCandidateIssues(): Promise<Issue[]>;
  fetchIssuesByStates(stateNames: string[]): Promise<Issue[]>;
  fetchIssueStatesByIds(issueIds: string[]): Promise<IssueStateSnapshot[]>;
}

export interface AgentRunner {
  run(input: AgentRunInput): Promise<AgentRunResult>;
}

export interface Logger {
  info(message: string, fields?: Record<string, unknown>): void;
  warn(message: string, fields?: Record<string, unknown>): void;
  error(message: string, fields?: Record<string, unknown>): void;
}

export interface Clock {
  nowMs(): number;
  nowIso(): string;
}

export interface CodexTotals {
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  endedRuntimeSeconds: number;
}

export interface RunningSnapshotRow {
  issueId: string;
  issueIdentifier: string;
  issueTitle: string;
  state: string;
  attempt: number | null;
  workspacePath: string;
  startedAt: string;
  durationSeconds: number;
  session: LiveSession | null;
}

export interface RetrySnapshotRow {
  issueId: string;
  identifier: string;
  attempt: number;
  dueAtMs: number;
  error: string | null;
}

export interface OrchestratorSnapshot {
  running: RunningSnapshotRow[];
  retrying: RetrySnapshotRow[];
  codexTotals: CodexTotals & { secondsRunning: number };
  rateLimits: unknown;
}

export interface RunningEntry {
  issue: Issue;
  attempt: number | null;
  config: EffectiveConfig;
  workspacePath: string | null;
  startedAt: string;
  startedAtMs: number;
  controller: AbortController;
  session: LiveSession | null;
  cancelReason: "terminal" | "inactive" | "stalled" | null;
  task: Promise<void> | null;
}

export interface AppServerMessage {
  id?: string | number;
  method?: string;
  params?: unknown;
  result?: unknown;
  error?: unknown;
  [key: string]: unknown;
}

export interface AppServerProcess {
  process: ChildProcess;
  send(message: AppServerMessage): void;
  close(): Promise<void>;
}

export function createDefaultClock(): Clock {
  return {
    nowMs: () => performance.now(),
    nowIso: () => new Date().toISOString(),
  };
}
