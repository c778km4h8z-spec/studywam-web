import test from "node:test";
import { fileURLToPath } from "node:url";
import { existsSync, readFileSync } from "node:fs";
import assert from "node:assert/strict";
import React, { act, useState } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createServer } from "vite";
import react from "@vitejs/plugin-react";
import { mount, window } from "./support-dom.ts";
import { persistFixtureHistory, wrapDurableStudyFetch } from "./support-durable-study.ts";
import { encodeSseEvent } from "../shared/sse.ts";
import { homeworkCheckFrom } from "../shared/teacherTools.ts";
import { homeworkIssueId } from "../shared/storedHomeworkCheck.ts";
import { homeworkCheckOf, homeworkForTurn } from "../src/teacherTools/homeworkOnMessage.ts";
import { buildHistoryMessageRecords } from "../src/history/historyPersistence.ts";
import { restoreHistoryMessages } from "../src/history/historyRestoration.ts";
import { solveSessionCopy } from "../src/copy/solveSession.ts";
import type UseSolveType from "../src/solve/useSolveSession.ts";
import type { SolveSessionDeps } from "../src/solve/useSolveSession.ts";

// The teacher's homework check in the screen (docs/HOME_TEACHER_PLAN.md H5b): both places the result can come from (the live event and
// the final result of the reply job), the four states under the teacher's reply, a pending job that is followed until it ends, a tap on
// a flagged question that goes on in the same conversation, what a reload brings back, and the first photo turn (A9).
// Everything is a double: no model, no database, no network.

const root = fileURLToPath(new URL("../", import.meta.url));
const vite = await createServer({ root, configFile: false, envFile: false, plugins: [react()], server: { middlewareMode: true, hmr: false, watch: null },
  appType: "custom", logLevel: "silent", optimizeDeps: { noDiscovery: true, include: [] } });
const { default: useSolve } = await vite.ssrLoadModule("/src/solve/useSolveSession.ts") as { default: typeof UseSolveType };
const { default: SolvePage } = await vite.ssrLoadModule("/src/solve/SolvePage.tsx");
const { default: HomeworkCheckBlock } = await vite.ssrLoadModule("/src/solve/HomeworkCheckBlock.tsx");
test.after(() => vite.close());

const noop = () => {};
const JOB = "7d2f6b0e-5d3c-4c7e-9a41-2b8e1d0a9c11";
const OTHER_JOB = "8e3a7c1f-6e4d-4d8f-8b52-3c9f2e1b0d22";
const PHOTO_A = "aGVsbG8tYQ==";
const PHOTO_B = "aGVsbG8tYg==";
const ISSUE_3 = "batch:1:3";
const ISSUE_5 = "batch:2:5";
const CAPTION = "请检查这页作业";

/** A whole result: a sure flagged question on photo 1 (the words are enough), an uncertain one on photo 2 with a figure. */
const WHOLE = {
  rawText: "", issues: [
    { imageIndex: 1, number: 3, status: "problem", confidence: "certain", errorType: "calculation", transcript: "3. 2x+3=7, x=3", hasFigure: false },
    { imageIndex: 2, number: 5, status: "problem", confidence: "image_affected", errorType: "concept", transcript: "5. triangle ABC, find the angle", hasFigure: true },
  ],
  unreadable: [], allClear: false, hasRemainder: false, parseFailureCode: null, parseFailed: false, complete: true, imageCount: 2,
};
const HALF = { ...WHOLE, complete: false, issues: [WHOLE.issues[0]] };
const doneCheck = (jobId = JOB) => ({ status: "done", jobId, result: WHOLE });
const image = (base64: string) => ({ dataUrl: `data:image/jpeg;base64,${base64}`, base64, mediaType: "image/jpeg" });
const photos = [image(PHOTO_A), image(PHOTO_B)];

async function waitFor(condition: () => boolean, message = "expected the state within 3s") {
  for (let n = 0; n < 1500 && !condition(); n++) await act(async () => { await new Promise(resolve => setTimeout(resolve, 2)); });
  assert.ok(condition(), message);
}

// ---------------------------------------------------------------------------
// Harness 1: the reply job (queue delivery). The final result carries the check; status polls answer from `status`.

type Api = ReturnType<typeof UseSolveType>;
type Snapshot = Parameters<SolveSessionDeps["persistHistorySnapshot"]>[0];
type Reply = Record<string, unknown>;

