import test from "node:test";
import assert from "node:assert/strict";
import React, { act } from "react";
import { createServer } from "vite";
import { mount, window } from "./support-dom.ts";
import { encodeSseEvent } from "../shared/sse.ts";
import { canonicalSession, validateConversation } from "../shared/conversationCloud.ts";
import { buildHistoryMessageRecords } from "../src/history/historyPersistence.ts";
import { restoreHistoryMessages } from "../src/history/historyRestoration.ts";
import { buildExplainHistoryMessages } from "../src/explain/explainHistory.ts";
import { persistFixtureHistory, persistFixtureExplainHistory, wrapDurableStudyFetch } from "./support-durable-study.ts";
import { clearReplyRecoveries } from "../src/ai/replyRecoveryStorage.ts";
import { readAllHistorySessionsRaw } from "../src/localStudyStorage.ts";

const vite = await createServer({ server: { middlewareMode: true, hmr: false }, appType: "custom", logLevel: "silent" });
const { default: useChat } = await vite.ssrLoadModule("/src/chat/useChatThread.js");
const { default: useSolve } = await vite.ssrLoadModule("/src/solve/useSolveSession.ts");
const { default: useExplain } = await vite.ssrLoadModule("/src/explain/useExplainSession.ts");
const { default: Transcript } = await vite.ssrLoadModule("/src/ui/WorkingLineTranscript.tsx");
const { ChatMessages } = await vite.ssrLoadModule("/src/solve/conversationParts.tsx");
test.after(() => vite.close());
test.beforeEach(async () => { await clearReplyRecoveries("owner"); });

const noop = () => {};
const image = { mediaType: "image/png", base64: "AQID", dataUrl: "data:image/png;base64,AQID" };
const initial = [
  { id: "msg-1-question", role: "user", displayText: "原题", imageObjects: [image], imageDataUrls: [image.dataUrl],
    apiContent: [{ type: "image", source: { type: "base64", media_type: image.mediaType, data: image.base64 } }, { type: "text", text: "原题" }] },
  { id: "msg-2-answer", role: "assistant", displayText: "我们先看图", apiContent: "我们先看图", imageDataUrls: [] },
];
const session = { id: "original-conversation", createdAt: "2026-09-16T00:00:00Z", title: "图形", subject: "math", problem: "原题", explanation: "我这样推导", feedbackRaw: "先看角度", hadImage: true };
const answer = "先看图中的角。";

test("P5 retained partial/save failure does not claim the message was never sent", async () => {
  for (const state of ["incomplete", "save", "unsent"] as const) {
    const messages = state === "unsent" ? [initial[0]] : [...initial, {
      id: "msg-retained", role: "assistant", apiContent: answer, displayText: answer,
      ...(state === "incomplete" ? { generationStatus: "incomplete" } : {}),
    }];
    const view = await mount(() => React.createElement(ChatMessages, {
      conversation: messages, aiBusy: false, transcriptMode: "chat", apiError: state === "save" ? "历史保存失败" : "回复已停止",
      retryContext: state === "save" ? { save: noop } : {}, onRetry: noop,
      MathText: ({ text }: { text: string }) => React.createElement("span", null, text),
    }));
    try {
      if (state === "unsent") assert.match(view.html(), /这条消息没发出去/);
      else {
        assert.doesNotMatch(view.html(), /这条消息没发出去/);
        assert.match(view.html(), /先看图中的角/);
        if (state === "incomplete") assert.match(view.html(), /回复未完成/);
      }
    } finally { view.unmount(); }
  }
});

