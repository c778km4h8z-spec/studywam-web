import test from "node:test";
import assert from "node:assert/strict";
import React, { act } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter, useLocation } from "react-router-dom";
import { createServer } from "vite";
import { mount, window } from "./support-dom.ts";
import type { TeacherTurnView } from "../src/teacherTools/teacherTurn.ts";

const vite = await createServer({ server: { middlewareMode: true, hmr: false }, appType: "custom", logLevel: "silent" });
const { default: TeacherToolActions, TeacherToolActionsView } = await vite.ssrLoadModule("/src/solve/TeacherToolActions.tsx");
const { ChatMessages } = await vite.ssrLoadModule("/src/solve/conversationParts.tsx");
const store = await vite.ssrLoadModule("/src/teacherTools/teacherTurnStore.ts");
const { teacherToolsCopy } = await vite.ssrLoadModule("/src/copy/teacherTools.ts");
test.after(() => vite.close());

const MathText = ({ text }: { text: string }) => React.createElement("span", null, text);
const token = "eyJ2IjoxfQ.signature";
const offerView = (state: "open" | "sending" | "dismissed" = "open", costPoints = 5): TeacherTurnView => ({
  offer: { token, action: "generate_practice", costPoints, state }, choices: null, followUps: [], placement: null,
});
const noInternals = /insight_|generate_|shelf_|notebook_set|weak_knowledge|toolConsent|teacherTool|eyJ2/;

test.beforeEach(() => store.resetTeacherTurns());

// ---------------------------------------------------------------------------
// 展示：确认、后续、模式提示（props 驱动）

test("an offer shows Start / Not now and one line with the cost, nothing else of the tool", () => {
  const html = renderToStaticMarkup(React.createElement(TeacherToolActionsView, { view: offerView(), onAccept: () => {}, onDismiss: () => {} }));
  assert.match(html, />好，开始</);
  assert.match(html, />先不用</);
  assert.match(html, />大约使用 5 点额度</);
  assert.doesNotMatch(html, noInternals);
  assert.equal((html.match(/<button/g) || []).length, 2);
  assert.doesNotMatch(renderToStaticMarkup(React.createElement(TeacherToolActionsView, { view: offerView("open", 0), onAccept: () => {}, onDismiss: () => {} })), /点额度/, "no cost line when nothing is charged");
  assert.equal(teacherToolsCopy.cost(5), "大约使用 5 点额度");
});

test("choices sit below the offer, show an optional question above secondary buttons, and send once", async () => {
  store.recordTeacherEvent("choice-answer", { event: "offer", data: { token, action: "generate_practice", costPoints: 5 } });
  store.recordTeacherEvent("choice-answer", { event: "choices", data: { question: "Which step next?", options: [{ id: "a", label: "Expand first" }, { id: "b", label: "Factor first" }] } });
  const sent: string[] = [];
  const view = await mount(() => withRouter(React.createElement(TeacherToolActions, { messageId: "choice-answer", onConsent: () => {}, onChooseChoice: (label: string) => sent.push(label) })));
  try {
    assert.equal(view.findAll(".msc-teacher-choices button").length, 2);
    const html = view.container.innerHTML;
    assert.ok(html.indexOf("msc-teacher-offer") < html.indexOf("msc-teacher-choices"));
    assert.ok(html.indexOf("Which step next?") < html.indexOf("Factor first"));
    assert.match(html, /msc-btn-secondary msc-btn-sm/);
    assert.doesNotMatch(html, /present_choices|DSML|toolConsent/);
    const button = view.findAll(".msc-teacher-choices button")[1];
    await act(async () => { button.dispatchEvent(new window.MouseEvent("click", { bubbles: true })); button.dispatchEvent(new window.MouseEvent("click", { bubbles: true })); });
    assert.deepEqual(sent, ["Factor first"]);
    assert.equal(store.getTeacherTurn("choice-answer")?.choices, null);
  } finally { view.unmount(); }
});

test("a sending offer is disabled, a dismissed one is gone, and without a way to send there is no offer at all", () => {
  const sending = renderToStaticMarkup(React.createElement(TeacherToolActionsView, { view: offerView("sending"), onAccept: () => {}, onDismiss: () => {} }));
  assert.equal((sending.match(/disabled=""/g) || []).length, 2);
  assert.doesNotMatch(renderToStaticMarkup(React.createElement(TeacherToolActionsView, { view: offerView("dismissed"), onAccept: () => {}, onDismiss: () => {} })), /<button/);
  assert.doesNotMatch(renderToStaticMarkup(React.createElement(TeacherToolActionsView, { view: offerView() })), /<button/);
});