let ownerCount = 0;
async function jobHarness(options: {
  replies: Reply[];
  status?: (jobId: string, call: number) => Record<string, unknown> | Response | Promise<Record<string, unknown> | Response>;
  /** Holds the answer of the n-th ask-claude request (1-based) until the promise settles. */
  holdReply?: (call: number) => Promise<void> | undefined;
  initial?: { session: Record<string, any>; messages: any[] };
  owner?: string;
  subject?: string;
}) {
  let api!: Api;
  let setCaption!: React.Dispatch<React.SetStateAction<string>>;
  const owner = options.owner ?? `homework-ui-owner-${++ownerCount}`;
  const snapshots: Snapshot[] = [];
  const requests: any[] = [];
  const statusCalls: string[] = [];
  const usages: unknown[] = [];
  const original = globalThis.fetch;
  let sequence = 0;
  const queue = wrapDurableStudyFetch(async (url, init = {}) => {
    const path = String(url);
    if (path.includes("batch-check-status")) {
      const jobId = new URL(path, "http://localhost").searchParams.get("jobId") || "";
      statusCalls.push(jobId);
      const answer = (await options.status?.(jobId, statusCalls.filter(id => id === jobId).length)) ?? { jobId, status: "queued", result: null, error: null };
      return answer instanceof Response ? answer : Response.json(answer);
    }
    assert.match(path, /\/api\/ask-claude$/);
    requests.push(JSON.parse(String(init.body)));
    await options.holdReply?.(requests.length);
    return Response.json(options.replies[requests.length - 1] ?? options.replies.at(-1));
  });
  globalThis.fetch = (url, init = {}) => queue(url, init);
  const questionQueue: SolveSessionDeps["questionQueue"] = { pendingQuestions: null, doneIds: [], selectedQuestionIds: [],
    source: { text: "", images: [] }, setSelectedQuestionIds: noop, start: noop, reset: noop, markDone: noop };
  function Probe() {
    const [problemText, setProblemText] = useState("");
    setCaption = setProblemText;
    api = useSolve({ accessToken: "synthetic-test-token", user: { id: owner },
      refreshSession: async () => ({ access_token: "synthetic-test-token" }), clearSession: noop,
      allFreeMode: true, isAdmin: false, applyUsageResult: usage => { usages.push(usage); }, setSubscriptionNotice: noop,
      maxImagesThisTurn: 4, subject: options.subject ?? "math", defaultSolveSubject: options.subject ?? "math", defaultSubject: options.subject ?? "math", tab: "solve",
      handleSubjectChange: noop, handleTabChange: noop, problemText, setProblemText, setChatInput: noop,
      setClassificationEditorEntryId: noop, setStopConfirmAction: noop, historyOwnerId: owner, historySessions: [],
      restoreHistoryMessages: async session => session.messages,
      persistedImageStateFromSession: () => ({ persistedMessageImageIds: {} }), canPersistHistory: () => true,
      persistHistorySnapshot: async payload => {
        if (payload.isCurrent && !payload.isCurrent()) return false;
        await persistFixtureHistory(payload.ownerId || owner, payload.session, payload.messages);
        snapshots.push(JSON.parse(JSON.stringify(payload)) as Snapshot);
        return true;
      },
      makeSessionId: () => `homework-ui-session-${owner}-${++sequence}`, questionQueue });
    return React.createElement("div", null, api.conversation.at(-1)?.displayText || "");
  }
  const view = await mount(() => React.createElement(Probe));
  if (options.initial) await act(async () => { await api.resumeHistorySession(options.initial!.session, options.initial!.messages, {}); });
  return {
    view, snapshots, requests, statusCalls, usages, owner,
    get api() { return api; },
    setCaption: (text: string) => act(async () => { setCaption(text); }),
    restore: () => { view.unmount(); globalThis.fetch = original; },
  };
}
type JobHarness = Awaited<ReturnType<typeof jobHarness>>;

/** The first turn: the learner sends the photos with words. */
async function sendHomework(h: JobHarness, text = CAPTION) {
  await h.setCaption(text);
  await act(async () => { await h.api.runTurn(null, true, [], { problemText: text, problemImages: photos, apiProblemImages: photos }); });
  await waitFor(() => !h.api.aiBusy && h.api.conversation.at(-1)?.role === "assistant");
}
const lastReply = (h: JobHarness): Record<string, any> => h.api.conversation.at(-1) as Record<string, any>;
const savedReply = (h: JobHarness): Record<string, any> => (h.snapshots.at(-1)!.messages as any[]).at(-1);
const answer = (extra: Reply = {}): Reply => ({ text: "我来看一下，结果会出现在下面。", ...extra });

// ---------------------------------------------------------------------------
// 1. The result comes from the final result

test("final result: a whole list in the receipt is put on the teacher's reply and saved with it", async () => {
  const h = await jobHarness({ replies: [answer({ homeworkCheck: doneCheck() })] });
  try {
    await sendHomework(h);
    assert.deepEqual(lastReply(h).homeworkCheck, doneCheck());
    assert.deepEqual(savedReply(h).homeworkCheck, doneCheck(), "saved with the reply");
    assert.equal(h.statusCalls.length, 0, "a whole list needs no polling");
    // It is the reply that holds it, not the learner's message.
    assert.equal((h.api.conversation[0] as any).homeworkCheck, undefined);
    // Sent to the model as history? Never: the next request carries words only.
  } finally { h.restore(); }
});

test("final result: a half list or a running line in the receipt is nothing", async () => {
  for (const bad of [{ status: "running" }, { status: "done", jobId: JOB, result: HALF }, { status: "done", jobId: JOB, result: { ...WHOLE, parseFailed: true } }, { status: "pending" }, "done"]) {
    const h = await jobHarness({ replies: [answer({ homeworkCheck: bad })] });
    try {
      await sendHomework(h);
      assert.equal(lastReply(h).homeworkCheck, undefined, JSON.stringify(bad));
      assert.equal(savedReply(h).homeworkCheck, undefined);
    } finally { h.restore(); }
  }
});

// ---------------------------------------------------------------------------
// 2. The result comes from the live event

function streamServer() {
  const original = globalThis.fetch;
  const requests: any[] = [];
  const channels: ReadableStreamDefaultController<Uint8Array>[] = [];
  const enc = (event: string, data: unknown) => new TextEncoder().encode(encodeSseEvent(event, data));
  globalThis.fetch = (async (_input: unknown, init: RequestInit = {}) => {
    requests.push(JSON.parse(String(init.body)));
    return new Response(new ReadableStream<Uint8Array>({
      start(controller) { channels.push(controller); controller.enqueue(enc("start", { requestId: `req-${requests.length}` })); },
    }), { headers: { "Content-Type": "text/event-stream" } });
  }) as typeof fetch;
  const current = () => channels.at(-1)!;
  return {
    requests, channels,
    emit: (event: string, data: unknown) => current().enqueue(enc(event, data)),
    finish(text = "好的。") {
      current().enqueue(enc("delta", { text }));
      current().enqueue(enc("done", { finishReason: "stop" }));
      current().close();
    },
    restore() { globalThis.fetch = original; },
  };
}

