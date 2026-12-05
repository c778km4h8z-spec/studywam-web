import test from "node:test";
import assert from "node:assert/strict";
import React, { act, useState } from "react";
import { createServer } from "vite";
import { mount, window } from "./support-dom.ts";
import { loadRuntimeHook } from "./helpers/loadRuntimeHook.ts";
import type useHistoryActions from "../src/history/useHistoryActions.ts";
import type { HistoryActionsDeps } from "../src/history/useHistoryActions.ts";
import type { StoredHistorySession } from "../src/history/runtimeTypes.ts";
import { shellCopy } from "../src/copy/shell.ts";
import { teacherPreview } from "../src/home/teacherPreview.ts";
import { homeCopy } from "../src/copy/home.ts";
import {
  RESUME_MAX_MESSAGES, learningDayKey, resumableTeacherSegment, teacherThreadSegments,
} from "../src/teacherThread/threadSegments.ts";
import useTeacherResume, { type TeacherResumeDeps } from "../src/teacherThread/useTeacherResume.ts";

const vite = await createServer({ server: { middlewareMode: true, hmr: false }, appType: "custom", logLevel: "silent" });
const { default: TeacherThreadHistory } = await vite.ssrLoadModule("/src/teacherThread/TeacherThreadHistory.tsx");
test.after(() => vite.close());

const MathText = ({ text }: { text: string }) => React.createElement("span", null, text);
// 本地时间 2026-11-07 14:00（学习日按本地时间算，所以测试也用本地时间构造）。
const NOW = new Date(2026, 10, 7, 14, 0, 0);
const at = (y: number, m: number, d: number, h = 10) => new Date(y, m - 1, d, h, 0, 0).toISOString();
const session = (id: string, updatedAt: string, extra: Record<string, unknown> = {}) => ({
  id, historyType: "solve", title: `题 ${id}`, problem: `问题 ${id}`, createdAt: updatedAt, updatedAt,
  messages: [{ role: "user", displayText: `问 ${id}` }, { role: "assistant", displayText: `答 ${id}` }], ...extra,
});
const manyMessages = (count: number) => Array.from({ length: count }, (_, index) => ({ role: index % 2 ? "assistant" : "user", displayText: `m${index}` }));

// ---------------------------------------------------------------------------
// 纯逻辑：哪一段该自动接上

test("learning day changes at 4 a.m. local time", () => {
  assert.equal(learningDayKey(new Date(2026, 10, 7, 3, 59)), "2026-11-06");
  assert.equal(learningDayKey(new Date(2026, 10, 7, 4, 0)), "2026-11-07");
  assert.equal(learningDayKey(new Date(2026, 10, 7, 23, 59)), "2026-11-07");
});

test("resumable segment: today's latest solve segment with a full local body", () => {
  const today = session("today", at(2026, 11, 7, 9));
  assert.equal(resumableTeacherSegment([session("old", at(2026, 11, 5)), today], NOW)?.id, "today");
  assert.equal(resumableTeacherSegment([today], new Date(2026, 10, 8, 3, 0))?.id, "today", "before 4 a.m. the next day is still the same learning day");
  assert.equal(resumableTeacherSegment([], NOW), null);
});

test("resumable segment: yesterday / completed / redo / too long / summary only / not solve are not resumed", () => {
  const cases: Record<string, any> = {
    yesterday: session("a", at(2026, 11, 6, 15)),
    completed: session("a", at(2026, 11, 7, 9), { completed: true }),
    redo: session("a", at(2026, 11, 7, 9), { wrongBookEntryId: "w1" }),
    tooLong: session("a", at(2026, 11, 7, 9), { messages: manyMessages(RESUME_MAX_MESSAGES + 1) }),
    summaryOnly: session("a", at(2026, 11, 7, 9), { summaryOnly: true, cloudBody: true }),
    legacyChat: session("a", at(2026, 11, 7, 9), { historyType: "chat" }),
  };
  for (const [name, item] of Object.entries(cases)) assert.equal(resumableTeacherSegment([item], NOW), null, name);
  assert.equal(resumableTeacherSegment([session("a", at(2026, 11, 7, 9), { messages: manyMessages(RESUME_MAX_MESSAGES) })], NOW)?.id, "a", "exactly 150 is fine");
  // 只看最新的一段：最新的不合格时不往前找。
  assert.equal(resumableTeacherSegment([session("ok", at(2026, 11, 7, 8)), session("done", at(2026, 11, 7, 9), { completed: true })], NOW), null);
});

