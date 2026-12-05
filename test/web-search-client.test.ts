import test from "node:test";
import assert from "node:assert/strict";
import React, { act } from "react";
import { createServer } from "vite";
import { window, mount } from "./support-dom.ts";
import { askClaude, type StudyMode } from "../src/ai/studyApi.ts";
import { encodeSseEvent } from "../shared/sse.ts";
import { canonicalSession, validateConversation } from "../shared/conversationCloud.ts";
import { buildConversationDocument } from "../src/cloud/conversationSync.ts";
import { attachConversationSearchMetadata, matchingConversationSearchMetadata } from "../shared/conversationSearchMetadata.ts";
import { validateConversation as frozenValidateConversation } from "./fixtures/pre-notebook-study-conversation.ts";
import { bindSearchOwner, currentSearchChoice, setSearchChoice, setSearchAvailability, searchAvailableForUsage, searchForTurn } from "../src/search/searchPreference.ts";
import { answerSearchMetadata, mergeSearchUpdate, withSearchMetadata } from "../src/search/searchMetadata.ts";
import { buildHistoryMessageRecords } from "../src/history/historyPersistence.ts";
import { restoreHistoryMessages } from "../src/history/historyRestoration.ts";
import { buildExplainHistoryMessages } from "../src/explain/explainHistory.ts";
import { normalizeMessage } from "../src/ui/workingLineModel.ts";
import { statusPhraseFor } from "../src/ui/statusPhrases.ts";
import { persistFixtureHistory, wrapDurableStudyFetch } from "./support-durable-study.ts";

Object.defineProperty(globalThis, "localStorage", { value: window.localStorage, configurable: true });
const source = { title: "Official exam schedule", url: "https://www.cambridgeinternational.org/exam-schedule", site: "www.cambridgeinternational.org" };
const hostileSource = { ...source, title: "<b>Official exam schedule</b>", site: "forged", snippet: "private search excerpt", raw: "full page" };
const unsafeSource = { title: "Unsafe", url: "javascript:alert(1)", site: "forged" };
const messages = [{ role: "user", content: "Which official exam schedule should I check?" }];
const imageMessages = [{ role: "user", content: [{ type: "image", source: { type: "base64", media_type: "image/png", data: "AQID" } }, { type: "text", text: "Check the timetable" }] }];

test("search stays off until fresh entitled availability; preferences are account isolated", () => {
  localStorage.clear(); bindSearchOwner(null); bindSearchOwner("search-a");
  assert.equal(currentSearchChoice(), false);
  setSearchChoice(true); assert.equal(currentSearchChoice(), false, "hidden choices cannot be activated");
  setSearchAvailability("search-a", true); setSearchChoice(true);
  assert.equal(currentSearchChoice(), true);
  bindSearchOwner("search-b"); assert.equal(currentSearchChoice(), false);
  setSearchAvailability("search-a", true); assert.equal(currentSearchChoice(), false, "stale account response is ignored");
  setSearchAvailability("search-b", true); assert.equal(currentSearchChoice(), false);
  bindSearchOwner("search-a"); assert.equal(currentSearchChoice(), false, "cached selection does not grant availability");
  setSearchAvailability("search-a", true); assert.equal(currentSearchChoice(), true);
  setSearchAvailability("search-a", false); assert.equal(currentSearchChoice(), false);
  bindSearchOwner(null); assert.equal(currentSearchChoice(), false);
});

test("fresh usage enables Plus and higher only; missing, free and malformed flags stay off", () => {
  for (const plan of ["plus", "pro", "max", "lifetime", "developer"]) assert.equal(searchAvailableForUsage({ webSearchEnabled: true, effectivePlanKey: plan }), true);
  for (const value of [null, {}, { effectivePlanKey: "max" }, { webSearchEnabled: true, effectivePlanKey: "free" }, { webSearchEnabled: "true", effectivePlanKey: "plus" }]) assert.equal(searchAvailableForUsage(value), false);
});

test("retry choice is frozen on the last student message; old turns never adopt today's choice", () => {
  bindSearchOwner("search-retry"); setSearchAvailability("search-retry", true); setSearchChoice(true);
  const frozen = [{ role: "user", webSearch: currentSearchChoice() }, { role: "assistant" }];
  setSearchChoice(false); assert.equal(searchForTurn(frozen), true);
  assert.equal(searchForTurn([{ role: "user", webSearch: true }, { role: "user", webSearch: false }]), false);
  setSearchChoice(true); assert.equal(searchForTurn([{ role: "user" }]), false);
  setSearchAvailability("search-retry", false);
  assert.equal(currentSearchChoice(), false, "revoking capability blocks new sends");
  assert.equal(searchForTurn(frozen), true, "revocation cannot change an existing retry identity or body");
  bindSearchOwner(null);
});