async function liveHarness() {
  let api!: Api;
  const owner = `homework-ui-live-${++ownerCount}`;
  const deps = {
    accessToken: "offline-token", user: { id: owner }, refreshSession: async () => ({ access_token: "offline-token" }), clearSession: noop,
    allFreeMode: true, isAdmin: false, applyUsageResult: noop, setSubscriptionNotice: noop, maxImagesThisTurn: 4,
    subject: "math", defaultSolveSubject: "math", defaultSubject: "math", handleSubjectChange: noop, handleTabChange: noop, tab: "solve",
    problemText: CAPTION, setProblemText: noop, setChatInput: noop, setClassificationEditorEntryId: noop, setStopConfirmAction: noop,
    historyOwnerId: owner, historySessions: [], canPersistHistory: () => false, persistHistorySnapshot: async () => true,
    makeSessionId: () => `live-${owner}`,
    questionQueue: { pendingQuestions: [], doneIds: [], selectedQuestionIds: [], setSelectedQuestionIds: noop, start: noop, reset: noop, markDone: noop },
  } as unknown as SolveSessionDeps;
  function Probe() { api = useSolve(deps); return null; }
  const view = await mount(() => React.createElement(Probe));
  return { view, get api() { return api; } };
}

test("live event: running is a status line on the in-flight reply, never saved; the whole list that follows is", async () => {
  const server = streamServer();
  const app = await liveHarness();
  try {
    let sending!: Promise<void>;
    await act(async () => { sending = app.api.runTurn(null, true); });
    await waitFor(() => server.channels.length === 1);
    await act(async () => { server.emit("homeworkCheck", { status: "running" }); });
    await waitFor(() => (app.api.conversation.at(-1) as any)?.homeworkCheck?.status === "running");
    assert.equal(app.api.aiBusy, true);
    assert.deepEqual(homeworkCheckOf(app.api.conversation.at(-1)), { status: "running" });
    // Out of order or broken events are ignored; the answer still completes.
    await act(async () => { server.emit("homeworkCheck", { status: "done", jobId: JOB }); });
    assert.equal((app.api.conversation.at(-1) as any).homeworkCheck.status, "running");
    await act(async () => { server.emit("homeworkCheck", doneCheck()); });
    await waitFor(() => (app.api.conversation.at(-1) as any)?.homeworkCheck?.status === "done");
    await act(async () => { server.finish("有两道题可能有问题。"); await sending; });
    const reply = app.api.conversation.at(-1) as any;
    assert.deepEqual(reply.homeworkCheck, doneCheck());
    assert.equal(reply.displayText, "有两道题可能有问题。");
    const stored = JSON.parse(JSON.stringify(buildHistoryMessageRecords(app.api.conversation)));
    assert.deepEqual(stored.at(-1).homeworkCheck, doneCheck());
    assert.doesNotMatch(JSON.stringify(server.requests[0].messages), /homeworkCheck|running/, "the check is never sent back as history");
  } finally { app.view.unmount(); server.restore(); }
});

test("live event: a running line that nothing followed disappears with the turn; a pending job is kept", async () => {
  const server = streamServer();
  const app = await liveHarness();
  try {
    let sending!: Promise<void>;
    await act(async () => { sending = app.api.runTurn(null, true); });
    await waitFor(() => server.channels.length === 1);
    await act(async () => { server.emit("homeworkCheck", { status: "running" }); });
    await waitFor(() => (app.api.conversation.at(-1) as any)?.homeworkCheck?.status === "running");
    await act(async () => { server.finish("好。"); await sending; });
    assert.equal((app.api.conversation.at(-1) as any).homeworkCheck, undefined);
    assert.equal(JSON.stringify(buildHistoryMessageRecords(app.api.conversation)).includes("running"), false);
  } finally { app.view.unmount(); server.restore(); }
  const second = streamServer();
  const pending = await liveHarness();
  try {
    let sending!: Promise<void>;
    await act(async () => { sending = pending.api.runTurn(null, true); });
    await waitFor(() => second.channels.length === 1);
    await act(async () => { second.emit("homeworkCheck", { status: "running" }); second.emit("homeworkCheck", { status: "pending", jobId: JOB }); });
    await act(async () => { second.finish("还在检查，好了会出现在下面。"); await sending; });
    assert.deepEqual((pending.api.conversation.at(-1) as any).homeworkCheck, { status: "pending", jobId: JOB });
  } finally { pending.view.unmount(); second.restore(); }
});

// ---------------------------------------------------------------------------
// 3. The two places together

test("both places: the further-along state wins, a tie goes to the final result, different jobs go to the final result", () => {
  const pending = { status: "pending", jobId: JOB };
  const failed = { status: "failed" };
  assert.deepEqual(homeworkForTurn(null, null), {});
  assert.deepEqual(homeworkForTurn({ status: "running" }, undefined), {});
  assert.deepEqual(homeworkForTurn(pending, undefined), { homeworkCheck: pending });
  assert.deepEqual(homeworkForTurn(undefined, doneCheck()), { homeworkCheck: doneCheck() });
  assert.equal(homeworkForTurn(pending, doneCheck()).homeworkCheck?.status, "done");
  assert.equal(homeworkForTurn(doneCheck(), pending).homeworkCheck?.status, "done", "an older pending never replaces a list");
  assert.equal(homeworkForTurn(doneCheck(), failed).homeworkCheck?.status, "done");
  assert.equal(homeworkForTurn(pending, failed).homeworkCheck?.status, "failed");
  assert.deepEqual(homeworkForTurn(pending, { status: "pending", jobId: OTHER_JOB }), { homeworkCheck: { status: "pending", jobId: OTHER_JOB } });
  assert.deepEqual(homeworkForTurn(doneCheck(), doneCheck(OTHER_JOB)).homeworkCheck, doneCheck(OTHER_JOB), "two different jobs: the final result's");
  assert.equal(homeworkForTurn(doneCheck(), { status: "done", jobId: JOB, result: HALF }).homeworkCheck?.status, "done", "a half list in the final result changes nothing");
});

