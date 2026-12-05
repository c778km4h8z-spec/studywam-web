import test from "node:test";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import React, { act, useState } from "react";
import { createServer } from "vite";
import react from "@vitejs/plugin-react";
import { mount } from "./support-dom.ts";
import { persistFixtureHistory, wrapDurableStudyFetch } from "./support-durable-study.ts";
import { HISTORY_SUBJECT_INSTRUCTION } from "../shared/appNote.ts";
import { DEFAULT_SOLVE_SUBJECT, DEFAULT_SUBJECT, SUBJECT_ORDER, showsSubjectRow } from "../src/study/subjects.ts";
import { ROUTE_CONFIG } from "../src/app/routeConfig.ts";
import { chartColors } from "../src/theme.ts";
import type UseSolveType from "../src/solve/useSolveSession.ts";
import type { SolveSessionDeps } from "../src/solve/useSolveSession.ts";
import type UseSolveStartSubjectType from "../src/app/runtime/useSolveStartSubject.ts";
import type UseStudyViewModelType from "../src/app/runtime/useStudyViewModel.ts";

/*
 * F21 K3a：老师对话（主页）不再让学生选科目，新对话一律以 general 开始。
 * 书架、历史、报告、讲题的科目行 / 筛选保留；错题重做、继续历史仍用那道题 / 那段会话自己的学科。
 */

const vite = await createServer({ root: fileURLToPath(new URL("../", import.meta.url)), configFile: false, envFile: false,
  plugins: [react()], server: { middlewareMode: true, hmr: false, watch: null }, appType: "custom", logLevel: "silent",
  optimizeDeps: { noDiscovery: true, include: [] } });
const { default: useSolve } = await vite.ssrLoadModule("/src/solve/useSolveSession.ts") as { default: typeof UseSolveType };
const { default: useSolveStartSubject } = await vite.ssrLoadModule("/src/app/runtime/useSolveStartSubject.ts") as { default: typeof UseSolveStartSubjectType };
const { default: useStudyViewModel } = await vite.ssrLoadModule("/src/app/runtime/useStudyViewModel.ts") as { default: typeof UseStudyViewModelType };
test.after(() => vite.close());

const readSource = (path: string) => readFile(new URL(`../${path}`, import.meta.url), "utf8");

test("the top-bar subject row is gone on the teacher home page and kept everywhere it was", () => {
  assert.equal(showsSubjectRow("solve"), false);
  // Every other tab behaves exactly as before K3a.
  const hiddenBefore = new Set(["help", "subscription", "backup", "memory", "mine", "settings", "chat", "teammates", "review", "notebooks"]);
  const tabs = ROUTE_CONFIG.map((route) => String(route.tab));
  assert.ok(tabs.includes("solve") && tabs.includes("explain") && tabs.includes("history"));
  for (const tab of tabs) {
    if (tab === "solve") continue;
    assert.equal(showsSubjectRow(tab), !hiddenBefore.has(tab), tab);
  }
  for (const tab of ["explain", "history", "report", "wrongbook", "cards"]) {
    if (tabs.includes(tab)) assert.equal(showsSubjectRow(tab), true, `${tab} keeps its subject row`);
  }
});

