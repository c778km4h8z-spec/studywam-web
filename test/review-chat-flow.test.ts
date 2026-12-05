import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createServer } from "vite";
import { window } from "./support-dom.ts";
import { reviewMarkFrom } from "../shared/reviewChat.ts";
import { canonicalSession, validateConversation } from "../shared/conversationCloud.ts";

Object.defineProperty(globalThis, "localStorage", { value: window.localStorage, configurable: true });

const vite = await createServer({ server: { middlewareMode: true, hmr: false }, appType: "custom", logLevel: "silent" });
const model = await vite.ssrLoadModule("/src/reviewChat/reviewChatModel.ts");
const { createReviewChatSession, localReviewChatStore } = await vite.ssrLoadModule("/src/reviewChat/reviewChatSession.ts");
const { buildHistoryMessageRecords } = await vite.ssrLoadModule("/src/history/historyPersistence.ts");
const { restoreHistoryMessages } = await vite.ssrLoadModule("/src/history/historyRestoration.ts");
const { normalizeMessage } = await vite.ssrLoadModule("/src/ui/workingLineModel.ts");
const { reviewChatCopy } = await vite.ssrLoadModule("/src/copy/reviewChat.ts");
const { default: ReviewChatItemActions } = await vite.ssrLoadModule("/src/reviewChat/ReviewChatItemActions.tsx");
const { default: ReviewChatBar } = await vite.ssrLoadModule("/src/reviewChat/ReviewChatBar.tsx");
const { TeacherToolActionsView } = await vite.ssrLoadModule("/src/solve/TeacherToolActions.tsx");
test.after(() => vite.close());

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const MathText = ({ text }: { text: string }) => React.createElement("span", null, text);

type Item = { kind: "card" | "wrong"; id: string; dueAt: string; status: "active"; title: string; subtitle: string; reviewAction: string; locked: boolean; createdAt: string; reviewCount: number };
const item = (kind: "card" | "wrong", id: string, reviewCount = 0): Item => ({
  kind, id, dueAt: "2026-10-26", status: "active", title: `${kind} ${id}`, subtitle: "", reviewAction: kind === "card" ? "card-recall" : "wrong-practice",
  locked: false, createdAt: "2026-10-01", reviewCount,
});

function memoryStore() {
  const data = new Map<string, unknown>();
  return {
    data,
    read: (ownerId: string) => (data.get(ownerId) as any) ?? null,
    write: (checkpoint: any) => { data.set(checkpoint.ownerId, JSON.parse(JSON.stringify(checkpoint))); },
    clear: (ownerId: string) => { data.delete(ownerId); },
  };
}

/** A fake teacher page: one conversation, page messages applied the way useSolveSession.applyPageMessages does. */
function harness(items: Item[], options: { failFirstSaveOf?: string; store?: ReturnType<typeof memoryStore> } = {}) {
  const state = { sessionId: "", conversation: [] as any[], busy: false, persisted: [] as Array<[string, string, number]>, failed: new Set<string>() };
  const store = options.store ?? memoryStore();
  let counter = 0;
  const available = items.slice();
  const deps = {
    ownerId: () => "owner-1",
    items: () => ({ available, due: available.filter(candidate => candidate.status === "active" && candidate.dueAt <= "2026-10-26") }),
    content: (current: Item) => current.kind === "card"
      ? { kind: "card", front: `front ${current.id}`, back: `back ${current.id}` }
      : { kind: "wrong", problem: `problem ${current.id}`, stuckPoint: "sign of x", images: [{ dataUrl: "data:image/png;base64,AAAA", mediaType: "image/png", base64: "AAAA" }] },
    persistGrade: (current: Item, quality: number) => {
      const key = `${current.kind}:${current.id}`;
      if (options.failFirstSaveOf === key && !state.failed.has(key)) { state.failed.add(key); return false; }
      state.persisted.push([current.kind, current.id, quality]);
      const index = available.findIndex(candidate => candidate.id === current.id && candidate.kind === current.kind);
      available[index] = { ...available[index], reviewCount: available[index].reviewCount + 1, dueAt: "2026-11-02" };
      return true;
    },
    canExecute: () => true,
    sessionId: () => state.sessionId,
    apply: async (update: (messages: any[]) => any[], applyOptions: { createSession?: { title: string } } = {}) => {
      if (state.busy) return false;
      if (!state.sessionId) {
        if (!applyOptions.createSession) return false;
        state.sessionId = "session-review";
        state.conversation = [];
      }
      state.conversation = update(state.conversation);
      return true;
    },
    makeId: () => `msg-${++counter}`,
    store,
    title: () => "Review",
  };
  const session = createReviewChatSession(deps);
  session.load();
  return { session, state, store };
}