// ---------------------------------------------------------------------------
// 4. The four states under the teacher's reply

const teacherReply = (homeworkCheck?: unknown) => ({ id: "a1", role: "assistant", displayText: "有两道题可能有问题。", ...(homeworkCheck === undefined ? {} : { homeworkCheck }) });
const learnerMessage = { id: "u1", role: "user", displayText: CAPTION, imageDataUrls: [] };

function pageProps(conversation: unknown[], extra: Record<string, unknown> = {}) {
  return {
    SUBJECTS: { math: { label: "数学" } }, solveSubject: "math", conversation,
    onToggleSessionCompleted: noop, entitlement: {}, handleTabChange: noop,
    problemImages: [], maxImagesThisTurn: 4, handleImageSelect: noop, setProblemImages: noop,
    problemText: "", setProblemText: noop, aiBusy: false, runTurn: noop, onStopGenerating: noop,
    chatImages: [], handleChatImageSelect: noop, setChatImages: noop, chatInput: "", setChatInput: noop,
    onFinishRedoReview: async () => ({ ok: true }), onLastStoppedAction: noop, resetSolve: noop,
    hasFeature: () => true, setLocalStorageError: noop, setLastSavedEntryId: noop, setSavingEntry: noop,
    addEntry: async () => null, UNCLASSIFIED_TOPIC: "unclassified", UNFILLED_REASON: "unfilled", setSavedMsg: noop,
    entries: [], LocalStudyStorageError: Error, UsageBlockedNotice: () => null, MathText: ({ text }: { text: string }) => React.createElement("span", null, text),
    VoiceInputButton: () => null, greeting: "Ready", onSelectHomeworkIssue: noop, onHomeworkFeedback: noop, onSelectPendingQuestion: noop,
    questionDoneIds: [], onBackToQuestionList: noop, onViewFullRedoConversation: noop,
    ...extra,
  };
}
const render = (conversation: unknown[], extra: Record<string, unknown> = {}) => renderToStaticMarkup(React.createElement(SolvePage as React.ComponentType<any>, pageProps(conversation, extra)));

test("under the teacher's reply: running is one status line", () => {
  const html = render([learnerMessage, teacherReply({ status: "running" })], { aiBusy: true });
  assert.match(html, /data-homework-check="running"[^>]*>[\s\S]*正在检查作业…/);
  assert.doesNotMatch(html, /paper-batch-result/);
});

test("under the teacher's reply: pending is the find-mistakes waiting state, not a list", () => {
  const html = render([learnerMessage, teacherReply({ status: "pending", jobId: JOB })]);
  assert.match(html, /data-homework-check="pending"[^>]*role="status"/);
  assert.match(html, /msc-batch-check-pending/);
  assert.match(html, /msc-bounce/);
  assert.doesNotMatch(html, /paper-batch-result|msc-batch-check-item/);
});

test("review fix: a pending check the page cannot follow shows the line and 'check again' instead of the animation", () => {
  const retries: number[] = [];
  const stalled = render([learnerMessage, teacherReply({ status: "pending", jobId: JOB })], { homeworkStalledIds: ["a1"], onHomeworkRetry: () => { retries.push(1); } });
  assert.match(stalled, /data-homework-check="stalled"/);
  assert.match(stalled, /再查一次/);
  assert.match(stalled, /暂时查不到/);
  assert.doesNotMatch(stalled, /msc-bounce|data-homework-check="pending"/);
  // Another reply's stalled id, or no list at all, leaves the usual waiting state.
  const other = render([learnerMessage, teacherReply({ status: "pending", jobId: JOB })], { homeworkStalledIds: ["a9"] });
  assert.match(other, /data-homework-check="pending"/);
  assert.doesNotMatch(other, /再查一次/);
  // Only a pending check can be stalled: a list or a failure is drawn as usual.
  const done = render([learnerMessage, teacherReply(doneCheck())], { homeworkStalledIds: ["a1"] });
  assert.doesNotMatch(done, /再查一次/);
  assert.match(done, /data-homework-check="done"/);
});

test("under the teacher's reply: a whole list is the batch panel with the questions already gone through marked", () => {
  const html = render([learnerMessage, teacherReply({ ...doneCheck(), seen: [ISSUE_5] })]);
  assert.match(html, /data-homework-check="done"/);
  assert.match(html, /paper-batch-result/);
  assert.equal((html.match(/msc-batch-check-item/g) || []).length >= 2, true);
  assert.equal((html.match(/msc-batch-check-item is-uncertain is-done|msc-batch-check-item is-done/g) || []).length, 1, "only photo 2 question 5 is marked");
  assert.match(html, /✓ 已讲/);
  // The list sits after the reply's words, inside the same reply.
  assert.ok(html.indexOf("有两道题可能有问题。") < html.indexOf("paper-batch-result"));
});

test("F20 H7: the list inside a reply is embedded: one heading, no lone dot before the photo count, no 'solve' wording", () => {
  const html = render([learnerMessage, teacherReply(doneCheck())]);
  const panel = html.slice(html.indexOf("paper-batch-result"));
  assert.match(panel, /^paper-batch-result is-embedded/);
  assert.doesNotMatch(panel, /<h2|查找错题/, "no page-sized 'Find mistakes' heading under a teacher reply");
  assert.match(panel, /<p class="paper-meta">作业照片 \d+ 张<\/p>/, "empty subject: no '·' in front of the photo count");
  assert.match(panel, /找到 \d+ 处可能有问题的地方/);
  assert.match(panel, /点一道，接着讲/);
  assert.doesNotMatch(panel, /引导做题|做题/);
});

