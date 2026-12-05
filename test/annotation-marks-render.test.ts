import test from "node:test";
import assert from "node:assert/strict";
import React from "react";
import { createServer } from "vite";
import { mount, window } from "./support-dom.ts";
import { buildMarksIndex, messageKey } from "../src/annotation/transcriptMarks.ts";

const STUDENT = "因为 Cu 的电子比较多。Zn²⁺ 是 3d¹⁰，全满了。Cu²⁺ 是 3d⁹，d 轨道有空位，电子可以在 d 轨道之间跃迁，吸收红光，所以看到蓝色。";
const FENCE = JSON.stringify({ marks: [
  { id: 1, kind: "cross", verdict: "wrong", main: true, quote: "Cu 的电子比较多" },
  { id: 2, kind: "circle", verdict: "right", quote: "有空位" },
  { id: 3, kind: "caret", verdict: "missing", quote: "电子可以在", insert: "被水分子分开的" },
  { id: 4, kind: "underline", verdict: "right", quote: "吸收红光，所以看到蓝色" },
] });
const FULL_REPLY = "```study-marks\n" + FENCE + "\n```\n[[mark:1]] 开头这句是这次最要紧的。\n\n[[mark:2]] 抓得准。\n\n[[mark:3]] 这里漏了一步。\n\n[[mark:4]] 说得对。\n\n把开头那句改一改？";
const resolveReply = (of: number, result: string, text: string) => "```study-marks\n" + JSON.stringify({ marks: [], resolve: [{ of, result }] }) + "\n```\n" + text;

const PARTIAL_REPLY = "```study-marks\n" + FENCE + "\n```\n[[mark:1]] 开头这句是这次最要紧的。\n\n[[mark:2]] 抓";

const chat = (reply: string) => [
  { role: "user", id: "u1", text: STUDENT, imageUrls: [] },
  { role: "assistant", id: "a1", text: reply, imageUrls: [] },
];

test("批改索引：老师回复批改的是它前面最近的那条学生消息；正文讲到哪处才算讲到", () => {
  const full = buildMarksIndex(chat(FULL_REPLY));
  const entry = full.byStudent.get("id:u1")!;
  assert.equal(entry.replyKey, "id:a1");
  assert.deepEqual(entry.marks.map(m => m.id), [1, 2, 3, 4]);
  assert.deepEqual(entry.revealed, [1, 2, 3, 4]);
  assert.equal(full.byReply.get("id:a1"), entry);

  const partial = buildMarksIndex(chat(PARTIAL_REPLY));
  // 流式中：只讲到前两处；第 3、4 处还没出现在正文里，不算讲到，也不会被画出来
  assert.deepEqual(partial.byStudent.get("id:u1")!.marks.map(m => m.id), [1, 2]);
  assert.deepEqual(partial.byStudent.get("id:u1")!.revealed, [1, 2]);
});

test("批改索引：做题页的顺序（老师提问 → 学生回答 → 老师批改）同样对得上；不带批改的回复不产生索引", () => {
  const messages = [
    { role: "assistant", id: "q", text: "先说说你的想法？", imageUrls: [] },
    { role: "user", id: "u1", text: STUDENT, imageUrls: [] },
    { role: "assistant", id: "a1", text: FULL_REPLY, imageUrls: [] },
    { role: "user", id: "u2", text: "懂了", imageUrls: [] },
    { role: "assistant", id: "a2", text: "好，我们继续。", imageUrls: [] },
  ];
  const index = buildMarksIndex(messages);
  assert.deepEqual([...index.byStudent.keys()], ["id:u1"]);
  assert.deepEqual([...index.byReply.keys()], ["id:a1"]);
  assert.equal(messageKey({ role: "user", text: "旧记录" }), "text:user:旧记录");
});