function server(beforeCancelReceipt?: () => Promise<void>) {
  const original = globalThis.fetch;
  const jobs = new Map<string, { status: string; progress?: string; cancelled?: boolean; channel?: ReadableStreamDefaultController<Uint8Array> }>();
  const posts: string[] = []; let connects = 0;
  globalThis.fetch = async (url, init = {}) => {
    const path = String(url);
    if (init.method === "POST") {
      if (path.includes("study-reply-cancel")) {
        const { jobId } = JSON.parse(String(init.body)); const job = jobs.get(jobId); if (job) job.cancelled = true;
        await beforeCancelReceipt?.();
        return Response.json({ jobId, cancelled: true, status: "failed", providerStartedAt: job?.status === "running" ? "2026-10-13" : null });
      }
      assert.match(path, /study-reply-submit$/);
      const payload = JSON.parse(String(init.body)); assert.equal(payload.durable, true);
      assert.ok(payload.messages.some((m: any) => Array.isArray(m.content) && m.content.some((b: any) => b.type === "image")), "history image cannot be removed to enable stream");
      posts.push(payload.jobId);
      if (!jobs.has(payload.jobId)) jobs.set(payload.jobId, { status: "queued" });
      return Response.json({ jobId: payload.jobId, status: jobs.get(payload.jobId)!.status, transport: "observer" });
    }
    const jobId = new URL(path, "http://localhost").searchParams.get("jobId")!;
    const job = jobs.get(jobId); if (!job) return Response.json({ reason: "study_job_not_found" }, { status: 404 });
    if (path.includes("study-reply-status")) return Response.json({ jobId, status: job.cancelled ? "failed" : job.status, cancelled: job.cancelled, transport: "observer",
      response: { statusCode: 200, body: JSON.stringify({ content: [{ type: "text", text: answer }], usage: { remaining: 1 } }) } });
    assert.match(path, /study-reply-stream/); connects++; job.status = "running";
    return new Response(new ReadableStream<Uint8Array>({
      start(channel) { job.channel = channel; channel.enqueue(new TextEncoder().encode(encodeSseEvent("start", { requestId: jobId }))); if (job.progress) channel.enqueue(new TextEncoder().encode(encodeSseEvent("delta", { text: job.progress }))); },
    }), { headers: { "Content-Type": "text/event-stream" } });
  };
  return {
    posts, jobs, connects: () => connects, restore: () => { globalThis.fetch = original; },
    emit() { const job = jobs.get(posts.at(-1)!)!; job.progress = answer; job.channel!.enqueue(new TextEncoder().encode(encodeSseEvent("delta", { text: answer }))); },
    finish() {
      const job = jobs.get(posts.at(-1)!)!; job.status = "succeeded";
      job.channel!.enqueue(new TextEncoder().encode(encodeSseEvent("done", { finishReason: "stop", result: { content: [{ type: "text", text: answer }] } }))); job.channel!.close();
    },
  };
}

async function waitFor(condition: () => boolean) {
  for (let n = 0; n < 300 && !condition(); n++) await act(async () => { await new Promise(resolve => setTimeout(resolve, 2)); });
  assert.ok(condition(), "expected observable state within 600ms");
}

async function harness(mode: "chat" | "solve" | "explain", save: (messages: any[], session: any) => Promise<boolean> = async () => true, initialResume = true) {
  let api: any;
  const deps = {
    accessToken: "test-token", user: { id: "owner" }, refreshSession: async () => ({ access_token: "test-token" }), clearSession: noop,
    authSessionMessage: "expired", allFreeMode: true, isAdmin: false, applyUsageResult: noop, onQuotaExhausted: noop,
    setSubscriptionNotice: noop, maxImagesThisTurn: 4, subject: "math", defaultSolveSubject: "math", defaultSubject: "math",
    handleSubjectChange: noop, handleTabChange: noop, tab: "solve", problemText: "原题", setProblemText: noop, setChatInput: noop,
    setClassificationEditorEntryId: noop, setStopConfirmAction: noop, historyOwnerId: "owner", historySessions: [],
    canPersistHistory: () => true, persistHistorySnapshot: async (p: any) => { const accepted = await save(p.messages, p.session); return accepted && await persistFixtureHistory("owner", p.session, p.messages); },
    persistChatHistory: async (s: any, m: any[]) => { const accepted = await save(m, s); return accepted && await persistFixtureHistory("owner", s, m); },
    persistExplainHistory: async (p: any) => { const accepted = await save(buildExplainHistoryMessages({ question: p.question, explanation: p.explanation, feedback: p.feedback,
      images: p.images, followUps: p.followUps, baseMessageIds: p.session.baseMessageIds, generationStatus: p.generationStatus }), p.session); return accepted && await persistFixtureExplainHistory("owner", p); },
    makeSessionId: () => "new-session", confirmStop: (run: () => void) => run(),
    questionQueue: { pendingQuestions: [], doneIds: [], selectedQuestionIds: [], setSelectedQuestionIds: noop, start: noop, reset: noop, markDone: noop },
  };
  function Probe() {
    api = (mode === "chat" ? useChat : mode === "solve" ? useSolve : useExplain)(deps);
    return React.createElement(Transcript, { messages: mode === "explain" ? api.messages : api.conversation, mode,
      sessionId: session.id, MathText: ({ text }: { text: string }) => React.createElement("span", null, text) });
  }
  const view = await mount(() => React.createElement(Probe));
  const switchTo = (s = session, m: any[] = initial) => mode === "solve" ? api.resumeHistorySession(s, m, {}) : api.resume(s, m);
  const resume = async (s = session, m: any[] = initial) => { await act(async () => { await switchTo(s, m); }); };
  if (initialResume) await resume();
  return { view, resume, switchTo, get api() { return api; }, messages: () => mode === "explain" ? api.messages : api.conversation,
    busy: () => mode === "solve" ? api.aiBusy : api.busy,
    send: async () => {
      if (mode === "chat") { await act(async () => { api.setInput("继续解释"); }); return api.send(); }
      return mode === "solve" ? api.runTurn("继续解释", false) : api.followUp("继续解释");
    },
    retry: () => mode === "chat" ? api.retry() : mode === "solve" ? api.retryAssistantReply() : api.followUp("继续解释"),
    stop: () => mode === "solve" ? api.stopSolveGeneration() : api.stop(),
  };
}

