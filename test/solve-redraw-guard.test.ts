import test from "node:test";
import assert from "node:assert/strict";
import React, { act } from "react";
import { createServer } from "vite";
import { mount } from "./support-dom.ts";
import { persistFixtureHistory, wrapDurableStudyFetch } from "./support-durable-study.ts";
import { diagramCopy } from "../src/copy/diagram.ts";
import type { SolveSessionDeps } from "../src/solve/useSolveSession.ts";

/*
 * 验收 P0-2：做题页双击「重新画」不能发两次请求。
 * runTurn 会先 await 保存快照、再登记请求；双击的第二下落在这段空档里时，
 * aiBusy 和请求控制器都还没变。这里挂载真实的 useSolveSession，让保存慢一点来复现空档。
 */

const vite = await createServer({ server: { middlewareMode: true }, appType: "custom", logLevel: "silent" });
const { default: useSolveSession } = await vite.ssrLoadModule("/src/solve/useSolveSession.ts");
const { getReplyRecovery } = await vite.ssrLoadModule("/src/ai/replyRecoveryStorage.ts");
test.after(async () => { await vite.close(); });

const noop = () => {};

function solveDeps(overrides = {}) {
  return {
    accessToken: "token", user: { id: "user-1" },
    refreshSession: async () => ({ access_token: "token" }), clearSession: noop,
    allFreeMode: true, isAdmin: false, applyUsageResult: noop, setSubscriptionNotice: noop,
    maxImagesThisTurn: 4, subject: "math", defaultSolveSubject: "math", defaultSubject: "math",
    handleSubjectChange: noop, handleTabChange: noop, problemText: "", setProblemText: noop,
    setChatInput: noop, setClassificationEditorEntryId: noop, setStopConfirmAction: noop,
    historyOwnerId: "user-1", historySessions: [], restoreHistoryMessages: async () => [],
    persistedImageStateFromSession: () => ({ persistedMessageImageIds: {} }),
    canPersistHistory: () => false, persistHistorySnapshot: async () => {},
    makeSessionId: () => "session-1",
    questionQueue: {
      pendingQuestions: [], doneIds: [], selectedQuestionIds: [], setSelectedQuestionIds: noop,
      start: noop, reset: noop, markDone: noop,
    },
    ...overrides,
  };
}

async function mountHook(deps: Record<string, unknown>) {
  let api: any = null;
  const Probe = () => { api = useSolveSession(deps); return null; };
  const view = await mount(() => React.createElement(Probe));
  return { view, get api() { return api; } };
}

async function waitFor(condition: () => boolean | Promise<boolean>) {
  for (let i = 0; i < 250 && !await condition(); i++) {
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 4)); });
  }
  assert.ok(await condition(), "observable condition within 1s");
}

test("双击「重新画」只发一次请求，这一轮结束后可以再次重画", async () => {
  const originalFetch = globalThis.fetch;
  const asks: string[] = [];
  const settleProviders: Array<() => void> = [];
  const queue = wrapDurableStudyFetch((async (url: unknown, init: RequestInit = {}) => {
    assert.match(String(url), /\/api\/ask-claude$/);
    const body = JSON.parse(String(init.body));
    asks.push(String(body.messages?.at(-1)?.content ?? ""));
    return new Promise<Response>(resolve => {
      settleProviders.push(() => resolve(Response.json({ content: [{ type: "text", text: "重画后的回复" }] })));
    });
  }) as typeof globalThis.fetch, { stream: false });
  globalThis.fetch = queue;
  const snapshots: Array<Parameters<SolveSessionDeps["persistHistorySnapshot"]>[0]> = [];
  let blockNextSave = false;
  let releaseSave: (() => void) | undefined;
  // 手动暂停第一轮重画的保存，精确复现请求控制器尚未登记的双击空档。
  const harness = await mountHook(solveDeps({
    canPersistHistory: () => true,
    persistHistorySnapshot: async (payload: Parameters<SolveSessionDeps["persistHistorySnapshot"]>[0]) => {
      if (blockNextSave) {
        blockNextSave = false;
        await new Promise<void>(resolve => { releaseSave = resolve; });
      }
      if (payload.isCurrent && !payload.isCurrent()) return false;
      await persistFixtureHistory(String(payload.ownerId), payload.session, payload.messages);
      snapshots.push(JSON.parse(JSON.stringify(payload)));
      return true;
    },
  }));
  try {
    await act(async () => harness.api.resumeHistorySession({ id: "history-1", problem: "原题", subject: "math" }, [
      { id: "u1", role: "user", displayText: "原题", apiContent: "原题" },
      { id: "a1", role: "assistant", displayText: "这张图没画出来", apiContent: "这张图没画出来" },
    ], {}));
    await act(async () => {
      blockNextSave = true;
      const redraw = harness.api.redrawDiagram;
      redraw();
      redraw();
    });
    assert.ok(releaseSave, "双击发生在保存尚未结束的空档");
    assert.equal(harness.api.aiBusy, false, "此时 aiBusy 还不能挡住第二下点击");
    assert.equal(asks.length, 0, "历史保存完成前不能调用 provider");
    await act(async () => { releaseSave!(); });
    await waitFor(() => asks.length === 1 && harness.api.aiBusy);
    assert.deepEqual(asks, [diagramCopy.redrawRequest], "双击只能发出一次重画请求");
    await act(async () => { harness.api.redrawDiagram(); });
    assert.equal(asks.length, 1, "当前 provider 尚未结束时不能再重画");
    await act(async () => { settleProviders[0](); });
    const firstJob = [...queue.jobs.values()][0];
    const firstStudentId = snapshots.at(-1)?.messages.filter(message => message.role === "user").at(-1)?.id;
    assert.ok(firstStudentId && firstStudentId !== "u1", "readiness must bind the actual first redraw message");
    await waitFor(async () => {
      // Visible completion precedes the durable save ACK. Only the original
      // job's saved receipt proves that this turn has released its request lock.
      const recovery = await getReplyRecovery("user-1", `history-1:${firstStudentId}`);
      return !harness.api.aiBusy
        && snapshots.at(-1)?.messages.at(-1)?.displayText === "重画后的回复"
        && !snapshots.at(-1)?.messages.at(-1)?.generationStatus
        && recovery?.jobId === firstJob.jobId && recovery.state === "saved";
    });
    await act(async () => {
      harness.api.redrawDiagram();
    });
    await waitFor(() => asks.length === 2 && harness.api.aiBusy);
    assert.equal(asks.length, 2, "上一轮结束后锁要释放");
    assert.deepEqual(asks, [diagramCopy.redrawRequest, diagramCopy.redrawRequest]);
    await act(async () => { settleProviders[1](); });
    await waitFor(() => !harness.api.aiBusy && [...queue.jobs.values()].every(job => job.status === "succeeded"));
    assert.equal(queue.jobs.size, 2, "完成后重画必须创建下一轮任务");
    assert.ok([...queue.jobs.values()].every(job => job.providerCalls === 1), "每一轮任务只调用一次 provider");
  } finally {
    releaseSave?.();
    for (const settle of settleProviders) settle();
    harness.view.unmount();
    globalThis.fetch = originalFetch;
  }
});