// ---------------------------------------------------------------------------
// 启动恢复 hook：只做一次、条件、换账号、标记

function resumeHarness(initial: Partial<TeacherResumeDeps> = {}) {
  const calls: { id: string; silent: boolean; valid: () => boolean }[] = [];
  const state: { deps: TeacherResumeDeps; outcome: boolean | "throw"; silent: string } = {
    outcome: true, silent: "",
    deps: {
      ownerId: "u1", historyReady: true, onHome: true, sessions: [session("today", at(2026, 11, 7, 9))] as never,
      solveSessionId: "", conversationEmpty: true, redoActive: false, reviewRunning: false, reviewPaused: false,
      continuingHistoryId: "", chatInput: "", now: () => NOW,
      resume: async (target, options) => {
        calls.push({ id: target.id, silent: options.silent, valid: options.stillValid });
        if (state.outcome === "throw") throw new Error("boom");
        return state.outcome;
      },
      ...initial,
    },
  };
  function Probe() {
    state.silent = useTeacherResume(state.deps).silentSessionId;
    return React.createElement("output", null, state.silent);
  }
  const settle = () => act(async () => { for (let i = 0; i < 6; i += 1) await Promise.resolve(); await new Promise(done => window.setTimeout(done, 0)); });
  return {
    calls, state, settle,
    mount: () => mount(() => React.createElement(Probe)),
    update: async (view: { rerender: () => Promise<void> }, change: Partial<TeacherResumeDeps>) => { state.deps = { ...state.deps, ...change }; await view.rerender(); await settle(); },
  };
}

test("resume: today's conversation is picked up once the account history is ready, silently", async () => {
  const h = resumeHarness({ historyReady: false });
  const view = await h.mount();
  try {
    await h.settle();
    assert.equal(h.calls.length, 0, "waits for the history to load");
    await h.update(view, { historyReady: true });
    assert.deepEqual(h.calls.map(c => [c.id, c.silent]), [["today", true]]);
    assert.equal(h.state.silent, "today", "marker is set before the conversation is applied");
  } finally { view.unmount(); }
});

test("resume: waits for the home route, then happens once", async () => {
  const h = resumeHarness({ onHome: false });
  const view = await h.mount();
  try {
    await h.settle();
    assert.equal(h.calls.length, 0);
    await h.update(view, { onHome: true });
    assert.equal(h.calls.length, 1);
    // 之后用户点了「换个话题」（对话回到空），或离开又回来：不再自动接上。
    await h.update(view, { solveSessionId: "today", conversationEmpty: false });
    await h.update(view, { solveSessionId: "", conversationEmpty: true });
    await h.update(view, { onHome: false });
    await h.update(view, { onHome: true });
    assert.equal(h.calls.length, 1, "only once");
  } finally { view.unmount(); }
});

test("resume: not when there is already a conversation, a review, a redo, another history being continued, or typing", async () => {
  const blockers: Partial<TeacherResumeDeps>[] = [
    { conversationEmpty: false }, { reviewRunning: true }, { reviewPaused: true }, { redoActive: true },
    { continuingHistoryId: "other" }, { chatInput: "我先问一下" },
  ];
  for (const blocker of blockers) {
    const h = resumeHarness(blocker);
    const view = await h.mount();
    try {
      await h.settle();
      assert.equal(h.calls.length, 0, JSON.stringify(blocker));
      assert.equal(h.state.silent, "");
    } finally { view.unmount(); }
  }
});

