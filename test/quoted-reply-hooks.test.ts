import test from "node:test";
import assert from "node:assert/strict";
import React, { act } from "react";
import { createServer } from "vite";
import { mount } from "./support-dom.ts";
import { encodeSseEvent } from "../shared/sse.ts";
import { APP_NOTE_CLOSE, APP_NOTE_OPEN } from "../shared/appNote.ts";
import { parseQuotedReply, type QuotedReplyReference } from "../shared/quotedReply.ts";
import { buildHistoryMessageRecords } from "../src/history/historyPersistence.ts";
import { persistFixtureHistory, persistFixtureExplainHistory, wrapDurableStudyFetch } from "./support-durable-study.ts";

const vite = await createServer({ server: { middlewareMode: true, hmr: false }, appType: "custom", logLevel: "silent" });
const { default: useChat } = await vite.ssrLoadModule("/src/chat/useChatThread.ts");
const { default: useSolve } = await vite.ssrLoadModule("/src/solve/useSolveSession.ts");
const { default: useExplain } = await vite.ssrLoadModule("/src/explain/useExplainSession.ts");
test.after(() => vite.close());

const noop = () => {};
type Mode = "chat" | "solve" | "explain";
const image = { mediaType: "image/png", base64: "AQID", dataUrl: "data:image/png;base64,AQID" };
const session = { id: "quoted-reply-session", createdAt: "2026-10-13T00:00:00Z", title: "Signs", subject: "math", problem: "Compare the signs", explanation: "I compared the signs", feedbackRaw: "Compare both signs.", hadImage: false };
const initial = [
  { id: "msg-question", role: "user", displayText: session.problem, apiContent: session.problem, imageObjects: [], imageDataUrls: [] },
  { id: "msg-answer", role: "assistant", displayText: "Compare both signs.", apiContent: "Compare both signs.", imageDataUrls: [] },
];
const quotedText = "Compare both signs.";
const question = "Why do we need both?";
const reply = "Check the second sign.";

function remote(autoReply?: string) {
  const original = globalThis.fetch;
  const requests: any[] = [];
  const channels: Array<{ id: string; image: boolean; controller: ReadableStreamDefaultController<Uint8Array> }> = [];
  const open = (id: string, hasImage: boolean) => new Response(new ReadableStream<Uint8Array>({
    start(controller) {
      channels.push({ id, image: hasImage, controller });
      controller.enqueue(new TextEncoder().encode(encodeSseEvent("start", { requestId: id })));
    },
  }), { headers: { "Content-Type": "text/event-stream" } });
  const transport = wrapDurableStudyFetch(async (input, init = {}) => {
    const url = new URL(String(input), "http://localhost");
    if (init.method === "POST") {
      const body = JSON.parse(String(init.body));
      requests.push(body);
      if (autoReply !== undefined) return Response.json({ content: [{ type: "text", text: autoReply }] });
      if (url.pathname === "/api/ask-claude") return open(body.requestKey, false);
      assert.equal(url.pathname, "/api/study-reply-submit");
      return Response.json({ jobId: body.jobId, status: "queued", transport: "stream" });
    }
    if (url.pathname === "/api/study-reply-status") return Response.json({ jobId: url.searchParams.get("jobId"), status: "queued", transport: "stream" });
    assert.equal(url.pathname, "/api/study-reply-stream");
    return open(url.searchParams.get("jobId")!, true);
  });
  globalThis.fetch = transport;
  return {
    requests, channels, transport,
    emit(text: string) {
      channels.at(-1)!.controller.enqueue(new TextEncoder().encode(encodeSseEvent("delta", { text })));
    },
    finish(text = reply) {
      const channel = channels.at(-1)!;
      channel.controller.enqueue(new TextEncoder().encode(encodeSseEvent("delta", { text })));
      channel.controller.enqueue(new TextEncoder().encode(encodeSseEvent("done", {
        finishReason: "stop", ...(channel.image ? { result: { content: [{ type: "text", text: reply }] } } : {}),
      })));
      channel.controller.close();
    },
    dropObservers() {
      for (const job of transport.jobs.values()) {
        for (const observer of job.observers) observer.close();
        job.observers.clear();
      }
    },
    restore() { globalThis.fetch = original; },
  };
}

async function waitFor(condition: () => boolean) {
  for (let n = 0; n < 1500 && !condition(); n++) await act(async () => { await new Promise(resolve => setTimeout(resolve, 2)); });
  assert.ok(condition(), "expected persisted hook/request state within 3s");
}

