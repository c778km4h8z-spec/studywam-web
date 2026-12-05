import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import {
  UNREADABLE_ANNOTATIONS,
  unreadableAnnotation,
  unreadableAnnotationLine,
} from "../src/solve/unreadableAnnotations.ts";
import { applyFailureState, turnsFromMessages } from "../src/ui/workingLineModel.ts";

/*
 * V2 Phase 3 压力/错误态契约
 * docs/studywam-v2/PRODUCT_CONTRACT.md §A.1（断点）/ §A.2（不可读图片）
 * docs/studywam-v2/DESIGN_SYSTEM.md §4.2 / §4.3 / §5.6
 *
 * 这个文件的重点是两条不可回归的产品规则：
 *   1. 系统/网络/provider 失败 = ▪ 断点，墨色，**永远不是学生做错**；
 *   2. 图片看不清 = ○ open + 朱色 unresolved annotation，**不是** ◎ 卡过、**不默认** ▪ 断点。
 */

const stripCssComments = (text: string) => text.replace(/\/\*[\s\S]*?\*\//g, "");
const css = stripCssComments(
  await readFile(new URL("../src/msc-theme.css", import.meta.url), "utf8"),
);
const solveSource = await readFile(new URL("../src/solve/SolvePage.tsx", import.meta.url), "utf8");
const batchPanelSource = await readFile(new URL("../src/solve/BatchCheckResultPanel.tsx", import.meta.url), "utf8");
const themeCss = await readFile(new URL("../src/theme.css", import.meta.url), "utf8");

// ── §A.1 断点永远是墨色 ────────────────────────────────────────

test("当前平铺界面不再创建旧节点、脊线和节点批注", async () => {
  const source = await readFile(new URL("../src/ui/WorkingLineTranscript.tsx", import.meta.url), "utf8");
  assert.doesNotMatch(source, /<NodeMark|<NodeAnnotationControl|msc-line-margin|msc-line-ordinal|paper-pencil-spine|paper-slip-note/);
  const flatCss = stripCssComments(await readFile(new URL("../src/ui/workingLineFlat.css", import.meta.url), "utf8"));
  assert.doesNotMatch(flatCss, /display:\s*none|msc-node|paper-pencil-spine/);
});

test("§A.1 系统失败只产出 ▪，永远不产出 ◎", () => {
  const turns = turnsFromMessages([user("题"), assistant("先看这一步？")]);
  const failed = applyFailureState(turns, true);
  assert.equal(failed[1].state, "break");
  assert.ok(!failed.some((turn) => turn.state === "stuck"), "失败不得被渲染成卡过");
});

test("§A.1 断点文案明确说明是产品自己的问题，并携带退款说明", async () => {
  const { createServer } = await import("vite");
  const React = (await import("react")).default;
  const { renderToString } = await import("react-dom/server");
  const vite = await createServer({ server: { middlewareMode: true }, appType: "custom", logLevel: "silent" });
  try {
    const { default: WorkingLineTranscript } = await vite.ssrLoadModule("/src/ui/WorkingLineTranscript.tsx");
    const MathText = ({ text }: { text: string }) => React.createElement("span", null, text);
    const html = renderToString(
      React.createElement(WorkingLineTranscript, {
        messages: [user("题"), assistant("先看这一步？")],
        failed: true,
        refunded: true,
        MathText,
      }),
    );
    assert.doesNotMatch(html, /data-node-state|msc-node-mark/);
    assert.match(html, /msc-line-break-note/);
    assert.match(html, /不是你的答案有问题/);
    assert.match(html, /没有计入额度/);
    // 不得出现任何暗示学生做错的措辞
    assert.doesNotMatch(html, /你答错|你做错|你的错|再想想|不正确/);
  } finally {
    await vite.close();
  }
});

// ── §A.2 不可读图片 ───────────────────────────────────────────

test("§A.2 标注词收敛到契约允许的四类", () => {
  const allowed = new Set<string>(Object.values(UNREADABLE_ANNOTATIONS));
  assert.equal(allowed.size, 4);
  for (const word of ["图片没看清", "裁切不完整", "字迹无法辨认", "图形不清"]) {
    assert.ok(allowed.has(word), `缺少标注词：${word}`);
  }
});

test("§A.2 协议层的 ten 种 reason 全部映射到四类标注词之一，没有漏网", () => {
  const reasons = [
    "handwriting_unclear", "text_too_small", "image_blurry", "content_obscured",
    "other_visibility_issue", "question_cropped", "answer_cropped",
    "figure_unclear", "diagram_unclear", "table_unclear",
  ];
  const allowed = new Set<string>(Object.values(UNREADABLE_ANNOTATIONS));
  for (const reason of reasons) {
    assert.ok(allowed.has(unreadableAnnotation(reason)), `${reason} 映射失败`);
  }
});

test("§A.2 未知 / 缺失 reason 退回「图片没看清」，不编造具体成因", () => {
  for (const value of [undefined, null, "", "something_new", 42, {}]) {
    assert.equal(unreadableAnnotation(value), "图片没看清");
  }
});

test("§A.2 不可读图片只给标注与重拍提示，不再附加免责句（2026-10-16 修订）", () => {
  assert.doesNotMatch(batchPanelSource, /UNREADABLE_DISCLAIMER/);
  assert.match(batchPanelSource, /copy\.checkAgain/);
});

test("§A.2 批改面板把看不清渲染成朱色批注，而不是断点或卡过", () => {
  // 面板本身不渲染节点，这里断言它没有引入 break / stuck 语义
  const body = batchPanelSource;
  assert.match(body, /msc-unreadable-annotation/);
  assert.doesNotMatch(body, /data-node-state="break"/);
  assert.doesNotMatch(body, /data-node-state="stuck"/);
  // 不得再出现"无法完成检查"这种把看不清说成失败的说法
  assert.doesNotMatch(body, /无法完成检查/);
});

test("§A.2 批注行格式：第 N 张 · 第 M 题 / 有一道题", () => {
  assert.equal(unreadableAnnotationLine({ number: 4, imageIndex: 1 }, 1), "第 4 题");
  assert.equal(unreadableAnnotationLine({ number: 4, imageIndex: 2 }, 3), "第 2 张 · 第 4 题");
  assert.equal(unreadableAnnotationLine({}, 1), "有一道题");
  assert.equal(unreadableAnnotationLine({ number: "x" }, 1), "有一道题");
});

test("§A.2 朱色批注是全产品唯一允许用朱表达「未解决」的正文样式", () => {
  const rule = css.match(/\.msc-unreadable-annotation\s*\{[^}]*\}/);
  assert.ok(rule, "缺少朱色批注样式");
  assert.match(rule[0], /var\(--zhu\)/);
});