test("resume: not when the latest segment is not eligible (yesterday, completed, redo, too long, summary only)", async () => {
  const lists = [
    [session("a", at(2026, 11, 6, 15))],
    [session("a", at(2026, 11, 7, 9), { completed: true })],
    [session("a", at(2026, 11, 7, 9), { wrongBookEntryId: "w" })],
    [session("a", at(2026, 11, 7, 9), { messages: manyMessages(151) })],
    [session("a", at(2026, 11, 7, 9), { summaryOnly: true, cloudBody: true })],
  ];
  for (const sessions of lists) {
    const h = resumeHarness({ sessions: sessions as never });
    const view = await h.mount();
    try { await h.settle(); assert.equal(h.calls.length, 0); } finally { view.unmount(); }
  }
});

test("resume: a new account is judged again; the other account's marker does not carry over", async () => {
  const h = resumeHarness();
  const view = await h.mount();
  try {
    await h.settle();
    assert.equal(h.calls.length, 1);
    await h.update(view, { ownerId: "u2", historyReady: false, sessions: [] as never });
    assert.equal(h.state.silent, "");
    await h.update(view, { historyReady: true, sessions: [session("u2-today", at(2026, 11, 7, 11))] as never });
    assert.deepEqual(h.calls.map(c => c.id), ["today", "u2-today"]);
  } finally { view.unmount(); }
});

test("resume: stillValid turns false when the learner starts typing or a review begins while the body loads", async () => {
  const h = resumeHarness();
  const view = await h.mount();
  try {
    await h.settle();
    assert.equal(h.calls[0].valid(), true);
    await h.update(view, { chatInput: "x" });
    assert.equal(h.calls[0].valid(), false);
    await h.update(view, { chatInput: "", reviewRunning: true });
    assert.equal(h.calls[0].valid(), false);
  } finally { view.unmount(); }
});

test("resume: the marker lasts only for that conversation; a failed or refused resume drops it at once", async () => {
  const h = resumeHarness();
  const view = await h.mount();
  try {
    await h.settle();
    assert.equal(h.state.silent, "today");
    await h.update(view, { solveSessionId: "today", conversationEmpty: false });
    assert.equal(h.state.silent, "today", "still marked while that conversation is on screen");
    await h.update(view, { solveSessionId: "another", conversationEmpty: false });
    assert.equal(h.state.silent, "", "opening another conversation later is a normal open");
  } finally { view.unmount(); }
  for (const outcome of [false, "throw"] as const) {
    const failing = resumeHarness();
    failing.state.outcome = outcome;
    const failView = await failing.mount();
    try { await failing.settle(); assert.equal(failing.calls.length, 1); assert.equal(failing.state.silent, "", String(outcome)); } finally { failView.unmount(); }
  }
});

// ---------------------------------------------------------------------------
// useHistoryActions 的静默继续：不切页、不弹错误、套用前复查

type Stored = StoredHistorySession;
async function actionsFixture(options: { restoreFails?: boolean } = {}) {
  const log: string[] = [];
  const errors: string[] = [];
  const loaded = await loadRuntimeHook<typeof useHistoryActions>("src/history/useHistoryActions.ts", {
    "src/history/historyImages.ts": {
      restoreHistoryMessages: async () => { if (options.restoreFails) throw new Error("restore failed"); return [{ id: "m", role: "user", displayText: "q", imageObjects: [], imageDataUrls: [] }]; },
      persistedImageStateFromSession: () => ({ persistedMessageImageIds: {} }),
    },
  });
  let actions!: ReturnType<typeof useHistoryActions>;
  function Probe() {
    const [continuingHistoryId, setContinuingHistoryId] = useState("");
    const deps: HistoryActionsDeps = {
      entries: [], flashcards: [], historyOwnerId: "u1", historySessions: [], setHistorySessions: () => {}, historyPruneAcknowledged: true,
      scheduleHistoryDeletionTombstones: () => {}, refreshLocalStudyData: async () => [],
      setLocalStorageError: (next: string | ((current: string) => string)) => { errors.push(typeof next === "function" ? next("") : next); },
      continuingHistoryId, setContinuingHistoryId: ((value: string) => { log.push(`continuing:${value}`); setContinuingHistoryId(value); }) as never,
      addingHistoryId: null, setAddingHistoryId: () => {},
      handleTabChange: ((tab: string) => { log.push(`tab:${tab}`); }) as never,
      handleSubjectChange: (subject: string) => { log.push(`subject:${subject}`); },
      addEntry: async () => "e",
      solve: { renameActiveSession: () => {}, resumeHistorySession: async (record: any) => { log.push(`resume:${record.id}`); } },
      explain: { resume: async () => {}, renameActiveSession: () => {} },
      chatThread: { resume: async () => {} }, cloudRuntime: { schedule: () => {} },
    };
    actions = loaded.hook(deps);
    return React.createElement("output", null, continuingHistoryId);
  }
  const view = await mount(() => React.createElement(Probe));
  return { log, errors, get actions() { return actions; }, close: async () => { view.unmount(); await loaded.close(); } };
}
const stored = (id: string, extra: Record<string, unknown> = {}) => ({ ...session(id, at(2026, 11, 7, 9)), subject: "math", ...extra }) as unknown as Stored;