for (const mode of ["chat", "solve", "explain"] as const) {
  test(`durable ${mode}: late cancellation receipt cannot place an old notice in a different session`, async () => {
    let release!: () => void; const held = new Promise<void>(resolve => { release = resolve; }); let cancelling = false;
    const remote = server(async () => { cancelling = true; await held; });
    const app = await harness(mode); let sending!: Promise<void>;
    try {
      await act(async () => { sending = app.send(); }); await waitFor(() => remote.connects() === 1);
      await act(async () => remote.emit()); await waitFor(() => app.messages().at(-1)?.displayText === answer);
      await act(async () => { app.stop(); await sending; }); await waitFor(() => cancelling);
      await app.resume({ ...session, id: "after-stop-destination" }, initial);
      const notice = mode === "solve" ? app.api.apiError : app.api.error;
      await act(async () => { release(); await new Promise(resolve => setTimeout(resolve, 30)); });
      assert.equal(mode === "solve" ? app.api.apiError : app.api.error, notice);
      assert.equal(app.api.sessionId || app.api.getActiveSessionId(), "after-stop-destination");
      assert.equal(remote.posts.length, 1);
    } finally { release(); app.view.unmount(); remote.restore(); }
  });
  test(`durable ${mode}: unmount without pagehide restores the original turn automatically and keeps one execution`, async () => {
    const remote = server();
    const first = await harness(mode);
    let sending!: Promise<void>;
    let second: Awaited<ReturnType<typeof harness>> | undefined;
    try {
      await act(async () => { sending = first.send(); });
      await waitFor(() => remote.connects() === 1);
      await act(async () => remote.emit());
      await waitFor(() => first.messages().at(-1)?.displayText === answer);
      const messageId = first.messages().at(-1).id;
      const durableHistory = (await readAllHistorySessionsRaw("owner")).find(row => row.id === session.id)!;
      assert.equal(durableHistory.messages!.at(-1)!.generationStatus, "incomplete", "history was checkpointed before the request even without pagehide");
      first.view.unmount();
      await sending;
      second = await harness(mode, async () => true, false);
      await waitFor(() => remote.connects() === 2);
      await waitFor(() => second!.messages().at(-1)?.displayText === answer);
      assert.equal(second.messages().at(-1).id, messageId);
      assert.equal(new Set(remote.posts).size, 1);
      await act(async () => remote.finish());
      await waitFor(() => !second!.busy());
      const saved = (await readAllHistorySessionsRaw("owner")).find(row => row.id === session.id)!;
      assert.equal(saved.messages!.at(-1)!.id, messageId); assert.equal(saved.messages!.at(-1)!.displayText, answer);
      assert.equal(saved.messages!.at(-1)!.generationStatus, undefined);
    } finally { second?.view.unmount(); remote.restore(); }
  });

  test(`durable ${mode}: navigation while recovery opens storage cannot place an old turn in the new session`, async () => {
    const remote = server(); const first = await harness(mode);
    let sending!: Promise<void>;
    let second: Awaited<ReturnType<typeof harness>> | undefined;
    const factory = globalThis.indexedDB; const originalOpen = factory.open;
    let release!: () => void; const held = new Promise<void>(resolve => { release = resolve; });
    let intercept = true;
    try {
      await act(async () => { sending = first.send(); }); await waitFor(() => remote.connects() === 1);
      first.view.unmount(); await sending;
      factory.open = function(name: string, version?: number) {
        const request = originalOpen.call(factory, name, version);
        if (name !== "studywam-reply-recovery-v1" || !intercept) return request;
        intercept = false;
        return new Proxy(request, {
          get(target, key) { return Reflect.get(target, key, target); },
          set(target, key, value) {
            if (key === "onsuccess") target.onsuccess = event => { void held.then(() => value.call(target, event)); };
            else Reflect.set(target, key, value, target);
            return true;
          },
        });
      };
      second = await harness(mode, async () => true, false);
      await second.resume({ ...session, id: "chosen-new-session" }, [{ id: "msg-chosen", role: "user", apiContent: "New question", displayText: "New question" }]);
      await act(async () => { release(); await new Promise(resolve => setTimeout(resolve, 50)); });
      assert.equal(second.api.sessionId || second.api.getActiveSessionId(), "chosen-new-session");
      assert.equal(second.messages().at(-1)?.id, mode === "explain" ? undefined : "msg-chosen");
      assert.equal(remote.posts.length, 1); assert.equal(remote.connects(), 1);
    } finally { release(); factory.open = originalOpen; second?.view.unmount(); remote.restore(); }
  });
  test(`P5 mounted ${mode}: page suspension checkpoints visible partial without a new generation`, async () => {
    const remote = server(); const writes: any[] = [];
    const app = await harness(mode, async (messages, currentSession) => { writes.push({ session: currentSession, messages }); return true; });
    try {
      let sending!: Promise<void>; await act(async () => { sending = app.send(); });
      await waitFor(() => remote.connects() === 1);
      await act(async () => remote.emit());
      await waitFor(() => app.messages().at(-1)?.displayText === answer);
      const messageId = app.messages().at(-1).id;
      await act(async () => { window.dispatchEvent(new window.Event("pagehide")); });
      await waitFor(() => writes.at(-1)?.messages.at(-1)?.generationStatus === "incomplete");
      assert.equal(app.busy(), true);
      assert.equal(app.messages().at(-1).id, messageId);
      assert.equal(writes.at(-1).session.id, session.id);
      assert.equal(writes.at(-1).messages.at(-1).generationStatus, "incomplete");
      assert.equal(remote.connects(), 1);
      await act(async () => { remote.finish(); await sending; });
      assert.equal(remote.connects(), 1);
      assert.equal(app.messages().at(-1).generationStatus, undefined);
    } finally { app.view.unmount(); remote.restore(); }
  });
  test(`P5 mounted ${mode}: leaving persists partial under original IDs before switching; resume recovers original job`, async () => {
    const remote = server(); const writes: any[] = [];
    const app = await harness(mode, async (messages, currentSession) => { writes.push({ session: { ...currentSession }, messages }); return true; });
    try {
      let sending!: Promise<void>; await act(async () => { sending = app.send(); });
      await waitFor(() => remote.connects() === 1);
      await act(async () => remote.emit());
      await waitFor(() => app.messages().at(-1)?.displayText === answer);
      const messageId = app.messages().at(-1).id;
      await app.resume({ ...session, id: "another-conversation" });
      await act(async () => { await sending; });
      const saved = [...writes].reverse().find(w => w.messages.at(-1)?.id === messageId && w.messages.at(-1)?.displayText === answer);
      assert.ok(saved, "departing stream must be saved, not merely prevented from overwriting destination");
      assert.equal(saved.session.id, session.id);
      assert.equal(saved.messages.at(-1).displayText, answer);
      assert.equal(saved.messages.at(-1).generationStatus, "incomplete");
      assert.ok(!app.messages().some((m: any) => m.id === messageId));
      assert.equal(remote.connects(), 1);
      const document = { schemaVersion: 1 as const, imageMode: "text" as const, assets: [],
        session: canonicalSession({ ...saved.session, messages: buildHistoryMessageRecords(saved.messages) }) };
      validateConversation(document);
      // Rehydrate the actual History record shape, including the same image.
      // Explain persistence intentionally does not retain runtime apiContent.
      const restored = await restoreHistoryMessages({ ...saved.session, messages: buildHistoryMessageRecords(saved.messages,
        { persistedMessageImageIds: { 0: ["local-image-version"] } }) }, {
        getImage: async id => { assert.equal(id, "local-image-version"); return { blob: new Blob([new Uint8Array([1, 2, 3])], { type: "image/png" }) }; },
        readImage: async () => image,
      });
      remote.jobs.get(remote.posts[0])!.status = "succeeded";
      await app.resume({ ...session, ...saved.session }, restored);
      await waitFor(() => app.messages().at(-1)?.generationStatus === undefined && app.messages().at(-1)?.id === messageId);
      assert.equal(remote.connects(), 1); assert.equal(new Set(remote.posts).size, 1);
      assert.equal(app.messages().at(-1).id, messageId);
      assert.equal(app.messages().at(-1).generationStatus, undefined);
      assert.equal(writes.at(-1).session.id, session.id);
    } finally { app.view.unmount(); remote.restore(); }
  });

  test(`P5 mounted ${mode}: failed departure save keeps old partial and retries storage only`, async () => {
    const remote = server(); let fail = true; const writes: any[] = [];
    const app = await harness(mode, async (messages, currentSession) => { writes.push({ session: currentSession, messages }); return !(fail && messages.at(-1)?.displayText === answer); });
    try {
      let sending!: Promise<void>; await act(async () => { sending = app.send(); });
      await waitFor(() => remote.connects() === 1);
      await act(async () => remote.emit());
      await waitFor(() => app.messages().at(-1)?.displayText === answer);
      const messageId = app.messages().at(-1).id;
      await app.resume({ ...session, id: "must-not-open" });
      await act(async () => { await sending; });
      assert.equal(app.messages().at(-1).id, messageId);
      assert.equal(app.messages().at(-1).generationStatus, "incomplete");
      assert.match(mode === "solve" ? app.api.apiError : app.api.error, /保存失败.*未切换/);
      const before = remote.posts.length;
      fail = false;
      await act(async () => { await app.retry(); });
      assert.equal(remote.posts.length, before); assert.equal(remote.connects(), 1);
      assert.equal(writes.at(-1).messages.at(-1).generationStatus, "incomplete");
      assert.equal(writes.at(-1).session.id, session.id);
      await app.resume({ ...session, id: "now-open" });
      assert.ok(!app.messages().some((m: any) => m.id === messageId));
    } finally { app.view.unmount(); remote.restore(); }
  });

  test(`P5 mounted ${mode}: rapid destination changes share one save and only latest navigation wins`, async () => {
    const remote = server(); let release!: () => void; let saving = false;
    const held = new Promise<void>(resolve => { release = resolve; });
    const app = await harness(mode, async (messages) => {
      if (messages.at(-1)?.generationStatus === "incomplete" && messages.at(-1)?.displayText === answer) { saving = true; await held; }
      return true;
    });
    try {
      let sending!: Promise<void>; await act(async () => { sending = app.send(); });
      await waitFor(() => remote.connects() === 1);
      await act(async () => remote.emit());
      await waitFor(() => app.messages().at(-1)?.displayText === answer);
      let first!: Promise<void>; let second!: Promise<void>;
      await act(async () => { first = app.switchTo({ ...session, id: "slow-destination" }); });
      await waitFor(() => saving);
      const finalMessages = [...initial, { id: "latest-destination-message", role: "user", apiContent: "最终目的地", displayText: "最终目的地" }];
      await act(async () => { second = app.switchTo({ ...session, id: "latest-destination" }, finalMessages); });
      await act(async () => { release(); await Promise.all([first, second, sending]); });
      assert.equal(app.messages().at(-1).id, "latest-destination-message");
      assert.equal(remote.connects(), 1);
    } finally { release(); app.view.unmount(); remote.restore(); }
  });
  test(`P5 mounted ${mode}: image partial is visible while provider running; explicit stop rejects late result and retry cannot regenerate`, async () => {
    const remote = server(); const writes: any[] = [];
    const app = await harness(mode, async (messages, currentSession) => { writes.push({ session: currentSession, messages }); return true; });
    try {
      let sending!: Promise<void>;
      await act(async () => { sending = app.send(); });
      await waitFor(() => remote.connects() === 1);
      await act(async () => remote.emit());
      await waitFor(() => app.messages().at(-1)?.displayText === answer);
      assert.equal(app.busy(), true); assert.match(app.view.html(), /先看图中的角/);
      const messageId = app.messages().at(-1).id;
      await act(async () => { app.stop(); await sending; });
      assert.equal(app.busy(), false); assert.equal(app.messages().at(-1).id, messageId);
      assert.equal(app.messages().at(-1).generationStatus, "incomplete");
      assert.match(app.view.html(), /回复未完成/);
      const saved = writes.at(-1); assert.equal(saved.session.id, session.id); assert.equal(saved.messages.at(-1).generationStatus, "incomplete");
      const document = { schemaVersion: 1 as const, imageMode: "text" as const, assets: [],
        session: canonicalSession({ ...saved.session, messages: buildHistoryMessageRecords(saved.messages) }) };
      validateConversation(document);
      const restored = await restoreHistoryMessages(document.session, { getImage: async () => null, readImage: async () => assert.fail("text-mode fixture") });
      assert.equal(restored.at(-1)!.generationStatus, "incomplete");
      remote.jobs.get(remote.posts[0])!.status = "succeeded";
      await act(async () => { await app.retry(); });
      assert.equal(remote.connects(), 1); assert.equal(new Set(remote.posts).size, 1);
      assert.equal(app.messages().at(-1).id, messageId); assert.equal(app.messages().at(-1).displayText, answer);
      assert.equal(app.messages().at(-1).generationStatus, "incomplete");
      assert.equal(app.messages().filter((m: any) => m.id === messageId).length, 1);
      assert.equal(writes.at(-1).messages.at(-1).displayText, answer);
    } finally { app.view.unmount(); remote.restore(); }
  });

  test(`P5 mounted ${mode}: completed answer with failed local save retries storage, not generation`, async () => {
    const remote = server(); let fail = true; let writes = 0;
    const app = await harness(mode, async messages => { writes++; return !(fail && messages.at(-1)?.displayText === answer); });
    try {
      let sending!: Promise<void>; await act(async () => { sending = app.send(); });
      await waitFor(() => remote.connects() === 1);
      await act(async () => { remote.emit(); remote.finish(); await sending; });
      assert.equal(app.messages().at(-1).displayText, answer);
      assert.match(mode === "solve" ? app.api.apiError : app.api.error, /保存失败/);
      const calls = remote.posts.length; const before = writes; fail = false;
      await act(async () => { await app.retry(); });
      assert.equal(remote.posts.length, calls); assert.equal(remote.connects(), 1); assert.ok(writes > before);
      assert.equal(mode === "solve" ? app.api.apiError : app.api.error, "");
    } finally { app.view.unmount(); remote.restore(); }
  });

  test(`P5 mounted ${mode}: switching conversation blocks old stream writes`, async () => {
    const remote = server(); const app = await harness(mode);
    try {
      let sending!: Promise<void>; await act(async () => { sending = app.send(); });
      await waitFor(() => remote.connects() === 1);
      await app.resume({ ...session, id: "new-conversation" }, [
        { ...initial[0], id: "msg-new-user", displayText: "新的原题" },
        { ...initial[1], id: "msg-new-assistant", displayText: "新的解释" },
      ]);
      await act(async () => { await sending; });
      assert.ok(!app.messages().some((m: any) => m.displayText === answer));
      assert.equal(app.busy(), false); assert.equal(remote.connects(), 1);
    } finally { app.view.unmount(); remote.restore(); }
  });
}

