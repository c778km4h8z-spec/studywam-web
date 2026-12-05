import test from "node:test";
import assert from "node:assert/strict";
import React, { act } from "react";
import { createServer } from "vite";
import { mount, window } from "./support-dom.ts";
import { teacherThreadCopy } from "../src/copy/teacherThread.ts";
import {
  isTeacherThreadSession, nextOlderSegment, splitMessagesByGap, teacherThreadSegments, threadDividerDate, threadTimeLabel,
} from "../src/teacherThread/threadSegments.ts";

const vite = await createServer({ server: { middlewareMode: true, hmr: false }, appType: "custom", logLevel: "silent" });
const { default: TeacherThreadHistory } = await vite.ssrLoadModule("/src/teacherThread/TeacherThreadHistory.tsx");
const { ChatMessages } = await vite.ssrLoadModule("/src/solve/conversationParts.tsx");
test.after(() => vite.close());

const MathText = ({ text }: { text: string }) => React.createElement("span", null, text);
const msg = (id: string, role: string, displayText: string, extra: Record<string, unknown> = {}) => ({
  id, role, displayText, apiContent: displayText, imageDataUrls: [], imageObjects: [], ...extra,
});
const session = (id: string, updatedAt: string, extra: Record<string, unknown> = {}) => ({
  id, historyType: "solve", title: `题 ${id}`, problem: `问题 ${id}`, createdAt: updatedAt, updatedAt,
  messages: [{ role: "user", displayText: `问 ${id}` }, { role: "assistant", displayText: `答 ${id}` }], ...extra,
});

// ---------------------------------------------------------------------------
// 纯逻辑：哪些段算老师对话、顺序、分页

test("teacher segments: solve and legacy chat only, minus explain / notebook / teammate / deleted / empty / current", () => {
  const sessions = [
    session("a", "2026-11-01T10:00:00Z"),
    session("b", "2026-11-03T10:00:00Z", { historyType: "chat" }),
    session("old", "2026-10-01T10:00:00Z", { historyType: undefined }),
    session("e", "2026-11-02T10:00:00Z", { historyType: "explain" }),
    session("n", "2026-11-02T10:00:00Z", { notebookId: "nb1" }),
    session(`mates-${"a".repeat(32)}`, "2026-11-02T10:00:00Z"),
    session("d", "2026-11-02T10:00:00Z", { deletedAt: "2026-11-04T00:00:00Z" }),
    session("empty", "2026-11-02T10:00:00Z", { messages: [] }),
    session("cur", "2026-11-05T10:00:00Z"),
  ];
  assert.deepEqual(teacherThreadSegments(sessions, "cur").map(item => item.id), ["old", "a", "b"], "oldest first, newest at the bottom");
  assert.ok(teacherThreadSegments(sessions, "").some(item => item.id === "cur"));
  assert.equal(isTeacherThreadSession(session("x", "2026-11-01T00:00:00Z", { summaryOnly: true, messages: [{ role: "assistant", displayText: "s" }] })), false, "summary without cloud body cannot be opened");
  assert.equal(isTeacherThreadSession(session("x", "2026-11-01T00:00:00Z", { summaryOnly: true, cloudBody: true })), true);
  const input = [session("b", "2026-11-03T10:00:00Z"), session("a", "2026-11-01T10:00:00Z")];
  teacherThreadSegments(input);
  assert.deepEqual(input.map(item => item.id), ["b", "a"], "input is not mutated");
});

test("pagination hands out the newest unloaded segment each time", () => {
  const segments = teacherThreadSegments([session("a", "2026-11-01T00:00:00Z"), session("b", "2026-11-02T00:00:00Z"), session("c", "2026-11-03T00:00:00Z")]);
  const loaded = new Set<string>();
  const order: string[] = [];
  for (let next = nextOlderSegment(segments, loaded); next; next = nextOlderSegment(segments, loaded)) { order.push(next.id); loaded.add(next.id); }
  assert.deepEqual(order, ["c", "b", "a"]);
  assert.equal(nextOlderSegment([], new Set()), null);
});

test("divider date follows the interface locale and tolerates bad times", () => {
  const now = new Date("2026-11-07T12:00:00Z");
  assert.match(threadDividerDate({ updatedAt: "2026-11-03T08:00:00Z" }, "zh-CN", now), /11月3日/);
  assert.match(threadDividerDate({ updatedAt: "2026-11-03T08:00:00Z" }, "en-US", now), /November 3/);
  assert.match(threadDividerDate({ updatedAt: "2025-03-05T08:00:00Z" }, "zh-CN", now), /2025/);
  assert.equal(threadDividerDate({ updatedAt: "not a date" }, "zh-CN", now), "");
});