test("F20 H7: while the check is running or pending the reply is not 'waiting for you'; once it is done (or without a check) it is", () => {
  const waiting = /msc-line-awaiting"/;
  assert.match(render([learnerMessage, teacherReply()]), waiting, "control: a plain reply that asks something still shows the idle line");
  assert.doesNotMatch(render([learnerMessage, teacherReply({ status: "running" })]), waiting);
  assert.doesNotMatch(render([learnerMessage, teacherReply({ status: "pending", jobId: JOB })]), waiting);
  assert.match(render([learnerMessage, teacherReply(doneCheck())]), waiting);
});

test("under the teacher's reply: failed is the one existing failure line and nothing else", () => {
  const html = render([learnerMessage, teacherReply({ status: "failed" })]);
  assert.match(html, /data-homework-check="failed"/);
  assert.ok(html.includes(solveSessionCopy.checkNotFinished));
  assert.doesNotMatch(html, /paper-batch-result|msc-batch-check-item|msc-batch-check-pending/);
});

test("a half list or anything that is not a check draws nothing, never a part of the list", () => {
  for (const bad of [{ status: "done", jobId: JOB, result: HALF }, { status: "done", jobId: JOB, result: { ...WHOLE, parseFailed: true } },
    { status: "done", jobId: "not-a-job", result: WHOLE }, { status: "pending" }, { status: "other" }, "done"]) {
    const html = render([learnerMessage, teacherReply(bad)]);
    assert.doesNotMatch(html, /data-homework-check|paper-batch-result|msc-batch-check-item/, JSON.stringify(bad));
  }
  // Only a teacher reply holds a check.
  const onLearner = render([{ ...learnerMessage, homeworkCheck: doneCheck() }, teacherReply()]);
  assert.doesNotMatch(onLearner, /data-homework-check/);
  assert.equal(render([learnerMessage, teacherReply()]).includes("data-homework-check"), false);
});

test("the list works in a redo conversation too (same accessory)", () => {
  const html = render([learnerMessage, teacherReply(doneCheck())], { activeEntryId: "entry-1", entries: [{ id: "entry-1", chapter: "c", reviewCount: 0 }] });
  assert.match(html, /paper-batch-result/);
});

test("clicks on the list: a flagged question gives the reply and the question; feedback gives the reply; a reported list is disabled", async () => {
  const picks: unknown[] = [];
  const feedback: unknown[] = [];
  const view = await mount(() => React.createElement(SolvePage, pageProps([learnerMessage, teacherReply({ ...doneCheck(), seen: [ISSUE_3] })], {
    onSelectHomeworkIssue: (pick: unknown) => { picks.push(pick); }, onHomeworkFeedback: (id: unknown) => { feedback.push(id); },
  }) as never));
  try {
    const items = view.findAll(".msc-batch-check-item");
    assert.equal(items.length, 2);
    assert.equal(items[0].classList.contains("is-done"), true);
    assert.equal(items[1].classList.contains("is-done"), false);
    await view.click(".msc-batch-check-item.is-uncertain");
    assert.deepEqual(picks, [{ messageId: "a1", issueId: ISSUE_5 }]);
    await view.click(".msc-batch-check-feedback");
    assert.deepEqual(feedback, ["a1"]);
  } finally { view.unmount(); }
  const reported = await mount(() => React.createElement(HomeworkCheckBlock, { message: teacherReply({ ...doneCheck(), feedbackGiven: true }), onSelectIssue: noop, onFeedback: noop }));
  try {
    assert.equal((reported.find(".msc-batch-check-feedback") as HTMLButtonElement).disabled, true);
  } finally { reported.unmount(); }
});

// ---------------------------------------------------------------------------
// 5. A pending job is followed until it ends

const succeededStatus = (jobId: string, batchCheck: unknown = WHOLE) => ({ jobId, status: "succeeded", result: { batchCheck, usage: { remaining: 7 } }, error: null });

test("pending: the status is asked, the list replaces it on the same reply and is saved; the usage is refreshed", async () => {
  const h = await jobHarness({ replies: [answer({ homeworkCheck: { status: "pending", jobId: JOB } })], status: jobId => succeededStatus(jobId) });
  try {
    await sendHomework(h);
    await waitFor(() => lastReply(h).homeworkCheck?.status === "done");
    assert.deepEqual(h.statusCalls, [JOB]);
    assert.deepEqual(lastReply(h).homeworkCheck, doneCheck());
    await waitFor(() => savedReply(h).homeworkCheck?.status === "done");
    assert.deepEqual(h.usages, [{ remaining: 7 }]);
    assert.equal(lastReply(h).displayText, "我来看一下，结果会出现在下面。", "the teacher's words are untouched");
  } finally { h.restore(); }
});