test("批改索引与规范化消息使用相同文字和键，兼容历史字段及订正", () => {
  for (const field of ["displayText", "text", "content"] as const) {
    const student = { role: "user", [field]: STUDENT };
    const reply = { role: "assistant", [field]: FULL_REPLY };
    const messages = [student, reply, { role: "user", [field]: "[[fix:1]] 新的解释" }, { role: "assistant", [field]: resolveReply(1, "fixed", "改对了。") }];
    const entry = buildMarksIndex(messages).byStudent.get(messageKey(student))!;
    assert.equal(entry.studentText, STUDENT);
    assert.equal(entry.replyKey, messageKey(reply));
    assert.equal(entry.resolutions[1], "fixed");
    assert.equal(entry.fixes[1], "新的解释");
  }
  assert.equal(messageKey({ role: "user", id: "  u1  ", displayText: "优先", text: "旧值" }), "id:u1");
  assert.equal(messageKey({ role: "user", displayText: "优先", text: "旧值" }), "text:user:优先");
  assert.equal(messageKey({ role: "user", content: [{ text: "旧" }, { text: "记录" }] }), "text:user:旧 记录");
  const withSystem = [{ role: "user", displayText: STUDENT }, { role: "system", displayText: "系统消息" }, { role: "assistant", displayText: FULL_REPLY }];
  assert.equal(buildMarksIndex(withSystem).byStudent.get(messageKey(withSystem[0]))?.studentText, STUDENT);
});

test("批改索引：代码块里的引文在学生原文里找不到时，不画任何东西", () => {
  const reply = "```study-marks\n" + JSON.stringify({ marks: [{ id: 1, kind: "cross", verdict: "wrong", quote: "原文里没有" }] }) + "\n```\n[[mark:1]] 你好。";
  assert.equal(buildMarksIndex(chat(reply)).byStudent.size, 0);
});

const vite = await createServer({ server: { middlewareMode: true }, appType: "custom", logLevel: "silent" });
test.after(async () => { await vite.close(); });
const { default: WorkingLineTranscript } = await vite.ssrLoadModule("/src/ui/WorkingLineTranscript.tsx");
const { sheetSegments } = await vite.ssrLoadModule("/src/annotation/MarkedSheet.tsx");
const { isFenceHeadPrefix } = await vite.ssrLoadModule("/src/annotation/MarkedReplyBody.tsx");
const MathText = ({ text }: { text: string }) => React.createElement("span", { "data-test-text": true }, text);

test("作业纸切段：公式不拆开，插入点单独记，片段带上覆盖它的批改编号", () => {
  const text = "解得 $x=2$ 所以 y 等于 3";
  const marks = [
    { id: 1, kind: "underline", verdict: "wrong", tone: "zhu", main: false, quote: "x=2$ 所以", start: text.indexOf("x=2"), end: text.indexOf("所以") + 2 },
    { id: 2, kind: "caret", verdict: "missing", tone: "zhu", main: false, quote: "y", start: text.indexOf("y"), end: text.indexOf("y") + 1, at: "start", insert: "函数" },
  ];
  const { segments, carets } = sheetSegments(text, marks);
  const pieces = segments.map((s: { start: number; end: number; ids: number[] }) => [text.slice(s.start, s.end), s.ids]);
  assert.ok(pieces.some(([piece]: [string]) => piece === "$x=2$"), "公式整体是一段");
  assert.ok(!pieces.some(([piece]: [string]) => piece.includes("$") && piece !== "$x=2$"), "没有半个公式");
  assert.deepEqual(carets.get(text.indexOf("y")), [2]);
  assert.equal(segments.map((s: { start: number; end: number }) => text.slice(s.start, s.end)).join(""), text, "切完拼回去等于原文");
});

test("代码块开头还没写完整时（流式第一两个字）不显示任何东西", () => {
  assert.equal(isFenceHeadPrefix("```stu"), true);
  assert.equal(isFenceHeadPrefix("```study-marks"), true);
  assert.equal(isFenceHeadPrefix("```python"), false);
  assert.equal(isFenceHeadPrefix("你好"), false);
});