test("silent continue: applies the conversation without switching page or marking a continuing history", async () => {
  const f = await actionsFixture();
  try {
    let applied = false;
    await act(async () => { applied = await f.actions.resumeTeacherSilently(stored("s1"), { stillValid: () => true }); });
    assert.equal(applied, true);
    assert.ok(f.log.includes("resume:s1"));
    assert.ok(!f.log.some(item => item.startsWith("tab:")), "no page switch");
    assert.ok(!f.log.some(item => item.startsWith("continuing:")), "does not look like the learner continuing another history");
    // 对照：普通继续会切页。
    await act(async () => { await f.actions.continueHistorySession(stored("s2")); });
    assert.ok(f.log.includes("tab:solve"));
  } finally { await f.close(); }
});

test("silent continue: refused when the learner started something meanwhile, and never shows an error when the body cannot be read", async () => {
  const f = await actionsFixture();
  try {
    let applied = true;
    await act(async () => { applied = await f.actions.resumeTeacherSilently(stored("s1"), { stillValid: () => false }); });
    assert.equal(applied, false);
    assert.ok(!f.log.includes("resume:s1"));
  } finally { await f.close(); }
  const broken = await actionsFixture({ restoreFails: true });
  try {
    let applied = true;
    await act(async () => { applied = await broken.actions.resumeTeacherSilently(stored("s1")); });
    assert.equal(applied, false);
    assert.deepEqual(broken.errors, [], "silent failure keeps the blank current segment, no error banner");
    await act(async () => { await broken.actions.continueHistorySession(stored("s2")); });
    assert.ok(broken.errors.length > 0, "the normal path still reports errors");
  } finally { await broken.close(); }
  const other = await actionsFixture();
  try {
    for (const extra of [{ historyType: "chat" }, { historyType: "explain" }, { summaryOnly: true }]) {
      let applied = true;
      await act(async () => { applied = await other.actions.resumeTeacherSilently(stored("s9", extra)); });
      assert.equal(applied, false, JSON.stringify(extra));
    }
    assert.deepEqual(other.log, []);
  } finally { await other.close(); }
});

// ---------------------------------------------------------------------------
// 「换个话题」文案、主页预览、刚结束的段立刻出现在上方

test("the new-chat entry reads 'New topic' in both languages, on the button label and tooltip", async () => {
  assert.match(shellCopy.newProblem, /^(换个话题|New topic)$/);
  const { readFile } = await import("node:fs/promises");
  const shell = await readFile(new URL("../src/app/AppShell.tsx", import.meta.url), "utf8");
  assert.match(shell, /className="msc-mobile-new"[^\n]*aria-label=\{shellCopy\.newProblem\} title=\{shellCopy\.newProblem\}/);
  const copy = await readFile(new URL("../src/copy/shell.ts", import.meta.url), "utf8");
  assert.match(copy, /newProblem: "换个话题"/);
  assert.match(copy, /newProblem: "New topic"/);
  const drawer = await readFile(new URL("../src/app/MobileDrawer.tsx", import.meta.url), "utf8");
  assert.match(drawer, /copy\.newProblem/);
});