const marks = (messages: any[]) => messages.map(message => message.review ? `${message.review.kind}${message.review.grade ?? ""}` : message.role);

test("review mark: one canonical form, page (assistant) messages only, ratings per kind", () => {
  assert.deepEqual(reviewMarkFrom({ kind: "card", id: "card-1", position: 1, total: 3, grade: 3 }), { kind: "card", id: "card-1", position: 1, total: 3, grade: 3 });
  assert.deepEqual(reviewMarkFrom({ kind: "summary", position: 2, total: 3 }), { kind: "summary", position: 2, total: 3 });
  assert.equal(reviewMarkFrom({ kind: "wrong", id: "w", position: 1, total: 1, grade: 3 }), null, "a wrong question has only got it / needs practice");
  assert.equal(reviewMarkFrom({ kind: "card", id: "c", position: 4, total: 3 }), null);
  assert.equal(reviewMarkFrom({ kind: "card", position: 1, total: 3 }), null, "an item needs its id");
  assert.equal(reviewMarkFrom({ kind: "summary", id: "x", position: 1, total: 3 }), null);
  assert.equal(reviewMarkFrom({ kind: "pause", position: 1, total: 3, grade: 5 }), null);
  assert.equal(reviewMarkFrom({ kind: "quiz", position: 1, total: 3 }), null);
  assert.equal(reviewMarkFrom({ kind: "card", id: "bad id!", position: 1, total: 3 }), null);
});

test("cloud whitelist keeps the review mark on assistant messages and refuses it anywhere else", () => {
  const session = (review: unknown, role = "assistant") => ({
    id: "session-review", title: "Review", messages: [
      { id: "msg-1", role, displayText: "front", review },
      { id: "msg-2", role: "user", displayText: "my answer" },
    ],
  });
  const document = (value: any) => ({ schemaVersion: 1, imageMode: "text", session: canonicalSession(value), assets: [] });
  const ok = document(session({ kind: "card", id: "card-1", position: 1, total: 2, grade: 5 }));
  assert.deepEqual(ok.session.messages[0].review, { kind: "card", id: "card-1", position: 1, total: 2, grade: 5 });
  assert.doesNotThrow(() => validateConversation(ok));
  assert.throws(() => validateConversation(document(session({ kind: "card", id: "card-1", position: 1, total: 2 }, "user"))), /invalid_review_mark/);
  assert.throws(() => validateConversation(document(session({ kind: "wrong", id: "w", position: 1, total: 2, grade: 3 }))), /invalid_review_mark/);
  assert.throws(() => validateConversation(document(session({ kind: "card", id: "card-1", position: 1, total: 2, extra: true }))), /invalid_review_mark/);
  // Old documents without the field still validate.
  assert.doesNotThrow(() => validateConversation(document({ id: "old", messages: [{ id: "m", role: "user", displayText: "q" }] })));
});

test("local history keeps the mark through save and restore; the transcript reads it", async () => {
  const records = buildHistoryMessageRecords([
    { id: "msg-1", role: "assistant", displayText: "front", review: { kind: "card", id: "card-1", position: 1, total: 2, grade: 0 } },
    { id: "msg-2", role: "user", displayText: "answer", review: { kind: "card", id: "card-1", position: 1, total: 2 } },
    { id: "msg-3", role: "assistant", displayText: "bad", review: { kind: "card", position: 1, total: 2 } },
  ]);
  assert.deepEqual(records[0].review, { kind: "card", id: "card-1", position: 1, total: 2, grade: 0 });
  assert.equal(records[1].review, undefined, "a learner message never carries a mark");
  assert.equal(records[2].review, undefined, "an invalid mark is dropped");
  const restored = await restoreHistoryMessages({ id: "s", messages: records }, { getImage: async () => null, readImage: async () => ({ dataUrl: "", mediaType: "", base64: "" }) });
  assert.deepEqual(restored[0].review, records[0].review);
  assert.deepEqual(normalizeMessage(restored[0]).review, records[0].review);
  assert.equal(normalizeMessage({ role: "user", displayText: "x", review: records[0].review }).review, undefined);
});

