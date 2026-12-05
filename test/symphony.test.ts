import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { buildEffectiveConfig, ConfigManager, loadWorkflowDefinition, validateEffectiveConfig } from "../symphony/config.ts";
import { CodexAppServerRunner } from "../symphony/codex-runner.ts";
import { SymphonyError } from "../symphony/errors.ts";
import { LinearTrackerClient } from "../symphony/linear.ts";
import { MemoryLogger } from "../symphony/logger.ts";
import { Orchestrator } from "../symphony/orchestrator.ts";
import { renderPrompt } from "../symphony/template.ts";
import type {
  AgentRunInput,
  AgentRunResult,
  EffectiveConfig,
  Issue,
  IssueStateSnapshot,
  LiveSession,
  TrackerClient,
} from "../symphony/types.ts";
import { assertWorkspaceInsideRoot, sanitizeWorkspaceKey, WorkspaceManager } from "../symphony/workspace.ts";

function issue(overrides: Partial<Issue> = {}): Issue {
  return {
    id: "issue-1",
    identifier: "ABC-1",
    title: "Implement the feature",
    description: "A test issue",
    priority: 2,
    state: "Todo",
    branch_name: null,
    url: null,
    labels: [],
    blocked_by: [],
    created_at: "2026-01-01T00:00:00.000Z",
    updated_at: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

function config(root: string, overrides: Partial<EffectiveConfig> = {}): EffectiveConfig {
  return {
    tracker: {
      kind: "linear",
      endpoint: "https://linear.test/graphql",
      apiKey: "linear-test-token",
      projectSlug: "studywam",
      activeStates: ["Todo", "In Progress"],
      terminalStates: ["Done", "Cancelled"],
    },
    polling: { intervalMs: 60_000 },
    workspace: { root },
    hooks: { afterCreate: null, beforeRun: null, afterRun: null, beforeRemove: null, timeoutMs: 5_000 },
    agent: { maxConcurrentAgents: 2, maxTurns: 2, maxRetryBackoffMs: 60_000, maxConcurrentAgentsByState: {} },
    codex: {
      command: "codex app-server",
      approvalPolicy: "never",
      threadSandbox: "workspace-write",
      turnSandboxPolicy: undefined,
      turnTimeoutMs: 5_000,
      readTimeoutMs: 1_000,
      stallTimeoutMs: 60_000,
    },
    server: { port: null },
    promptTemplate: "Work on {{ issue.identifier }}: {{ issue.title }}",
    workflowPath: join(root, "WORKFLOW.md"),
    workflowModifiedAtMs: 1,
    workflowSize: 1,
    ...overrides,
  };
}

class FakeConfigProvider {
  public current: EffectiveConfig;
  constructor(current: EffectiveConfig) { this.current = current; }
  async start(): Promise<EffectiveConfig> { return this.current; }
  get(): EffectiveConfig { return this.current; }
  async reloadIfChanged(): Promise<boolean> { return false; }
  watchForChanges(): void {}
  stopWatching(): void {}
}

class FakeTracker implements TrackerClient {
  candidates: Issue[] = [];
  terminal: Issue[] = [];
  states: IssueStateSnapshot[] = [];
  async fetchCandidateIssues(): Promise<Issue[]> { return this.candidates.map((candidate) => ({ ...candidate, blocked_by: [...candidate.blocked_by] })); }
  async fetchIssuesByStates(): Promise<Issue[]> { return this.terminal; }
  async fetchIssueStatesByIds(ids: string[]): Promise<IssueStateSnapshot[]> {
    return this.states.filter((state) => ids.includes(state.id));
  }
}

class FakeRunner {
  runs = 0;
  lastInput: AgentRunInput | null = null;
  readonly session: LiveSession = {
    sessionId: "thread-1-turn-1",
    threadId: "thread-1",
    turnId: "turn-1",
    codexAppServerPid: "123",
    lastCodexEvent: "turn/completed",
    lastCodexTimestamp: performance.now(),
    lastCodexMessage: null,
    codexInputTokens: 10,
    codexOutputTokens: 5,
    codexTotalTokens: 15,
    lastReportedInputTokens: 10,
    lastReportedOutputTokens: 5,
    lastReportedTotalTokens: 15,
    turnCount: 1,
  };

  async run(input: AgentRunInput): Promise<AgentRunResult> {
    this.runs += 1;
    this.lastInput = input;
    input.onEvent({ event: "session_started", timestamp: new Date().toISOString(), codexAppServerPid: "123", session: this.session });
    return { status: "succeeded", error: null, durationMs: 10, session: this.session };
  }
}

test("workflow config resolves front matter defaults and environment indirection", async () => {
  const directory = await mkdtemp(join(tmpdir(), "symphony-config-"));
  try {
    const path = join(directory, "WORKFLOW.md");
    await writeFile(path, `---\ntracker:\n  kind: linear\n  api_key: $LINEAR_KEY\n  project_slug: demo\npolling:\n  interval_ms: "1234"\nworkspace:\n  root: $WORK_ROOT\nagent:\n  max_concurrent_agents: 3\n  max_concurrent_agents_by_state:\n    todo: 1\n    invalid: 0\n---\nWork on {{ issue.identifier }}.\n`);
    const workflow = await loadWorkflowDefinition(path);
    const effective = buildEffectiveConfig(workflow, { LINEAR_KEY: "secret", WORK_ROOT: join(directory, "workspaces") });
    validateEffectiveConfig(effective);
    assert.equal(effective.polling.intervalMs, 1234);
    assert.equal(effective.agent.maxConcurrentAgents, 3);
    assert.deepEqual(effective.agent.maxConcurrentAgentsByState, { todo: 1 });
    assert.equal(effective.workspace.root, join(directory, "workspaces"));
    assert.equal(effective.promptTemplate, "Work on {{ issue.identifier }}.");
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("workflow front matter must be a map and Liquid rendering is strict", async () => {
  const directory = await mkdtemp(join(tmpdir(), "symphony-template-"));
  try {
    const path = join(directory, "WORKFLOW.md");
    await writeFile(path, "---\n- not-a-map\n---\nhello");
    await assert.rejects(loadWorkflowDefinition(path), (error: unknown) => error instanceof SymphonyError && error.code === "workflow_front_matter_not_a_map");
    await assert.rejects(renderPrompt("{{ issue.does_not_exist }}", issue(), null), (error: unknown) => error instanceof SymphonyError && error.code === "template_render_error");
    await assert.rejects(renderPrompt("{{ issue.title | definitely_not_a_filter }}", issue(), null), (error: unknown) => error instanceof SymphonyError && error.code === "template_render_error");
    await assert.rejects(renderPrompt("{% if issue.title %}", issue(), null), (error: unknown) => error instanceof SymphonyError && error.code === "template_parse_error");
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("configuration reload applies valid changes and preserves the last good config after an invalid edit", async () => {
  const directory = await mkdtemp(join(tmpdir(), "symphony-reload-"));
  try {
    const path = join(directory, "WORKFLOW.md");
    const valid = (interval: number) => `---\ntracker:\n  kind: linear\n  api_key: token\n  project_slug: demo\npolling:\n  interval_ms: ${interval}\n---\nWork on {{ issue.identifier }}\n`;
    await writeFile(path, valid(1000));
    const logger = new MemoryLogger();
    const manager = new ConfigManager(path, {}, logger);
    await manager.start();
    await writeFile(path, valid(20000));
    assert.equal(await manager.reloadIfChanged(), true);
    assert.equal(manager.get().polling.intervalMs, 20000);
    await writeFile(path, "---\n- invalid\n---\nbroken\n");
    assert.equal(await manager.reloadIfChanged(), false);
    assert.equal(manager.get().polling.intervalMs, 20000);
    assert.equal(manager.dispatchAllowed(), false);
    assert.ok(logger.entries.some((entry) => entry.message === "workflow_reload_failed"));
    // Change the size too, since successive writes may share the same mtime.
    await writeFile(path, valid(300000));
    assert.equal(await manager.reloadIfChanged(), true);
    assert.equal(manager.get().polling.intervalMs, 300000);
    assert.equal(manager.dispatchAllowed(), true);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("workspace names and hook lifecycle stay inside the root", async () => {
  const directory = await mkdtemp(join(tmpdir(), "symphony-workspace-"));
  const root = join(directory, "root");
  try {
    assert.equal(sanitizeWorkspaceKey("ABC/1 weird"), "ABC_1_weird");
    assert.throws(() => assertWorkspaceInsideRoot(root, resolve(directory, "escape")), /outside workspace root/);
    const effective = config(root, {
      hooks: {
        afterCreate: "touch after-create.txt",
        beforeRun: "touch before-run.txt",
        afterRun: "touch after-run.txt",
        beforeRemove: "touch before-remove.txt",
        timeoutMs: 5_000,
      },
    });
    const manager = new WorkspaceManager(new MemoryLogger());
    const first = await manager.ensureWorkspace("ABC/1", effective);
    assert.equal(first.createdNow, true);
    await manager.beforeRun("ABC/1", first.path, effective);
    await manager.afterRun("ABC/1", first.path, effective);
    assert.equal((await readFile(join(first.path, "after-create.txt"), "utf8")).length, 0);
    assert.equal((await readFile(join(first.path, "before-run.txt"), "utf8")).length, 0);
    assert.equal((await readFile(join(first.path, "after-run.txt"), "utf8")).length, 0);
    const second = await manager.ensureWorkspace("ABC/1", effective);
    assert.equal(second.createdNow, false);
    await manager.removeWorkspace("ABC/1", effective, first.path);
    await assert.rejects(readFile(first.path), /ENOENT/);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("Linear adapter paginates, normalizes labels and blocker relations, and refreshes states", async () => {
  const calls: Array<{ query: string; variables: Record<string, unknown> }> = [];
  const effective = config("/tmp/symphony-linear");
  const pages = [
    {
      data: {
        issues: {
          nodes: [{ id: "id-1", identifier: "ABC-1", title: "One", priority: 1, state: { name: "Todo" }, labels: { nodes: [{ name: "Bug" }] }, relations: { nodes: [{ type: "blocks", relatedIssue: { id: "id-2", identifier: "ABC-2", state: { name: "In Progress" } } }] }, createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-02T00:00:00.000Z" }],
          pageInfo: { hasNextPage: true, endCursor: "cursor-1" },
        },
      },
    },
    {
      data: {
        issues: {
          nodes: [{ id: "id-3", identifier: "ABC-3", title: "Three", priority: null, state: { name: "In Progress" }, labels: { nodes: [] }, relations: { nodes: [] }, createdAt: null, updatedAt: null }],
          pageInfo: { hasNextPage: false, endCursor: null },
        },
      },
    },
  ];
  const tracker = new LinearTrackerClient(() => effective, async (_input, init) => {
    const body = JSON.parse(String(init?.body)) as { query: string; variables: Record<string, unknown> };
    calls.push(body);
    return new Response(JSON.stringify(pages.shift()), { status: 200, headers: { "content-type": "application/json" } });
  });
  const issues = await tracker.fetchCandidateIssues();
  assert.equal(issues.length, 2);
  assert.deepEqual(issues[0].labels, ["bug"]);
  assert.deepEqual(issues[0].blocked_by, [{ id: "id-2", identifier: "ABC-2", state: "In Progress" }]);
  assert.equal(calls[1].variables.after, "cursor-1");
  assert.match(calls[0].query, /project: \{\s*slugId: \{ eq: \$projectSlug \}/);
  assert.equal((calls[0].variables as { projectSlug: string }).projectSlug, "studywam");

  const stateTracker = new LinearTrackerClient(() => effective, async (_input, init) => {
    const body = JSON.parse(String(init?.body)) as { variables: Record<string, unknown> };
    assert.deepEqual(body.variables.issueIds, ["id-1"]);
    return new Response(JSON.stringify({ data: { issues: { nodes: [{ id: "id-1", identifier: "ABC-1", state: { name: "Done" }, updatedAt: "2026-01-03T00:00:00.000Z" }] } } }), { status: 200 });
  });
  const states = await stateTracker.fetchIssueStatesByIds(["id-1"]);
  assert.deepEqual(states[0], { id: "id-1", identifier: "ABC-1", state: "Done", updated_at: "2026-01-03T00:00:00.000Z" });
});

test("orchestrator honors blockers and global concurrency, then queues a continuation retry", async () => {
  const directory = await mkdtemp(join(tmpdir(), "symphony-orchestrator-"));
  try {
    const effective = config(join(directory, "workspaces"), { agent: { maxConcurrentAgents: 1, maxTurns: 2, maxRetryBackoffMs: 60_000, maxConcurrentAgentsByState: {} } });
    const configProvider = new FakeConfigProvider(effective);
    const tracker = new FakeTracker();
    tracker.candidates = [
      issue({ id: "blocked", identifier: "ABC-0", priority: 1, blocked_by: [{ id: "blocker", identifier: "ABC-9", state: "In Progress" }] }),
      issue({ id: "ready", identifier: "ABC-2", priority: 2, state: "In Progress" }),
    ];
    const runner = new FakeRunner();
    const orchestrator = new Orchestrator({ config: configProvider, tracker, workspace: new WorkspaceManager(new MemoryLogger()), agentRunner: runner, logger: new MemoryLogger() });
    await orchestrator.start();
    await new Promise((resolvePromise) => setTimeout(resolvePromise, 50));
    assert.equal(runner.runs, 1);
    assert.equal(runner.lastInput?.issue.id, "ready");
    const snapshot = orchestrator.getSnapshot();
    assert.equal(snapshot.running.length, 0);
    assert.equal(snapshot.retrying.length, 1);
    assert.equal(snapshot.retrying[0].attempt, 1);
    await orchestrator.stop();
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("terminal reconciliation cancels a running worker and removes its workspace", async () => {
  const directory = await mkdtemp(join(tmpdir(), "symphony-reconcile-"));
  try {
    const effective = config(join(directory, "workspaces"), { polling: { intervalMs: 60_000 } });
    const configProvider = new FakeConfigProvider(effective);
    const tracker = new FakeTracker();
    tracker.candidates = [issue({ state: "In Progress" })];
    let resolveRun!: () => void;
    const runStarted = new Promise<void>((resolvePromise) => { resolveRun = resolvePromise; });
    const runner = {
      async run(input: AgentRunInput): Promise<AgentRunResult> {
        resolveRun();
        await new Promise<void>((resolvePromise) => input.signal.addEventListener("abort", () => resolvePromise(), { once: true }));
        return { status: "canceled", error: "terminal", durationMs: 1, session: null };
      },
    };
    const orchestrator = new Orchestrator({ config: configProvider, tracker, workspace: new WorkspaceManager(new MemoryLogger()), agentRunner: runner, logger: new MemoryLogger() });
    await orchestrator.start();
    await runStarted;
    tracker.candidates = [];
    tracker.states = [{ id: "issue-1", identifier: "ABC-1", state: "Done", updated_at: null }];
    await orchestrator.tick();
    assert.equal(orchestrator.getSnapshot().running.length, 0);
    assert.equal(orchestrator.getSnapshot().retrying.length, 0);
    await assert.rejects(readFile(join(effective.workspace.root, "ABC-1")), /ENOENT/);
    await orchestrator.stop();
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("Codex app-server runner performs the NDJSON handshake and completes a turn", async () => {
  const directory = await mkdtemp(join(tmpdir(), "symphony-codex-"));
  try {
    const serverCode = `
      let buffer = '';
      const send = (value) => process.stdout.write(JSON.stringify(value) + '\\n');
      const handle = (line) => {
        const message = JSON.parse(line);
        if (message.method === 'initialize') send({ id: message.id, result: {} });
        if (message.method === 'thread/start') send({ id: message.id, result: { thread: { id: 'thread-test' } } });
        if (message.method === 'turn/start') {
          send({ id: message.id, result: { turn: { id: 'turn-' + message.id } } });
          setTimeout(() => send({ method: 'turn/completed', params: { threadId: message.params.threadId } }), 5);
        }
      };
      process.stdin.on('data', (chunk) => {
        buffer += chunk.toString();
        let index;
        while ((index = buffer.indexOf('\\n')) >= 0) {
          const line = buffer.slice(0, index);
          buffer = buffer.slice(index + 1);
          if (line) handle(line);
        }
      });
    `;
    const encoded = Buffer.from(serverCode).toString("base64");
    const effective = config(directory, { codex: { ...config(directory).codex, command: `node --input-type=module -e "eval(Buffer.from('${encoded}','base64').toString())"`, readTimeoutMs: 5_000, turnTimeoutMs: 5_000 } });
    const events: string[] = [];
    const runner = new CodexAppServerRunner(new MemoryLogger());
    const result = await runner.run({
      issue: issue(),
      prompt: "Do the work",
      attempt: null,
      workspacePath: directory,
      config: effective,
      signal: new AbortController().signal,
      onEvent: (event) => events.push(event.event),
      shouldContinue: async () => false,
    });
    assert.equal(result.status, "succeeded");
    assert.equal(result.session?.threadId, "thread-test");
    assert.equal(result.session?.turnCount, 1);
    assert.ok((result.session?.lastCodexTimestamp ?? 0) > 0);
    assert.ok(events.includes("turn_started"));
    assert.ok(events.includes("turn_completed"));
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
