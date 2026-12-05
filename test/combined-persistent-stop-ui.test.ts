import test from "node:test";
import assert from "node:assert/strict";
import React, { act } from "react";
import { createServer } from "vite";
import react from "@vitejs/plugin-react";
import { readFile, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { mount } from "./support-dom.ts";
import { encodeSseEvent } from "../shared/sse.ts";
import { buildHistoryMessageRecords } from "../src/history/historyPersistence.ts";
import { persistFixtureHistory, persistFixtureExplainHistory, wrapDurableStudyFetch } from "./support-durable-study.ts";
import { getReplyRecovery, listReplyRecoveries } from "../src/ai/replyRecoveryStorage.ts";
import { readAllHistorySessionsRaw } from "../src/localStudyStorage.ts";

// Real hooks, transport/projector, canonical History and UI; only provider and
// Queue/HTTP are local doubles. No account credential or paid request exists.
// Optional diagnostic overlay executes captured before-source bytes; CI and
// normal runs always load live repository files.
const root = fileURLToPath(new URL("../", import.meta.url));
const cache = await mkdtemp(resolve(tmpdir(), "studywam-stop-ui-test-"));
const frozenRoot = process.env.STUDYWAM_STOP_UI_FROZEN;
const frozenPaths = frozenRoot ? Object.keys(JSON.parse(await readFile(resolve(frozenRoot, "manifest.json"), "utf8"))) as string[] : [];
const lookupRegistryKey = `__stopUiLookupDelivery_${crypto.randomUUID()}`;
const bulkRegistryKey = `${lookupRegistryKey}-bulk-finished`;
type LookupDelivery = { owner: string; entered: boolean; actual?: { state: string; jobId: string }; promise: Promise<void> };
const registry = globalThis as unknown as Record<string, unknown>;
const vite = await createServer({ root, configFile: false, envFile: false, cacheDir: cache, appType: "custom", logLevel: "silent",
  server: { middlewareMode: true, hmr: false, watch: null }, optimizeDeps: { noDiscovery: true, include: [] },
  plugins: [{ name: "stop-ui-before-source-diagnostic", enforce: "pre", resolveId(id, importer) {
    if (id === "../ai/replyRecoveryStorage.ts" && importer && ["solve", "chat", "explain"].some(mode => importer === resolve(root, `src/${mode}/use${mode === "solve" ? "SolveSession" : mode === "chat" ? "ChatThread" : "ExplainSession"}.ts`))) return "\0stop-ui-real-lookup-delivery";
  }, async load(id) {
    if (id === "\0stop-ui-real-lookup-delivery") {
      const actual = JSON.stringify(resolve(root, "src/ai/replyRecoveryStorage.ts"));
      return `import {findStoppedReplyRecovery as actual,stopSessionReplyRecoveries as actualStop} from ${actual};export * from ${actual};export async function findStoppedReplyRecovery(...args){const value=await actual(...args);const barrier=globalThis[${JSON.stringify(lookupRegistryKey)}];if(barrier?.owner===args[0]&&!barrier.entered){barrier.entered=true;barrier.actual=value;await barrier.promise;}return value;}export async function stopSessionReplyRecoveries(...args){const value=await actualStop(...args);const owners=globalThis[${JSON.stringify(bulkRegistryKey)}]??=new Map();owners.set(args[0],(owners.get(args[0])||0)+1);return value;}`;
    }
    const path = frozenPaths.find(path => resolve(root, path) === id.split("?")[0]);
    if (path) return readFile(resolve(frozenRoot!, path), "utf8");
  } }, react()],
});
const { default: useSolve } = await vite.ssrLoadModule("/src/solve/useSolveSession.ts");
const { default: useChat } = await vite.ssrLoadModule("/src/chat/useChatThread.ts");
const { default: useExplain } = await vite.ssrLoadModule("/src/explain/useExplainSession.ts");
const { ChatMessages } = await vite.ssrLoadModule("/src/solve/conversationParts.tsx");
const { ExplainError } = await vite.ssrLoadModule("/src/explain/ExplainFeedbackParts.tsx");
const { default: ExplainPreview } = await vite.ssrLoadModule("/src/explain/ExplainCheckPreview.tsx");
test.after(async () => { delete registry[lookupRegistryKey]; delete registry[bulkRegistryKey]; await vite.close(); await rm(cache, { recursive: true, force: true }); });

type Mode = "solve" | "chat" | "explain";
const noop = () => {};
const initialSession = { id: "stop-ui-session", title: "Signs", subject: "math", problem: "Compare both signs.", explanation: "I compared signs.", feedbackRaw: "Compare both signs.", createdAt: "2026-10-13T00:00:00Z" };
const initialMessages = [{ id: "initial-student", role: "user", displayText: "Compare both signs.", apiContent: "Compare both signs.", imageObjects: [], imageDataUrls: [] },
  { id: "initial-answer", role: "assistant", displayText: "Compare both signs.", apiContent: "Compare both signs.", imageDataUrls: [] }];
const answer = "A fixture completed answer.";
const feedback = JSON.stringify({ verdict: "Check the constant.", correct: ["You identified x."], missed: [], next: "Compare at zero.", score: { earned: 1, total: 2 }, annotations: [] });
const MathText = ({ text }: { text: string }) => React.createElement("span", null, text);
async function ready(condition: () => boolean) {
  for (let n = 0; n < 1000 && !condition(); n++) await act(async () => { await new Promise(resolve => setTimeout(resolve, 4)); });
  assert.ok(condition(), "real observable hook/Queue state must become ready within the bounded setup wait");
}
async function readyAsync(condition: () => Promise<boolean>) {
  for (let n = 0; n < 1000; n++) {
    let matched = false;
    await act(async () => { matched = await condition(); if (!matched) await new Promise(resolve => setTimeout(resolve, 4)); });
    if (matched) return;
  }
  assert.fail("the real persisted acknowledgement must arrive within the bounded setup wait");
}
async function acknowledged(mode: Mode, ownerId: string, generationKey: string) {
  await readyAsync(async () => (await getReplyRecovery(ownerId, generationKey))?.cancelAck === true);
  if (mode === "explain") await ready(() => ((registry[bulkRegistryKey] as Map<string, number> | undefined)?.get(ownerId) || 0) > 0);
}
function remote() {
  const original = globalThis.fetch;
  const providers: Array<{ body: any; channel: ReadableStreamDefaultController<Uint8Array> }> = [];
  let releaseAck!: () => void;
  const ack = new Promise<void>(resolve => { releaseAck = resolve; });
  const queue = wrapDurableStudyFetch(async (_path, init = {}) => {
    const body = JSON.parse(String(init.body));
    return new Response(new ReadableStream<Uint8Array>({ start(channel) {
      providers.push({ body, channel }); channel.enqueue(new TextEncoder().encode(encodeSseEvent("start", { requestId: body.requestKey || "legacy-fixture" })));
    } }), { headers: { "Content-Type": "text/event-stream" } });
  });
  globalThis.fetch = async (input, init = {}) => {
    const response = await queue(input, init);
    if (String(input).includes("study-reply-cancel")) await ack;
    return response;
  };
  const emit = (text: string, index = providers.length - 1) => providers[index].channel.enqueue(new TextEncoder().encode(encodeSseEvent("delta", { text })));
  const finish = (text = answer, index = providers.length - 1) => {
    const { channel } = providers[index];
    channel.enqueue(new TextEncoder().encode(encodeSseEvent("done", { finishReason: "stop", result: { content: [{ type: "text", text }] } })));
    channel.close();
  };
  const fail = (index = providers.length - 1) => { providers[index].channel.enqueue(new TextEncoder().encode(encodeSseEvent("error", { code: "stream_failed", usageRefunded: true }))); providers[index].channel.close(); };
  return { queue, providers, emit, finish, fail, releaseAck, restore() {
    releaseAck(); for (const provider of providers) { try { provider.channel.close(); } catch {} } globalThis.fetch = original;
  } };
}
let ordinal = 0;
async function harness(mode: Mode, options: { persistent?: boolean; firstCheck?: boolean; failCompleted?: boolean; admissionGate?: Promise<void> } = {}) {
  const ownerId = `persistent-stop-ui-fixture-${++ordinal}`;
  const persistent = options.persistent !== false;
  let api: any, failCompleted = options.failCompleted === true;
  let changeOwner!: React.Dispatch<React.SetStateAction<string>>;
  const save = async (session: any, messages: any[]) => {
    if (messages.at(-1)?.role === "assistant" && messages.at(-1)?.generationStatus === "incomplete") await options.admissionGate;
    if (failCompleted && messages.at(-1)?.role === "assistant" && messages.at(-1)?.generationStatus !== "incomplete") return false;
    return persistent ? persistFixtureHistory(ownerId, session, buildHistoryMessageRecords(messages)) : true;
  };
  const deps = { accessToken: "offline-fixture-token", user: { id: ownerId }, historyOwnerId: ownerId, historySessions: [],
    subject: "math", defaultSubject: "math", defaultSolveSubject: "math", problemText: initialSession.problem,
    refreshSession: async () => ({ access_token: "offline-fixture-token" }), clearSession: noop, authSessionMessage: "Expired",
    allFreeMode: true, isAdmin: false, applyUsageResult: noop, onQuotaExhausted: noop, setSubscriptionNotice: noop,
    maxImagesThisTurn: 4, setProblemText: noop, setChatInput: noop, setClassificationEditorEntryId: noop, setStopConfirmAction: noop,
    handleSubjectChange: noop, handleTabChange: noop, canPersistHistory: () => persistent,
    persistHistorySnapshot: async (payload: any) => save(payload.session, payload.messages),
    persistChatHistory: save, persistExplainHistory: async (payload: any) => {
      if (payload.generationStatus === "incomplete" || payload.followUps?.at(-1)?.generationStatus === "incomplete") await options.admissionGate;
      if (failCompleted && (payload.followUps?.at(-1)?.role === "assistant" && !payload.followUps.at(-1).generationStatus || !payload.generationStatus && payload.rawFeedback)) return false;
      return persistent ? persistFixtureExplainHistory(ownerId, payload) : true;
    }, makeSessionId: () => "stop-ui-new-session", confirmStop: (run: () => void) => run(),
    questionQueue: { pendingQuestions: [], doneIds: [], selectedQuestionIds: [], setSelectedQuestionIds: noop, start: noop, reset: noop, markDone: noop },
  };
  function Probe() {
    const [selectedOwner, setOwner] = React.useState(ownerId); changeOwner = setOwner;
    api = (mode === "solve" ? useSolve : mode === "chat" ? useChat : useExplain)({ ...deps, historyOwnerId: selectedOwner, user: { id: selectedOwner } });
    if (mode === "explain" && options.firstCheck && api.checkPreview) return React.createElement(ExplainPreview, {
      preview: api.checkPreview, busy: api.busy, error: api.error, retryable: api.retryable, onRetry: api.checkExplain, onStop: api.stop, MathText,
    });
    if (mode === "explain") return React.createElement(React.Fragment, null,
      options.firstCheck ? null : React.createElement(ChatMessages, { conversation: api.messages, aiBusy: api.busy, MathText, transcriptMode: "explain" }),
      React.createElement(ExplainError, { error: api.error, refunded: api.errorRefunded, retryable: api.retryable, busy: api.busy, onRetry: options.firstCheck ? api.checkExplain : () => api.followUp(api.followUpInput) }));
    return React.createElement(ChatMessages, { conversation: api.conversation, aiBusy: mode === "solve" ? api.aiBusy : api.busy,
      apiError: mode === "solve" ? api.apiError : api.error, retryContext: api.retryContext, onRetry: mode === "solve" ? api.retryAssistantReply : api.retry, MathText, transcriptMode: mode });
  }
  const view = await mount(() => React.createElement(Probe));
  const restore = async (session = initialSession, messages: any[] = initialMessages) => {
    if (persistent) await persistFixtureHistory(ownerId, session, buildHistoryMessageRecords(messages));
    await act(async () => { if (mode === "solve") await api.resumeHistorySession(session, structuredClone(messages), {}); else await api.resume(session, structuredClone(messages)); });
  };
  if (options.firstCheck) await act(async () => { api.setProblem(initialSession.problem); api.setText(initialSession.explanation); });
  else await restore();
  const send = (text = "Why do we need both?", quoted = false): Promise<unknown> => {
    const quote = quoted ? { sessionId: mode === "explain" ? api.quoteSessionId : mode === "chat" ? api.sessionId : api.getActiveSessionId(), messageId: mode === "explain" ? api.feedbackMessageId : "initial-answer", ordinal: 1, text: "Compare both signs." } : undefined;
    return options.firstCheck ? api.checkExplain() : mode === "solve" ? api.runTurn(text, false, [], { quote }) : mode === "chat" ? api.send(text, quote) : api.followUp(text, quote);
  };
  return { ownerId, view, restore, send, get api() { return api; }, setFailCompleted(value: boolean) { failCompleted = value; },
    resumePending: (session: typeof initialSession, messages: any[]) => mode === "solve" ? api.resumeHistorySession(session, structuredClone(messages), {}) : api.resume(session, structuredClone(messages)),
    switchOwner: async () => { await act(async () => { changeOwner(`${ownerId}-other-account`); }); },
    stop: () => mode === "solve" ? api.stopSolveGeneration() : api.stop(), busy: () => mode === "solve" ? api.aiBusy : api.busy,
    error: () => mode === "solve" ? api.apiError : api.error,
    retry: () => mode === "solve" ? api.retryAssistantReply() : mode === "chat" ? api.retry() : options.firstCheck ? api.checkExplain() : api.followUp(api.followUpInput),
    retryButtons: () => view.container.querySelectorAll(".msc-ai-error button,.msc-session-footer .msc-session-primary"),
  };
}

function delayLookup(owner: string) {
  let release!: () => void;
  const promise = new Promise<void>(resolve => { release = resolve; });
  const barrier: LookupDelivery = { owner, entered: false, promise }; registry[lookupRegistryKey] = barrier;
  return { barrier, release, clear() { release(); delete registry[lookupRegistryKey]; } };
}

async function stoppedApp(mode: Mode) {
  const server = remote(), app = await harness(mode);
  try {
    const { pending } = await start(app, server);
    await act(async () => { server.emit("A stopped source prefix."); });
    await ready(() => /stopped source prefix/.test(app.view.container.textContent || ""));
    const record = (await listReplyRecoveries(app.ownerId))[0]; assert.ok(record);
    await act(async () => { app.stop(); }); server.releaseAck();
    await acknowledged(mode, app.ownerId, record.generationKey);
    await act(async () => { await pending; }); server.finish();
    const saved = (await readAllHistorySessionsRaw(app.ownerId)).find(session => session.id === record.sessionId)!;
    return { server, app, record, saved };
  } catch (error) { app.view.unmount(); server.restore(); throw error; }
}

for (const mode of ["solve", "chat", "explain"] as const) {
  test(`persistent ${mode} queued Stop: admission has not reached any provider and the exact history remains terminal`, async () => {
    let releaseAdmission!: () => void;
    const admissionGate = new Promise<void>(resolve => { releaseAdmission = resolve; });
    const server = remote(), app = await harness(mode, { admissionGate });
    try {
      let pending!: Promise<unknown>;
      await act(async () => { pending = app.send(); void pending.catch(() => {}); });
      await ready(() => app.busy()); await act(async () => { app.stop(); });
      await ready(() => server.queue.calls.some(call => call.path.includes("study-reply-cancel")));
      releaseAdmission(); server.releaseAck(); await act(async () => { await pending; });
      assert.equal(server.providers.length, 0);
      assert.equal(server.queue.calls.filter(call => call.path.includes("study-reply-submit")).length, 0);
      assert.equal(app.retryButtons().length, 0);
      const record = (await listReplyRecoveries(app.ownerId))[0]; assert.equal(record?.state, "stopped");
      await acknowledged(mode, app.ownerId, record.generationKey);
      const saved = (await readAllHistorySessionsRaw(app.ownerId)).find(session => session.id === record.sessionId)!;
      await app.restore(saved as typeof initialSession, saved.messages as any[]);
      assert.equal(app.retryButtons().length, 0);
    } finally { releaseAdmission(); app.view.unmount(); server.restore(); }
  });
  for (const boundary of ["same-session-new-failure", "navigation", "account"] as const) {
    test(`persistent ${mode} stopped lookup: late actual IDB delivery cannot overwrite ${boundary}`, async () => {
      const { server, app, record, saved } = await stoppedApp(mode), delayed = delayLookup(app.ownerId);
      let restoring!: Promise<unknown>;
      try {
        await act(async () => { restoring = app.resumePending(saved as typeof initialSession, saved.messages as any[]); void restoring.catch(() => {}); });
        await ready(() => delayed.barrier.entered);
        assert.equal(delayed.barrier.actual?.state, "stopped");
        assert.equal(delayed.barrier.actual?.jobId, record.jobId, "the delayed value comes from the real original IDB record");
        assert.equal(app.retryButtons().length, 0, "an unconfirmed stopped lookup cannot flash generation Retry");
        if (boundary === "same-session-new-failure") {
          await act(async () => { void app.send("A distinct new failing question.").catch(() => {}); });
          await ready(() => server.providers.length === 2 && (server.queue.jobs.get(server.providers[1].body.jobId)?.observers.size || 0) > 0);
          await act(async () => { server.fail(); });
          await ready(() => !app.busy() && Boolean(app.error()));
          if (mode !== "explain") assert.equal(app.retryButtons().length, 1, "the new failure retains its legitimate explicit Retry");
        } else if (boundary === "navigation") await app.restore({ ...initialSession, id: "lookup-other-session" }, initialMessages);
        else await app.switchOwner();
        const before = app.error(), buttons = app.retryButtons().length;
        delayed.release(); await act(async () => { await restoring; });
        assert.equal(app.error(), before, "old stopped receipt cannot overwrite current error/status");
        assert.equal(app.retryButtons().length, buttons, "old stopped receipt cannot clear a newer Retry");
        assert.equal(server.providers.length, boundary === "same-session-new-failure" ? 2 : 1);
      } finally { delayed.clear(); app.view.unmount(); server.restore(); await restoring?.catch(() => {}); }
    });
  }
}
async function start(app: Awaited<ReturnType<typeof harness>>, server: ReturnType<typeof remote>, quoted = false) {
  let pending!: Promise<unknown>;
  await act(async () => { pending = app.send(undefined, quoted); void pending.catch(() => {}); });
  await ready(() => server.providers.length > 0 && [...server.queue.jobs.values()].some(job => job.observers.size > 0));
  return { pending };
}

for (const mode of ["solve", "chat", "explain"] as const) {
  test(`persistent ${mode} Stop: pending ACK, settled partial and resumed exact tombstone expose no generation Retry`, async () => {
    const server = remote(), app = await harness(mode);
    try {
      const { pending } = await start(app, server, true);
      await act(async () => { server.emit("A preserved partial prefix."); });
      await ready(() => /preserved partial/.test(app.view.container.textContent || ""));
      const record = (await listReplyRecoveries(app.ownerId))[0]; assert.ok(record);
      await act(async () => { app.stop(); });
      await ready(() => server.queue.calls.some(call => call.path.includes("study-reply-cancel")) && !app.busy());
      assert.equal(app.retryButtons().length, 0, "a pending Stop receipt is never generation consent");
      assert.match(app.view.container.textContent || "", /preserved partial/, "the delivered prefix remains visible after Stop");
      assert.equal((await getReplyRecovery(app.ownerId, record.generationKey))?.state, "stopped");
      server.releaseAck(); await act(async () => { await pending; });
      await acknowledged(mode, app.ownerId, record.generationKey);
      assert.equal(app.retryButtons().length, 0, "a saved Stop checkpoint must not restore generation Retry");
      const saved = (await readAllHistorySessionsRaw(app.ownerId)).find(session => session.id === record.sessionId)!;
      await app.restore(saved as typeof initialSession, saved.messages as any[]);
      await ready(() => !app.busy());
      assert.equal(app.retryButtons().length, 0, "reopening the exact stopped student turn must keep the terminal UI");
      server.finish();
      await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
      assert.equal(server.providers.length, 1);
      await act(async () => { void app.send("A fresh explicit question.").catch(() => {}); });
      await ready(() => server.providers.length === 2);
      const users = server.providers[1].body.messages.filter((message: any) => message.role === "user");
      assert.equal(users.at(-1).content, "A fresh explicit question.", "new user intent cannot reuse the previous quote/question");
      assert.notEqual(server.providers[1].body.jobId, server.providers[0].body.jobId);
    } finally { app.view.unmount(); server.restore(); }
  });
  test(`persistent ${mode} Stop: a late ACK cannot overwrite another selected session`, async () => {
    const server = remote(), app = await harness(mode);
    try {
      await start(app, server);
      const record = (await listReplyRecoveries(app.ownerId))[0]; assert.ok(record);
      await act(async () => { app.stop(); });
      await ready(() => server.queue.calls.some(call => call.path.includes("study-reply-cancel")) && !app.busy());
      await app.restore({ ...initialSession, id: "other-stop-ui-session", problem: "Different session" }, initialMessages);
      const before = app.error(); server.releaseAck();
      await acknowledged(mode, app.ownerId, record.generationKey);
      assert.equal(app.error(), before);
      assert.equal(server.providers.length, 1);
    } finally { app.view.unmount(); server.restore(); }
  });
  test(`persistent ${mode}: completed save-only Retry retains its UI and adds zero model/admission calls`, async () => {
    const server = remote(), app = await harness(mode, { firstCheck: mode === "explain" });
    try {
      const { pending } = await start(app, server);
      app.setFailCompleted(true); server.finish(mode === "explain" ? feedback : answer); await act(async () => { await pending; });
      assert.equal(app.retryButtons().length, 1);
      const submissions = server.queue.calls.filter(call => call.path.includes("study-reply-submit")).length;
      app.setFailCompleted(false); await act(async () => { await app.retry(); });
      assert.equal(server.providers.length, 1);
      assert.equal(server.queue.calls.filter(call => call.path.includes("study-reply-submit")).length, submissions);
      assert.equal(app.error(), "");
    } finally { app.view.unmount(); server.restore(); }
  });
}
test("persistent Explain first check: its actual preview footer has no Retry after Stop and keeps visible partial feedback", async () => {
  const server = remote(), app = await harness("explain", { firstCheck: true });
  try {
    const { pending } = await start(app, server);
    const record = (await listReplyRecoveries(app.ownerId))[0]; assert.ok(record);
    await act(async () => { server.emit('{"verdict":"A preserved first-check verdict.","correct":['); });
    await ready(() => /preserved first-check verdict/.test(app.view.container.textContent || ""));
    await act(async () => { app.stop(); });
    await ready(() => !app.busy());
    assert.equal(app.retryButtons().length, 0, "first-check footer cannot advertise a cancelled task as Retry");
    assert.match(app.view.container.textContent || "", /preserved first-check verdict/);
    server.releaseAck(); await act(async () => { await pending; });
    await acknowledged("explain", app.ownerId, record.generationKey);
    server.finish(feedback);
    assert.equal(server.providers.length, 1);
  } finally { app.view.unmount(); server.restore(); }
});

for (const mode of ["solve", "chat", "explain"] as const) {
  test(`legacy ${mode} without History: Stop retains the foreground contract and never admits/cancels a durable job`, async () => {
    const server = remote(), app = await harness(mode, { persistent: false });
    try {
      let pending!: Promise<unknown>;
      await act(async () => { pending = app.send(); void pending.catch(() => {}); });
      await ready(() => server.providers.length === 1);
      await act(async () => { app.stop(); await pending; });
      assert.equal(server.queue.jobs.size, 0);
      assert.equal(server.queue.calls.filter(call => /study-reply-(submit|cancel)/.test(call.path)).length, 0);
      assert.deepEqual(await listReplyRecoveries(app.ownerId), []);
      if (mode === "solve") assert.equal(app.retryButtons().length, 1, "legacy foreground Solve retains its existing retry contract");
    } finally { app.view.unmount(); server.restore(); }
  });
}