test("what the teacher is sent: cards and page lines are left out, a wrong question goes as the problem with its pictures", () => {
  const card = model.itemPageMessage({ kind: "card", id: "c1" }, { kind: "card", front: "F", back: "SECRET BACK" }, 1, 3, "m1");
  const wrong = model.itemPageMessage({ kind: "wrong", id: "w1" }, { kind: "wrong", problem: "Solve x+1=2", images: [{ dataUrl: "data:image/png;base64,QUJD", mediaType: "image/png", base64: "QUJD" }] }, 2, 3, "m3");
  const summary = model.summaryPageMessage([{ kind: "card", id: "c1", quality: 5, title: "F" }], 3, "m5");
  assert.ok(!JSON.stringify(card).includes("SECRET BACK"), "a card's back is never in its message");
  const base = [
    { id: "u0", role: "user", displayText: "hi", apiContent: "hi" },
    card,
    { id: "u1", role: "user", displayText: "my answer", apiContent: "my answer" },
    wrong,
    { id: "u2", role: "user", displayText: "x=1", apiContent: "x=1" },
    summary,
  ];
  const sent = model.reviewRequestBase(base);
  assert.deepEqual(sent.map((message: any) => message.id), ["u0", "u1", "m3", "u2"]);
  const problem = sent[2];
  assert.equal(problem.role, "user");
  assert.equal(problem.apiContent[0].type, "image");
  assert.equal(problem.apiContent[0].source.data, "QUJD");
  assert.match(problem.apiContent[1].text, /saved wrong question/);
  assert.match(problem.apiContent[1].text, /Solve x\+1=2/);
  assert.equal(base[3].role, "assistant", "the conversation itself is not changed");
  // A conversation without review messages is passed through as is.
  const plain = [{ id: "a", role: "user", apiContent: "q" }, { id: "b", role: "assistant", apiContent: "r" }];
  assert.deepEqual(model.reviewRequestBase(plain), plain);
});

test("card then wrong question: rating saves first, the next item appears, the round ends with a summary", async () => {
  const { session, state, store } = harness([item("card", "c1"), item("wrong", "w1")], { failFirstSaveOf: "wrong:w1" });
  assert.deepEqual(session.requestContext(), { dueReviewCount: 2 }, "before the round the teacher is told the due count");
  assert.equal(await session.start({ learnerLine: "Review now" }), true);
  assert.equal(state.sessionId, "session-review", "a conversation is opened on an empty teacher page");
  assert.deepEqual(marks(state.conversation), ["user", "card"]);
  assert.equal(state.conversation[0].displayText, "Review now");
  const view = session.view();
  assert.equal(view.active, true);
  assert.equal(view.position, 1);
  assert.equal(view.total, 2);
  assert.deepEqual(session.requestContext(), { reviewItem: { kind: "card", position: 1, total: 2, front: "front c1", back: "back c1" } });
  const cardMessage = state.conversation[1].id;
  assert.equal(session.isCurrent(cardMessage), true);

  assert.equal(await session.grade(cardMessage, 4), false, "only the page's grades are accepted");
  assert.equal(await session.grade(cardMessage, 3), true);
  assert.deepEqual(state.persisted, [["card", "c1", 3]], "the existing save function got the rating");
  assert.deepEqual(marks(state.conversation), ["user", "card3", "wrong"]);
  const wrongMessage = state.conversation[2];
  assert.deepEqual(wrongMessage.imageDataUrls, ["data:image/png;base64,AAAA"]);
  assert.equal(session.isCurrent(cardMessage), false);
  assert.deepEqual(session.requestContext(), { reviewItem: { kind: "wrong", position: 2, total: 2, problem: "problem w1", stuckPoint: "sign of x", imageCount: 1 } });

  assert.equal(await session.grade(wrongMessage.id, 0), false, "a failed save keeps the item on screen");
  assert.ok(session.view().error, "and shows an error with a retry");
  assert.deepEqual(marks(state.conversation), ["user", "card3", "wrong"]);
  assert.equal(await session.retry(), true);
  assert.deepEqual(state.persisted, [["card", "c1", 3], ["wrong", "w1", 0]], "counted once");
  assert.deepEqual(marks(state.conversation), ["user", "card3", "wrong0", "summary"]);
  assert.match(state.conversation[3].displayText, /problem w1/, "the summary names what still needs practice");
  assert.equal(session.view().active, false);
  assert.equal(store.data.size, 0, "a finished round leaves nothing saved");
  assert.deepEqual(session.requestContext(), {}, "nothing due any more is not sent");
});