test("pending: a failed job, a list that is not whole and a job the server does not know all end as failed; a job that is still going stays pending", async () => {
  const cases: Array<[string, (jobId: string) => Record<string, unknown> | Response, string]> = [
    ["failed", jobId => ({ jobId, status: "failed", result: null, error: { reason: "batch_check_failed" } }), "failed"],
    ["half list", jobId => succeededStatus(jobId, HALF), "failed"],
    ["parse failed", jobId => succeededStatus(jobId, { ...WHOLE, parseFailed: true }), "failed"],
    ["no list at all", jobId => ({ jobId, status: "succeeded", result: {}, error: null }), "failed"],
    ["unknown job", () => Response.json({ reason: "batch_check_not_found", error: "none" }, { status: 404 }), "failed"],
    ["still queued", jobId => ({ jobId, status: "queued", result: null, error: null }), "pending"],
    ["needs reconcile", jobId => ({ jobId, status: "needs_reconcile", result: null, error: null }), "pending"],
  ];
  for (const [name, status, expected] of cases) {
    const h = await jobHarness({ replies: [answer({ homeworkCheck: { status: "pending", jobId: JOB } })], status });
    try {
      await sendHomework(h);
      await waitFor(() => h.statusCalls.length >= 1, `${name}: the status is asked`);
      if (expected === "failed") await waitFor(() => lastReply(h).homeworkCheck?.status === "failed", name);
      else await act(async () => { await new Promise(resolve => setTimeout(resolve, 60)); });
      assert.equal(lastReply(h).homeworkCheck?.status, expected, name);
      assert.equal(JSON.stringify(lastReply(h).homeworkCheck).includes("issues"), false, `${name}: no part of a list`);
    } finally { h.restore(); }
  }
});

test("pending: leaving the page stops the asking, and the check is still pending when the learner comes back", async () => {
  const h = await jobHarness({ replies: [answer({ homeworkCheck: { status: "pending", jobId: JOB } })] });
  try {
    await sendHomework(h);
    await waitFor(() => h.statusCalls.length >= 1);
    assert.equal(lastReply(h).homeworkCheck?.status, "pending");
  } finally { h.restore(); }
  const asked = h.statusCalls.length;
  await new Promise(resolve => setTimeout(resolve, 80));
  assert.equal(h.statusCalls.length, asked, "no poll outlives the page");
});

test("pending: a check that ends while the next answer is on its way is not undone when that answer arrives", async () => {
  let openStatus!: () => void;
  const statusGate = new Promise<void>(resolve => { openStatus = resolve; });
  let openReply!: () => void;
  const replyGate = new Promise<void>(resolve => { openReply = resolve; });
  const h = await jobHarness({
    replies: [answer({ homeworkCheck: { status: "pending", jobId: JOB } }), answer({ text: "好，接着说第二步。" })],
    status: async jobId => { await statusGate; return succeededStatus(jobId); },
    holdReply: call => call === 2 ? replyGate : undefined,
  });
  try {
    await sendHomework(h);
    assert.equal(lastReply(h).homeworkCheck?.status, "pending");
    let sending!: Promise<void>;
    await act(async () => { sending = h.api.runTurn("我再想想", false); });
    await waitFor(() => h.requests.length === 2 && h.api.aiBusy);
    await act(async () => { openStatus(); });
    await waitFor(() => (h.api.conversation[1] as any).homeworkCheck?.status === "done", "the list arrives while the answer is on its way");
    await waitFor(() => (h.snapshots.at(-1)!.messages as any[])[1]?.homeworkCheck?.status === "done", "and is saved");
    await act(async () => { openReply(); await sending; });
    await waitFor(() => !h.api.aiBusy && h.api.conversation.length === 4);
    assert.deepEqual((h.api.conversation[1] as any).homeworkCheck, doneCheck(), "the older snapshot of the turn does not bring pending back");
    assert.equal((h.api.conversation[3] as any).homeworkCheck, undefined);
    assert.deepEqual((h.snapshots.at(-1)!.messages as any[])[1].homeworkCheck, doneCheck());
  } finally { h.restore(); }
});

// ---------------------------------------------------------------------------
// 6. After a reload

/** What a reload brings back: the saved messages go through the same record builder and restorer as the history. */
async function reloaded(h: JobHarness) {
  const snapshot = h.snapshots.at(-1)!;
  const stored = JSON.parse(JSON.stringify(buildHistoryMessageRecords(snapshot.messages as any[])));
  const messages = (await restoreHistoryMessages({ ...snapshot.session, messages: stored } as never, {
    getImage: async () => null, readImage: async () => { throw new Error("the photos are not on this device"); },
  })) as unknown as Array<Record<string, any>>;
  return { session: snapshot.session as Record<string, any>, messages };
}

test("reload: the list and the questions already gone through are still there", async () => {
  const h = await jobHarness({ replies: [answer({ homeworkCheck: doneCheck() }), answer({ text: "我们先看第 3 题。" })] });
  let second: JobHarness | undefined;
  try {
    await sendHomework(h);
    await act(async () => { await h.api.handleHomeworkIssueSelect({ messageId: lastReply(h).id, issueId: ISSUE_3 }); });
    await waitFor(() => !h.api.aiBusy && h.api.conversation.length === 4);
    const back = await reloaded(h);
    const reply = back.messages.find((message: any) => message.role === "assistant" && message.homeworkCheck)!;
    assert.equal(reply.homeworkCheck.status, "done");
    assert.deepEqual(reply.homeworkCheck.seen, [ISSUE_3]);
    second = await jobHarness({ replies: [answer()], initial: back, owner: h.owner });
    const view = homeworkCheckOf(second.api.conversation.find((message: any) => message.homeworkCheck));
    assert.equal(view?.status, "done");
    assert.deepEqual(view && "seen" in view ? view.seen : null, [ISSUE_3]);
    assert.equal(second.statusCalls.length, 0);
  } finally { second?.restore(); h.restore(); }
});