for (const mode of ["chat", "explain"] as const) {
  test(`durable ${mode}: fast cancellation receipt keeps its billing notice after a delayed partial save`, async () => {
    const remote = server(); let delaySave = false, saving = false;
    let release!: () => void; const held = new Promise<void>(resolve => { release = resolve; });
    const app = await harness(mode, async messages => {
      if (delaySave && messages.at(-1)?.generationStatus === "incomplete" && messages.at(-1)?.displayText === answer) { saving = true; await held; }
      return true;
    });
    let sending!: Promise<void>;
    try {
      await act(async () => { sending = app.send(); }); await waitFor(() => remote.connects() === 1);
      await act(async () => remote.emit()); await waitFor(() => app.messages().at(-1)?.displayText === answer);
      delaySave = true;
      await act(async () => app.stop());
      await waitFor(() => saving && /后台.*结算一次/.test(app.api.error));
      const notice = app.api.error;
      await act(async () => { release(); await sending; });
      assert.equal(app.api.error, notice, "a late partial-save callback cannot replace the cancellation outcome");
      assert.doesNotMatch(app.api.error, /重试.*原任务|再次发送.*原任务/);
      assert.equal(app.messages().at(-1).generationStatus, "incomplete");
      if (mode === "chat") assert.equal(app.api.retryContext, null);
      else assert.equal(app.api.retryable, false);
      assert.equal(remote.posts.length, 1);
    } finally { release(); app.view.unmount(); remote.restore(); }
  });
}