test("false and absent search choices preserve the previous request body; true is the only wire value", async () => {
  const bodies: Record<string, unknown>[] = [];
  for (const webSearch of [undefined, false, true]) await askClaude(messages, "general", "chat" as StudyMode, "offline", "default", {
    webSearch, fetchImpl: async (_path, init) => { bodies.push(JSON.parse(String(init?.body))); return Response.json({ text: "Check official guidance." }); },
  });
  assert.deepEqual(bodies[0], bodies[1]);
  assert.equal(Object.hasOwn(bodies[0], "webSearch"), false);
  assert.equal(bodies[2].webSearch, true);
  const { webSearch: _choice, ...enabledBody } = bodies[2]; assert.deepEqual(enabledBody, bodies[0]);
});

test("batch and structured first Explain checks never send search even if a caller requests it", async () => {
  for (const [mode, options] of [["batch_check", {}], ["explain", { timingStructured: true }]] as const) {
    let body: Record<string, unknown> = {};
    await askClaude(messages, "math", mode, "offline", "default", { ...options, webSearch: true,
      fetchImpl: async (_path, init) => { body = JSON.parse(String(init?.body)); return Response.json({ text: "Synthetic feedback." }); } });
    assert.equal(Object.hasOwn(body, "webSearch"), false);
  }
});

for (const delivery of ["json", "sse", "image-queue", "image-stream"] as const) test(`search sources never reach the student across ${delivery} delivery; only the status does`, async () => {
  let jobId = "";
  const updates: unknown[] = [];
  const payloads: Record<string, unknown>[] = [];
  const response = { text: "Check official guidance.", searchSources: [hostileSource, unsafeSource], searchStatus: "unavailable" };
  const fetchImpl: typeof fetch = async (path, init) => {
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    if (body) payloads.push(body);
    if (delivery === "json") return Response.json(response);
    if (delivery.startsWith("image") && init?.method === "POST") {
      jobId = body.jobId; return Response.json({ jobId, status: "queued", transport: delivery === "image-queue" ? "queue" : "stream" });
    }
    if (String(path).includes("study-reply-status")) return Response.json(delivery === "image-queue"
      ? { jobId, status: "succeeded", response: { statusCode: 200, body: JSON.stringify(response) } }
      : { jobId, status: "queued", transport: "stream" });
    const wire = encodeSseEvent("start", { requestId: jobId || "search-synthetic" })
      + encodeSseEvent("search", { status: "searching" })
      + encodeSseEvent("search", { sources: [hostileSource, unsafeSource], status: "unavailable" })
      + encodeSseEvent("delta", { text: response.text })
      + encodeSseEvent("done", { finishReason: "stop", ...(jobId ? { result: response } : {}) });
    return new Response(wire, { headers: { "Content-Type": "text/event-stream" } });
  };
  const result = await askClaude(delivery.startsWith("image") ? imageMessages : messages, "general", "chat" as StudyMode, "offline", "default", {
    webSearch: true, onSearch: update => updates.push(update), onReply: () => {}, fetchImpl,
  });
  // Sources from an older server are dropped: only the status survives, and a found result reads as "searched".
  assert.equal((result as { searchSources?: unknown }).searchSources, undefined); assert.equal(result.searchStatus, "searched");
  assert.doesNotMatch(JSON.stringify({ result, updates }), /cambridgeinternational|https?:|Official exam schedule/);
  assert.ok(payloads.every(payload => payload.webSearch === true));
  assert.doesNotMatch(JSON.stringify(result), /private search excerpt|full page|javascript:/);
  assert.doesNotMatch(JSON.stringify(updates), /private search excerpt|full page|javascript:/);
  if (delivery.includes("stream") || delivery === "sse") assert.equal((updates[0] as { status: string }).status, "searching");
});