let ownerCount = 0;
async function harness(mode: Mode, options: { image?: boolean; free?: boolean; save?: () => Promise<boolean>; admissionFailure?: boolean; resume?: boolean } = {}) {
  let api: any;
  const ownerId = `synthetic-quoted-reply-owner-${++ownerCount}`;
  const save = async (currentSession: any, messages: any[]) => {
    if (options.admissionFailure) return false;
    const completed = messages.at(-1)?.role === "assistant" && messages.at(-1)?.displayText === reply
      && messages.at(-1)?.generationStatus !== "incomplete";
    // The failure scenario is a completed-result save failure, after real
    // canonical admission. Failure before admission must never call a provider.
    if (completed && options.save && !await options.save()) return false;
    return persistFixtureHistory(ownerId, currentSession, buildHistoryMessageRecords(messages));
  };
  const deps = {
    accessToken: "offline-token", user: { id: ownerId }, refreshSession: async () => ({ access_token: "offline-token" }), clearSession: noop,
    authSessionMessage: "expired", allFreeMode: true, isAdmin: false, applyUsageResult: noop, onQuotaExhausted: noop,
    setSubscriptionNotice: noop, maxImagesThisTurn: 4, subject: "math", defaultSolveSubject: "math", defaultSubject: "math",
    handleSubjectChange: noop, handleTabChange: noop, tab: "solve", problemText: session.problem, setProblemText: noop, setChatInput: noop,
    setClassificationEditorEntryId: noop, setStopConfirmAction: noop, historyOwnerId: ownerId, historySessions: [],
    canPersistHistory: () => !options.free,
    persistHistorySnapshot: async (payload: any) => save(payload.session, payload.messages),
    persistChatHistory: async (currentSession: any, messages: any[]) => save(currentSession, messages),
    persistExplainHistory: async (payload: any) => {
      if (options.admissionFailure) return false;
      const last = payload.followUps?.at(-1);
      if (last?.role === "assistant" && last.displayText === reply && last.generationStatus !== "incomplete"
        && options.save && !await options.save()) return false;
      return persistFixtureExplainHistory(ownerId, payload);
    },
    makeSessionId: () => "new-quoted-session", confirmStop: (run: () => void) => run(),
    questionQueue: { pendingQuestions: [], doneIds: [], selectedQuestionIds: [], setSelectedQuestionIds: noop, start: noop, reset: noop, markDone: noop },
  };
  function Probe() {
    api = (mode === "chat" ? useChat : mode === "solve" ? useSolve : useExplain)(deps);
    return null;
  }
  const view = await mount(() => React.createElement(Probe));
  const restore = async (nextSession = session, messages: any[] = initial) => {
    const cloned = structuredClone(messages);
    if (mode === "explain" && options.image) cloned[0].imageObjects = [image];
    if (!options.free) await persistFixtureHistory(ownerId, nextSession, buildHistoryMessageRecords(cloned));
    await act(async () => {
      if (mode === "solve") await api.resumeHistorySession(nextSession, cloned, {});
      else await api.resume(nextSession, cloned);
    });
  };
  if (options.resume !== false) await restore();
  if (options.image && mode === "chat") await act(async () => { api.setImages([image]); });
  const messages = () => mode === "explain" ? api.messages : api.conversation;
  const send = (text = question, quote?: QuotedReplyReference) => mode === "chat" ? api.send(text, quote)
    : mode === "solve" ? api.runTurn(text, false, options.image ? [image] : [], { quote }) : api.followUp(text, quote);
  return {
    view, restore, messages, send, get api() { return api; },
    quote: (): QuotedReplyReference => ({
      sessionId: mode === "explain" ? api.quoteSessionId : api.sessionId || api.getActiveSessionId(),
      messageId: mode === "explain" ? api.feedbackMessageId : "msg-answer", ordinal: 1, text: quotedText,
    }),
    stop: () => mode === "solve" ? api.stopSolveGeneration() : api.stop(),
    retry: () => mode === "chat" ? api.retry() : mode === "solve" ? api.retryAssistantReply() : api.followUp(api.followUpInput),
  };
}

function lastRequestText(payload: any): string {
  const content = payload.messages.filter((message: any) => message.role === "user").at(-1).content;
  return typeof content === "string" ? content : content.filter((block: any) => block.type === "text").map((block: any) => block.text).join("\n");
}