test("mounted solve: node correction persists, storage failure rolls back, other conversation remains untouched", async () => {
  let fail = false; const writes: any[] = [];
  const app = await harness("solve", async (messages, currentSession) => { writes.push({ messages, session: currentSession }); return !fail; });
  const target = { id: "msg-3-target", role: "user", apiContent: "x=3", displayText: "x=3" };
  const judged = { id: "msg-4-judged", role: "assistant", apiContent: "Check it", displayText: "Check it", evaluation: { schemaVersion: 1, source: "ai", targetMessageId: target.id, verdict: "stuck", stuckPoint: "Wrong sign" } };
  try {
    await app.resume(session, [...initial, target, judged]);
    await act(async () => { assert.equal(await app.api.setNodeAnnotation(target.id, { state: "open", comment: "Sign is correct" }), true); });
    assert.equal(app.messages()[2].nodeAnnotation.state, "open"); assert.equal(writes.at(-1).messages[2].nodeAnnotation.source, "student");
    assert.equal(app.messages()[3], judged);
    fail = true;
    await act(async () => { assert.equal(await app.api.setNodeAnnotation(target.id, { state: "got_it", comment: "" }), false); });
    assert.equal(app.messages()[2].nodeAnnotation.state, "open");
    await app.resume({ ...session, id: "another-owner-conversation" }, initial);
    await act(async () => { assert.equal(await app.api.setNodeAnnotation(target.id, { state: "open", comment: "" }), false); });
    assert.equal(app.messages().length, initial.length);
  } finally { app.view.unmount(); }
});

