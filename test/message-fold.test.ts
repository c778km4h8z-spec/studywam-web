import test from "node:test";
import assert from "node:assert/strict";
import React from "react";
import { createServer } from "vite";
import { mount } from "./support-dom.ts";
import { messageFoldPreview, MESSAGE_FOLD_HUGE } from "../shared/messageFold.ts";
import { sentenceChoices } from "../src/replyQuote/dom.ts";

const lines = (count: number) => Array.from({ length: count }, (_, index) => `line ${index + 1}`).join("\n");

test("fold thresholds include their boundaries; preview uses ten lines or at most 600 characters", () => {
  assert.equal(messageFoldPreview("x".repeat(1500)), null);
  assert.equal(messageFoldPreview(lines(25)), null);
  assert.equal(messageFoldPreview(lines(26)), lines(10));
  assert.equal(messageFoldPreview("x".repeat(1501)), "x".repeat(600));
  const wide = Array.from({ length: 20 }, () => "y".repeat(100)).join("\n");
  assert.equal(messageFoldPreview(wide), Array.from({ length: 5 }, () => "y".repeat(100)).join("\n"));
});

test("ordinary teacher replies fold only beyond 20,000 characters, regardless of line count", () => {
  assert.equal(messageFoldPreview(lines(500), MESSAGE_FOLD_HUGE), null);
  assert.equal(messageFoldPreview("中".repeat(20_000), MESSAGE_FOLD_HUGE), null);
  assert.equal(messageFoldPreview("中".repeat(20_001), MESSAGE_FOLD_HUGE), "中".repeat(600));
});

test("blank messages stay whole and opening blank lines preserve exact source offsets", () => {
  assert.equal(messageFoldPreview(" \n".repeat(1500)), null);
  const text = `\n\n${"中".repeat(1600)}`;
  assert.equal(messageFoldPreview(text), `\n\n${"中".repeat(600)}`);
});

test("Chinese and extended emoji graphemes cannot be cut in half", () => {
  for (const grapheme of ["😀", "👩🏽‍🏫", "🇨🇳", "e\u0301", "1️⃣", "👨‍👩‍👧‍👦"]) {
    const text = `${"中".repeat(599)}${grapheme}${"文".repeat(1000)}`;
    assert.equal(messageFoldPreview(text), "中".repeat(599), grapheme);
  }
});

test("WebViews without a grapheme segmenter keep the complete source", () => {
  const descriptor = Object.getOwnPropertyDescriptor(Intl, "Segmenter")!;
  Object.defineProperty(Intl, "Segmenter", { ...descriptor, value: undefined });
  try {
    assert.equal(messageFoldPreview(`${"中".repeat(599)}👩🏽‍🏫${"文".repeat(1000)}`), null);
  } finally { Object.defineProperty(Intl, "Segmenter", descriptor); }
});

test("code fences and inline code are kept complete, with no invented closing syntax", () => {
  for (const marker of ["```js", "~~~~ts"]) {
    const text = `Before the example:\n${marker}\n${lines(30)}\n${marker.startsWith("`") ? "```" : "~~~~"}`;
    assert.equal(messageFoldPreview(text), "Before the example:\n");
    assert.equal(messageFoldPreview(text.slice(text.indexOf(marker))), null, "No useful safe prefix keeps the complete message");
  }
  assert.equal(messageFoldPreview(`Intro ${"`"}${"code".repeat(500)}${"`"}`), "Intro ");
  const complete = `Before\n\`\`\`js\nx\n\`\`\`\n${lines(30)}`;
  assert.equal(messageFoldPreview(complete), complete.split("\n").slice(0, 10).join("\n"));
});

test("inline and display math never get partial delimiters or expressions", () => {
  for (const [open, close] of [["$", "$"], ["$$", "$$"], ["\\(", "\\)"], ["\\[", "\\]"], ["\\\\(", "\\\\)"]]) {
    const formula = `${open}${"x + ".repeat(500)}y${close}`;
    assert.equal(messageFoldPreview(`Given: ${formula}`), "Given: ");
    assert.equal(messageFoldPreview(formula), null);
    assert.equal(messageFoldPreview(`Given: ${open}x + y${close}\n${lines(30)}`), `Given: ${open}x + y${close}\n${lines(9)}`);
  }
  assert.equal(messageFoldPreview(`Cost: \\$10 ${"x".repeat(1600)}`)?.length, 600, "Escaped dollars are plain text");
});

test("diagram protocol cannot be split; a complete earlier diagram stays intact", () => {
  const diagram = `<diagram>${JSON.stringify({ alt: "x".repeat(1600) })}</diagram>`;
  assert.equal(messageFoldPreview(`Look:\n${diagram}`), "Look:");
  assert.equal(messageFoldPreview(diagram), null);
  const prefix = "<diagram>{}</diagram>\n";
  assert.equal(messageFoldPreview(prefix + lines(30)), prefix + lines(9));
});

