import test from "node:test";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
import React, { act, useState } from "react";
import { createServer } from "vite";
import react from "@vitejs/plugin-react";
import { mount } from "./support-dom.ts";
import { persistFixtureHistory, wrapDurableStudyFetch } from "./support-durable-study.ts";
import { HISTORY_SUBJECT_INSTRUCTION, HISTORY_TITLE_INSTRUCTION } from "../shared/appNote.ts";
import { createTeachingReplyProjector } from "../shared/teachingReply.ts";
import { visibleStudyAnswer } from "../shared/studyAnswerText.ts";
import { sessionAsksSubject, solveFirstTurnNote } from "../src/solve/firstTurnPrompt.ts";
import type UseSolveType from "../src/solve/useSolveSession.ts";
import type { SolveSessionDeps } from "../src/solve/useSolveSession.ts";

const vite = await createServer({ root: fileURLToPath(new URL("../", import.meta.url)), configFile: false, envFile: false,
  plugins: [react()], server: { middlewareMode: true, hmr: false, watch: null }, appType: "custom", logLevel: "silent",
  optimizeDeps: { noDiscovery: true, include: [] } });
const { default: useSolve } = await vite.ssrLoadModule("/src/solve/useSolveSession.ts") as { default: typeof UseSolveType };
test.after(() => vite.close());

const subjectLine = (label: string) => `科目：${label}`;
const withLines = (body: string, label: string, title = "二次函数求根") => `${body}\n${subjectLine(label)}\n标题：${title}`;
const detector = (extra: Record<string, unknown> = {}) => createTeachingReplyProjector({ student: "", evaluation: false, detectSubject: true, ...extra });

test("the subject instruction is only in a general new-session first turn, before the title instruction", () => {
  const asked = solveFirstTurnNote({ askSubject: true });
  assert.ok(asked.includes(HISTORY_SUBJECT_INSTRUCTION));
  assert.ok(asked.indexOf(HISTORY_SUBJECT_INSTRUCTION) < asked.indexOf(HISTORY_TITLE_INSTRUCTION), "subject line is requested before the title line");
  for (const note of [solveFirstTurnNote(), solveFirstTurnNote({}), solveFirstTurnNote({ askSubject: false }),
    solveFirstTurnNote({ redo: true }), solveFirstTurnNote({ redo: true, askSubject: true })]) {
    assert.equal(note.includes(HISTORY_SUBJECT_INSTRUCTION), false);
    assert.ok(note.includes(HISTORY_TITLE_INSTRUCTION), "the title instruction is untouched");
  }
  assert.equal(solveFirstTurnNote({ focus: "F" }), solveFirstTurnNote({ focus: "F", askSubject: false }));
});

test("sessionAsksSubject reads the message that was sent, so recovery and retry see the same answer", () => {
  const note = solveFirstTurnNote({ askSubject: true });
  const plain = solveFirstTurnNote();
  assert.equal(sessionAsksSubject([{ role: "user", apiContent: `q\n${note}` }]), true);
  assert.equal(sessionAsksSubject([{ role: "user", apiContent: [{ type: "image" }, { type: "text", text: `q${note}` }] }]), true);
  assert.equal(sessionAsksSubject([{ role: "user", apiContent: `q\n${plain}` }]), false);
  assert.equal(sessionAsksSubject([]), false);
  // The instruction stays in the first student message and goes out again with every later turn, so every turn hides the line.
  assert.equal(sessionAsksSubject([
    { role: "user", apiContent: `q\n${note}` }, { role: "assistant", apiContent: "a" }, { role: "user", apiContent: "next" },
  ]), true, "a later turn of the same session still asks (the first student message carries the instruction)");
  assert.equal(sessionAsksSubject([
    { role: "user", apiContent: `q\n${plain}` }, { role: "assistant", apiContent: "a" }, { role: "user", apiContent: `next\n${note}` },
  ]), false, "only the first student message counts");
});

test("the parser takes the subject, then the title, and removes both from the body", () => {
  const reply = detector().finish(withLines("先看判别式。", "数学"));
  assert.equal(reply.subject, "math");
  assert.equal(reply.title, "二次函数求根");
  assert.equal(reply.displayText, "先看判别式。");
  assert.equal(reply.hasVisibleAnswer, true);
  for (const [label, subject] of [["数学", "math"], ["化学", "chemistry"], ["物理", "physics"], ["生物", "biology"], ["其他", "general"]] as const) {
    assert.equal(detector().finish(withLines("正文", label)).subject, subject);
  }
  // Subject as the very last line (no title), with a half-width colon and spaces.
  const last = detector().finish("正文\n  科目: 物理 ");
  assert.equal(last.subject, "physics");
  assert.equal(last.displayText, "正文");
  assert.equal(last.title, "");
});