test("follow-up buttons carry the four labels of the plan, in order, and the mode line reuses the notebook mode names", () => {
  const view: TeacherTurnView = {
    offer: null,
    choices: null,
    followUps: [{ kind: "open_report" }, { kind: "open_cards" }, { kind: "open_practice" }, { kind: "open_shelf", notebookId: "b1" }],
    placement: { notebookId: "b1", studyMode: "review" },
  };
  const html = renderToStaticMarkup(React.createElement(TeacherToolActionsView, { view, onOpen: () => {} }));
  const labels = [...html.matchAll(/<button[^>]*>([^<]*)<\/button>/g)].map(match => match[1]);
  assert.deepEqual(labels, ["去看报告", "去复习卡", "去做练习", "打开书本"]);
  assert.match(html, />已切到「复习」模式</);
  assert.doesNotMatch(html, noInternals);
  assert.doesNotMatch(html, /b1/, "a notebook id never shows");
});

// ---------------------------------------------------------------------------
// 点击：好，开始 / 先不用 / 后续

function LocationProbe() {
  const location = useLocation();
  return React.createElement("output", { "data-path": `${location.pathname}${location.search}` });
}

const withRouter = (child: React.ReactNode) => React.createElement(MemoryRouter, { initialEntries: ["/chat"] }, child, React.createElement(LocationProbe));

test("Start sends the offer's token once; a second press cannot send it again", async () => {
  store.recordTeacherEvent("a1", { event: "offer", data: { token, action: "generate_practice", costPoints: 5 } });
  const sent: string[] = [];
  const view = await mount(() => withRouter(React.createElement(TeacherToolActions, { messageId: "a1", onConsent: (value: string) => { sent.push(value); } })));
  try {
    assert.equal(view.findAll(".msc-teacher-offer button").length, 2);
    await view.click(".msc-teacher-offer .msc-btn-primary");
    await view.click(".msc-teacher-offer .msc-btn-primary");
    assert.deepEqual(sent, [token]);
    assert.equal(store.getTeacherTurn("a1")?.offer?.state, "sending");
    assert.equal(view.findAll(".msc-teacher-offer button").every(button => (button as HTMLButtonElement).disabled), true);
  } finally { view.unmount(); }
});

test("Not now only folds the offer away: no request, and the token is not kept as a draft anywhere", async () => {
  store.recordTeacherEvent("a2", { event: "offer", data: { token, action: "insight_long_term_report", costPoints: 8 } });
  let sent = 0;
  const view = await mount(() => withRouter(React.createElement(TeacherToolActions, { messageId: "a2", onConsent: () => { sent += 1; } })));
  try {
    await view.click(".msc-teacher-offer .msc-btn-ghost");
    assert.equal(sent, 0);
    assert.equal(view.findAll(".msc-teacher-offer").length, 0);
    assert.equal(store.getTeacherTurn("a2")?.offer?.state, "dismissed");
  } finally { view.unmount(); }
});

test("each follow-up button opens its existing page", async () => {
  store.recordTeacherEvent("a3", { event: "followUp", data: { items: [{ kind: "open_report" }, { kind: "open_cards" }, { kind: "open_practice" }, { kind: "open_shelf", notebookId: "book-7" }] } });
  const view = await mount(() => withRouter(React.createElement(TeacherToolActions, { messageId: "a3" })));
  try {
    const path = () => (view.find("output") as HTMLElement).dataset.path;
    const buttons = () => view.findAll(".msc-teacher-follow button");
    assert.equal(buttons().length, 4);
    for (const [index, expected] of [[0, "/reports"], [1, "/notebooks?tab=cards"], [2, "/notebooks"], [3, "/notebooks/book-7"]] as const) {
      await act(async () => { buttons()[index].dispatchEvent(new window.MouseEvent("click", { bubbles: true })); });
      assert.equal(path(), expected);
    }
    assert.equal(view.findAll(".msc-teacher-offer").length, 0, "no onConsent, no offer");
  } finally { view.unmount(); }
});