test("history, cloud documents, restored turns and Explain follow-ups keep only the search status; old sources read as searched", async () => {
  const input = [{ id: "msg-search-user", role: "user", displayText: "Question", webSearch: true },
    { id: "msg-search-answer", role: "assistant", displayText: "Check official guidance.", searchSources: [hostileSource, unsafeSource], searchStatus: "limit_reached" }];
  const records = buildHistoryMessageRecords(input);
  assert.equal(records[0].webSearch, true); assert.equal((records[1] as { searchSources?: unknown }).searchSources, undefined); assert.equal(records[1].searchStatus, "searched");
  const session = { id: "search-history", messages: records };
  const canonical = canonicalSession(session);
  validateConversation({ schemaVersion: 1, imageMode: "text", session: canonical, assets: [] });
  const built = await buildConversationDocument(session, false, async () => null);
  frozenValidateConversation(built.document);
  assert.equal(canonical.messages[1].searchSources, undefined, "frozen P4 bytes cannot contain new search fields");
  assert.deepEqual(built.searchMetadata?.entries[1].searchSources, [] as never[]);
  const cloudSession = attachConversationSearchMetadata(built.document.session, await matchingConversationSearchMetadata(built.searchMetadata, built.document.session, true));
  const restored = await restoreHistoryMessages(cloudSession, { getImage: async () => null, readImage: async () => { throw new Error("no image required"); } });
  assert.equal(restored[0].webSearch, true); assert.equal(restored[1].searchStatus, "searched");
  assert.equal(normalizeMessage(restored[1]).searchStatus, "searched");
  const explain = buildExplainHistoryMessages({ question: "Question", explanation: "Student explanation", feedback: "Check guidance.", followUps: restored as any });
  assert.equal(explain.at(-2)?.webSearch, true); assert.equal(explain.at(-1)?.searchStatus, "searched");
  assert.doesNotMatch(JSON.stringify({ records, canonical, built, restored, explain }), /private search excerpt|full page|javascript:|cambridgeinternational|Official exam schedule/);
});

test("live searching status never becomes durable history and student messages cannot gain source metadata", () => {
  assert.deepEqual(answerSearchMetadata({ searchStatus: "searching" }), {});
  const records = buildHistoryMessageRecords([{ role: "user", displayText: "Question", searchSources: [source], searchStatus: "unavailable" },
    { role: "assistant", displayText: "Answer", searchStatus: "searching", webSearch: true }]);
  assert.equal((records[0] as { searchSources?: unknown }).searchSources, undefined); assert.equal(records[0].searchStatus, undefined);
  assert.equal(records[1].searchStatus, undefined); assert.equal(records[1].webSearch, undefined);
  assert.deepEqual(mergeSearchUpdate({ searchStatus: "searched" }, { status: "no_results" }), { searchStatus: "searched" }, "A later miss does not undo a found result");
  assert.match(statusPhraseFor("chat", "searching"), /查资料|Checking sources/);
});

test("closed search leaves local, restored and cloud message shapes unchanged", async () => {
  const legacy = [{ id: "closed-user", role: "user", displayText: "Question" }, { id: "closed-answer", role: "assistant", displayText: "Answer" }];
  const closed = legacy.map(message => ({ ...message, webSearch: false, searchSources: [], searchStatus: "searching" }));
  const records = buildHistoryMessageRecords(legacy);
  assert.deepEqual(buildHistoryMessageRecords(closed), records);
  assert.deepEqual(canonicalSession({ id: "closed-history", messages: closed }), canonicalSession({ id: "closed-history", messages: legacy }));
  const options = { getImage: async () => null, readImage: async () => { throw new Error("no image required"); } };
  assert.deepEqual(await restoreHistoryMessages({ id: "closed-history", messages: closed }, options), await restoreHistoryMessages({ id: "closed-history", messages: legacy }, options));
});

test("a later successful search turns a first failure into searched, in live messages and durable history", () => {
  const failed = mergeSearchUpdate({}, { status: "no_results" });
  const searching = mergeSearchUpdate(failed, { status: "searching" });
  assert.equal(searching.searchStatus, "no_results");
  const successful = mergeSearchUpdate(searching, { status: "searched" });
  assert.deepEqual(successful, { searchStatus: "searched" });
  const message = withSearchMetadata({ id: "search-recovered", role: "assistant", displayText: "Answer", searchStatus: "no_results", searchSources: [source] }, successful);
  assert.equal(message.searchStatus, "searched"); assert.equal((message as { searchSources?: unknown }).searchSources, undefined);
  assert.equal(buildHistoryMessageRecords([message])[0].searchStatus, "searched");
});