test("time rows: today / yesterday read relative, older dates use Intl, bad times are empty", () => {
  const now = new Date(2026, 10, 7, 15, 0, 0);
  assert.match(threadTimeLabel(new Date(2026, 10, 7, 14, 22).toISOString(), "zh-CN", now), /^今天 .*14:22$/);
  assert.match(threadTimeLabel(new Date(2026, 10, 6, 5, 10).toISOString(), "zh-CN", now), /^昨天 .*5:10$/);
  assert.match(threadTimeLabel(new Date(2026, 10, 3, 8, 5).toISOString(), "zh-CN", now), /11月3日.*8:05/);
  assert.match(threadTimeLabel(new Date(2026, 10, 6, 5, 10).toISOString(), "en-US", now), /^yesterday /i);
  assert.match(threadTimeLabel(new Date(2025, 2, 5, 8, 5).toISOString(), "zh-CN", now), /2025/);
  assert.equal(threadTimeLabel("nope", "zh-CN", now), "");
});

test("messages split where more than one hour passes; messages without a time never split", () => {
  const at = (minutes: number) => new Date(Date.UTC(2026, 10, 7, 0, minutes)).toISOString();
  const chunks = splitMessagesByGap([{ at: at(0) }, { at: at(30) }, { at: at(95) }, { at: at(100) }, { at: at(170) }]);
  assert.deepEqual(chunks.map(item => item.messages.length), [2, 2, 1], "gaps over 60 minutes split; exactly 65 minutes after the previous one does too");
  assert.equal(splitMessagesByGap([{}, {}, {}]).length, 1);
  assert.equal(splitMessagesByGap([]).length, 0);
});

// ---------------------------------------------------------------------------
// 组件：往上翻、只读、摘要段、换账号

type Near = (near: boolean) => void;
function makeObserver() {
  const state = { callbacks: [] as Near[], cleaned: 0 };
  const observeTop = (_element: Element, onNearTop: Near) => {
    state.callbacks.push(onNearTop);
    return () => { state.cleaned += 1; };
  };
  return { state, observeTop };
}
const settle = () => act(async () => { for (let i = 0; i < 6; i += 1) await Promise.resolve(); await new Promise(done => window.setTimeout(done, 0)); });
const scrollTop = async (state: { callbacks: Near[] }) => { await act(async () => { state.callbacks.at(-1)?.(true); }); await settle(); };

function setup(sessions: any[], overrides: Record<string, unknown> = {}) {
  const calls = { restore: [] as string[], full: [] as string[] };
  const restoreMessages = async (item: any) => {
    calls.restore.push(item.id);
    return [msg(`${item.id}-1`, "user", `问 ${item.id}`), msg(`${item.id}-2`, "assistant", `答 ${item.id}`, { review: { quality: 4 } })];
  };
  const restoreConversation = async (id: string) => {
    calls.full.push(id);
    return { ...sessions.find(item => item.id === id), summaryOnly: false, messages: [{ role: "user", displayText: `全 ${id}` }] };
  };
  const { state, observeTop } = makeObserver();
  const source = (owner = "u1", list = sessions) => ({ ownerId: owner, sessions: list, restoreMessages, restoreConversation, ...overrides });
  return { calls, state, observeTop, source };
}

test("scrolling to the top loads one older segment at a time, oldest at the top, each behind a centred time row", async () => {
  const sessions = [session("a", "2026-11-01T10:00:00Z"), session("b", "2026-11-03T10:00:00Z"), session("c", "2026-11-05T10:00:00Z"), session("cur", "2026-11-06T10:00:00Z")];
  const { calls, state, observeTop, source } = setup(sessions);
  const view = await mount(() => React.createElement(TeacherThreadHistory, { source: source(), currentSessionId: "cur", MathText, observeTop }));
  try {
    assert.deepEqual(calls.restore, [], "nothing loads until the top is reached");
    await scrollTop(state);
    assert.deepEqual(calls.restore, ["c"]);
    assert.equal(view.findAll(".teacher-thread-segment").length, 1);
    await scrollTop(state);
    await scrollTop(state);
    assert.deepEqual(calls.restore, ["c", "b", "a"]);
    const segments = view.findAll(".teacher-thread-segment");
    assert.deepEqual(segments.map(item => item.getAttribute("data-segment-id")), ["a", "b", "c"], "oldest first; the current segment is not repeated");
    assert.equal(view.findAll(".teacher-thread-divider").length, 0, "the C1 rule divider is gone");
    const rows = view.findAll(".teacher-time-row");
    assert.equal(rows.length, 3, "one time row per segment");
    assert.match(rows[0].textContent || "", /11月1日/);
    assert.match(rows[0].textContent || "", /\d/);
    assert.match(view.container.textContent || "", /答 c/);
    assert.equal(view.findAll(".teacher-thread-sentinel").length, 0, "nothing more above");
    await scrollTop(state);
    assert.deepEqual(calls.restore, ["c", "b", "a"], "no further loads once everything is shown");
  } finally { view.unmount(); }
});