test("reload: a check that was still pending is followed again and finishes on the same reply", async () => {
  const h = await jobHarness({ replies: [answer({ homeworkCheck: { status: "pending", jobId: JOB } })] });
  let second: JobHarness | undefined;
  try {
    await sendHomework(h);
    await waitFor(() => h.statusCalls.length >= 1);
    const back = await reloaded(h);
    assert.deepEqual(back.messages.at(-1)!.homeworkCheck, { status: "pending", jobId: JOB });
    second = await jobHarness({ replies: [answer()], initial: back, owner: h.owner, status: jobId => succeededStatus(jobId) });
    await waitFor(() => (second!.api.conversation.at(-1) as any).homeworkCheck?.status === "done");
    assert.deepEqual(second.statusCalls, [JOB]);
    await waitFor(() => (second!.snapshots.at(-1)?.messages as any[] | undefined)?.at(-1)?.homeworkCheck?.status === "done", "saved again");
    assert.equal(second.snapshots.at(-1)!.session.id, back.session.id, "the same conversation");
  } finally { second?.restore(); h.restore(); }
});

// ---------------------------------------------------------------------------
// 7. A tap on a flagged question goes on in the same conversation

test("tap: the question goes out as the learner's next message in the same conversation, with its photo, and is marked and saved", async () => {
  const h = await jobHarness({ replies: [answer({ homeworkCheck: doneCheck() }), answer({ text: "第 5 题，先看图里已知什么？" })] });
  try {
    await sendHomework(h);
    const sessionId = h.snapshots.at(-1)!.session.id;
    const replyId = lastReply(h).id;
    await act(async () => { await h.api.handleHomeworkIssueSelect({ messageId: replyId, issueId: ISSUE_5 }); });
    await waitFor(() => !h.api.aiBusy && h.api.conversation.length === 4);

    assert.equal(h.requests.length, 2);
    const body = h.requests[1];
    assert.equal(body.mode, "solve");
    assert.equal(Object.hasOwn(body, "phase"), false);
    const sentLast = body.messages.at(-1);
    assert.equal(sentLast.role, "user");
    const blocks = sentLast.content as any[];
    assert.deepEqual(blocks.filter(block => block.type === "image").map(block => block.source.data), [PHOTO_B], "only the photo of that question");
    assert.equal(blocks.find(block => block.type === "text").text, solveSessionCopy.batchIssueCaption(2, "5", "5. triangle ABC, find the angle", CAPTION));
    // The earlier turn is still the history of this request.
    assert.ok(JSON.stringify(body.messages[0]).includes(CAPTION));

    const tapped = h.api.conversation[2] as any;
    assert.equal(tapped.role, "user");
    assert.equal(tapped.displayText, solveSessionCopy.batchIssueCaption(2, "5", "5. triangle ABC, find the angle", CAPTION));
    assert.deepEqual(tapped.imageDataUrls, [photos[1].dataUrl]);
    assert.equal(h.api.conversation.at(-1)!.role, "assistant");
    // No second conversation was opened; the question is marked on the first reply, in the screen and in the save.
    assert.equal(new Set(h.snapshots.map(snapshot => snapshot.session.id)).size, 1);
    assert.equal(h.snapshots.at(-1)!.session.id, sessionId);
    assert.deepEqual(homeworkCheckOf(h.api.conversation[1] as any) && (h.api.conversation[1] as any).homeworkCheck.seen, [ISSUE_5]);
    assert.deepEqual((h.snapshots.at(-1)!.messages as any[])[1].homeworkCheck.seen, [ISSUE_5]);
    // Another question of the list, and the same one again.
    await act(async () => { await h.api.handleHomeworkIssueSelect({ messageId: replyId, issueId: ISSUE_3 }); });
    await waitFor(() => !h.api.aiBusy && h.api.conversation.length === 6);
    const third = h.requests[2].messages.at(-1).content;
    assert.equal(typeof third, "string", "a question whose words are complete goes by words alone, no photo");
    assert.ok(String(third).includes("3. 2x+3=7, x=3"));
    assert.deepEqual((h.api.conversation[1] as any).homeworkCheck.seen, [ISSUE_5, ISSUE_3]);
    assert.equal(new Set(h.snapshots.map(snapshot => snapshot.session.id)).size, 1);
  } finally { h.restore(); }
});

test("tap: nothing is sent for an unknown question, while an answer is on its way, or when the photo of the question is gone", async () => {
  const h = await jobHarness({ replies: [answer({ homeworkCheck: doneCheck() }), answer()] });
  try {
    await sendHomework(h);
    const replyId = lastReply(h).id;
    await act(async () => { await h.api.handleHomeworkIssueSelect({ messageId: replyId, issueId: "batch:9:9" }); });
    await act(async () => { await h.api.handleHomeworkIssueSelect({ messageId: "nope", issueId: ISSUE_3 }); });
    assert.equal(h.requests.length, 1);
  } finally { h.restore(); }

  // After a reload on a device without the photos: the question with a figure says so and sends nothing; the one the words are enough for goes.
  const base = await jobHarness({ replies: [answer({ homeworkCheck: doneCheck() })] });
  let again: JobHarness | undefined;
  try {
    await sendHomework(base);
    const back = await reloaded(base);
    const noPhotos = back.messages.map((message: any) => message.role === "user" ? { ...message, apiContent: CAPTION, imageDataUrls: [], imageObjects: [], imageCount: 2 } : message);
    again = await jobHarness({ replies: [answer({ text: "第 3 题。" })], initial: { session: back.session, messages: noPhotos }, owner: base.owner });
    const replyId = noPhotos.find((message: any) => message.role === "assistant").id;
    await act(async () => { await again!.api.handleHomeworkIssueSelect({ messageId: replyId, issueId: ISSUE_5 }); });
    assert.equal(again.api.apiError, solveSessionCopy.needOriginalImage);
    assert.equal(again.requests.length, 0);
    assert.equal((again.api.conversation.find((message: any) => message.homeworkCheck) as any).homeworkCheck.seen, undefined, "not marked: nothing was sent");
    await act(async () => { await again!.api.handleHomeworkIssueSelect({ messageId: replyId, issueId: ISSUE_3 }); });
    await waitFor(() => !again!.api.aiBusy && again!.requests.length === 1);
    assert.equal(again.api.apiError, "");
    assert.deepEqual((again.api.conversation.find((message: any) => message.homeworkCheck) as any).homeworkCheck.seen, [ISSUE_3]);
  } finally { again?.restore(); base.restore(); }
});