const vite = await createServer({ server: { middlewareMode: true, hmr: false }, appType: "custom", logLevel: "silent" });
const { default: SearchToggle } = await vite.ssrLoadModule("/src/search/SearchToggle.tsx");
const { default: Transcript } = await vite.ssrLoadModule("/src/ui/WorkingLineTranscript.tsx");
const { default: StatusPhrase } = await vite.ssrLoadModule("/src/ui/StatusPhrase.tsx");
const { default: useChat } = await vite.ssrLoadModule("/src/chat/useChatThread.ts");
const preference = await vite.ssrLoadModule("/src/search/searchPreference.ts");
test.after(() => vite.close());

test("search switch is hidden until enabled, supports accessible toggling and follows account changes", async () => {
  preference.bindSearchOwner("ui-search-owner");
  const view = await mount(() => React.createElement(SearchToggle));
  try {
    assert.equal(view.findAll("button").length, 0);
    await act(async () => preference.setSearchAvailability("ui-search-owner", true));
    assert.equal(view.find('[role="switch"]').getAttribute("aria-checked"), "false");
    await view.click('[role="switch"]');
    assert.equal(view.find('[role="switch"]').getAttribute("aria-checked"), "true");
    await act(async () => preference.bindSearchOwner("ui-search-other"));
    assert.equal(view.findAll("button").length, 0);
  } finally { view.unmount(); preference.bindSearchOwner(null); }
});

test("a transcript reply shows only an unlinked \"Searched the web\" label, never a source, and reduced motion removes the animation", async () => {
  const previous = window.matchMedia;
  window.matchMedia = (() => ({ matches: true, addEventListener() {}, removeEventListener() {} })) as any;
  const sourceMessages = [
    { id: "ui-user-a", role: "user", displayText: "Question one" },
    { id: "ui-answer-a", role: "assistant", displayText: "Reply one", searchSources: [hostileSource, unsafeSource] },
    { id: "ui-user-b", role: "user", displayText: "Question two" },
    { id: "ui-answer-b", role: "assistant", displayText: "Reply two", searchSources: [source], searchStatus: "unavailable" },
  ];
  const view = await mount(() => React.createElement(Transcript, { messages: sourceMessages, mode: "chat",
    MathText: ({ text }: { text: string }) => React.createElement("p", null, text) }));
  try {
    assert.equal(view.findAll(".msc-search-sources a").length, 0); assert.doesNotMatch(view.html(), /href=|cambridgeinternational|Official exam schedule/);
    assert.equal(view.findAll(".msc-search-searched").length, 2);
    assert.match(view.find(".msc-search-searched").textContent || "", /已搜索网页|Searched the web/);
    assert.equal(view.findAll(".msc-search-enter").length, 0);
    assert.doesNotMatch(view.html(), /private search excerpt|full page|javascript:/);
  } finally { view.unmount(); window.matchMedia = previous; }
});

test("observed searching phase bypasses the generic waiting delay", async () => {
  const view = await mount(() => React.createElement(StatusPhrase, { pool: "chat", phase: "searching", startAfterMs: 60_000 }));
  try { assert.match(view.html(), /查资料|Checking sources/); }
  finally { view.unmount(); }
});

test("an empty assistant does not duplicate the pending searching status inline", async () => {
  const view = await mount(() => React.createElement(Transcript, { messages: [
    { role: "user", displayText: "Question" }, { role: "assistant", displayText: "", searchStatus: "searching" },
  ], mode: "chat", MathText: ({ text }: { text: string }) => React.createElement("p", null, text) }));
  try { assert.equal(view.findAll('.msc-search-sources [role="status"]').length, 0); }
  finally { view.unmount(); }
});

async function waitForHook(condition: () => boolean) {
  for (let n = 0; n < 1500 && !condition(); n++) await act(async () => { await new Promise(resolve => setTimeout(resolve, 2)); });
  assert.ok(condition(), "expected the actual durable observer/hook state within 3s");
}

/** The Queue double has no billing ledger. Its explicit terminal proof is
 * not_required; a transport interruption alone never grants a new attempt. */
function searchDurableFixture(provider: typeof fetch) {
  const transport = wrapDurableStudyFetch(provider);
  const fetchImpl: typeof fetch = async (input, init) => {
    const response = await transport(input, init);
    if (String(input).includes("/study-reply-status?") && response.ok) {
      const status = await response.json();
      return Response.json({ ...status, executionStatus: status.status,
        ...(status.status === "failed" ? { billingStatus: "not_required" } : {}) });
    }
    return response;
  };
  return { transport, fetchImpl };
}