test("开关关着：带批改的回复不露出 JSON 和编号标记，学生消息保持原样", async () => {
  const view = await mount(() => React.createElement(WorkingLineTranscript, { messages: chat(FULL_REPLY), sessionId: "marks-off", mode: "chat", MathText }));
  try {
    const text = view.container.textContent ?? "";
    assert.ok(!text.includes("study-marks") && !text.includes("[[mark:") && !text.includes("\"verdict\""), "不露出批改代码");
    assert.ok(text.includes("开头这句是这次最要紧的。") && text.includes("把开头那句改一改？"));
    assert.equal(view.findAll(".msc-marked-sheet").length, 0);
    assert.equal(view.findAll(".msc-mark-dot").length, 0);
    assert.ok(text.includes(STUDENT));
  } finally { view.unmount(); }
});

test("开关关着：流式刚开始只有代码块的头几个字时，回复区是空的", async () => {
  const view = await mount(() => React.createElement(WorkingLineTranscript, { messages: chat("```stud"), sessionId: "marks-head", mode: "chat", MathText }));
  try { assert.ok(!(view.container.textContent ?? "").includes("```")); } finally { view.unmount(); }
});

// 开关打开：另起一个读到 VITE_ANNOTATION_MARKS=true 的 Vite。
process.env.VITE_ANNOTATION_MARKS = "true";
const viteOn = await createServer({ server: { middlewareMode: true }, appType: "custom", logLevel: "silent" });
test.after(async () => { await viteOn.close(); delete process.env.VITE_ANNOTATION_MARKS; });
const { default: TranscriptOn } = await viteOn.ssrLoadModule("/src/ui/WorkingLineTranscript.tsx");

test("开关打开：被批改的学生消息画成作业纸，批改目标带编号，回复每段配编号圆点", async () => {
  const view = await mount(() => React.createElement(TranscriptOn, { messages: chat(FULL_REPLY), sessionId: "marks-on", mode: "chat", MathText }));
  try {
    const paper = view.find(".msc-marked-paper");
    assert.equal(paper.textContent, STUDENT, "作业纸上是学生原文，一字不差");
    assert.ok(view.find('[data-mark-ids~="1"]').textContent!.includes("Cu 的电子比较多"));
    assert.equal(view.find('.msc-mark-nowrap [data-mark-ids~="2"]').textContent, "有空位", "被圈的词不跨行");
    assert.equal(view.findAll('[data-mark-caret="3"]').length, 1, "插入点有锚");
    assert.deepEqual(view.findAll(".msc-marked-para.is-ref").map(el => el.getAttribute("data-mark-ref")), ["1", "2", "3", "4"]);
    assert.deepEqual(view.findAll(".msc-mark-dot").map(el => el.className.includes("is-zhu") ? "红" : "蓝"), ["红", "蓝", "红", "蓝"]);
    assert.ok(view.find(".msc-marked-para.is-main"), "最要紧的一段加重");
    assert.ok(!(view.container.textContent ?? "").includes("[[mark:"));
    // 悬停第 1 段：纸上第 1 处亮起
    const para = view.find('.msc-marked-para[data-mark-ref="1"]');
    const { act } = await import("react");
    await act(async () => { para.dispatchEvent(new window.MouseEvent("mouseover", { bubbles: true })); });
    assert.ok(view.find('[data-mark-ids~="1"]').className.includes("is-lit"));
    assert.ok(!view.find('[data-mark-ids~="4"]').className.includes("is-lit"));
  } finally { view.unmount(); }
});

test("开关打开：真实 displayText 消息和订正结果显示在作业纸", async () => {
  const messages = [
    { role: "user", displayText: STUDENT }, { role: "assistant", displayText: FULL_REPLY },
    { role: "user", displayText: "[[fix:1]] 新的解释" },
    { role: "assistant", displayText: resolveReply(1, "fixed", "改对了。") },
  ];
  const view = await mount(() => React.createElement(TranscriptOn, { messages, sessionId: "display-text", mode: "chat", MathText }));
  try {
    assert.equal(view.find(".msc-marked-paper").textContent, STUDENT);
    assert.ok(view.find('.msc-marked-para[data-mark-ref="1"]').textContent!.includes("已订正"));
  } finally { view.unmount(); }
});