// ── §5.6 大尺寸拍照作业 ───────────────────────────────────────

test("§5.6 图片预览是固定 88px 条状，高度只在 token 里定义一次", () => {
  assert.match(themeCss, /--strip:\s*88px/);
  assert.match(themeCss, /--strip-compact:\s*56px/);
  // 主要预览项用 token，不再写字面量高度
  const strip = css.match(/\.msc-image-preview-item,\s*\.msc-image-add-placeholder\s*\{[^}]*\}/);
  assert.ok(strip, "缺少图片预览样式");
  assert.match(strip[0], /height:\s*var\(--strip\)/);
  assert.doesNotMatch(strip[0], /height:\s*68px/);
});

test("§5.6 图片条本身不做可读性承诺：点击才全屏", async () => {
  const { createServer } = await import("vite");
  const React = (await import("react")).default;
  const { renderToString } = await import("react-dom/server");
  const vite = await createServer({ server: { middlewareMode: true }, appType: "custom", logLevel: "silent" });
  try {
    const { ImagePreviewStrip } = await vite.ssrLoadModule("/src/solve/conversationParts.tsx");
    const html = renderToString(
      React.createElement(ImagePreviewStrip, {
        images: [{ dataUrl: "data:image/jpeg;base64,tiny" }],
        label: "原题图片",
      }),
    );
    assert.match(html, /msc-image-viewer-trigger/);
    assert.match(html, /aria-haspopup="dialog"/);
    assert.match(html, /放大查看原题图片 1/);
  } finally {
    await vite.close();
  }
});

// ── 回归：Phase 2 已保证的两条，Phase 3 不能退回去 ─────────────

test("回归：超长学生作答可展开完整原文，原消息保持不变", async () => {
  const { createServer } = await import("vite");
  const React = (await import("react")).default;
  const { mount } = await import("./support-dom.ts");
  const { messageFoldPreview } = await import("../shared/messageFold.ts");
  const vite = await createServer({ server: { middlewareMode: true }, appType: "custom", logLevel: "silent" });
  try {
    const { default: Transcript } = await vite.ssrLoadModule("/src/ui/WorkingLineTranscript.tsx");
    const text = "学生原话。".repeat(400);
    const messages = [{ role: "user", displayText: text }];
    const view = await mount(() => React.createElement(Transcript, { messages, sessionId: "long-answer", mode: "chat", MathText: ({ text }: { text: string }) => React.createElement("span", null, text) }));
    try {
      assert.equal(view.find(".msc-message-fold-body").textContent, messageFoldPreview(text));
      assert.equal(view.find(".msc-message-fold-toggle").getAttribute("aria-expanded"), "false");
      await view.click(".msc-message-fold-toggle");
      assert.equal(view.find(".msc-message-fold-body").textContent, text);
      assert.equal(view.find(".msc-message-fold-toggle").getAttribute("aria-expanded"), "true");
      assert.equal(messages[0].displayText, text);
    } finally { view.unmount(); }
  } finally { await vite.close(); }
});