test("chat retry retains the sent search choice after the switch changes and persists only the search status", async () => {
  preference.bindSearchOwner("hook-search-owner"); preference.setSearchAvailability("hook-search-owner", true); preference.setSearchChoice(true);
  const previousFetch = globalThis.fetch;
  const previousConfirm = window.confirm;
  let confirmations = 0;
  window.confirm = () => { confirmations++; return true; };
  const bodies: Record<string, unknown>[] = [];
  const saved: any[][] = [];
  const server = searchDurableFixture(async (_path, init) => {
    bodies.push(JSON.parse(String(init?.body)));
    if (bodies.length === 1) throw new Error("synthetic network interruption");
    return Response.json({ text: "Check official guidance.", searchSources: [hostileSource], searchStatus: "no_results" });
  });
  globalThis.fetch = server.fetchImpl;
  let thread: any;
  const Harness = () => { thread = useChat({ accessToken: "offline", refreshSession: async () => ({ accessToken: "offline" }), clearSession() {},
    historyOwnerId: "hook-search-owner", authSessionMessage: "Offline session", applyUsageResult() {}, makeSessionId: () => "hook-search-session",
    persistChatHistory: async (session: any, messages: any[]) => { saved.push(messages); return persistFixtureHistory("hook-search-owner", session, buildHistoryMessageRecords(messages)); } }); return null; };
  const view = await mount(() => React.createElement(Harness));
  try {
    await act(async () => thread.setInput("Check the official schedule"));
    await act(async () => thread.send());
    assert.ok(thread.retryContext);
    preference.setSearchChoice(false);
    preference.setSearchAvailability("hook-search-owner", false);
    await act(async () => thread.retry());
    assert.deepEqual(bodies.map(body => body.webSearch), [true, true]);
    assert.equal(confirmations, 1, "only the explicit retry confirms one new execution");
    const admissions = server.transport.calls.filter(call => call.path.endsWith("/study-reply-submit"));
    assert.equal(admissions.length, 2);
    assert.notEqual(admissions[0].body?.jobId, admissions[1].body?.jobId);
    const { jobId: _firstJob, ...firstBody } = admissions[0].body!;
    const { jobId: _secondJob, ...secondBody } = admissions[1].body!;
    assert.deepEqual(secondBody, firstBody, "retry keeps the exact original request and search choice");
    assert.ok([...server.transport.jobs.values()].every(job => job.providerCalls === 1));
    assert.equal(thread.conversation[0].webSearch, true);
    assert.equal(thread.conversation.at(-1).searchStatus, "searched"); assert.equal(thread.conversation.at(-1).searchSources, undefined);
    assert.equal(saved.at(-1)?.at(-1).searchStatus, "searched"); assert.equal(saved.at(-1)?.at(-1).searchSources, undefined);
  } finally { view.unmount(); globalThis.fetch = previousFetch; window.confirm = previousConfirm; preference.bindSearchOwner(null); }
});

test("explicit Stop keeps its searched status and cannot regenerate; a new question has its own search status", async () => {
  preference.bindSearchOwner("hook-search-stop"); preference.setSearchAvailability("hook-search-stop", true); preference.setSearchChoice(true);
  const previousFetch = globalThis.fetch;
  let calls = 0;
  let channel!: ReadableStreamDefaultController<Uint8Array>;
  const server = searchDurableFixture(async () => {
    calls += 1;
    if (calls > 1) return Response.json({ text: "New reply without online references." });
    return new Response(new ReadableStream<Uint8Array>({ start(controller) {
      channel = controller;
      channel.enqueue(new TextEncoder().encode(encodeSseEvent("start", { requestId: "held-search" })));
    } }), { headers: { "Content-Type": "text/event-stream" } });
  });
  globalThis.fetch = server.fetchImpl;
  let thread: any;
  const saved: any[][] = [];
  const Harness = () => { thread = useChat({ accessToken: "offline", refreshSession: async () => ({ accessToken: "offline" }), clearSession() {},
    historyOwnerId: "hook-search-stop", authSessionMessage: "Offline session", applyUsageResult() {}, makeSessionId: () => "hook-stop-session",
    persistChatHistory: async (session: any, messages: any[]) => { saved.push(messages); return persistFixtureHistory("hook-search-stop", session, buildHistoryMessageRecords(messages)); } }); return null; };
  const view = await mount(() => React.createElement(Harness));
  let sending: Promise<void> | undefined;
  try {
    await act(async () => thread.setInput("Check the official schedule"));
    await act(async () => { sending = thread.send(); });
    await waitForHook(() => Boolean(channel) && [...server.transport.jobs.values()].some(job => job.observers.size === 1));
    await act(async () => { channel.enqueue(new TextEncoder().encode(encodeSseEvent("search", { status: "searched" }) + encodeSseEvent("delta", { text: "Partial official info." }))); });
    await waitForHook(() => thread.conversation.at(-1)?.searchStatus === "searched");
    await act(async () => { thread.stop(); await sending; });
    assert.equal(saved.at(-1)?.at(-1).searchStatus, "searched");
    assert.equal(thread.retryContext, null, "Stop is a persistent tombstone rather than retry consent");
    await act(async () => thread.retry());
    assert.equal(calls, 1);
    assert.equal(server.transport.jobs.size, 1);
    assert.equal(thread.conversation.at(-1).searchStatus, "searched");
    preference.setSearchChoice(false);
    await act(async () => { thread.setInput("A separate question without search"); });
    await act(async () => thread.send());
    assert.equal(thread.conversation.at(-1).searchStatus, undefined);
    assert.equal(saved.at(-1)?.at(-1).searchStatus, undefined);
    assert.equal(saved.at(-1)?.[1].searchStatus, "searched", "the new answer cannot clear the old stopped answer's status");
    assert.equal(calls, 2);
    assert.equal(server.transport.jobs.size, 2);
    assert.ok([...server.transport.jobs.values()].every(job => job.providerCalls === 1));
  } finally { try { channel?.close(); } catch {} view.unmount(); globalThis.fetch = previousFetch; preference.bindSearchOwner(null); }
});

