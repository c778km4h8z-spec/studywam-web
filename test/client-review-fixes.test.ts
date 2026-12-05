import test from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import React, { act } from "react";
import { createServer } from "vite";
import react from "@vitejs/plugin-react";
import { mount, window } from "./support-dom.ts";
import { encodeSseEvent } from "../shared/sse.ts";
import { homeworkCheckCopy } from "../src/copy/homeworkCheck.ts";
import type UseSolveType from "../src/solve/useSolveSession.ts";
import type { SolveSessionDeps } from "../src/solve/useSolveSession.ts";
import "./support-durable-study.ts";

// 审查修复（客户端，2026-10-29）：老师窗格隐藏时不计时 / 不轮询（第 2 项）、回答进行中轮询先完成不被改回 pending（第 4 项）、
// 中途停止保留查错状态和选项（第 5 项）、查错卡住时的「再查一次」（第 6 项）、窗格被收起时滚动跟随状态不变（第 7 项）。
// 第 1 项在 subject-detect-client.test.ts，第 3 项在 homework-on-message.test.ts，窗格可见信号的传递在 home-page.test.ts。
// 全部是替身：没有模型、数据库、网络。

const root = fileURLToPath(new URL("../", import.meta.url));
const vite = await createServer({ root, configFile: false, envFile: false, plugins: [react()], server: { middlewareMode: true, hmr: false, watch: null },
  appType: "custom", logLevel: "silent", optimizeDeps: { noDiscovery: true, include: [] } });
const { default: useSolve } = await vite.ssrLoadModule("/src/solve/useSolveSession.ts") as { default: typeof UseSolveType };
const { default: useHomeworkCheckJobs } = await vite.ssrLoadModule("/src/solve/useHomeworkCheckJobs.ts");
const { default: HomeworkCheckBlock } = await vite.ssrLoadModule("/src/solve/HomeworkCheckBlock.tsx");
const { default: ConversationScroll } = await vite.ssrLoadModule("/src/ui/ConversationScroll.tsx");
test.after(() => vite.close());

const noop = () => {};
const JOB = "7d2f6b0e-5d3c-4c7e-9a41-2b8e1d0a9c11";
const WHOLE = {
  rawText: "", issues: [
    { imageIndex: 1, number: 3, status: "problem", confidence: "certain", errorType: "calculation", transcript: "3. 2x+3=7, x=3", hasFigure: false },
  ],
  unreadable: [], allClear: false, hasRemainder: false, parseFailureCode: null, parseFailed: false, complete: true, imageCount: 1,
};
const succeeded = (jobId: string) => ({ jobId, status: "succeeded", result: { batchCheck: WHOLE, usage: { remaining: 7 } }, error: null });
const queued = (jobId: string) => ({ jobId, status: "queued", result: null, error: null });
const enc = (event: string, data: unknown) => new TextEncoder().encode(encodeSseEvent(event, data));

async function waitFor(condition: () => boolean, message = "expected the state within 3s") {
  for (let n = 0; n < 1500 && !condition(); n++) await act(async () => { await new Promise(resolve => setTimeout(resolve, 2)); });
  assert.ok(condition(), message);
}
const pause = (ms: number) => act(async () => { await new Promise(resolve => setTimeout(resolve, ms)); });

// ---------------------------------------------------------------------------
// A teacher turn on a stream the test drives, with the batch check status answered by `status`.

type StatusAnswer = Record<string, unknown> | Response;
function server(status: (jobId: string, call: number) => StatusAnswer | Promise<StatusAnswer>) {
  const original = globalThis.fetch;
  const channels: ReadableStreamDefaultController<Uint8Array>[] = [];
  const statusCalls: string[] = [];
  globalThis.fetch = (async (input: unknown, init: RequestInit = {}) => {
    const path = String(input);
    if (path.includes("batch-check-status")) {
      const jobId = new URL(path, "http://localhost").searchParams.get("jobId") || "";
      statusCalls.push(jobId);
      const answer = await status(jobId, statusCalls.length);
      return answer instanceof Response ? answer : Response.json(answer);
    }
    return new Response(new ReadableStream<Uint8Array>({
      start(controller) {
        channels.push(controller);
        controller.enqueue(enc("start", { requestId: `req-${channels.length}` }));
        init.signal?.addEventListener("abort", () => { try { controller.error(new DOMException("aborted", "AbortError")); } catch { /* already closed */ } });
      },
    }), { headers: { "Content-Type": "text/event-stream" } });
  }) as typeof fetch;
  const current = () => channels.at(-1)!;
  return {
    channels, statusCalls,
    emit: (event: string, data: unknown) => current().enqueue(enc(event, data)),
    finish(text = "好的。") {
      current().enqueue(enc("delta", { text }));
      current().enqueue(enc("done", { finishReason: "stop" }));
      current().close();
    },
    restore() { globalThis.fetch = original; },
  };
}