test("开关打开：流式中只有已经讲到的批改才会被画、才能被点亮；没被批改的消息不变成作业纸", async () => {
  const messages = [...chat(PARTIAL_REPLY), { role: "user", id: "u2", text: "懂了", imageUrls: [] }];
  const view = await mount(() => React.createElement(TranscriptOn, { messages, sessionId: "marks-stream", mode: "chat", MathText }));
  try {
    assert.equal(view.findAll(".msc-marked-sheet").length, 1, "只有被批改的那条是作业纸");
    assert.deepEqual(view.findAll(".msc-marked-para.is-ref").map(el => el.getAttribute("data-mark-ref")), ["1", "2"]);
    assert.equal(view.findAll('[data-mark-ids~="3"]').length + view.findAll('[data-mark-caret="3"]').length, 0, "还没讲到的第 3 处不出现在纸上");
  } finally { view.unmount(); }
});

// ── D1-4：点开批改、订正、我不同意、这处为什么、老师重看后的样子 ──

test("D1-4 索引：订正对了 → 那一处记为 fixed 并记下改法；不同意且老师撤回 → retracted；对不上的结论不算", () => {
  const base = chat(FULL_REPLY);
  const fixed = buildMarksIndex([...base, { role: "user", id: "u2", text: "[[fix:1]] 颜色看 d 轨道满没满", imageUrls: [] }, { role: "assistant", id: "a2", text: resolveReply(1, "fixed", "改对了。"), imageUrls: [] }]);
  const entry = fixed.byStudent.get("id:u1")!;
  assert.deepEqual(entry.resolutions, { 1: "fixed" });
  assert.deepEqual(entry.fixes, { 1: "颜色看 d 轨道满没满" });
  assert.equal(fixed.byStudent.has("id:u2"), false, "订正消息本身不画成作业纸");

  const retracted = buildMarksIndex([...base, { role: "user", id: "u2", text: "[[dispute:4]] 我觉得没问题", imageUrls: [] }, { role: "assistant", id: "a2", text: resolveReply(4, "retracted", "你说得对，是我看错了。"), imageUrls: [] }]);
  assert.deepEqual(retracted.byStudent.get("id:u1")!.resolutions, { 4: "retracted" });

  const mismatch = buildMarksIndex([...base, { role: "user", id: "u2", text: "[[dispute:1]] 不对吧", imageUrls: [] }, { role: "assistant", id: "a2", text: resolveReply(1, "fixed", "嗯。"), imageUrls: [] }]);
  assert.deepEqual(mismatch.byStudent.get("id:u1")!.resolutions, {}, "不同意不能被判成「订正对了」");
  const unknown = buildMarksIndex([...base, { role: "user", id: "u2", text: "[[fix:7]] 什么", imageUrls: [] }, { role: "assistant", id: "a2", text: resolveReply(7, "fixed", "嗯。"), imageUrls: [] }]);
  assert.deepEqual(unknown.byStudent.get("id:u1")!.resolutions, {});
});

const { displayedMarks } = await viteOn.ssrLoadModule("/src/annotation/MarkedSheet.tsx");
const sideOn = await viteOn.ssrLoadModule("/src/sideChat/sideQuestion.ts");

test("D1-4 作业纸：订正对了的打叉变成蓝色打勾，撤回的那处不画", () => {
  const marks = buildMarksIndex(chat(FULL_REPLY)).byStudent.get("id:u1")!.marks;
  const shown = displayedMarks(marks, { 1: "fixed", 4: "retracted" });
  assert.deepEqual(shown.map((m: { id: number; kind: string; tone: string }) => [m.id, m.kind, m.tone]), [[1, "tick", "pen"], [2, "circle", "pen"], [3, "caret", "zhu"]]);
});

async function openFromParagraph(view: Awaited<ReturnType<typeof mount>>, id: number) {
  await view.click(`.msc-marked-para[data-mark-ref="${id}"]`);
  return window.document.body.querySelector(".msc-mark-actions") as HTMLElement;
}
const buttons = (dialog: Element) => [...dialog.querySelectorAll("button")].map(b => b.textContent);