test("internal markers are handled before the subject: a valid verdict is kept, an unfinished block never yields a subject", () => {
  const marker = '<node-evaluation>{"schemaVersion":1,"source":"ai","verdict":"stuck"}</node-evaluation>';
  const ok = detector({ evaluation: true, expectedTargetMessageId: "current" }).finish(`${marker}\n${withLines("引导。", "化学", "配平方程式")}`);
  assert.equal(ok.subject, "chemistry");
  assert.equal(ok.title, "配平方程式");
  assert.equal(ok.evaluation?.targetMessageId, "current");
  assert.equal(ok.displayText, "引导。");
  const open = detector({ evaluation: true, expectedTargetMessageId: "current" })
    .finish('引导。<node-evaluation>{"schemaVersion":1\n科目：数学\n标题：二次函数');
  assert.equal(open.subject, null);
  assert.equal(open.evaluation, undefined);
  assert.doesNotMatch(open.displayText, /科目|node-evaluation|schemaVersion/);
});

test("old replies and replies from other turns keep the old parse", () => {
  const raw = withLines("先看判别式。", "数学");
  const old = createTeachingReplyProjector({ student: "", evaluation: false }).finish(raw);
  assert.equal(old.subject, null, "no detectSubject, no subject");
  assert.equal(old.displayText, `先看判别式。\n${subjectLine("数学")}`, "the line is not touched and the title still is");
  assert.equal(old.title, "二次函数求根");
  const none = detector().finish("先看判别式。\n标题：二次函数求根");
  assert.equal(none.subject, null);
  assert.equal(none.displayText, "先看判别式。");
  assert.equal(none.title, "二次函数求根");
  const notFive = detector().finish(withLines("正文", "经济"));
  assert.equal(notFive.subject, null);
  assert.equal(notFive.title, "二次函数求根");
  const middle = detector().finish("科目：数学\n正文继续\n标题：T");
  assert.equal(middle.subject, null, "only the line right before the title (or the last line) counts");
  // Without the option the stream filter is the old one.
  assert.equal(visibleStudyAnswer(`正文\n${subjectLine("数学")}\n标题：T`), `正文\n${subjectLine("数学")}`);
});

test("the subject line never flashes while streaming, in any chunking", () => {
  const raw = withLines("先看判别式 $b^2-4ac$。\n再看根。", "数学");
  const at = raw.indexOf("科");
  const chunkings: string[][] = [Array.from(raw), raw.split(/(?<=\n)/), [raw.slice(0, at + 1), raw.slice(at + 1, at + 3), raw.slice(at + 3)]];
  for (const chunks of chunkings) {
    const projector = detector();
    for (const chunk of chunks) {
      const shown = projector.push(chunk).displayText;
      assert.doesNotMatch(shown, /科目|标题/, `no metadata after ${JSON.stringify(chunk)}`);
    }
    assert.equal(projector.snapshotForStop().displayText, "先看判别式 $b^2-4ac$。\n再看根。");
    assert.equal(projector.finish().displayText, "先看判别式 $b^2-4ac$。\n再看根。");
  }
  // Bold form, and a subject line that ends the reply.
  const bold = detector();
  for (const chunk of Array.from("正文\n**科目：物理**")) assert.doesNotMatch(bold.push(chunk).displayText, /科目|\*\*/);
  assert.equal(bold.finish().subject, "physics");
  // A body line that only starts with the word is shown once the line shows it is not a subject line.
  const body = detector();
  assert.equal(body.push("科目标准如下\n科目：经济学是另一回事\n").displayText, "科目标准如下\n科目：经济学是另一回事");
});

test("a reply that is only the subject and title lines has no visible answer", () => {
  assert.equal(detector().finish(`${subjectLine("数学")}\n标题：T`).hasVisibleAnswer, false);
});

type Api = ReturnType<typeof UseSolveType>;
type Snapshot = Parameters<SolveSessionDeps["persistHistorySnapshot"]>[0];
const noop = () => {};

async function harness(subject: string, replies: string[]) {
  let api!: Api;
  let setCaption!: React.Dispatch<React.SetStateAction<string>>;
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
  function Probe() {
    const [problemText, setProblemText] = useState("");
    setCaption = setProblemText;
    api = useSolve({ accessToken: "synthetic-test-token", user: { id: owner },
      refreshSession: async () => ({ access_token: "synthetic-test-token" }), clearSession: noop,
      allFreeMode: true, isAdmin: false, applyUsageResult: noop, setSubscriptionNotice: noop,
      maxImagesThisTurn: 4, subject, defaultSolveSubject: subject, defaultSubject: subject, tab: "solve",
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
      makeSessionId: () => `subject-session-${++sequence}`, questionQueue });
    return React.createElement("div", null, api.conversation.at(-1)?.displayText || "");
  }
  const view = await mount(() => React.createElement(Probe));
  await act(async () => { setCaption("Solve x^2-3x+2=0."); });
  return { view, snapshots, requests, get api() { return api; }, restore: () => { view.unmount(); globalThis.fetch = original; } };
}
type Harness = Awaited<ReturnType<typeof harness>>;
const sent = (body: any) => JSON.stringify(body.messages);
const lastSubject = (h: Harness) => h.snapshots.at(-1)!.subjectKey;
const instructionCount = (body: any) => body.messages.filter((m: any) => JSON.stringify(m).includes(HISTORY_SUBJECT_INSTRUCTION)).length;
const mathReply = withLines("先看这个二次方程怎么分解。", "数学");