function dataFromRequest(payload: any): Record<string, unknown> {
  const content = lastRequestText(payload);
  const inside = content.slice(content.indexOf(APP_NOTE_OPEN) + APP_NOTE_OPEN.length, content.indexOf(APP_NOTE_CLOSE)).trim();
  assert.ok(content.endsWith(`${APP_NOTE_CLOSE}\n\n${question}`));
  assert.equal(payload.messages.some((message: any) => message.role === "system"), false);
  return JSON.parse(inside.slice(inside.lastIndexOf("\n") + 1));
}

for (const mode of ["chat", "solve", "explain"] as const) {
  test(`mounted ${mode}: a canonical admission save failure never submits a quoted task or falls back to a live provider`, async () => {
    const server = remote();
    const app = await harness(mode, { admissionFailure: true });
    try {
      await act(async () => { await app.send(question, app.quote()); });
      assert.equal(server.requests.length, 0);
      assert.equal(server.transport.calls.length, 0, "durable and legacy network boundaries both stay closed before a failed save");
      assert.equal(server.transport.jobs.size, 0);
      assert.equal(app.messages().filter((message: any) => parseQuotedReply(message.displayText || "")).length, 1);
    } finally { app.view.unmount(); server.restore(); }
  });

  for (const hasImage of [false, true]) {
    test(`mounted ${mode} ${hasImage ? "image" : "text"}: accepted quote freezes one readable user turn and sends source data only on explicit send`, async () => {
      const server = remote();
      const app = await harness(mode, { image: hasImage });
      try {
        const original = structuredClone(app.messages());
        const quote = app.quote();
        assert.equal(server.requests.length, 0);
        let sending!: Promise<void>;
        await act(async () => { sending = app.send(question, quote); });
        await waitFor(() => server.channels.length === 1);
        assert.deepEqual(dataFromRequest(server.requests[0]), {
          source: "assistant", answerOrdinal: 1, quotedText,
          sourceSessionId: quote.sessionId, sourceMessageId: quote.messageId,
        });
        const pendingUser = app.messages().find((message: any) => parseQuotedReply(message.displayText || ""));
        assert.ok(pendingUser);
        assert.equal(parseQuotedReply(pendingUser.displayText)?.question, question);
        assert.equal(Object.hasOwn(pendingUser, "quote"), false);
        assert.deepEqual(app.messages().slice(0, original.length), original);
        assert.equal(server.requests[0].messages.some((message: any) => Array.isArray(message.content) && message.content.some((block: any) => block.type === "image")), hasImage);
        if (mode === "chat" && hasImage) assert.deepEqual(app.api.images, [], "explicit quote override consumes the current image draft");
        await act(async () => { await app.send(question, quote); });
        assert.equal(server.requests.length, 1, "busy quote cannot start a second request");
        await act(async () => { server.finish(); await sending; });
        assert.equal(app.messages().filter((message: any) => parseQuotedReply(message.displayText || "")).length, 1);
        assert.equal(app.messages().at(-1).displayText, reply);
      } finally { app.view.unmount(); server.restore(); }
    });
  }

  test(`mounted ${mode}: mismatched session, missing/user source, wrong ordinal and empty question never send`, async () => {
    const server = remote();
    const app = await harness(mode, { image: true });
    try {
      const quote = app.quote();
      const before = structuredClone(app.messages());
      for (const invalid of [
        { ...quote, sessionId: "other" }, { ...quote, messageId: "missing" }, { ...quote, messageId: "msg-question" },
        { ...quote, ordinal: 2 }, { ...quote, text: " " },
      ]) await act(async () => { await app.send(question, invalid); });
      await act(async () => { await app.send(" ", quote); });
      assert.equal(server.requests.length, 0);
      assert.deepEqual(app.messages(), before);
      await app.restore({ ...session, id: "other-session" });
      await act(async () => { await app.send(question, quote); });
      assert.equal(server.requests.length, 0, "a quote from the previous session is never retargeted");
    } finally { app.view.unmount(); server.restore(); }
  });

  test(`mounted ${mode}: explicit Stop suppresses a quoted task, and retry cannot invoke its provider or append the user again`, async () => {
    const server = remote();
    const app = await harness(mode);
    try {
      let sending!: Promise<void>;
      await act(async () => { sending = app.send(question, app.quote()); });
      await waitFor(() => server.channels.length === 1);
      const submitted = app.messages().find((message: any) => parseQuotedReply(message.displayText || ""));
      await act(async () => { app.stop(); await sending; });
      assert.equal(app.messages().at(-1).generationStatus, "incomplete");
      if (mode === "explain") assert.equal(app.api.followUpInput, "", "explicit Stop clears the old quoted draft while preserving its submitted message");
      await waitFor(() => server.transport.calls.some(call => call.path.endsWith("study-reply-cancel")));
      const firstRequest = structuredClone(server.requests[0]);
      await act(async () => { await app.retry(); });
      assert.equal(server.requests.length, 1, "a cancelled original identity never starts a second provider");
      assert.equal(server.channels.length, 1);
      assert.deepEqual(server.requests[0], firstRequest);
      assert.equal(Array.from(server.transport.jobs.values())[0].cancelled, true);
      assert.equal(app.messages().filter((message: any) => message.id === submitted.id).length, 1);
      assert.equal(app.messages().filter((message: any) => parseQuotedReply(message.displayText || "")).length, 1);
      const stoppedMessages = structuredClone(app.messages());
      await act(async () => { server.finish(); });
      assert.deepEqual(app.messages(), stoppedMessages, "late provider completion cannot deliver a cancelled answer");
    } finally { app.view.unmount(); server.restore(); }
  });

  test(`mounted ${mode}: observer disconnect resumes the original quoted user and generation with one provider`, async () => {
    const server = remote();
    const app = await harness(mode);
    try {
      let sending!: Promise<void>;
      await act(async () => { sending = app.send(question, app.quote()); });
      await waitFor(() => server.channels.length === 1);
      const submitted = app.messages().find((message: any) => parseQuotedReply(message.displayText || ""));
      const firstRequest = structuredClone(server.requests[0]);
      const jobId = Array.from(server.transport.jobs.keys())[0];
      await act(async () => { server.emit("Check "); });
      await waitFor(() => String(app.messages().at(-1)?.displayText || "").startsWith("Check"));
      await act(async () => { server.dropObservers(); });
      await waitFor(() => server.transport.calls.filter(call => call.path.includes("study-reply-stream")).length === 2);
      assert.equal(server.requests.length, 1);
      assert.deepEqual(server.requests[0], firstRequest);
      assert.deepEqual(Array.from(server.transport.jobs.keys()), [jobId]);
      assert.equal(Array.from(server.transport.jobs.values())[0].cancelled, false);
      assert.equal(app.messages().filter((message: any) => message.id === submitted.id).length, 1);
      assert.equal(app.messages().filter((message: any) => parseQuotedReply(message.displayText || "")).length, 1);
      await act(async () => { server.finish("the second sign."); await sending; });
      assert.equal(app.messages().at(-1).displayText, reply);
      assert.equal(server.requests.length, 1);
    } finally { app.view.unmount(); server.restore(); }
  });

  test(`mounted ${mode}: completed save failure retries storage with the quoted displayText and no additional provider call`, async () => {
    const server = remote();
    let fail = true;
    const app = await harness(mode, { save: async () => !fail });
    try {
      let sending!: Promise<void>;
      await act(async () => { sending = app.send(question, app.quote()); });
      await waitFor(() => server.channels.length === 1);
      await act(async () => { server.finish(); await sending; });
      const saved = structuredClone(app.messages());
      const submitted = saved.find((message: any) => parseQuotedReply(message.displayText || ""));
      assert.ok(submitted);
      if (mode === "explain") assert.equal(app.api.followUpInput, submitted.displayText);
      fail = false;
      await act(async () => { await app.retry(); });
      assert.equal(server.requests.length, 1);
      assert.deepEqual(app.messages(), saved);
      assert.equal(app.messages().filter((message: any) => parseQuotedReply(message.displayText || "")).length, 1);
    } finally { app.view.unmount(); server.restore(); }
  });
}

test("mounted free explain: quoteSessionId uses existing runtime message IDs without inventing a durable history session", async () => {
  const feedback = JSON.stringify({ verdict: "Compare both signs.", correct: [], missed: ["Second sign"], next: "Compare again", score: { earned: 1, total: 4 } });
  const server = remote(feedback);
  const app = await harness("explain", { free: true, resume: false });
  try {
    await act(async () => { app.api.setProblem(session.problem); app.api.setText(session.explanation); });
    await act(async () => { await app.api.checkExplain(); });
    assert.equal(app.api.sessionId, "");
    assert.match(app.api.quoteSessionId, /^runtime:msg-/);
    assert.match(app.api.feedbackMessageId, /^msg-/);
    const quote = app.quote();
    await act(async () => { await app.send(question, quote); });
    assert.equal(server.requests.length, 2);
    assert.equal(dataFromRequest(server.requests[1]).sourceSessionId, quote.sessionId);
    assert.equal(app.api.sessionId, "");
  } finally { app.view.unmount(); server.restore(); }
});
