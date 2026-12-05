import test from "node:test";
import assert from "node:assert/strict";
import React from "react";
import { createServer } from "vite";
import { mount } from "./support-dom.ts";
import { restoreHistoryMessages } from "../src/history/historyRestoration.ts";
import { buildHistoryMessageRecords } from "../src/history/historyPersistence.ts";
import { turnsFromMessages } from "../src/ui/workingLineModel.ts";
import { annotationMathText } from "../src/ui/annotationMath.ts";
import { withNodeAnnotation } from "../src/study/nodeAnnotation.ts";

const point = "通分展开后 -A(2-t^2) 展开成正 A 项应为 +At^2，学生写成 -A t^2 导致系数符号出错";
const vite = await createServer({ server: { middlewareMode: true }, appType: "custom", logLevel: "silent" });
const { default: Transcript } = await vite.ssrLoadModule("/src/ui/WorkingLineTranscript.tsx");
const { default: Sidebar } = await vite.ssrLoadModule("/src/solve/PaperSolveSidebar.tsx");
const { default: MathText } = await vite.ssrLoadModule("/src/ui/MathText.tsx");
test.after(() => vite.close());

function conversation(stuckPoint = point): Record<string, any>[] {
  return [
    { id: "msg-0-problem", role: "user", displayText: "计算 $t^2$" },
    { id: "msg-1-question", role: "assistant", displayText: "如何展开？" },
    { id: "msg-2-answer", role: "user", displayText: "我的式子" },
    { id: "msg-3-feedback", role: "assistant", displayText: "再看 $t^2$ 的系数", evaluation: { schemaVersion: 1, source: "ai", targetMessageId: "msg-2-answer", verdict: "stuck", slipKind: "careless", stuckPoint } },
  ];
}
function surfaces(messages: unknown[], extras = {}) {
  return React.createElement(React.Fragment, null,
    React.createElement(Transcript, { messages, sessionId: "annotation-history", MathText, ...extras }),
    React.createElement(Sidebar, { problem: null }),
    React.createElement("div", { className: "test-annotation" }, React.createElement(MathText, { text: annotationMathText(turnsFromMessages(messages)[1].evaluation!.stuckPoint!) })),
  );
}
function assertSuperscripts(element: Element) {
  assert.equal(element.querySelectorAll("msup").length, 3);
  assert.deepEqual([...element.querySelectorAll("annotation")].map(node => node.textContent), ["-A(2-t^2)", "+At^2", "-A t^2"]);
  assert.doesNotMatch(element.querySelector(".katex-html")?.textContent ?? "", /\^2/);
}

test("保留的批注数学格式化生成上标，右栏没有步骤列表，数据保持原样", async () => {
  const messages = conversation(), snapshot = JSON.stringify(messages);
  const view = await mount(() => surfaces(messages));
  try {
    assertSuperscripts(view.find(".test-annotation"));
    assert.equal(view.findAll(".paper-step-list").length, 0, "右栏不再有步骤列表");
    assert.equal(view.findAll("p > div, span > div").length, 0, "块级富文本不能嵌进 p/span");
    assert.equal(JSON.stringify(messages), snapshot);
  } finally { view.unmount(); }
});

test("已有公式的上下标、分数和根号在批注位置渲染", async () => {
  const view = await mount(() => surfaces(conversation(String.raw`检查 $a_1^2=\frac{1}{\sqrt{x}}$`)));
  try {
    for (const selector of [".test-annotation"]) {
      const note = view.find(selector);
      for (const tag of ["msubsup", "mfrac", "msqrt"]) assert.ok(note.querySelector(tag), `${selector}: ${tag}`);
      assert.equal(note.querySelectorAll(".katex-error").length, 0);
    }
  } finally { view.unmount(); }
});

test("旧历史保存再重开保留批注数学内容，不改写存储或原证据", async () => {
  const records = buildHistoryMessageRecords(conversation());
  const snapshot = JSON.stringify(records);
  const restored = await restoreHistoryMessages({ id: "old-history", messages: JSON.parse(snapshot) }, { getImage: async () => null, readImage: async () => assert.fail("text only") });
  const view = await mount(() => surfaces(restored));
  try {
    assertSuperscripts(view.find(".test-annotation"));
    assert.equal(view.findAll(".paper-step-list").length, 0, "右栏不再有步骤列表");
    assert.equal((restored[3].evaluation as { stuckPoint: string }).stuckPoint, point);
    assert.equal(JSON.stringify(records), snapshot);
  } finally { view.unmount(); }
});

test("修改后的批注保留原证据，但转录不再渲染节点编辑器", async () => {
  const messages = withNodeAnnotation(conversation(), "msg-2-answer", { state: "stuck", comment: "应核对 -A t^2" });
  const snapshot = JSON.stringify(messages);
  const view = await mount(() => surfaces(messages, { onEditNodeAnnotation: async () => assert.fail("hidden editor must not write") }));
  try {
    assertSuperscripts(view.find(".test-annotation"));
    assert.equal(view.findAll(".msc-node-annotation, .paper-slip-note, textarea").length, 0);
    assert.equal(view.findAll(".paper-step-list").length, 0);
    assert.equal((messages[2].nodeAnnotation as { comment: string }).comment, "应核对 -A t^2");
    assert.equal(JSON.stringify(messages), snapshot);
  } finally { view.unmount(); }
});

test("批注中的恶意 HTML、代码和残缺公式安全显示，120 字边界完整公式正常显示", async () => {
  const source = String.raw`<img src=x onerror=alert(1)> <script>alert(1)</script> 代码 ` + "`x^2`" + "，未完成 $x^2";
  const view = await mount(() => surfaces(conversation(source)));
  try {
    for (const selector of [".test-annotation"]) {
      const note = view.find(selector);
      assert.equal(note.querySelectorAll("img, script").length, 0);
      assert.ok(note.textContent?.includes(source));
    }
  } finally { view.unmount(); }
  const formula = String.raw`$\frac{a_1}{\sqrt{x^2}}$`;
  const complete = "字".repeat(120 - formula.length) + formula;
  const longView = await mount(() => surfaces(conversation(complete)));
  try {
    for (const selector of [".test-annotation"]) assert.ok(longView.find(selector).querySelector("mfrac"));
  } finally { longView.unmount(); }
  const overlong = "字".repeat(117) + formula;
  const cutView = await mount(() => surfaces(conversation(overlong)));
  try {
    for (const selector of [".test-annotation"]) {
      const note = cutView.find(selector);
      assert.equal(note.querySelectorAll(".katex").length, 0);
      assert.ok(note.textContent?.includes(overlong.slice(0, 120)));
    }
  } finally { cutView.unmount(); }
});