test("mounted solve: low to high to low freezes each turn; stalled high stream stop finishes despite hanging cancel", async () => {
  const { bindThinkingOwner, setThinkingChoice } = await vite.ssrLoadModule("/src/ai/thinkingPreference.ts");
  const originalFetch = globalThis.fetch;
  const requests: any[] = []; let highStream!: ReadableStreamDefaultController<Uint8Array>;
  globalThis.fetch = async (_input, init) => {
    const payload = JSON.parse(String(init?.body)); requests.push(payload);
    const encoder = new TextEncoder();
    return new Response(new ReadableStream<Uint8Array>({
      start(channel) {
        channel.enqueue(encoder.encode(encodeSseEvent("start", { requestId: payload.requestKey })));
        if (payload.thinking) { highStream = channel; channel.enqueue(encoder.encode(encodeSseEvent("thinking", {}))); }
        else {
          channel.enqueue(encoder.encode(encodeSseEvent("delta", { text: '<node-evaluation>{"schemaVersion":1,"source":"ai","verdict":"stuck","stuckPoint":"Check this step"}</node-evaluation>\nNext question' })));
          channel.enqueue(encoder.encode(encodeSseEvent("done", { finishReason: "stop" }))); channel.close();
        }
      }, cancel: () => new Promise(() => {}),
    }), { headers: { "Content-Type": "text/event-stream" } });
  };
  globalThis.fetch = wrapDurableStudyFetch(globalThis.fetch);
  const app = await harness("solve");
  try {
    await app.resume({ ...session, hadImage: false }, initial.map(m => ({ ...m, apiContent: m.displayText, imageDataUrls: [], imageObjects: [] })));
    bindThinkingOwner("thinking-test-owner"); setThinkingChoice(false);
    await act(async () => { await app.api.runTurn("First low turn", false); });
    assert.equal(requests[0].thinking, false);
    setThinkingChoice(true);
    let pending!: Promise<void>; await act(async () => { pending = app.api.runTurn("Then a high turn", false); });
    await waitFor(() => Boolean(highStream)); assert.equal(app.busy(), true); assert.equal(requests[1].thinking, true);
    setThinkingChoice(false);
    await act(async () => { app.stop(); await pending; });
    assert.equal(app.busy(), false); assert.equal(app.messages().at(-2).thinking, true);
    const key = requests[1].requestKey;
    const correctedAnswer = app.messages().find((m: any) => m.role === "user" && m.displayText === "First low turn");
    await act(async () => { assert.equal(await app.api.setNodeAnnotation(correctedAnswer.id, { state: "open", comment: "This step was correct" }), true); });
    // The retry keeps the original turn's settings even after the global switch changed.
    await act(async () => { await app.api.retryAssistantReply(); });
    assert.equal(requests.length, 2);
    assert.equal(app.messages().find((m: any) => m.id === correctedAnswer.id).nodeAnnotation.state, "open");
    await act(async () => { await app.api.runTurn("New low turn", false); });
    assert.equal(requests[2].thinking, false); assert.notEqual(requests[2].requestKey, key); assert.equal(app.busy(), false);
  } finally { app.view.unmount(); globalThis.fetch = originalFetch; bindThinkingOwner(null); }
});