test("teacher row preview: an empty current segment shows the last line of the latest teacher segment", () => {
  const previous = [{ role: "user", displayText: "问" }, { role: "assistant", displayText: "先想想条件是什么" }];
  assert.match(teacherPreview([], false, previous), /先想想条件是什么/);
  assert.equal(teacherPreview([], false, undefined), homeCopy.teacherIdle);
  assert.equal(teacherPreview([], false, []), homeCopy.teacherIdle);
  assert.match(teacherPreview([{ id: "m", role: "assistant", displayText: "当前段的话" }], false, previous), /当前段的话/, "a current segment wins");
  assert.notEqual(teacherPreview([], true, previous), teacherPreview([], false, previous), "a reply in progress still wins");
});

const settle = () => act(async () => { for (let i = 0; i < 6; i += 1) await Promise.resolve(); await new Promise(done => window.setTimeout(done, 0)); });

test("after 'New topic' the segment that just ended appears above the current one at once, even though older ones are loaded", async () => {
  const a = session("a", at(2026, 11, 1)), b = session("b", at(2026, 11, 3)), ended = session("ended", at(2026, 11, 7, 9));
  const restored: string[] = [];
  const restoreMessages = async (item: any) => { restored.push(item.id); return [{ id: `${item.id}-1`, role: "assistant", displayText: `答 ${item.id}`, apiContent: "", imageDataUrls: [], imageObjects: [] }]; };
  let callbacks: ((near: boolean) => void)[] = [];
  const observeTop = (_el: Element, onNear: (near: boolean) => void) => { callbacks.push(onNear); return () => {}; };
  let list: any[] = [a, b, session("cur", at(2026, 11, 6, 12))];
  let current = "cur";
  const view = await mount(() => React.createElement(TeacherThreadHistory, {
    source: { ownerId: "u1", sessions: list, restoreMessages }, currentSessionId: current, MathText, observeTop,
  }));
  try {
    await act(async () => { callbacks.at(-1)?.(true); }); await settle();
    await act(async () => { callbacks.at(-1)?.(true); }); await settle();
    assert.deepEqual(view.findAll(".teacher-thread-segment").map(item => item.getAttribute("data-segment-id")), ["a", "b"]);
    // 学生点「换个话题」：cur 变成历史里的普通一段，当前段变成新的（还没有 id）。
    list = [a, b, session("cur", at(2026, 11, 6, 12))];
    current = "";
    await view.rerender(); await settle();
    assert.deepEqual(view.findAll(".teacher-thread-segment").map(item => item.getAttribute("data-segment-id")), ["a", "b", "cur"], "no scroll to the top needed");
    assert.match(view.container.textContent || "", /答 cur/);
    // 之后再来一段更新的，同样直接补上，并且仍然按时间排在最下面。
    list = [a, b, session("cur", at(2026, 11, 6, 12)), ended];
    await view.rerender(); await settle();
    assert.deepEqual(view.findAll(".teacher-thread-segment").map(item => item.getAttribute("data-segment-id")), ["a", "b", "cur", "ended"]);
    assert.equal(restored.filter(id => id === "cur").length, 1, "loaded once");
  } finally { view.unmount(); }
});

test("a segment newer than the loaded ones is not loaded before anything has been scrolled into view", async () => {
  const restored: string[] = [];
  const restoreMessages = async (item: any) => { restored.push(item.id); return [{ id: "x", role: "assistant", displayText: "x", apiContent: "", imageDataUrls: [], imageObjects: [] }]; };
  const view = await mount(() => React.createElement(TeacherThreadHistory, {
    source: { ownerId: "u1", sessions: [session("a", at(2026, 11, 1)), session("b", at(2026, 11, 3))], restoreMessages }, currentSessionId: "", MathText,
    observeTop: () => () => {},
  }));
  try { await settle(); assert.deepEqual(restored, [], "still lazy: nothing loads until the top is reached"); } finally { view.unmount(); }
});

test("segments helper still orders by last activity (sanity for the resume candidate)", () => {
  const list = [session("b", at(2026, 11, 7, 9)), session("a", at(2026, 11, 7, 8))];
  assert.deepEqual(teacherThreadSegments(list as never).map(item => item.id), ["a", "b"]);
});