test("App wires the subject row through showsSubjectRow, and the filter state is separate from the new-conversation subject", async () => {
  const app = await readSource("src/App.tsx");
  assert.match(app, /headerControls=\{\(\s*showsSubjectRow\(tab\) && \(\s*<SubjectRow/);
  // The filter (shelf / history / report / explain) still starts at the legacy default; the teacher conversation does not read it.
  assert.match(app, /const \[subject, setSubject\] = useState\(DEFAULT_SUBJECT\);/);
  assert.doesNotMatch(app, /useState\(DEFAULT_SOLVE_SUBJECT\)/);
  assert.match(app, /defaultSolveSubject: DEFAULT_SOLVE_SUBJECT,/);
  assert.match(app, /defaultSubject: DEFAULT_SUBJECT,/);
  const solveCall = app.slice(app.indexOf("const solve = useSolveSession({"));
  const solveArgs = solveCall.slice(0, solveCall.indexOf("\n  });"));
  assert.match(solveArgs, /\n    subject: solveStartSubject,/);
  assert.match(solveArgs, /handleSubjectChange: handleSolveSubjectChange,/);
  // The batch-check controller is gone (F20 H5b): nothing else on the home page reads the filter subject.
  assert.doesNotMatch(app, /useBatchCheckController/);
  // Explain keeps following the filter.
  const explainCall = app.slice(app.indexOf("const explain = useExplainSession({"));
  assert.match(explainCall.slice(0, explainCall.indexOf("\n  });")), /\n    subject,/);
});

test("an empty header-controls container takes no room (K3b)", async () => {
  const css = await readSource("src/paper-polish.css");
  assert.match(css, /\.msc-header-controls:empty\s*\{\s*display:\s*none;\s*\}/);
  // The shell renders the wrapper with just the slot, so a tab without a subject row leaves it with no children at all.
  assert.match(await readSource("src/app/AppShell.tsx"), /<div className="msc-header-controls">\{headerControls\}<\/div>/);
  assert.equal(showsSubjectRow("solve"), false);
});

test("the constants: new conversations start as general, legacy records still fall back to math", () => {
  assert.equal(DEFAULT_SOLVE_SUBJECT, "general");
  assert.equal(DEFAULT_SUBJECT, "math");
  assert.ok(SUBJECT_ORDER.includes(DEFAULT_SOLVE_SUBJECT));
});

type Api = ReturnType<typeof UseSolveType>;
type Snapshot = Parameters<SolveSessionDeps["persistHistorySnapshot"]>[0];
const noop = () => {};

async function harness(replies: string[], historySessions: any[] = []) {
  let api!: Api;
  let setCaption!: React.Dispatch<React.SetStateAction<string>>;
  let filter = "";
  let start = "";
  const owner = `synthetic-owner-${crypto.randomUUID()}`;
  const snapshots: Snapshot[] = [];
  const requests: any[] = [];
  const original = globalThis.fetch;
  let sequence = 0;
  const queue = wrapDurableStudyFetch(async (url, init = {}) => {
    assert.match(String(url), /\/api\/ask-claude$/);
    requests.push(JSON.parse(String(init.body)));
    return Response.json({ text: replies[requests.length - 1] ?? replies.at(-1) });
  });
  globalThis.fetch = (url, init = {}) => queue(url, init);
  const questionQueue: SolveSessionDeps["questionQueue"] = { pendingQuestions: null, doneIds: [], selectedQuestionIds: [],
    source: { text: "", images: [] }, setSelectedQuestionIds: noop, start: noop, reset: noop, markDone: noop };
  // Wired the way App.tsx wires it: the filter state is App's, the new-conversation subject comes from useSolveStartSubject.
  function Probe() {
    const [problemText, setProblemText] = useState("");
    setCaption = setProblemText;
    const [subject, setSubject] = useState(DEFAULT_SUBJECT);
    const { solveStartSubject, handleSolveSubjectChange, syncSolveEntry } = useSolveStartSubject(setSubject);
    api = useSolve({ accessToken: "synthetic-test-token", user: { id: owner },
      refreshSession: async () => ({ access_token: "synthetic-test-token" }), clearSession: noop,
      allFreeMode: true, isAdmin: false, applyUsageResult: noop, setSubscriptionNotice: noop,
      maxImagesThisTurn: 4, subject: solveStartSubject, defaultSolveSubject: DEFAULT_SOLVE_SUBJECT, defaultSubject: DEFAULT_SUBJECT, tab: "solve",
      handleSubjectChange: handleSolveSubjectChange, handleTabChange: noop, problemText, setProblemText, setChatInput: noop,
      setClassificationEditorEntryId: noop, setStopConfirmAction: noop, historyOwnerId: owner, historySessions,
      restoreHistoryMessages: async session => session.messages,
      persistedImageStateFromSession: () => ({ persistedMessageImageIds: {} }), canPersistHistory: () => true,
      persistHistorySnapshot: async payload => {
        if (payload.isCurrent && !payload.isCurrent()) return false;
        await persistFixtureHistory(payload.ownerId || owner, payload.session, payload.messages);
        snapshots.push(JSON.parse(JSON.stringify(payload)) as Snapshot);
        return true;
      },
      makeSessionId: () => `ui-session-${++sequence}`, questionQueue });
    syncSolveEntry(api.activeEntryId);
    filter = subject;
    start = solveStartSubject;
    return React.createElement("div", null, api.conversation.at(-1)?.displayText || "");
  }
  const view = await mount(() => React.createElement(Probe));
  await act(async () => { setCaption("Solve x^2-3x+2=0."); });
  return { view, snapshots, requests, get api() { return api; }, get filter() { return filter; }, get start() { return start; },
    restore: () => { view.unmount(); globalThis.fetch = original; } };
}

const mathReply = "先看这个二次方程怎么分解。\n科目：数学\n标题：二次函数求根";
const sent = (body: any) => JSON.stringify(body.messages);

test("a new teacher conversation is sent as general with the subject instruction, then becomes the teacher's subject", async () => {
  const h = await harness([mathReply, "继续。"]);
  try {
    assert.equal(h.start, "general");
    assert.equal(h.api.activeSubject, "general", "the locked subject starts as general");
    await act(async () => { await h.api.runTurn("", true); });
    assert.equal(h.requests[0].subject, "general");
    assert.ok(sent(h.requests[0]).includes(HISTORY_SUBJECT_INSTRUCTION));
    assert.equal(h.api.activeSubject, "math");
    assert.equal(h.snapshots.at(-1)!.subjectKey, "math");
    assert.equal(h.filter, "math", "the shelf / history filter is not touched by the conversation");
    await act(async () => { await h.api.runTurn("为什么？", false); });
    assert.equal(h.requests[1].subject, "math");
  } finally { h.restore(); }
});

test("redoing a wrong-book entry still uses that entry's own subject, and the next new conversation is general again", async () => {
  const h = await harness(["看这道化学题。\n标题：配平", "新对话回复。"]);
  try {
    await act(async () => { await h.api.openForRedo({ id: "wrong-1", subject: "chemistry", problem: "配平 H2 + O2 -> H2O" }); });
    assert.equal(h.api.activeEntryId, "wrong-1");
    assert.equal(h.api.activeSubject, "chemistry");
    assert.equal(h.start, "chemistry");
    assert.equal(h.filter, "chemistry", "the shelf filter follows the redo, as before");
    await act(async () => { await h.api.runTurn("", true); });
    assert.equal(h.requests[0].subject, "chemistry");
    assert.equal(sent(h.requests[0]).includes(HISTORY_SUBJECT_INSTRUCTION), false, "redo never asks the teacher for a subject");
    assert.equal(h.api.activeSubject, "chemistry");
    // Leaving the redo (a new problem) puts the start subject back to general.
    await act(async () => { await h.api.resetSolve(); });
    assert.equal(h.api.activeEntryId, null);
    assert.equal(h.start, "general");
    await act(async () => { await h.api.runTurn("", true); });
    assert.equal(h.requests[1].subject, "general");
    assert.ok(sent(h.requests[1]).includes(HISTORY_SUBJECT_INSTRUCTION));
  } finally { h.restore(); }
});

test("a wrong-book entry without a subject falls back to the legacy default (math), not general", async () => {
  const h = await harness(["看这道题。\n标题：旧题"]);
  try {
    await act(async () => { await h.api.openForRedo({ id: "wrong-legacy", problem: "旧错题" }); });
    assert.equal(h.api.activeSubject, "math");
    assert.equal(h.start, "math");
    await act(async () => { await h.api.runTurn("", true); });
    assert.equal(h.requests[0].subject, "math");
  } finally { h.restore(); }
});

test("continuing a history session keeps that session's subject", async () => {
  const session = {
    id: "history-physics", historyType: "solve", subject: "physics", createdAt: "2026-10-28T10:00:00.000Z", updatedAt: "2026-10-28T10:05:00.000Z",
    problem: "自由落体", title: "自由落体", completed: false,
  };
  const messages = [
    { id: "m1", role: "user", displayText: "自由落体", apiContent: "自由落体" },
    { id: "m2", role: "assistant", displayText: "下落多久？", apiContent: "下落多久？" },
  ];
  const h = await harness(["还差一步。"], [session]);
  try {
    await act(async () => { await h.api.resumeHistorySession(session, messages, {}); });
    assert.equal(h.api.activeSubject, "physics");
    await act(async () => { await h.api.runTurn("三秒", false); });
    assert.equal(h.requests[0].subject, "physics");
    assert.equal(sent(h.requests[0]).includes(HISTORY_SUBJECT_INSTRUCTION), false);
  } finally { h.restore(); }
});

test("the home page's solveSubject and last-stopped session do not follow the subject filter", async () => {
  const stopped = (id: string, subject: string, stoppedAt: string) => ({
    id, historyType: "solve", subject, completed: false, title: id, problem: id, lastStoppedAt: stoppedAt,
    messages: [{ role: "user", displayText: "题" }, { role: "assistant", displayText: "下一步是什么？" }],
  });
  const sessions = [stopped("physics-old", "physics", "2026-10-28T08:00:00.000Z"), stopped("math-new", "math", "2026-10-29T08:00:00.000Z")];
  let model!: ReturnType<typeof UseStudyViewModelType>;
  function Probe({ filter, conversation, activeSubject }: { filter: string; conversation: unknown[]; activeSubject: string }) {
    model = useStudyViewModel({
      entries: [], flashcards: [], notebooks: [], historySessions: sessions as never, subject: filter, solveStartSubject: "general", subjectViewAll: false,
      chart: chartColors("day"), solve: { conversation, activeSubject } as never, handleSubjectChange: noop,
      continueHistorySession: (async () => {}) as never, setHistoryFocusSessionId: noop as never, handleTabChange: noop as never,
    });
    return null;
  }
  for (const filter of ["math", "physics", "chemistry", "general"]) {
    const view = await mount(() => React.createElement(Probe, { filter, conversation: [], activeSubject: "general" }));
    try {
      assert.equal(model.lastStoppedSession?.session.id, "math-new", `filter ${filter}: the newest stopped session, whatever the subject`);
      assert.equal(model.solveSubject, "general", `filter ${filter}: a new conversation shows general`);
      // The subject-filtered history lists keep following the filter.
      assert.deepEqual(model.subjectSolveHistory.map((session: any) => session.id), sessions.filter(s => s.subject === filter).map(s => s.id));
    } finally { view.unmount(); }
  }
  const view = await mount(() => React.createElement(Probe, { filter: "chemistry", conversation: [{ role: "user" }], activeSubject: "physics" }));
  try { assert.equal(model.solveSubject, "physics", "a running conversation shows its own locked subject"); } finally { view.unmount(); }
});