test("mounted solve: storage-only retry preserves annotation edits made after the original save failed", async () => {
  const remote = server(); const writes: any[] = []; let fail = true;
  const app = await harness("solve", async (messages) => {
    writes.push(messages); return !(fail && messages.at(-1)?.displayText === answer);
  });
  const target = { id: "msg-3-target", role: "user", apiContent: "x=3", displayText: "x=3" };
  const judged = { id: "msg-4-judged", role: "assistant", apiContent: "Check it", displayText: "Check it", evaluation: { schemaVersion: 1, source: "ai", targetMessageId: target.id, verdict: "stuck", stuckPoint: "Wrong sign" } };
  try {
    await app.resume(session, [...initial, target, judged]);
    let sending!: Promise<void>; await act(async () => { sending = app.send(); });
    await waitFor(() => remote.connects() === 1);
    await act(async () => { remote.emit(); remote.finish(); await sending; });
    assert.equal(app.busy(), false); assert.ok(app.api.retryContext?.save);
    fail = false;
    await act(async () => { assert.equal(await app.api.setNodeAnnotation(target.id, { state: "open", comment: "The original sign was correct" }), true); });
    await act(async () => { await app.retry(); });
    assert.equal(writes.at(-1).find((m: any) => m.id === target.id).nodeAnnotation.state, "open");
    assert.equal(remote.connects(), 1, "storage retry cannot regenerate");
    assert.equal(app.messages().find((m: any) => m.id === target.id).nodeAnnotation.comment, "The original sign was correct");
  } finally { app.view.unmount(); remote.restore(); }
});

