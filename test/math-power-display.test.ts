import test from "node:test";
import assert from "node:assert/strict";
import React from "react";
import { JSDOM } from "jsdom";
import { createServer } from "vite";
import { mount } from "./support-dom.ts";
import { barePowerMathText, MAX_BARE_POWER_LINE_LENGTH } from "../src/ui/barePowerMath.ts";
import {
  containsMathSyntax,
  renderRichTextHtml,
  renderRichTextEditorHtml,
  replaceMathSegmentAt,
} from "../src/ui/mathText.ts";

const vite = await createServer({ server: { middlewareMode: true }, appType: "custom", logLevel: "silent" });
const { default: MathText } = await vite.ssrLoadModule("/src/ui/MathText.tsx");
const { default: ExplainPage } = await vite.ssrLoadModule("/src/explain/ExplainPage.tsx");
test.after(() => vite.close());

function dom(source: string) {
  return new JSDOM(renderRichTextHtml(source)).window.document;
}

test("plain powers show the complete signed exponent above their base", () => {
  for (const [source, exponent] of [
    ["2^2", "2"], ["x^3", "3"], ["(x-1)^2+3", "2"],
    ["x^12", "12"], ["x^-12", "−12"], ["x^+12", "+12"],
    ["x^{12}", "12"], ["x^{-12}", "−12"], ["x^{+12}", "+12"],
  ]) {
    const document = dom(source);
    assert.equal(containsMathSyntax(source), true, source);
    const superscript = document.querySelector("msup");
    assert.ok(superscript, source);
    assert.equal(superscript.lastElementChild?.textContent, exponent, source);
    assert.equal(document.querySelectorAll(".katex-error").length, 0, source);
    assert.doesNotMatch(document.querySelector(".katex-html")?.textContent ?? "", /\^/, source);
  }
});

test("Chinese and English reading surfaces render powers without rewriting their source", async () => {
  const texts = ["题目：(x-1)^2+3，讲解：x^2-2x+3。", "Problem: (x-1)^2+3; feedback: x^3 and 2^12."];
  const snapshot = JSON.stringify(texts);
  const view = await mount(() => React.createElement(React.Fragment, null,
    ...texts.map((text, index) => React.createElement("section", { key: index }, React.createElement(MathText, { text }))),
  ));
  try {
    assert.equal(view.findAll("msup").length, 5);
    assert.equal(view.findAll(".katex-error").length, 0);
    assert.deepEqual(view.findAll("annotation").map(node => node.textContent), [
      "(x-1)^{2}+3", "x^{2}-2x+3", "(x-1)^{2}+3", "x^{3}", "2^{12}",
    ]);
    assert.equal(JSON.stringify(texts), snapshot);
  } finally { view.unmount(); }
});

test("actual Explain score summaries render powers and retain score without diagram protocol", async () => {
  const noop = () => {};
  const diagram = `<diagram>${JSON.stringify({ schemaVersion: 1, type: "number_line", title: "Axis", alt: "Axis description", range: [0, 1], points: [{ at: 0, open: false, role: "given" }] })}</diagram>`;
  for (const verdict of ["已找到 x^2-2x+3。", "I found x^2-2x+3."]) {
    const feedback = JSON.stringify({ verdict: verdict + diagram, correct: [], missed: [], next: "Check x^3.", score: { earned: 2, total: 4 } });
    const view = await mount(() => React.createElement(ExplainPage, {
      SUBJECTS: { math: { label: "Math" } }, subject: "math", entitlement: {}, handleTabChange: noop,
      explainProblem: "(x-1)^2+3", setExplainProblem: noop, explainImages: [], maxImagesThisTurn: 4,
      handleExplainImageSelect: noop, setExplainImages: noop, explainText: "x^2-2x+3", setExplainText: noop,
      handleCheckExplain: noop, explainFeedback: feedback, explainMessages: [], onToggleExplainSessionCompleted: noop,
      explainFollowUpInput: "", setExplainFollowUpInput: noop, handleExplainFollowUp: noop, onStopExplain: noop,
      UsageBlockedNotice: () => null, VoiceInputButton: () => null, MathText,
    }));
    try {
      const score = view.find(".msc-feedback-score");
      assert.equal(score.querySelectorAll("msup").length, 1);
      assert.equal(score.querySelector("annotation")?.textContent, "x^{2}-2x+3");
      assert.equal(score.querySelector(".msc-feedback-score-badge")?.textContent, "2/4");
      assert.doesNotMatch(score.textContent ?? "", /schemaVersion|diagram/);
      assert.doesNotMatch(score.querySelector(".katex-html")?.textContent ?? "", /\^/);
      assert.equal(score.querySelectorAll("span > div").length, 0);
      assert.equal(view.findAll(".msc-feedback-block.verdict").length, 0);
      const needle = verdict.startsWith("已") ? "已找到" : "I found";
      assert.equal((view.container.textContent || "").split(needle).length - 1, 1);
      assert.equal(feedback, JSON.stringify({ verdict: verdict + diagram, correct: [], missed: [], next: "Check x^3.", score: { earned: 2, total: 4 } }));
    } finally { view.unmount(); }
  }
});