test("older segments are read-only: no choice, review, retry or redraw controls, and no send callbacks reach them", async () => {
  const sessions = [session("a", "2026-11-01T10:00:00Z"), session("cur", "2026-11-06T10:00:00Z")];
  const { state, observeTop, source } = setup(sessions);
  const view = await mount(() => React.createElement(TeacherThreadHistory, { source: source(), currentSessionId: "cur", MathText, observeTop }));
  try {
    await scrollTop(state);
    assert.match(view.container.textContent || "", /答 a/, "a reviewed message still shows as static content");
    const messages = view.find(".teacher-thread-messages");
    assert.equal(messages.querySelectorAll("button:not(.msc-line-fold-toggle)").length, 0, "no buttons in an older segment");
    assert.equal(messages.querySelectorAll(".msc-teacher-choices, .msc-teacher-offer, .msc-ai-error, .msc-line-awaiting").length, 0);
  } finally { view.unmount(); }

  // ChatMessages itself: readOnly hides the "waiting for you" line, the error + retry and the answer-bottom actions.
  const conversation = [msg("q", "user", "问"), msg("r", "assistant", "答吗？")];
  const retried: string[] = [];
  const props = { conversation, MathText, apiError: "出错了", retryContext: { base: [] }, onRetry: () => retried.push("retry"), onChooseChoice: () => retried.push("choose"), onStartReview: () => retried.push("review") };
  const live = await mount(() => React.createElement(ChatMessages, props));
  const frozen = await mount(() => React.createElement(ChatMessages, { ...props, readOnly: true }));
  try {
    assert.ok(live.findAll(".msc-ai-error button").length > 0, "the live conversation keeps its retry button");
    assert.equal(frozen.container.querySelectorAll(".msc-ai-error").length, 0);
    assert.equal(frozen.container.querySelectorAll(".msc-line-awaiting").length, 0);
    assert.deepEqual(retried, []);
  } finally { live.unmount(); frozen.unmount(); }
});

test("a summary-only segment with a cloud body is fetched automatically when it loads, once, without a click", async () => {
  const sessions = [session("s", "2026-11-01T10:00:00Z", { summaryOnly: true, cloudBody: true, messages: [{ role: "assistant", displayText: "摘要" }] }), session("cur", "2026-11-06T10:00:00Z")];
  const { calls, state, observeTop, source } = setup(sessions);
  const view = await mount(() => React.createElement(TeacherThreadHistory, { source: source(), currentSessionId: "cur", MathText, observeTop }));
  try {
    await scrollTop(state);
    await settle();
    assert.deepEqual(calls.full, ["s"], "full body comes from restoreConversation without clicking anything");
    assert.equal(view.findAll(".teacher-thread-summary button").length, 0, "no load button any more");
    assert.equal(calls.restore.length, 2, "messages are restored again from the full body");
    await settle();
    assert.deepEqual(calls.full, ["s"], "not fetched twice");
  } finally { view.unmount(); }
});