test("open_review starts today's review, and a locked plan does not show that button", async () => {
  store.recordTeacherEvent("a5", { event: "followUp", data: { items: [{ kind: "open_review" }, { kind: "open_report" }] } });
  let started = 0;
  const view = await mount(() => withRouter(React.createElement(TeacherToolActions, {
    messageId: "a5", onStartReview: () => { started += 1; },
  })));
  try {
    const labels = () => view.findAll(".msc-teacher-follow button").map(button => button.textContent);
    assert.deepEqual(labels(), ["开始复习", "去看报告"]);
    await view.click(".msc-teacher-follow button");
    assert.equal(started, 1);
    assert.equal((view.find("output") as HTMLElement).dataset.path, "/chat");
  } finally { view.unmount(); }

  const locked = renderToStaticMarkup(React.createElement(MemoryRouter, null,
    React.createElement(TeacherToolActions, { messageId: "a5", reviewEnabled: false })));
  assert.match(locked, />去看报告</);
  assert.doesNotMatch(locked, />开始复习</);

  store.recordTeacherEvent("a6", { event: "followUp", data: { items: [{ kind: "open_review" }] } });
  assert.equal(renderToStaticMarkup(React.createElement(TeacherToolActions, { messageId: "a6", reviewEnabled: false })), "");
  const fallback = await mount(() => withRouter(React.createElement(TeacherToolActions, { messageId: "a6" })));
  try {
    await fallback.click(".msc-teacher-follow button");
    assert.equal((fallback.find("output") as HTMLElement).dataset.path, "/review");
  } finally { fallback.unmount(); }
});

test("nothing to show renders nothing and needs no router", () => {
  assert.equal(renderToStaticMarkup(React.createElement(TeacherToolActions, { messageId: "unknown", onConsent: () => {} })), "");
  store.recordTeacherEvent("a4", { event: "offer", data: { token, action: "generate_practice", costPoints: 5 } });
  assert.equal(renderToStaticMarkup(React.createElement(TeacherToolActions, { messageId: "a4" })), "", "an offer with no way to send is hidden");
  assert.equal(renderToStaticMarkup(React.createElement(TeacherToolActions, {})), "");
});

// ---------------------------------------------------------------------------
// 接进对话：等待区和回答下方

const conversation = [
  { id: "u1", role: "user", displayText: "我想练练函数", apiContent: "我想练练函数" },
  { id: "a1", role: "assistant", displayText: "我可以帮你出一组练习，要开始吗？", apiContent: "x" },
];

test("while the teacher works the waiting row shows that kind's line at once, not the elapsed-thinking clock", () => {
  for (const [kind, text] of [["records", "正在看你的学习记录…"], ["insight", "正在分析薄弱点…"], ["cards", "正在准备复习卡…"], ["practice", "正在准备练习…"], ["shelf", "正在翻书架…"]]) {
    for (const thinkingStartedAt of [null, Date.now() - 8_000]) {
      const html = renderToStaticMarkup(React.createElement(ChatMessages, {
        conversation: conversation.slice(0, 1), aiBusy: true, solveThinkingPhase: `teacherTool:${kind}`, thinkingStartedAt, statusPool: "chat", MathText,
      }));
      assert.ok(html.includes(text), `${kind}/${thinkingStartedAt}`);
      assert.doesNotMatch(html, /思考中 ·/);
      assert.doesNotMatch(html, noInternals);
    }
  }
});

test("under the latest finished answer the offer shows; while a reply is being written, or without a send handler, it does not", () => {
  store.recordTeacherEvent("a1", { event: "offer", data: { token, action: "generate_practice", costPoints: 5 } });
  const render = (props: Record<string, unknown>) => renderToStaticMarkup(React.createElement(MemoryRouter, null,
    React.createElement(ChatMessages, { conversation, statusPool: "chat", MathText, ...props })));
  const shown = render({ onTeacherConsent: () => {} });
  assert.match(shown, />好，开始</);
  assert.match(shown, />大约使用 5 点额度</);
  assert.doesNotMatch(render({ onTeacherConsent: () => {}, aiBusy: true }), /好，开始/);
  assert.doesNotMatch(render({}), /好，开始/);
  const earlier = [...conversation, { id: "u2", role: "user", displayText: "好，开始吧", apiContent: "好，开始吧" }, { id: "a2", role: "assistant", displayText: "已经开始生成了。", apiContent: "x" }];
  assert.doesNotMatch(renderToStaticMarkup(React.createElement(MemoryRouter, null,
    React.createElement(ChatMessages, { conversation: earlier, statusPool: "chat", MathText, onTeacherConsent: () => {} }))), /好，开始</, "an answered offer is not offered again");
});