test("a general session's first reply names math: instruction sent, line hidden, session subject written back and saved", async () => {
  const h = await harness("general", [mathReply, "继续。\n科目：物理\n标题：别的标题"]);
  try {
    await act(async () => { await h.api.runTurn("", true); });
    assert.ok(sent(h.requests[0]).includes(HISTORY_SUBJECT_INSTRUCTION));
    assert.equal(h.requests[0].subject, "general");
    assert.equal(h.api.activeSubject, "math");
    const message = h.api.conversation.at(-1)!;
    assert.equal(message.displayText, "先看这个二次方程怎么分解。");
    assert.doesNotMatch(String(message.apiContent), /科目/);
    assert.equal(lastSubject(h), "math", "the history write after the reply uses the new subject");
    assert.equal(h.snapshots.at(-1)!.session.title, "二次函数求根");
    // Later turns go out as math with no second instruction; a stray subject line changes nothing.
    await act(async () => { await h.api.runTurn("为什么？", false); });
    assert.equal(h.requests[1].subject, "math");
    assert.equal(instructionCount(h.requests[1]), 1, "only the original first message carries the instruction");
    assert.equal(h.api.activeSubject, "math");
    assert.equal(lastSubject(h), "math");
    assert.equal(h.snapshots.at(-1)!.session.title, "二次函数求根", "a later title line never renames the session");
    // Review fix: the second turn is hidden too, not just not written back.
    assert.equal(h.api.conversation.at(-1)!.displayText, "继续。", "the subject line of a later turn is never shown");
    assert.equal((h.snapshots.at(-1)!.messages as any[]).at(-1).displayText, "继续。", "nor saved");
  } finally { h.restore(); }
});

test("review fix: a later turn hides the subject line even when the first turn wrote none or said other; the subject stays", async () => {
  const h = await harness("general", [withLines("闲聊。", "其他"), "继续聊。\n科目：物理\n标题：别的标题"]);
  try {
    await act(async () => { await h.api.runTurn("", true); });
    assert.equal(h.api.activeSubject, "general");
    await act(async () => { await h.api.runTurn("再说一点", false); });
    assert.equal(h.requests[1].subject, "general");
    assert.equal(h.api.conversation.at(-1)!.displayText, "继续聊。", "hidden although the session is still general");
    assert.equal(h.api.activeSubject, "general", "the first successful reply decided: other stays other");
    assert.equal(lastSubject(h), "general");
  } finally { h.restore(); }
});

test("review fix: when the first turn wrote nothing back (it failed), the first successful later reply with a real subject does", async () => {
  // A reply that is only the metadata lines has no visible answer: the first turn fails and nothing is written back.
  const h = await harness("general", [`${subjectLine("数学")}\n标题：T`, withLines("先看判别式。", "数学")]);
  try {
    await act(async () => { await h.api.runTurn("", true); });
    assert.equal(h.api.activeSubject, "general");
    assert.ok(h.api.apiError, "the first turn failed");
    await act(async () => { await h.api.runTurn("再试一次", false); });
    assert.equal(h.api.conversation.at(-1)!.displayText, "先看判别式。");
    assert.equal(h.api.activeSubject, "math");
    assert.equal(lastSubject(h), "math");
  } finally { h.restore(); }
});

test("a general session stays general when the teacher says other, writes no line, or writes an unknown subject", async () => {
  for (const reply of [withLines("闲聊。", "其他"), "正文。\n标题：随便聊聊", withLines("正文。", "经济"), "正文。"]) {
    const h = await harness("general", [reply]);
    try {
      await act(async () => { await h.api.runTurn("", true); });
      assert.equal(h.api.activeSubject, "general", reply);
      assert.equal(lastSubject(h), "general", reply);
    } finally { h.restore(); }
  }
});

test("a session with a chosen subject gets no instruction, keeps its subject, and old-style replies are untouched", async () => {
  const h = await harness("chemistry", [mathReply]);
  try {
    await act(async () => { await h.api.runTurn("", true); });
    assert.equal(sent(h.requests[0]).includes(HISTORY_SUBJECT_INSTRUCTION), false);
    assert.equal(h.requests[0].subject, "chemistry");
    assert.equal(h.api.activeSubject, "chemistry");
    assert.equal(lastSubject(h), "chemistry");
    assert.equal(h.api.conversation.at(-1)!.displayText, "先看这个二次方程怎么分解。\n科目：数学", "without the instruction the line is not interpreted");
    assert.equal(h.snapshots.at(-1)!.session.title, "二次函数求根");
  } finally { h.restore(); }
});