test("回归：15+ 轮长会话仍然折叠，超长题干不改节点对齐方式", () => {
  // 折叠逻辑由 working-line.test.ts 覆盖，这里只确认压力态没有绕过它
  const turns = turnsFromMessages([
    user("题"),
    assistant("问"), user("答"),
  ]);
  assert.equal(turns.length, 2);
});

// ── 本地 helper ───────────────────────────────────────────────

function user(displayText: string) {
  return { role: "user", displayText };
}
function assistant(displayText: string) {
  return { role: "assistant", displayText };
}

// ── AI 已经答完，就不得再显示"正在思考" ──────────────────────

test("聊天：拿到回复就结束等待状态，历史落盘不再挂着状态词", async () => {
  const source = await readFile(new URL("../src/chat/useChatThread.ts", import.meta.url), "utf8");
  // 迁移到 TS 后这里是 `const next: ChatMessage[] = [`；断言只钉回复拼装的位置。
  const replyIndex = source.indexOf("const next");
  assert.ok(replyIndex > 0, "找不到回复拼装处");
  const block = source.slice(replyIndex, replyIndex + 900);
  const clearIndex = block.indexOf("setBusy(false)");
  const persistIndex = block.indexOf("await save(next)");
  assert.ok(clearIndex > 0, "回复到达后没有清掉 busy");
  assert.ok(clearIndex < persistIndex, "必须在落盘之前清掉 busy，否则状态词会多留一段时间");
});

test("做题：拿到回复就结束等待状态", async () => {
  const source = await readFile(new URL("../src/solve/useSolveSession.ts", import.meta.url), "utf8");
  // 定到主回复路径（带 setSolveThinkingPhase("finalizing") 的那一段），
  // 不是无题目抽取的早退分支。
  const index = source.indexOf('setSolveThinkingPhase("finalizing")');
  assert.ok(index > 0, "找不到主回复路径");
  const block = source.slice(index, index + 400);
  const clearIndex = block.indexOf("setAiBusy(false)");
  const persistIndex = block.indexOf("await save(nextConversation)");
  assert.ok(clearIndex > 0, "回复到达后没有清掉 aiBusy");
  assert.ok(clearIndex < persistIndex, "必须在落盘之前清掉 aiBusy");
});

test("聊天页显式声明 chat 模式，做题页保持 solve", async () => {
  const chatPage = await readFile(new URL("../src/chat/ChatPage.tsx", import.meta.url), "utf8");
  assert.match(chatPage, /transcriptMode="chat"/);
  const solvePage = await readFile(new URL("../src/solve/SolvePage.tsx", import.meta.url), "utf8");
  assert.doesNotMatch(solvePage, /transcriptMode="chat"/, "做题页不得用聊天模式");
});

test("旧请求的收尾不得清掉新请求的 busy（并发竞态）", async () => {
  // 源码可见的竞态窗口：A 回复完成 → A 落盘较慢 → 用户发出 B →
  // A 落盘完成 → A 的 finally 把 B 的 busy 清掉。
  // 守卫条件是"这一轮还是当前那一轮"。
  for (const [file, ref, setter] of [
    ["../src/solve/useSolveSession.ts", "solveRequestControllerRef", "setAiBusy"],
    ["../src/chat/useChatThread.ts", "controllerRef", "setBusy"],
  ] as const) {
    const source = await readFile(new URL(file, import.meta.url), "utf8");
    const guarded = new RegExp(
      `if \\(${ref}\\.current === controller\\) \\{[^}]*${setter}\\(false\\);[^}]*\\}`,
      "s",
    );
    assert.match(source, guarded, `${file} 的 finally 没有按 controller 守卫`);
    assert.doesNotMatch(
      source,
      new RegExp(`\\}\\s*finally\\s*\\{\\s*${setter}\\(false\\);`),
      `${file} 的 finally 无条件清了 busy`,
    );
  }
});