test("D1-4 点开红色的一处：订正这里 → 原话预填 → 交给老师，发出 [[fix:1]]", async () => {
  const sent: string[] = [];
  const view = await mount(() => React.createElement(TranscriptOn, { messages: chat(FULL_REPLY), sessionId: "fix", mode: "chat", MathText, onMarkAction: (t: string) => sent.push(t) }));
  try {
    const dialog = await openFromParagraph(view, 1);
    assert.ok(dialog, "弹出这一处");
    assert.match(dialog.textContent ?? "", /最要紧 · 错了/);
    assert.match(dialog.textContent ?? "", /记入：卡点和复习/);
    assert.deepEqual(buttons(dialog), ["订正这里", "这处为什么？", "我不同意", "知道了"]);
    await view.click(".msc-mark-actions button");
    const input = window.document.body.querySelector(".msc-mark-actions input") as HTMLInputElement;
    assert.equal(input.value, "Cu 的电子比较多", "原话预填");
    const { act } = await import("react");
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")!.set!;
      setter.call(input, "颜色看 d 轨道满没满");
      input.dispatchEvent(new window.Event("input", { bubbles: true }));
    });
    await act(async () => { (window.document.body.querySelector(".msc-mark-actions form") as HTMLFormElement).requestSubmit(); });
    assert.deepEqual(sent, ["[[fix:1]] 颜色看 d 轨道满没满"]);
    assert.equal(window.document.body.querySelector(".msc-mark-actions"), null, "发出后关闭");
  } finally { view.unmount(); }
});

test("D1-4 点开蓝色的一处：没有「订正这里」；我不同意不写理由也能发；这处为什么——有旁支开旁支，没有就在主对话里问", async () => {
  const sent: string[] = [];
  const view = await mount(() => React.createElement(TranscriptOn, { messages: chat(FULL_REPLY), sessionId: "blue", mode: "chat", MathText, onMarkAction: (t: string) => sent.push(t) }));
  try {
    let dialog = await openFromParagraph(view, 2);
    assert.deepEqual(buttons(dialog), ["这处为什么？", "我不同意", "知道了"]);
    await view.click(".msc-mark-actions button:nth-child(2)");
    await view.click('.msc-mark-actions button[type="submit"]');
    assert.deepEqual(sent, ["[[dispute:2]] 我觉得这里没有错。"]);

    dialog = await openFromParagraph(view, 2);
    await view.click(".msc-mark-actions button:nth-child(1)");
    assert.equal(sent[1], "第 2 处「有空位」为什么这样批？", "没有旁支：在主对话里问");

    const asked: string[] = [];
    const stop = sideOn.onSideQuestion((q: string) => asked.push(q));
    try {
      await openFromParagraph(view, 2);
      await view.click(".msc-mark-actions button:nth-child(1)");
      assert.deepEqual(asked, ["第 2 处「有空位」为什么这样批？"], "有旁支：交给旁支");
      assert.equal(sent.length, 2, "不在主对话里重复发");
    } finally { stop(); }
  } finally { view.unmount(); }
});

test("D1-4 老师重看后：订正消息显示成一行说明；这一处标「已订正」、圆点变蓝、不能再订正；撤回的标「老师撤回了这一处」", async () => {
  const messages = [...chat(FULL_REPLY),
    { role: "user", id: "u2", text: "[[fix:1]] 颜色看 d 轨道满没满", imageUrls: [] },
    { role: "assistant", id: "a2", text: resolveReply(1, "fixed", "改对了。"), imageUrls: [] },
    { role: "user", id: "u3", text: "[[dispute:4]] 我觉得没问题", imageUrls: [] },
    { role: "assistant", id: "a3", text: resolveReply(4, "retracted", "你说得对，是我看错了。"), imageUrls: [] }];
  const view = await mount(() => React.createElement(TranscriptOn, { messages, sessionId: "resolved", mode: "chat", MathText, onMarkAction: () => {} }));
  try {
    const text = view.container.textContent ?? "";
    assert.ok(!text.includes("[[fix:") && !text.includes("[[dispute:"), "不露出回应标记");
    assert.ok(text.includes("订正第 1 处") && text.includes("对第 4 处有不同意见"));
    const one = view.find('.msc-marked-para[data-mark-ref="1"]');
    assert.ok(one.className.includes("is-pen") && one.textContent!.includes("已订正"));
    const four = view.find('.msc-marked-para[data-mark-ref="4"]');
    assert.ok(four.className.includes("is-retracted") && four.textContent!.includes("老师撤回了这一处"));
    const dialog = await openFromParagraph(view, 1);
    assert.ok(!buttons(dialog).includes("订正这里") && !buttons(dialog).includes("我不同意"));
    assert.match(dialog.textContent ?? "", /你改成了：颜色看 d 轨道满没满/);
  } finally { view.unmount(); }
});