test("feedback: 'these were all right' is reported once, remembered on the reply and saved", async () => {
  window.localStorage.removeItem("studywam:batch-check-feedback:v1");
  const h = await jobHarness({ replies: [answer({ homeworkCheck: doneCheck() })] });
  try {
    await sendHomework(h);
    const replyId = lastReply(h).id;
    await act(async () => { h.api.handleHomeworkFeedback(replyId); });
    assert.equal((lastReply(h).homeworkCheck as any).feedbackGiven, true);
    await waitFor(() => (savedReply(h).homeworkCheck as any)?.feedbackGiven === true);
    const reports = JSON.parse(window.localStorage.getItem("studywam:batch-check-feedback:v1") || "[]");
    assert.equal(reports.length, 1);
    assert.deepEqual([reports[0].type, reports[0].subject, reports[0].imageCount, reports[0].issueCount], ["all_clear_confirmed", "math", 2, 2]);
    await act(async () => { h.api.handleHomeworkFeedback(replyId); });
    assert.equal(JSON.parse(window.localStorage.getItem("studywam:batch-check-feedback:v1") || "[]").length, 1, "once is enough");
    // A reply without a whole list takes no feedback.
    await act(async () => { h.api.handleHomeworkFeedback("nope"); });
    assert.equal(JSON.parse(window.localStorage.getItem("studywam:batch-check-feedback:v1") || "[]").length, 1);
  } finally { h.restore(); }
});

// ---------------------------------------------------------------------------
// 8. The first photo turn (A9)

test("A9: photos with no words go through question discovery; photos with words are an ordinary teacher turn", async () => {
  const discovery = await jobHarness({ replies: [answer()] });
  try {
    await act(async () => { await discovery.api.runTurn(null, true, [], { problemText: "", problemImages: photos, apiProblemImages: photos }).catch(noop); });
    await waitFor(() => discovery.requests.length === 1);
    assert.equal(discovery.requests[0].phase, "question_extraction", "no words: the list of questions to pick from");
    assert.equal(discovery.requests[0].mode, "solve");
  } finally { discovery.restore(); }

  const withWords = await jobHarness({ replies: [answer()] });
  try {
    await sendHomework(withWords, "帮我看看这几道对不对");
    assert.equal(withWords.requests.length, 1);
    assert.equal(Object.hasOwn(withWords.requests[0], "phase"), false, "words: no discovery phase");
    assert.equal(withWords.requests[0].mode, "solve");
    const blocks = withWords.requests[0].messages.at(-1).content as any[];
    assert.equal(blocks.filter(block => block.type === "image").length, 2, "the photos go to the teacher with the words");
    assert.ok(blocks.find(block => block.type === "text").text.includes("帮我看看这几道对不对"));
    assert.equal(withWords.api.conversation.at(-1)!.role, "assistant", "the teacher's reply is in the conversation, not a discovery list");
    // Words made of spaces are no words.
    const blank = await jobHarness({ replies: [answer()] });
    try {
      await act(async () => { await blank.api.runTurn(null, true, [], { problemText: "   ", problemImages: photos, apiProblemImages: photos }).catch(noop); });
      await waitFor(() => blank.requests.length === 1);
      assert.equal(blank.requests[0].phase, "question_extraction");
    } finally { blank.restore(); }
  } finally { withWords.restore(); }
});

test("A9: the choice is the words alone; the source never matches a keyword", () => {
  const source = readFileSync(new URL("../src/solve/useSolveSession.ts", import.meta.url), "utf8");
  assert.match(source, /&& apiProblemImages\.length > 0\s*&& !caption;/);
  const decision = source.slice(source.indexOf("const allowQuestionExtraction ="), source.indexOf("let apiContent: any;"));
  assert.doesNotMatch(decision, /\.test\(|\.match\(|\.includes\(|RegExp|indexOf\(/, "no keyword or pattern matching in the decision");
});

// ---------------------------------------------------------------------------
// 9. The old entry is gone

test("the old find-mistakes controller and its dead route actions are gone; nothing still calls them", () => {
  const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
  assert.equal(existsSync(new URL("../src/solve/useBatchCheckController.ts", import.meta.url)), false);
  const app = read("src/App.tsx");
  const route = read("src/solve/SolveRoute.tsx");
  const runtime = read("src/app/runtime/routes/solve.ts");
  const session = read("src/solve/useSolveSession.ts");
  for (const [name, source] of [["App", app], ["SolveRoute", route], ["routes/solve", runtime], ["useSolveSession", session]] as const) {
    assert.doesNotMatch(source, /useBatchCheckController|deps\.batch|\bbatch\.(handleBatchCheck|cancelBatchCheck|clearBatchCheck)/, name);
  }
  for (const name of ["openChat", "submitBatchCheck", "cancelBatchCheck", "sendBatchCheckFeedback", "backToBatchList", "clearBatchCheck", "selectBatchIssue"]) {
    assert.doesNotMatch(route + runtime, new RegExp(`\\b${name}\\b`), name);
  }
  assert.match(runtime, /selectHomeworkIssue: solve\.handleHomeworkIssueSelect/);
  assert.match(runtime, /sendHomeworkFeedback: solve\.handleHomeworkFeedback/);
  assert.equal(homeworkIssueId({ imageIndex: 2, number: 5 }), ISSUE_5);
  assert.equal(homeworkCheckFrom({ status: "failed" })?.status, "failed");
});