type Api = ReturnType<typeof UseSolveType>;
let ownerCount = 0;
async function harness(initialVisible = true) {
  let api!: Api;
  const state = { teacherVisible: initialVisible };
  const owner = `client-review-${++ownerCount}`;
  function Probe() {
    const deps = {
      accessToken: "offline-token", user: { id: owner }, refreshSession: async () => ({ access_token: "offline-token" }), clearSession: noop,
      allFreeMode: true, isAdmin: false, applyUsageResult: noop, setSubscriptionNotice: noop, maxImagesThisTurn: 4,
      subject: "math", defaultSolveSubject: "math", defaultSubject: "math", handleSubjectChange: noop, handleTabChange: noop, tab: "solve",
      teacherVisible: state.teacherVisible,
      problemText: "请检查这页作业", setProblemText: noop, setChatInput: noop, setClassificationEditorEntryId: noop, setStopConfirmAction: noop,
      historyOwnerId: owner, historySessions: [], canPersistHistory: () => false, persistHistorySnapshot: async () => true,
      makeSessionId: () => `session-${owner}`,
      questionQueue: { pendingQuestions: [], doneIds: [], selectedQuestionIds: [], setSelectedQuestionIds: noop, start: noop, reset: noop, markDone: noop },
    } as unknown as SolveSessionDeps;
    api = useSolve(deps);
    return null;
  }
  const view = await mount(() => React.createElement(Probe));
  return {
    view, owner, get api() { return api; },
    setTeacherVisible: async (visible: boolean) => { state.teacherVisible = visible; await view.rerender(); },
  };
}
const lastReply = (app: { api: Api }): Record<string, any> => app.api.conversation.at(-1) as Record<string, any>;
const leaseKeys = () => Array.from({ length: window.localStorage.length }, (_, index) => window.localStorage.key(index) || "")
  .filter(key => key.startsWith("studywam-active-duration-lease-v1:"));

// ---------------------------------------------------------------------------
// 2. The teacher pane is hidden behind a teammate chat: no study time, no polling; both resume when it is shown

test("pane hidden: the teacher's study time is not counted and a pending check is not polled; showing the pane resumes both", async () => {
  window.localStorage.clear();
  const s = server(jobId => succeeded(jobId));
  const app = await harness(false);
  try {
    let sending!: Promise<void>;
    await act(async () => { sending = app.api.runTurn(null, true); });
    await waitFor(() => s.channels.length === 1);
    await act(async () => { s.emit("homeworkCheck", { status: "pending", jobId: JOB }); s.finish("结果好了会出现在下面。"); await sending; });
    assert.equal(lastReply(app).homeworkCheck?.status, "pending");
    await pause(120);
    assert.equal(s.statusCalls.length, 0, "no status request while the pane is hidden");
    assert.deepEqual(leaseKeys(), [], "no study time is counted while the pane is hidden");
    assert.equal(lastReply(app).homeworkCheck?.status, "pending");

    await app.setTeacherVisible(true);
    await waitFor(() => lastReply(app).homeworkCheck?.status === "done", "polling resumes when the pane is shown");
    assert.ok(s.statusCalls.length >= 1);
    assert.equal(leaseKeys().length, 1, "study time counts again");

    await app.setTeacherVisible(false);
    assert.deepEqual(leaseKeys(), [], "hiding the pane again releases the clock");
  } finally { app.view.unmount(); s.restore(); }
});

// ---------------------------------------------------------------------------
// 4. A check that ends while the answer is on its way is not turned back into pending by that answer

test("a check that finishes before the answer does is not undone by the answer's own snapshot", async () => {
  // Only the first ask is answered with the list: if the answer brought pending back, a second poll would hide the mistake.
  const s = server((jobId, call) => call === 1 ? succeeded(jobId) : queued(jobId));
  const app = await harness();
  try {
    let sending!: Promise<void>;
    await act(async () => { sending = app.api.runTurn(null, true); });
    await waitFor(() => s.channels.length === 1);
    await act(async () => { s.emit("homeworkCheck", { status: "pending", jobId: JOB }); });
    await waitFor(() => lastReply(app).homeworkCheck?.status === "done", "the poll finishes while the answer is still streaming");
    assert.equal(app.api.aiBusy, true);
    await act(async () => { s.finish("两道题可能有问题。"); await sending; });
    assert.equal(app.api.aiBusy, false);
    assert.equal(lastReply(app).homeworkCheck?.status, "done", "the finished answer keeps the finished list");
    assert.equal(lastReply(app).homeworkCheck?.result?.issues?.length, 1);
    assert.equal(lastReply(app).displayText, "两道题可能有问题。");
    await pause(60);
    assert.equal(s.statusCalls.length, 1, "nothing is pending any more, so nothing is asked again");
  } finally { app.view.unmount(); s.restore(); }
});