test("a preface followed by a tool call shows searching inline, then the searched label once results are found", async () => {
  preference.bindSearchOwner("hook-search-preface"); preference.setSearchAvailability("hook-search-preface", true); preference.setSearchChoice(true);
  const previousFetch = globalThis.fetch;
  let channel!: ReadableStreamDefaultController<Uint8Array>;
  const emit = (event: string, data: unknown) => channel.enqueue(new TextEncoder().encode(encodeSseEvent(event, data)));
  const server = searchDurableFixture(async () => new Response(new ReadableStream<Uint8Array>({ start(controller) {
    channel = controller; emit("start", { requestId: "prefaced-search" });
  } }), { headers: { "Content-Type": "text/event-stream" } }));
  globalThis.fetch = server.fetchImpl;
  let thread: any;
  const Harness = () => { thread = useChat({ accessToken: "offline", refreshSession: async () => ({ accessToken: "offline" }), clearSession() {},
    historyOwnerId: "hook-search-preface", authSessionMessage: "Offline session", applyUsageResult() {}, makeSessionId: () => "hook-preface-session",
    persistChatHistory: async (session: any, messages: any[]) => persistFixtureHistory("hook-search-preface", session, buildHistoryMessageRecords(messages)) });
    return React.createElement(Transcript, { messages: thread.conversation, mode: "chat", MathText: ({ text }: { text: string }) => React.createElement("p", null, text) }); };
  const view = await mount(() => React.createElement(Harness));
  let sending: Promise<void> | undefined;
  try {
    await act(async () => thread.setInput("Check the official schedule"));
    await act(async () => { sending = thread.send(); });
    await waitForHook(() => Boolean(channel) && [...server.transport.jobs.values()].some(job => job.observers.size === 1));
    await act(async () => { emit("delta", { text: "I will check the official schedule. " }); });
    await waitForHook(() => thread.phase === "composing");
    assert.equal(thread.phase, "composing");
    await act(async () => { emit("search", { status: "searching" }); });
    assert.match(view.find('.msc-search-sources [role="status"]').textContent || "", /查资料|Checking sources/);
    assert.equal(thread.conversation.at(-1).searchStatus, "searching");
    assert.equal(buildHistoryMessageRecords(thread.conversation).at(-1)?.searchStatus, undefined);
    await act(async () => { emit("search", { status: "searched" }); emit("delta", { text: "The official schedule says May." });
      emit("done", { finishReason: "stop", result: { text: "I will check the official schedule. The official schedule says May.", searchStatus: "searched" } }); channel.close(); await sending; });
    assert.equal(thread.conversation.at(-1).searchStatus, "searched");
    assert.equal(view.findAll('.msc-search-sources [role="status"]').length, 0);
    assert.match(view.find(".msc-search-searched").textContent || "", /已搜索网页|Searched the web/);
    assert.equal(server.transport.jobs.size, 1);
    assert.equal([...server.transport.jobs.values()][0].providerCalls, 1);
  } finally { view.unmount(); globalThis.fetch = previousFetch; preference.bindSearchOwner(null); }
});