const vite = await createServer({ server: { middlewareMode: true }, appType: "custom", logLevel: "silent" });
const { default: FoldableMessage } = await vite.ssrLoadModule("/src/ui/FoldableMessage.tsx");
const { default: WorkingLineTranscript } = await vite.ssrLoadModule("/src/ui/WorkingLineTranscript.tsx");
const { TeammateMessageText } = await vite.ssrLoadModule("/src/teammates/TeammateChat.tsx");
test.after(async () => { await vite.close(); });
const renderText = (text: string) => React.createElement("span", { "data-test-text": true }, text);
const MathText = ({ text }: { text: string }) => renderText(text);
const TOGGLE = ".msc-message-fold-toggle";

test("visible disclosure opens, closes and excludes control labels from quotable sentences", async () => {
  const text = `A whole sentence.\n${lines(40)}`;
  const view = await mount(() => React.createElement(FoldableMessage, { text, renderText }));
  try {
    assert.equal(view.find(TOGGLE).getAttribute("aria-expanded"), "false");
    assert.equal(view.find(".msc-message-fold-body").textContent, messageFoldPreview(text));
    assert.match(view.find(TOGGLE).textContent || "", /展开全文/);
    const id = view.find(TOGGLE).getAttribute("aria-controls");
    assert.equal(view.find(".msc-message-fold-body").id, id);
    assert.ok(!sentenceChoices(view.container).join(" ").includes("展开全文"));
    await view.click(TOGGLE);
    assert.equal(view.find(".msc-message-fold-body").textContent, text);
    assert.equal(view.find(TOGGLE).getAttribute("aria-expanded"), "true");
    await view.click(TOGGLE);
    assert.equal(view.find(".msc-message-fold-body").textContent, messageFoldPreview(text));
  } finally { view.unmount(); }
});

test("streaming always shows the complete source; completion, stop and recovery can fold", async () => {
  let text = "x".repeat(20_001), live = true;
  const view = await mount(() => React.createElement(FoldableMessage, { text, live, limit: MESSAGE_FOLD_HUGE, renderText }));
  try {
    assert.equal(view.findAll(TOGGLE).length, 0);
    assert.equal(view.find(".msc-message-fold-body").textContent, text);
    text += "final streamed words";
    await view.rerender();
    assert.equal(view.find(".msc-message-fold-body").textContent, text);
    live = false;
    await view.rerender();
    assert.equal(view.findAll(TOGGLE).length, 1);
    await view.click(TOGGLE);
    assert.equal(view.find(".msc-message-fold-body").textContent, text);
    text += " restored completion";
    await view.rerender();
    assert.equal(view.find(TOGGLE).getAttribute("aria-expanded"), "false");
    await view.click(TOGGLE);
    assert.equal(view.find(".msc-message-fold-body").textContent, text);
  } finally { view.unmount(); }
});

test("transcript folds the student body, keeps attachments/accessories and resets on session change", async () => {
  const text = "学生原话。".repeat(400);
  const messages = [{ role: "user", id: "student", displayText: text, imageUrls: ["data:image/png;base64,test"] }];
  let sessionId = "fold-session-a";
  const view = await mount(() => React.createElement(WorkingLineTranscript, { messages, sessionId, mode: "chat", MathText,
    renderImages: () => React.createElement("div", { "data-test-attachment": true }, "attachment"),
    studentMessageAccessory: () => React.createElement("div", { "data-test-accessory": true }, "accessory") }));
  try {
    assert.equal(view.find(".msc-message-fold-body").textContent, messageFoldPreview(text));
    assert.equal(view.findAll("[data-test-attachment]").length, 1);
    assert.equal(view.findAll("[data-test-accessory]").length, 1);
    await view.click(TOGGLE);
    assert.equal(view.find(".msc-message-fold-body").textContent, text);
    assert.equal(messages[0].displayText, text, "Canonical text for copying and history is never rewritten");
    sessionId = "fold-session-b";
    await view.rerender();
    assert.equal(view.find(TOGGLE).getAttribute("aria-expanded"), "false");
  } finally { view.unmount(); }
});

test("the transcript's current teacher reply stays whole during generation and folds after stop", async () => {
  const text = "老师原话。".repeat(5000);
  const messages = [{ role: "user", id: "user", displayText: "Question" }, { role: "assistant", id: "teacher", displayText: text }];
  let busy = true;
  const view = await mount(() => React.createElement(WorkingLineTranscript, { messages, sessionId: "teacher-session", mode: "chat", MathText,
    pendingIndicator: busy ? "pending" : null }));
  try {
    assert.equal(view.findAll(TOGGLE).length, 0);
    assert.ok(view.container.textContent?.includes(text));
    busy = false;
    await view.rerender();
    assert.equal(view.findAll(TOGGLE).length, 1);
    await view.click(TOGGLE);
    assert.ok(view.container.textContent?.includes(text));
  } finally { view.unmount(); }
});