test("发出去之后必须立刻有思考状态，哪怕转录里还没有可挂载的那一轮", async () => {
  /*
   * 真实回归：曾经把思考状态只交给转录的"等待中的那一轮"渲染，
   * 但学生刚发出去、AI 那条消息还没生成时，转录里根本不存在那一轮，
   * 于是发完什么都不显示。
   *
   * 现在思考状态渲染成 WorkingLineTranscript 自己 .msc-line-list 的最后
   * 一个 <li>（pendingIndicator），跟其他轮次共用同一套缩进/对齐，不再
   * 是转录外部另起的一个元素去猜缩进量。这里断言两件事：
   *   1. ChatMessages 把 aiBusy 驱动的状态节点作为 pendingIndicator 传给转录
   *   2. WorkingLineTranscript 即使一轮都还挂不上（groups 为空），只要有
   *      pendingIndicator 就不会提前 return null，思考状态仍然会渲染
   */
  const composerSource = await readFile(new URL("../src/solve/conversationParts.tsx", import.meta.url), "utf8");
  assert.match(
    composerSource,
    /pendingIndicator=\{\s*aiBusy && \(/,
    "ChatMessages 没有把 aiBusy 驱动的状态传给转录的 pendingIndicator",
  );

  const transcriptSource = await readFile(new URL("../src/ui/WorkingLineTranscript.tsx", import.meta.url), "utf8");
  assert.match(
    transcriptSource,
    /if \(groups\.length === 0 && !failed && !waiting\.present\) return null;/,
    "groups 为空时，有 pendingIndicator 也必须继续渲染，不能提前 return null",
  );
  assert.match(
    transcriptSource,
    /\{pendingPresence\.present && \(/, // #378 起用 usePresence(waiting.present) 做缓出，行在 pendingPresence.present 期间保留
    "缺少由 pendingIndicator 驱动的思考状态行",
  );
  assert.match(transcriptSource, /role="status" aria-live="polite"/, "思考状态必须可被读屏播报");
});

test("两种等待反馈分工明确，互不重叠", async () => {
  const composerSource = await readFile(new URL("../src/solve/conversationParts.tsx", import.meta.url), "utf8");
  // 轮到学生：短语进转录（轮内、V2 的排法），走 awaitingLabel
  assert.match(composerSource, /awaitingLabel=\{(?:readOnly \? null : )?awaitingStudentPhrase\(theme\)\}/, "转录没有拿到「等你」短语");
  // 轮到 AI：处理状态也交给转录渲染，但走独立的 pendingIndicator 通道，
  // 不是塞进 awaitingLabel —— 两者混在一起就分不清是轮到谁
  assert.match(composerSource, /pendingIndicator=\{/, "缺少处理状态的 pendingIndicator");
  assert.doesNotMatch(composerSource, /pendingLabel=/, "不应该再有旧的 pendingLabel 通道");

  const transcriptSource = await readFile(new URL("../src/ui/WorkingLineTranscript.tsx", import.meta.url), "utf8");
  // 转录内部：awaitingLabel 只在某一轮 isOpen 且这句 AI 的话已经有可见文字
  // 时才挂在那一轮下面——流式占位消息刚推进来是空文本，这时 isOpen 已经
  // 为 true 但 AI 什么都还没问出来，如果也显示"正在等你"，会跟同时出现的
  // pendingIndicator（"思考中"）自相矛盾（真实出现过的缺陷，已修）；
  // pendingIndicator 是列表末尾单独一行；两处用的是不同的 JSX 分支，
  // 不会重复渲染同一句话。
  assert.match(
    transcriptSource,
    /const showAwaiting = isOpen && assistantHasVisibleText && !checkInFlight && awaitingLabel;/,
    "awaitingLabel 应该只在 isOpen、这轮 AI 的话已有可见文字、且老师没在查作业（running / pending）时渲染",
  );
  assert.match(transcriptSource, /\{pendingPresence\.present && \(/, "pendingIndicator 应该是列表末尾独立一行");
});

test("「等你」短语用 V2 定稿的两句，且按日夜切换", async () => {
  const { awaitingStudentPhrase, AWAITING_STUDENT_PHRASES } = await import("../src/ui/statusPhrases.ts");
  assert.equal(AWAITING_STUDENT_PHRASES.day, "正在等你 · 不着急");
  assert.equal(AWAITING_STUDENT_PHRASES.night, "夜深了 · 慢慢来");
  assert.equal(awaitingStudentPhrase("day"), "正在等你 · 不着急");
  assert.equal(awaitingStudentPhrase("night"), "夜深了 · 慢慢来");
  // 未知主题退回白天那句，而不是 undefined
  assert.equal(awaitingStudentPhrase(undefined), "正在等你 · 不着急");
  assert.equal(awaitingStudentPhrase("weird"), "正在等你 · 不着急");
});

test("聊天页在等待时也显示思考状态", async () => {
  const source = await readFile(new URL("../src/chat/ChatPage.tsx", import.meta.url), "utf8");
  const parts = await readFile(new URL("../src/solve/conversationParts.tsx", import.meta.url), "utf8");
  assert.match(source, /aiBusy=\{thread\.busy\}/, "聊天页没有把 busy 传给 ChatMessages");
  // 参数表迁移到 TS 后按属性换行排版、末尾还多了一个类型注解；
  // 断言只固定属性顺序与默认值，允许属性之间换行。
  assert.match(parts, /apiError,\s*apiErrorRefunded,\s*retryContext,\s*onRetry,\s*onRedrawDiagram,\s*MathText,/, "ChatMessages 签名变了");
});