test("stop for now keeps the rest on this device; the next start carries on without scoring twice", async () => {
  const store = memoryStore();
  const first = harness([item("card", "c1"), item("card", "c2"), item("wrong", "w1")], { store });
  await first.session.start();
  await first.session.grade(first.state.conversation[0].id, 5);
  assert.equal(await first.session.stop({ learnerLine: "stop" }), true);
  assert.deepEqual(marks(first.state.conversation), ["card5", "card", "user", "pause"]);
  assert.equal(first.session.view().active, false);
  assert.equal(first.session.view().paused, true);
  assert.equal(first.session.isCurrent(first.state.conversation[1].id), false, "the item left behind has no live buttons");
  assert.ok(store.data.get("owner-1"), "the stopped round is saved");

  // A new visit: the saved round is read, and starting again picks up the second item in a new conversation.
  const second = harness([item("card", "c1", 1), item("card", "c2"), item("wrong", "w1")], { store });
  assert.equal(second.session.view().paused, true);
  assert.equal(await second.session.start(), true);
  assert.deepEqual(marks(second.state.conversation), ["card"]);
  assert.equal(second.state.conversation[0].review.id, "c2");
  assert.equal(second.state.conversation[0].review.position, 2);
  assert.equal(second.state.conversation[0].review.total, 3);
  assert.deepEqual(second.state.persisted, []);
});

test("a round in another conversation is not sent with the turns of this one", async () => {
  const { session, state } = harness([item("card", "c1")]);
  await session.start();
  state.sessionId = "another-conversation";
  assert.equal(session.view().active, false);
  assert.deepEqual(session.requestContext(), { dueReviewCount: 1 });
  assert.equal(await session.grade(state.conversation[0].id, 5), false);
});

test("no page message lands while a reply is being written; nothing due starts nothing", async () => {
  const busy = harness([item("card", "c1")]);
  busy.state.busy = true;
  assert.equal(await busy.session.start(), false);
  assert.deepEqual(busy.state.conversation, []);
  busy.state.busy = false;
  assert.equal(await busy.session.start(), true, "the round can start once the reply is done");
  const empty = harness([]);
  assert.equal(await empty.session.start(), false);
  assert.equal(empty.state.sessionId, "");
});

test("stop words follow the interface language and match the whole message only", () => {
  assert.equal(model.isStopRequest(reviewChatCopy.stopWords[0]), true);
  assert.equal(model.isStopRequest(`${reviewChatCopy.stopWords[0]}。`), true);
  assert.equal(model.isStopRequest(`${reviewChatCopy.stopWords[0]} because x`), false);
  assert.equal(model.isStopRequest(""), false);
});

test("localStorage store is per account and ignores broken records", () => {
  const store = localReviewChatStore(window.localStorage);
  store.write({ version: 1, ownerId: "a", sessionId: "s", currentMessageId: "m", running: true, queue: { phase: "paused" }, results: [] });
  assert.equal(store.read("a").sessionId, "s");
  assert.equal(store.read("b"), null);
  window.localStorage.setItem("studywam-review-chat-v1:c", "{not json");
  assert.equal(store.read("c"), null);
  store.clear("a");
  assert.equal(store.read("a"), null);
});