// ---------------------------------------------------------------------------
// 5. Stopping mid-answer keeps what the teacher had already put on the reply

test("stopping an answer keeps the pending check and the offered choices on the partial reply", async () => {
  const s = server(() => new Promise<StatusAnswer>(() => {}));
  const app = await harness();
  try {
    let sending!: Promise<void>;
    await act(async () => { sending = app.api.runTurn(null, true); });
    await waitFor(() => s.channels.length === 1);
    await act(async () => {
      s.emit("homeworkCheck", { status: "pending", jobId: JOB });
      s.emit("choices", { options: [{ label: "先看第 3 题" }, { label: "先看第 5 题" }] });
      s.emit("delta", { text: "我先看一下" });
    });
    await waitFor(() => lastReply(app).homeworkCheck?.status === "pending" && String(lastReply(app).displayText || "").includes("我先看一下"));
    await act(async () => { app.api.stopSolveGeneration(); await sending; });
    assert.equal(app.api.aiBusy, false);
    const partial = lastReply(app);
    assert.equal(partial.generationStatus, "incomplete");
    assert.deepEqual(partial.homeworkCheck, { status: "pending", jobId: JOB }, "the check is still there after Stop");
    assert.equal(partial.choices?.options?.length, 2, "so are the offered options");
  } finally { app.view.unmount(); s.restore(); }
});

test("an answer that fails keeps the pending check on the partial reply", async () => {
  const s = server(() => new Promise<StatusAnswer>(() => {}));
  const app = await harness();
  try {
    let sending!: Promise<void>;
    await act(async () => { sending = app.api.runTurn(null, true); });
    await waitFor(() => s.channels.length === 1);
    await act(async () => { s.emit("homeworkCheck", { status: "pending", jobId: JOB }); s.emit("delta", { text: "我先看一下" }); });
    await waitFor(() => lastReply(app).homeworkCheck?.status === "pending");
    await act(async () => { s.channels.at(-1)!.error(new Error("connection lost")); await sending; });
    assert.equal(app.api.aiBusy, false);
    assert.ok(app.api.apiError);
    assert.deepEqual(lastReply(app).homeworkCheck, { status: "pending", jobId: JOB });
  } finally { app.view.unmount(); s.restore(); }
});

// ---------------------------------------------------------------------------
// 6. A pending check the page cannot follow shows "check again"; the button, the page coming back and the network coming back ask again

const PENDING_REPLY = { id: "a1", role: "assistant", displayText: "结果好了会出现在下面。", homeworkCheck: { status: "pending", jobId: JOB } };

async function jobsProbe(status: (call: number) => StatusAnswer) {
  const original = globalThis.fetch;
  const calls: string[] = [];
  const settled: unknown[] = [];
  globalThis.fetch = (async (input: unknown) => {
    calls.push(String(input));
    const answer = status(calls.length);
    return answer instanceof Response ? answer : Response.json(answer);
  }) as typeof fetch;
  function Probe() {
    const jobs = useHomeworkCheckJobs({
      conversation: [{ id: "u1", role: "user", displayText: "请检查" }, PENDING_REPLY], enabled: true, ownerId: "owner", sessionId: "session",
      accessToken: "token", refreshSession: async () => ({ access_token: "token" }), clearSession: noop, applyUsageResult: noop,
      onSettled: (messageId: string, jobId: string, outcome: unknown) => { settled.push({ messageId, jobId, outcome }); },
    });
    return React.createElement(HomeworkCheckBlock, { message: PENDING_REPLY, stalled: jobs.stalledMessageIds.includes("a1"), onRetry: jobs.retry });
  }
  const view = await mount(() => React.createElement(Probe));
  const stalled = () => view.container.querySelector("[data-homework-check=stalled]");
  return { view, calls, settled, stalled, restore: () => { view.unmount(); globalThis.fetch = original; } };
}

test("needs_reconcile: the animation stops, the line and the button appear, and the button asks again", async () => {
  const p = await jobsProbe(call => call === 1 ? { jobId: JOB, status: "needs_reconcile", result: null, error: null } : succeeded(JOB));
  try {
    await waitFor(() => p.stalled() !== null, "stalled after needs_reconcile");
    assert.equal(p.view.container.querySelector(".msc-bounce"), null, "no animation");
    assert.match(p.stalled()!.textContent || "", new RegExp(homeworkCheckCopy.retry));
    assert.equal(p.calls.length, 1);
    const button = p.stalled()!.querySelector("button")!;
    assert.equal(button.textContent, homeworkCheckCopy.retry);
    await act(async () => { button.dispatchEvent(new window.MouseEvent("click", { bubbles: true })); });
    await waitFor(() => p.settled.length === 1, "the second ask finishes the check");
    assert.equal(p.calls.length, 2);
    assert.equal(p.stalled(), null, "spinning again, no stalled line");
    assert.equal((p.settled[0] as any).outcome.status, "done");
  } finally { p.restore(); }
});