test("D1-4 只读（页面不给发送）：只能看，按钮只剩「知道了」", async () => {
  const view = await mount(() => React.createElement(TranscriptOn, { messages: chat(FULL_REPLY), sessionId: "readonly", mode: "chat", MathText }));
  try {
    const dialog = await openFromParagraph(view, 1);
    assert.deepEqual(buttons(dialog), ["知道了"]);
  } finally { view.unmount(); }
});

test("D1-5 render: an ordinary learner message prevents a later action from resolving an older mark", async () => {
  const messages = [...chat(FULL_REPLY),
    { role: "user", id: "u-new", text: "另一条普通回答", imageUrls: [] },
    { role: "assistant", id: "a-new", text: "继续说。", imageUrls: [] },
    { role: "user", id: "u-fix", text: "[[fix:1]] 改好了", imageUrls: [] },
    { role: "assistant", id: "a-fix", text: resolveReply(1, "fixed", "改对了。"), imageUrls: [] },
  ];
  const view = await mount(() => React.createElement(TranscriptOn, { messages, sessionId: "unbound-action", mode: "chat", MathText }));
  try {
    const paragraph = view.find('.msc-marked-para[data-mark-ref="1"]');
    assert.ok(paragraph.className.includes("is-zhu"));
    assert.ok(!paragraph.textContent!.includes("已订正"));
    assert.deepEqual(buildMarksIndex(messages).byStudent.get("id:u1")!.resolutions, {});
  } finally { view.unmount(); }
});

test("D1-5 render: fixed/retracted remain terminal after later stands and opposite conclusions", async () => {
  for (const first of ["fixed", "retracted"] as const) {
    const messages = [...chat(FULL_REPLY),
      { role: "user", id: "u-first", text: first === "fixed" ? "[[fix:1]] 第一次改法" : "[[dispute:1]] 第一次理由", imageUrls: [] },
      { role: "assistant", id: "a-first", text: resolveReply(1, first, "已检查。"), imageUrls: [] },
      { role: "user", id: "u-stands", text: "[[fix:1]] 第二次改法", imageUrls: [] },
      { role: "assistant", id: "a-stands", text: resolveReply(1, "stands", "维持。"), imageUrls: [] },
      { role: "user", id: "u-opposite", text: first === "fixed" ? "[[dispute:1]] 后来理由" : "[[fix:1]] 后来改法", imageUrls: [] },
      { role: "assistant", id: "a-opposite", text: resolveReply(1, first === "fixed" ? "retracted" : "fixed", "又检查。"), imageUrls: [] },
    ];
    const view = await mount(() => React.createElement(TranscriptOn, { messages, sessionId: `terminal-${first}`, mode: "chat", MathText }));
    try {
      if (view.findAll(".msc-line-collapsed-toggle").length) await view.click(".msc-line-collapsed-toggle");
      const paragraph = view.find('.msc-marked-para[data-mark-ref="1"]');
      assert.ok(paragraph.className.includes(first === "fixed" ? "is-pen" : "is-retracted"));
      assert.ok(paragraph.textContent!.includes(first === "fixed" ? "已订正" : "老师撤回了这一处"));
      const entry = buildMarksIndex(messages).byStudent.get("id:u1")!;
      assert.equal(entry.resolutions[1], first);
      if (first === "fixed") assert.equal(entry.fixes[1], "第一次改法");
    } finally { view.unmount(); }
  }
});