test("normal teacher replies retain their full body below the huge threshold", async () => {
  const text = "A normal teacher reply. ".repeat(200);
  const messages = [{ role: "user", id: "user", displayText: "Question" }, { role: "assistant", id: "teacher", displayText: text }];
  const view = await mount(() => React.createElement(WorkingLineTranscript, { messages, sessionId: "normal-teacher", mode: "chat", MathText }));
  try {
    assert.equal(view.findAll(TOGGLE).length, 0);
    assert.ok(view.container.textContent?.includes(text));
  } finally { view.unmount(); }
});

test("the visible teammate body folds group replies and student messages, with a larger teacher-chat threshold", async () => {
  const text = "Group reply. ".repeat(150);
  let groupId: string | undefined = "group-test";
  let message = { id: "teammate-body", role: "assistant", speaker: "teacher", text, at: "2026-10-30T00:00:00Z" };
  const view = await mount(() => React.createElement(TeammateMessageText, { message, groupId, memberCount: 0, renderText }));
  try {
    assert.equal(view.findAll(TOGGLE).length, 1, "Teacher replies in groups use the usual long-message threshold");
    await view.click(TOGGLE);
    assert.equal(view.find(".msc-message-fold-body").textContent, text);
    groupId = undefined;
    await view.rerender();
    assert.equal(view.findAll(TOGGLE).length, 0, "A normal teacher-only reply stays complete");
    message = { ...message, role: "user", speaker: "user" };
    await view.rerender();
    assert.equal(view.findAll(TOGGLE).length, 1, "Student messages fold in private chats too");
    assert.equal(message.text, text);
  } finally { view.unmount(); }
});

test("expanding a group reply restores its complete diagram and trailing words", async () => {
  const spec = { schemaVersion: 1, type: "flow", title: "Complete cycle", alt: "A complete cycle with two steps.", steps: [{ label: "Start" }, { label: "Finish" }] };
  const text = `${"Introduction. ".repeat(160)}\n<diagram>${JSON.stringify(spec)}</diagram>\nThe final condition.`;
  const message = { id: "diagram-message", role: "assistant", speaker: "teacher", text, at: "2026-10-30T00:00:00Z" };
  const view = await mount(() => React.createElement(TeammateMessageText, { message, groupId: "group", memberCount: 1, renderText }));
  try {
    assert.equal(view.findAll(".msc-diagram").length, 0, "The diagram after the preview remains in the original source");
    await view.click(TOGGLE);
    assert.equal(view.findAll(".msc-diagram[data-state='done']").length, 1);
    assert.ok(view.container.textContent?.includes("Complete cycle"));
    assert.ok(view.container.textContent?.includes("The final condition."));
    assert.equal(message.text, text);
  } finally { view.unmount(); }
});

test("transcript previews preserve saved diagram positions and restore trailing diagrams when expanded", async () => {
  const spec = { schemaVersion: 1, type: "flow", title: "Saved diagram", alt: "Two steps.", steps: [{ label: "Start" }, { label: "Finish" }] };
  const text = `\n\n${"Teacher explanation. ".repeat(1100)}`;
  const diagrams = [{ at: 2, spec }, { at: 1000, spec }];
  const messages = [{ role: "assistant", id: "saved-diagrams", displayText: text, diagrams }];
  const view = await mount(() => React.createElement(WorkingLineTranscript, { messages, sessionId: "saved-diagrams", mode: "chat", MathText }));
  try {
    assert.equal(view.findAll(".msc-diagram[data-state='done']").length, 1);
    await view.click(TOGGLE);
    assert.equal(view.findAll(".msc-diagram[data-state='done']").length, 2);
    assert.equal(view.findAll("[data-test-text]").map(node => node.textContent).join(""), text);
    assert.deepEqual(messages[0].diagrams, diagrams);
    assert.equal(messages[0].displayText, text);
  } finally { view.unmount(); }
});

test("expanding a checked student message restores its annotations and score", async () => {
  const text = `${"Reasoning. ".repeat(150)}Final answer.`;
  const quote = "Final answer.";
  const check = { sourceText: text, verdict: "Check the last step.", correct: [], missed: [], next: "Try again.", score: { earned: 1, total: 2 },
    annotations: [{ quote, start: text.indexOf(quote), end: text.length, comment: "Explain this step.", kind: "question" }] };
  const messages = [{ role: "user", id: "checked-student", displayText: text, explainCheck: check }];
  const view = await mount(() => React.createElement(WorkingLineTranscript, { messages, sessionId: "checked-student", mode: "chat", MathText }));
  try {
    assert.equal(view.findAll(".msc-explain-checked").length, 0);
    await view.click(TOGGLE);
    assert.equal(view.findAll(".msc-explain-annotation-mark").length, 1);
    assert.equal(view.find(".msc-explain-checked-score").textContent, "1/2");
    assert.ok(view.container.textContent?.includes("Explain this step."));
    assert.equal(messages[0].explainCheck, check);
    await view.click(TOGGLE);
    assert.equal(view.findAll(".msc-explain-checked").length, 0);
  } finally { view.unmount(); }
});