test("a failed automatic fetch shows the summary with a retry button; retry fetches again and nothing loops", async () => {
  const sessions = [session("s", "2026-11-01T10:00:00Z", { summaryOnly: true, cloudBody: true }), session("cur", "2026-11-06T10:00:00Z")];
  let attempts = 0;
  const { state, observeTop, source } = setup(sessions, { restoreConversation: async (id: string) => {
    attempts += 1;
    if (attempts === 1) throw new Error("offline");
    return { ...sessions.find(item => item.id === id), summaryOnly: false, messages: [{ role: "user", displayText: "全" }] };
  } });
  const view = await mount(() => React.createElement(TeacherThreadHistory, { source: source(), currentSessionId: "cur", MathText, observeTop }));
  try {
    await scrollTop(state);
    await settle();
    await settle();
    assert.equal(attempts, 1, "a failure is not retried on its own");
    assert.match(view.find(".teacher-thread-summary").textContent || "", new RegExp(teacherThreadCopy.loadFullFailed));
    const retry = view.find(".teacher-thread-summary button");
    assert.equal(retry.textContent, teacherThreadCopy.retryFull);
    await act(async () => { retry.dispatchEvent(new window.MouseEvent("click", { bubbles: true })); });
    await settle();
    assert.equal(attempts, 2);
    assert.equal(view.findAll(".teacher-thread-summary button").length, 0);
  } finally { view.unmount(); }
});

test("switching account clears loaded segments; a deleted segment disappears; reading never touches storage", async () => {
  const sessions = [session("a", "2026-11-01T10:00:00Z"), session("b", "2026-11-02T10:00:00Z"), session("cur", "2026-11-06T10:00:00Z")];
  const { state, observeTop, source } = setup(sessions);
  let owner = "u1";
  let list = sessions;
  const writes: string[] = [];
  const originalSet = window.localStorage.setItem.bind(window.localStorage);
  window.localStorage.setItem = ((key: string, value: string) => { writes.push(key); originalSet(key, value); }) as typeof window.localStorage.setItem;
  const view = await mount(() => React.createElement(TeacherThreadHistory, { source: source(owner, list), currentSessionId: "cur", MathText, observeTop }));
  try {
    await scrollTop(state);
    await scrollTop(state);
    assert.equal(view.findAll(".teacher-thread-segment").length, 2);
    list = sessions.filter(item => item.id !== "b");
    await view.rerender();
    assert.deepEqual(view.findAll(".teacher-thread-segment").map(item => item.getAttribute("data-segment-id")), ["a"], "deleted segment is gone");
    owner = "u2";
    await view.rerender();
    assert.equal(view.findAll(".teacher-thread-segment").length, 0, "the previous account's segments are not shown");
    assert.ok(!view.container.textContent?.includes("答 a"));
    await scrollTop(state);
    assert.deepEqual(view.findAll(".teacher-thread-segment").map(item => item.getAttribute("data-segment-id")), ["a"], "the new account loads its own list from the top");
    assert.deepEqual(writes, [], "viewing older segments writes nothing");
  } finally { window.localStorage.setItem = originalSet as typeof window.localStorage.setItem; view.unmount(); }
});

test("with no account or nothing older, nothing renders", async () => {
  const { observeTop, source } = setup([session("cur", "2026-11-06T10:00:00Z")]);
  const none = await mount(() => React.createElement(TeacherThreadHistory, { source: source("u1"), currentSessionId: "cur", MathText, observeTop }));
  const signedOut = await mount(() => React.createElement(TeacherThreadHistory, { source: source(""), currentSessionId: "", MathText, observeTop }));
  try {
    assert.equal(none.container.innerHTML, "");
    assert.equal(signedOut.container.innerHTML, "");
  } finally { none.unmount(); signedOut.unmount(); }
});

test("a failed segment load does not loop at the top: it retries only after the top is left and reached again", async () => {
  const sessions = [session("a", "2026-11-01T10:00:00Z"), session("cur", "2026-11-06T10:00:00Z")];
  let fail = true;
  const attempts: string[] = [];
  const { state, observeTop, source } = setup(sessions, { restoreMessages: async (item: any) => { attempts.push(item.id); if (fail) throw new Error("boom"); return [msg("m", "assistant", "答 a")]; } });
  const view = await mount(() => React.createElement(TeacherThreadHistory, { source: source(), currentSessionId: "cur", MathText, observeTop }));
  try {
    await scrollTop(state);
    assert.deepEqual(attempts, ["a"]);
    assert.match(view.container.textContent || "", new RegExp(teacherThreadCopy.loadOlderFailed));
    await scrollTop(state);
    assert.deepEqual(attempts, ["a"], "still at the top after the failure: no automatic retry");
    fail = false;
    await act(async () => { state.callbacks.at(-1)?.(false); });
    await scrollTop(state);
    assert.deepEqual(attempts, ["a", "a"]);
    assert.equal(view.findAll(".teacher-thread-segment").length, 1);
  } finally { view.unmount(); }
});