test("poll timeout: stalled, then the network coming back asks again", async () => {
  const realNow = Date.now;
  let skew = 0;
  Date.now = () => realNow() + skew;
  const p = await jobsProbe(call => {
    if (call === 1) { skew = 16 * 60_000; return queued(JOB); }
    return succeeded(JOB);
  });
  try {
    await waitFor(() => p.stalled() !== null, "stalled after the poll ran out of time");
    assert.equal(p.calls.length, 1);
    await act(async () => { window.dispatchEvent(new window.Event("online")); });
    await waitFor(() => p.settled.length === 1, "the network coming back asks again");
    assert.equal(p.calls.length, 2);
    assert.equal(p.stalled(), null);
  } finally { Date.now = realNow; p.restore(); }
});

test("a status request that fails for good: stalled, then the page coming back to the front asks again", async () => {
  const p = await jobsProbe(call => call === 1 ? Response.json({ reason: "bad_request", error: "no" }, { status: 400 }) : succeeded(JOB));
  try {
    await waitFor(() => p.stalled() !== null, "stalled after a non-retryable error");
    assert.equal(p.settled.length, 0, "nothing is settled by an error");
    await act(async () => { window.document.dispatchEvent(new window.Event("visibilitychange")); });
    await waitFor(() => p.settled.length === 1, "coming back to the page asks again");
    assert.equal(p.calls.length, 2);
  } finally { p.restore(); }
});

test("a job the server does not know still ends as failed, not stalled", async () => {
  const p = await jobsProbe(() => Response.json({ reason: "batch_check_not_found", error: "none" }, { status: 404 }));
  try {
    await waitFor(() => p.settled.length === 1);
    assert.deepEqual((p.settled[0] as any).outcome, { status: "failed" });
    assert.equal(p.stalled(), null);
  } finally { p.restore(); }
});

// ---------------------------------------------------------------------------
// 7. A pane that is collapsed (display: none) reports zero height; that is not "the reader is at the bottom"

class TestResizeObserver implements ResizeObserver {
  static instances: TestResizeObserver[] = [];
  readonly targets = new Set<Element>();
  disconnected = false;
  private readonly callback: ResizeObserverCallback;
  constructor(callback: ResizeObserverCallback) { this.callback = callback; TestResizeObserver.instances.push(this); }
  observe(target: Element) { this.targets.add(target); }
  unobserve(target: Element) { this.targets.delete(target); }
  disconnect() { this.disconnected = true; this.targets.clear(); }
  fire() { if (!this.disconnected) this.callback([], this); }
}

test("a zero-height callback (the pane was collapsed) does not turn a reader of history into a follower", async () => {
  const original = globalThis.ResizeObserver;
  globalThis.ResizeObserver = TestResizeObserver;
  TestResizeObserver.instances.length = 0;
  const view = await mount(() => React.createElement(ConversationScroll, { contentKey: 1 }, React.createElement("article", null, "hello")));
  try {
    const el = view.find(".msc-conversation-scroll") as HTMLElement;
    const layout = { scrollHeight: 1000, clientHeight: 400, scrollTop: 100 };
    Object.defineProperty(el, "scrollHeight", { configurable: true, get: () => layout.scrollHeight });
    Object.defineProperty(el, "clientHeight", { configurable: true, get: () => layout.clientHeight });
    Object.defineProperty(el, "scrollTop", { configurable: true, get: () => layout.scrollTop, set: (value: number) => { layout.scrollTop = value; } });
    const observer = TestResizeObserver.instances.filter(item => item.targets.size > 0).at(-1)!;
    assert.ok(observer, "the content is observed");
    // The reader is partway up: a wheel ends the initial follow window and the position is read.
    await act(async () => { el.dispatchEvent(new window.Event("wheel", { bubbles: true })); });
    // The pane is hidden: the browser reports no height (and drops the position).
    Object.assign(layout, { scrollHeight: 0, clientHeight: 0, scrollTop: 0 });
    await act(async () => { observer.fire(); });
    // The pane is shown again with the same content; the reader was not at the bottom, so nothing may move them there.
    Object.assign(layout, { scrollHeight: 1000, clientHeight: 400, scrollTop: 100 });
    await act(async () => { observer.fire(); });
    assert.equal(layout.scrollTop, 100, "the reader's place is kept");
  } finally { view.unmount(); globalThis.ResizeObserver = original; }
});