for (const mode of ["chat", "explain"] as const) {
  for (const outcome of ["complete", "interrupt"] as const) {
    test(`mounted ${mode}: raw node metadata short prefixes stay hidden during stream and ${outcome}`, async () => {
      for (const ending of outcome === "complete" ? ["complete"] as const : ["stop", "failure"] as const) {
        const originalFetch = globalThis.fetch;
        const writes: any[][] = [];
        let channel: ReadableStreamDefaultController<Uint8Array> | undefined;
        globalThis.fetch = async (input, init) => {
          assert.equal(new URL(String(input), "http://localhost").pathname, "/api/ask-claude");
          assert.equal(init?.method, "POST");
          const payload = JSON.parse(String(init?.body));
          assert.equal(payload.stream, true);
          assert.ok(!payload.messages.some((message: any) => Array.isArray(message.content) && message.content.some((block: any) => block.type === "image")), "this case exercises the raw direct text stream");
          return new Response(new ReadableStream<Uint8Array>({
            start(controller) {
              channel = controller;
              controller.enqueue(new TextEncoder().encode(encodeSseEvent("start", { requestId: payload.requestKey })));
            },
          }), { headers: { "Content-Type": "text/event-stream" } });
        };
        globalThis.fetch = wrapDurableStudyFetch(globalThis.fetch);
        const app = await harness(mode, async messages => { writes.push(structuredClone(messages)); return true; });
        const ordinary = "Check $0<x<2$ before comparing.";
        const leaked = /<\s*\/?\s*node-|node-evaluation|schemaVersion|"source"|"verdict"/i;
        const check = () => {
          for (const message of app.messages().filter((message: any) => message.role === "assistant")) {
            assert.doesNotMatch(String(message.displayText), leaked);
            assert.doesNotMatch(String(message.apiContent ?? ""), leaked);
          }
          assert.doesNotMatch(app.view.html(), leaked);
        };
        try {
          await app.resume({ ...session, hadImage: false }, initial.map(message => ({ ...message, apiContent: message.displayText, imageObjects: [], imageDataUrls: [] })));
          let sending!: Promise<void>;
          await act(async () => { sending = app.send(); });
          await waitFor(() => Boolean(channel));
          const parts = [ordinary, "\n<", "node-", "evaluation", '">', '{"schemaVersion":1,', '"source":"ai",', '"verdict":"stuck"'];
          for (const text of parts) {
            // Each cumulative prefix must actually reach React; otherwise the
            // client's 40ms delta buffer can hide a transient regression.
            await act(async () => {
              channel!.enqueue(new TextEncoder().encode(encodeSseEvent("delta", { text })));
              await new Promise(resolve => setTimeout(resolve, 50));
            });
            check();
          }
          const answerId = app.messages().at(-1).id;
          if (ending === "complete") {
            await act(async () => {
              channel!.enqueue(new TextEncoder().encode(encodeSseEvent("delta", { text: '} </node-evaluation>\nContinue comparing.' })));
              channel!.enqueue(new TextEncoder().encode(encodeSseEvent("done", { finishReason: "stop" })));
              channel!.close();
              await sending;
            });
            assert.equal(app.messages().at(-1).displayText, `${ordinary}\n\nContinue comparing.`);
            assert.equal(app.messages().at(-1).generationStatus, undefined);
          } else {
            await act(async () => {
              if (ending === "stop") app.stop();
              else {
                channel!.enqueue(new TextEncoder().encode(encodeSseEvent("error", { code: "provider_network_error" })));
                channel!.close();
              }
              await sending;
            });
            assert.equal(app.messages().at(-1).displayText.trim(), ordinary);
            assert.equal(app.messages().at(-1).generationStatus, "incomplete");
          }
          assert.equal(app.busy(), false);
          assert.equal(app.messages().at(-1).id, answerId);
          check();
          for (const message of writes.at(-1)!.filter(message => message.role === "assistant")) assert.doesNotMatch(message.displayText, leaked);
        } finally { app.view.unmount(); globalThis.fetch = originalFetch; }
      }
    });
  }
}