test("the buttons under an item: page-made, live only on the item on screen", () => {
  const controls = (current: boolean) => ({
    view: { active: true, paused: false, position: 1, total: 2, currentMessageId: current ? "m1" : "", busy: false, error: "", dueCount: 0 },
    grade: async () => true, retry: async () => true, isCurrent: (id: string) => current && id === "m1",
    cardBack: () => "the back", stuckPoint: () => "dividing by zero",
  });
  const render = (review: unknown, current = true) => renderToStaticMarkup(React.createElement(ReviewChatItemActions, {
    message: normalizeMessage({ id: "m1", role: "assistant", displayText: "front", review }), controls: controls(current), MathText,
  }));
  const card = render({ kind: "card", id: "c1", position: 1, total: 2 });
  assert.equal((card.match(/data-review-grade=/g) || []).length, 3);
  assert.match(card, new RegExp(reviewChatCopy.showAnswer));
  assert.ok(!card.includes("the back"), "the back stays hidden until the learner asks");
  const wrong = render({ kind: "wrong", id: "w1", position: 2, total: 2 });
  assert.equal((wrong.match(/data-review-grade=/g) || []).length, 2);
  assert.match(wrong, /dividing by zero/);
  const graded = render({ kind: "card", id: "c1", position: 1, total: 2, grade: 3 });
  assert.equal((graded.match(/data-review-grade=/g) || []).length, 0);
  assert.match(graded, new RegExp(reviewChatCopy.graded(reviewChatCopy.fuzzy)));
  const left = render({ kind: "card", id: "c1", position: 1, total: 2 }, false);
  assert.equal((left.match(/data-review-grade=/g) || []).length, 0);
  assert.match(left, new RegExp(reviewChatCopy.notGraded));
  assert.equal(render({ kind: "summary", position: 1, total: 2 }), "", "page lines have no buttons");
  const bar = renderToStaticMarkup(React.createElement(ReviewChatBar, { position: 2, total: 5, onStop: () => {} }));
  assert.match(bar, new RegExp(reviewChatCopy.bar(2, 5)));
  assert.match(bar, new RegExp(reviewChatCopy.stop));
});

test("a start_review option is marked for the page; options without an action stay plain", () => {
  const html = renderToStaticMarkup(React.createElement(TeacherToolActionsView, {
    view: { offer: null, followUps: [], placement: null, choices: { question: "Review?", options: [{ label: "Review now", action: "start_review" }, { label: "Later" }] } },
    onChooseChoice: () => {},
  }));
  assert.equal((html.match(/data-choice-action="start_review"/g) || []).length, 1);
});

test("wiring: requests carry the review data; the solve page starts, rates and stops in the conversation", () => {
  const api = read("src/ai/studyApi.ts");
  assert.match(api, /dueReviewCount: authOptions\.reviewItem \? undefined : authOptions\.dueReviewCount, reviewItem: authOptions\.reviewItem/);
  assert.match(api, /mode === "solve" \|\| mode === "chat"/);
  const solveSession = read("src/solve/useSolveSession.ts");
  assert.match(solveSession, /const modelBase = reviewRequestBase\(base\)/);
  assert.match(solveSession, /deps\.reviewTurnContext\?\.\(\)/);
  assert.match(solveSession, /reviewItem: reviewContext\.reviewItem/);
  assert.match(solveSession, /const applyPageMessages = async/);
  const page = read("src/solve/SolvePage.tsx");
  assert.match(page, /action === "start_review" && reviewChat/);
  assert.match(page, /isStopRequest\(chatInput\)/);
  assert.match(page, /assistantMessageAccessory=\{reviewAccessory\}/);
  const app = read("src/App.tsx");
  assert.match(app, /reviewTurnContextRef\.current = reviewChat\.requestContext/);
  // The explain page is not part of this.
  assert.doesNotMatch(read("src/explain/ExplainPage.tsx"), /reviewChat/);
});

test("S5：手机顶栏把复习条拆成两份：progress 只有进度和「先停」，error 只有错误和「重试」；默认两样都有", () => {
  const props = { position: 1, total: 1, error: "出错了", onRetry: () => {}, onStop: () => {} };
  const all = renderToStaticMarkup(React.createElement(ReviewChatBar, props));
  assert.match(all, new RegExp(reviewChatCopy.bar(1, 1)));
  assert.match(all, new RegExp(reviewChatCopy.stop));
  assert.match(all, /出错了/);
  assert.match(all, new RegExp(reviewChatCopy.retry));
  const progress = renderToStaticMarkup(React.createElement(ReviewChatBar, { ...props, part: "progress" }));
  assert.match(progress, /is-slot/);
  assert.match(progress, new RegExp(reviewChatCopy.bar(1, 1)));
  assert.match(progress, new RegExp(reviewChatCopy.stop));
  assert.doesNotMatch(progress, /出错了|msc-review-chat-error|has-error/);
  const error = renderToStaticMarkup(React.createElement(ReviewChatBar, { ...props, part: "error" }));
  assert.match(error, /is-top-error/);
  assert.match(error, /出错了/);
  assert.match(error, new RegExp(reviewChatCopy.retry));
  assert.doesNotMatch(error, new RegExp(reviewChatCopy.bar(1, 1)));
  assert.doesNotMatch(error, new RegExp(reviewChatCopy.stop));
});