test("powers with numeric subscripts keep the complete base index and exponent", () => {
  for (const [source, base, exponent] of [
    ["x_12^2", "x", "2"], ["a_{12}^2", "a", "2"], ["x^-2_12", "x", "−2"],
  ]) {
    const document = dom(source);
    const scripts = document.querySelector("msubsup");
    assert.ok(scripts, source);
    assert.deepEqual([...scripts.children].map(node => node.textContent), [base, "12", exponent], source);
    assert.equal(document.querySelectorAll(".katex-error").length, 0, source);
    const editor = new JSDOM(renderRichTextEditorHtml(source)).window.document;
    assert.equal(editor.querySelectorAll(".katex").length, 0, source);
    assert.equal(editor.body.textContent, source);
  }
});

test("code, XOR, paths, identifiers and incomplete expressions retain literal carets", () => {
  for (const source of [
    "`x^2`", "``x^2``", "``x^2", "````ts\nx^2", "```ts\nconst result = x^2;\n```", "```ts\nx^2",
    "~~~ts\nx^2\n~~~", "~~~~ts\nx^2\n~~~", "~~~ts\nx^2",
    "    const n = x^2;", "\tconst n = x^2;",
    "XOR a^2", "bitwise: a^2", "异或 a^2", "按位运算 a^2", "a^=2",
    "x^2.txt", "x^2_label", "src/x^2", "https://example.invalid/x^2", "version^2",
    "mailto:x^2@example.com", "x^2@example.com", "https://example.invalid/?value=x^2",
    String.raw`x\^2`, "x^", "x^{2", "x^2+", "(x-1^2", "x^2^3", "x^2.5",
    "x^2_1^3", "x_1_2^3", "x^2_3_4", "x^{2}_{1}^{3}", "x^{{2}}^3",
    "$x^2", String.raw`\(x^2`, '<code>x^2</code>', '<pre>x^2</pre>', '<code>x^2', '<pre>x^2', '<img data-value="x^2">',
    '<img data-value=">x^2" onerror="alert(1)">',
    '<img data-value="<x^2>" onerror="alert(1)">', "<pre data-value='<x^2>'>x^3</pre>",
  ]) {
    assert.equal(containsMathSyntax(source), false, source);
    assert.equal(barePowerMathText(source), source, source);
    const document = dom(source);
    assert.equal(document.querySelectorAll(".katex, img, script").length, 0, source);
    assert.equal(document.body.textContent, source.replace(/\n/g, ""), source);
  }
});

test("algebra multiplication is retained instead of becoming Markdown emphasis", () => {
  for (const source of ["2*x^2*3", "x^2*y^2*z^2", "Multiply 2*x^2*3."]) {
    const document = dom(source);
    assert.equal(document.querySelectorAll("em").length, 0, source);
    assert.equal(document.querySelectorAll(".katex-error").length, 0, source);
    assert.ok(document.querySelector("annotation")?.textContent?.includes("*"), source);
  }
});

test("unbounded prose and malformed algebra stay literal while short lines and explicit math still render", () => {
  const noPower = "x+".repeat(MAX_BARE_POWER_LINE_LENGTH * 4) + "x";
  const longPower = "x^2; " + noPower;
  const malformed = "x^2 + " + "(".repeat(MAX_BARE_POWER_LINE_LENGTH + 1);
  const unfinishedTags = "x^2; " + "<".repeat(MAX_BARE_POWER_LINE_LENGTH + 1);
  for (const source of [noPower, longPower, malformed, unfinishedTags]) {
    assert.equal(barePowerMathText(source), source);
    assert.equal(containsMathSyntax(source), false);
    assert.doesNotMatch(renderRichTextHtml(source), /class="katex"/);
  }
  assert.equal(dom(longPower + "\nx^3").querySelectorAll("msup").length, 1);
  assert.equal(dom(longPower + " $y^3$").querySelectorAll("msup").length, 1);
});

test("existing explicit math is rendered once and the text around powers keeps its spaces", () => {
  const document = dom(String.raw`Before $x^2$ then x^12 after \(y^3\).`);
  assert.equal(document.querySelectorAll("msup").length, 3);
  assert.deepEqual([...document.querySelectorAll("annotation")].map(node => node.textContent), ["x^2", "x^{12}", "y^3"]);
  assert.match(document.body.textContent ?? "", /^Before /);
  assert.ok([...document.querySelector("p")!.childNodes].some(node => node.textContent === " then "));
  assert.ok([...document.querySelector("p")!.childNodes].some(node => node.textContent === " after "));
});

test("visual editor keeps bare carets and the original explicit math token indices", () => {
  const source = String.raw`Read x^12 and $a^2$, then y^{-3} and \(b^3\).`;
  const document = new JSDOM(renderRichTextEditorHtml(source)).window.document;
  const tokens = [...document.querySelectorAll("[data-wam-math-source]")];
  assert.equal(tokens.length, 2);
  assert.deepEqual(tokens.map(node => node.getAttribute("data-wam-math-source")), ["$a^2$", String.raw`\(b^3\)`]);
  assert.deepEqual(tokens.map(node => node.getAttribute("data-wam-math-index")), ["0", "1"]);
  assert.ok(document.body.textContent?.includes("Read x^12 and "));
  assert.ok(document.body.textContent?.includes("then y^{-3} and "));
  assert.equal(replaceMathSegmentAt(source, 1, "$c^4$"), String.raw`Read x^12 and $a^2$, then y^{-3} and $c^4$.`);
});

test("bare powers mixed with code and HTML stay safe", () => {
  const source = '<img src=x onerror=alert(1)> **x^2** and `y^3`';
  const document = dom(source);
  assert.equal(document.querySelectorAll("img, script").length, 0);
  assert.equal(document.querySelectorAll("strong msup").length, 1);
  assert.ok(document.body.textContent?.includes("`y^3`"));
});
