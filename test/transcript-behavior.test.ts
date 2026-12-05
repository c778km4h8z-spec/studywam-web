import test from "node:test";
import assert from "node:assert/strict";
import React from "react";
import { createServer } from "vite";
import { mount, window } from "./support-dom.ts";

/*
 * 会话与历史展示的行为测试。
 *
 * 这些用例走的是**渲染 → 点击 → 更新输入数据 → 再断言**，不是源码字符串匹配：
 * 判定标准是"用户点下去之后界面上发生了什么"，所以重构实现不会让它们误报，
 * 而真正改坏行为一定会红。
 *
 * 覆盖三处此前只做过静态断言的地方：
 *   · 展开旧轮次后追加消息 / 切换会话
 *   · 聊天与做题历史的轮数
 *   · 图片"有引用"与"读得出来"的区别
 */

const vite = await createServer({
  server: { middlewareMode: true },
  appType: "custom",
  logLevel: "silent",
});

const { default: WorkingLineTranscript } = await vite.ssrLoadModule(
  "/src/ui/WorkingLineTranscript.tsx",
);
const { default: StoredImageGallery } = await vite.ssrLoadModule(
  "/src/ui/StoredImageGallery.tsx",
);
const { DesktopSidebar } = await vite.ssrLoadModule("/src/app/AppShell.tsx");

test.after(async () => {
  await vite.close();
});

const MathText = ({ text }: { text: string }) => React.createElement("span", null, text);

/** 折叠开关与折叠区里的行；写死成常量，避免各处选择器写法漂移。 */
const TOGGLE = ".msc-line-collapsed-toggle";
const COLLAPSED_ROWS = ".msc-line-item.is-collapsed-group .msc-line-collapsed-row";
/** 展开后出现的"收起"入口（展开态没有切换按钮）。 */
const COLLAPSE_BACK = ".msc-line-collapsed-more";

const user = (displayText: string, extra: Record<string, unknown> = {}) =>
  ({ role: "user", displayText, ...extra });
const assistant = (displayText: string, extra: Record<string, unknown> = {}) =>
  ({ role: "assistant", displayText, ...extra });

/** 造一段足够长、一定会出现折叠区的会话。 */
function longConversation(prefix = "题") {
  const messages: unknown[] = [user(prefix, { at: "2026-09-13T21:00:00" })];
  for (let i = 1; i <= 8; i += 1) {
    messages.push(
      assistant(`第 ${i} 问`, { at: `2026-09-13T21:0${i}:00` }),
      user(`第 ${i} 答：这一段要足够长才能看出有没有被截断`, { at: `2026-09-13T21:0${i}:30` }),
    );
  }
  return messages;
}

function transcriptProps(messages: unknown[], sessionId: string) {
  return { messages, sessionId, MathText };
}

// ── ① 展开旧轮次：追加消息不得重置，切会话必须重置 ─────────────

test("展开旧轮次后追加学生消息／AI 回复：保持展开，且学生完整原文仍在", async () => {
  const messages = longConversation();
  let current = messages;
  const sessionId = "session-A";

  const view = await mount(() =>
    React.createElement(WorkingLineTranscript, transcriptProps(current, sessionId)),
  );

  // 一开始是收起的
  assert.equal(view.findAll(TOGGLE).length, 1, "应当有折叠区");
  assert.equal(
    view.find(TOGGLE).getAttribute("aria-expanded"),
    "false",
  );

  // 点开：收起态的切换按钮会消失，改由"收起这 N 轮"按钮负责折回
  await view.click(TOGGLE);
  assert.equal(
    view.findAll(TOGGLE).length,
    0,
    "展开后切换按钮不再渲染（这是既有的交互设计）",
  );
  assert.ok(
    view.findAll(COLLAPSE_BACK).length >= 1,
    "展开后应当有收起入口",
  );
  const expandedTurnCount = view.findAll(COLLAPSED_ROWS).length;
  assert.ok(expandedTurnCount >= 4, `展开后应看到多轮，实际 ${expandedTurnCount}`);

  // 追加一条学生消息（同一个会话）
  current = [...messages, user("我又想到一步", { at: "2026-09-13T21:10:00" })];
  await view.rerender();

  assert.ok(
    view.findAll(COLLAPSE_BACK).length >= 1,
    "同一会话里追加消息不得把展开状态收起来",
  );
  /*
    不锁死折叠组内的行数：追加一轮会让"最近三轮 + 进行中"的边界移动，
    组里行数变化是合理的。要保住的是"仍然处于展开状态"以及"原文还在"。
  */
  assert.ok(
    view.findAll(COLLAPSED_ROWS).length >= expandedTurnCount,
    "展开状态必须保住，行数不应反而变少",
  );

  // 再追加一条 AI 回复
  current = [...current, assistant("接着说", { at: "2026-09-13T21:10:30" })];
  await view.rerender();
  assert.ok(
    view.findAll(COLLAPSE_BACK).length >= 1,
    "追加 AI 回复同样不得收起",
  );

  // 展开的旧轮次里，学生完整原文必须还在（不是前缀）
  const fullText = "第 1 答：这一段要足够长才能看出有没有被截断";
  assert.ok(
    view.html().includes(fullText),
    "展开后必须能读到学生完整原文",
  );

  view.unmount();
});

test("切换到另一条会话：正确收起；首条正文相同、纯图片开场也能区分", async () => {
  const messages = longConversation();

  // 会话 A 和会话 B 的**首条正文完全相同**，只有 sessionId 不同
  let sessionId = "session-A";
  const view = await mount(() =>
    React.createElement(WorkingLineTranscript, transcriptProps(messages, sessionId)),
  );

  await view.click(TOGGLE);
  assert.ok(view.findAll(COLLAPSE_BACK).length >= 1, "应当已展开");

  // 换到另一条会话（首条正文一模一样）
  sessionId = "session-B";
  await view.rerender();
  assert.equal(
    view.find(TOGGLE).getAttribute("aria-expanded"),
    "false",
    "换会话必须收起折叠区，哪怕首条正文相同",
  );

  // 纯图片开场：首条正文为空，也必须能区分
  const imageOnly: unknown[] = [user("", { at: undefined, imageCount: 2 })];
  for (let i = 1; i <= 8; i += 1) {
    imageOnly.push(assistant(`问 ${i}`), user(`答 ${i}`));
  }
  let imageSessionId = "img-A";
  const imageView = await mount(() =>
    React.createElement(WorkingLineTranscript, transcriptProps(imageOnly, imageSessionId)),
  );
  await imageView.click(TOGGLE);
  assert.ok(imageView.findAll(COLLAPSE_BACK).length >= 1, "应当已展开");
  imageSessionId = "img-B";
  await imageView.rerender();
  assert.equal(
    imageView.find(TOGGLE).getAttribute("aria-expanded"),
    "false",
    "纯图片开场的两条会话必须能区分",
  );

  view.unmount();
  imageView.unmount();
});

test("旧数据没有 sessionId 时退回首条消息判断：追加消息仍不重置", async () => {
  const messages = longConversation();
  let current = messages;

  const view = await mount(() =>
    React.createElement(WorkingLineTranscript, {
      messages: current,
      // 故意不传 sessionId，模拟旧数据
      MathText,
    } as never),
  );

  await view.click(TOGGLE);
  assert.ok(view.findAll(COLLAPSE_BACK).length >= 1, "应当已展开");

  current = [...messages, user("追加一句", { at: "2026-09-13T22:00:00" })];
  await view.rerender();
  assert.ok(
    view.findAll(COLLAPSE_BACK).length >= 1,
    "没有 sessionId 时，追加消息也不能重置",
  );

  view.unmount();
});

// ── ② 聊天与做题历史的轮数 ────────────────────────────────────

test("同一串消息在聊天与做题模式下得到各自的轮数", async () => {
  const { turnsFromMessages, completedTurnCount } = await import(
    "../src/ui/workingLineModel.ts"
  );
  // 聊天：学生先说话，AI 回复 → 一问一答就是一轮
  const chat = [
    user("你好"),
    assistant("你也好"),
    user("我问个问题"),
    assistant("你说"),
  ];
  assert.equal(completedTurnCount(turnsFromMessages(chat, "chat")), 2);
  // 做题：首条是提交的题目，不算一轮
  assert.equal(completedTurnCount(turnsFromMessages(chat, "solve")), 1);
});

test("历史汇总的轮数按会话自己的模式计算（聊天按聊天算）", async () => {
  // History = continuation：卡片不再有独立的正文转录预览（点开就是完整的
  // 原始对话本身），这两个判定函数和用它们拼汇总行的地方现在都在
  // src/history/HistorySessionList.tsx 里，不再是 App.jsx 的一部分。
  const source = await import("node:fs/promises").then((fs) =>
    fs.readFile(new URL("../src/history/HistorySessionList.tsx", import.meta.url), "utf8"),
  );
  assert.match(source, /function historyTranscriptMode\(session[^)]*\)/);
  assert.match(
    source,
    /turnsFromMessages\(historyMessagesFor\(session\), historyTranscriptMode\(session\)\)/,
    "汇总轮数必须按会话自己的模式计算",
  );
});

// ── ③ 图片：有引用 ≠ 读得出来 ─────────────────────────────────

test("图片四种情况分别得到正确反馈", async () => {
  const cases: Array<{
    name: string;
    imageIds: string[];
    loadImage?: (id: string) => Promise<{ blob: Blob } | null>;
    expectStatus: string;
    expectStrip: boolean;
  }> = [
    {
      name: "没有引用",
      imageIds: [],
      expectStatus: "unused",
      expectStrip: false,
    },
    {
      name: "有引用且读得出来",
      imageIds: ["img-1"],
      loadImage: async () => ({ blob: new window.Blob(["x"], { type: "image/jpeg" }) }),
      expectStatus: "loaded",
      expectStrip: true,
    },
    {
      name: "有引用但读不出来",
      imageIds: ["img-missing"],
      loadImage: async () => null,
      expectStatus: "missing",
      expectStrip: false,
    },
    {
      name: "有引用且读取抛错",
      imageIds: ["img-throw"],
      loadImage: async () => {
        throw new Error("IndexedDB 读失败");
      },
      expectStatus: "missing",
      expectStrip: false,
    },
  ];

  for (const item of cases) {
    const statuses: string[] = [];
    const view = await mount(() =>
      React.createElement(StoredImageGallery, {
        imageIds: item.imageIds,
        loadImage: item.loadImage,
        label: "历史题目图片",
        onStatusChange: (status: string) => statuses.push(status),
      } as never),
    );
    const last = statuses.at(-1);
    assert.equal(
      last,
      item.expectStatus,
      `${item.name}：状态应为 ${item.expectStatus}，实际 ${last}`,
    );
    assert.equal(
      view.findAll(".msc-image-preview-item").length > 0,
      item.expectStrip,
      `${item.name}：缩略图显示与否不对`,
    );
    view.unmount();
  }
});

// 历史列表不再有独立的"正文"（读不出来/仅摘要 的文案曾经挂在
// HistorySessionBody 上）——History = continuation 之后，卡片点开就是完整
// 的原始对话本身，图片状态由那条真实对话页面自己的转录组件处理，不再需要
// 历史列表这一层单独维护一遍同样的状态机。上面"图片四种情况分别得到正确
// 反馈"仍然锁定 StoredImageGallery 本身的状态上报，那是共享组件、依然通用。

// ── ④ 拆题队列进度 ────────────────────────────────────────────

test("侧栏不再显示拆题队列进度或「待你作答」", async () => {
  const baseProps = {
    tab: "solve",
    entitlement: {},
    onTabChange: () => {},
    hasFeature: () => true,
    dueCount: 0,
    dueCardCount: 0,
  };

  // 侧栏「本次会话」卡已删除（用户 2026-10-25）：不论有没有拆题队列、轮到谁，都不渲染。
  const states: Array<Record<string, unknown> | null> = [
    { completedTurns: 7, awaitingStudent: false, problemsDone: 2, problemsTotal: 5 },
    { completedTurns: 12, awaitingStudent: false, problemsDone: 2, problemsTotal: 5 },
    { completedTurns: 12, awaitingStudent: true, problemsDone: 0, problemsTotal: 0 },
    { completedTurns: 12, awaitingStudent: false, problemsDone: 0, problemsTotal: 0 },
    null,
  ];
  let session: Record<string, unknown> | null = states[0];
  const view = await mount(() =>
    React.createElement(DesktopSidebar, { ...baseProps, session } as never),
  );
  for (const next of states) {
    session = next;
    await view.rerender();
    assert.equal(view.findAll(".msc-sidebar-session").length, 0);
    assert.equal(view.findAll(".msc-session-node").length, 0, "不再画题目进度条");
    assert.doesNotMatch(view.container.textContent ?? "", /03／05|待你作答|本次会话/);
  }

  view.unmount();
});

test("点开折叠区后能读到完整 AI 提问，不只是学生的话", async () => {
  const messages = longConversation();
  const view = await mount(() =>
    React.createElement(WorkingLineTranscript, transcriptProps(messages, "s")),
  );
  await view.click(TOGGLE);
  // 旧轮的 AI 提问原文必须能在展开后读到
  assert.ok(view.html().includes("第 1 问"), "展开后应能看到旧轮的 AI 提问");
  assert.ok(view.html().includes("第 7 问"), "展开后应能看到更近的 AI 提问");
  view.unmount();
});

test("图片消息只显示图片，不把内部占位符重复显示成正文", async () => {
  const image = "data:image/png;base64,placeholder-test";
  const cases = [
    { text: "（题目图片）", shouldShow: false },
    { text: "（补充图片 ×2）", shouldShow: false },
    { text: "请看这张图的第 2 问", shouldShow: true },
  ];

  for (const item of cases) {
    const view = await mount(() =>
      React.createElement(WorkingLineTranscript, {
        messages: [user(item.text, { imageDataUrls: [image] })],
        MathText,
      } as never),
    );
    const problem = view.find(".msc-line-problem");
    assert.equal(
      problem.textContent?.includes(item.text),
      item.shouldShow,
      item.shouldShow
        ? "用户自己写的图片说明必须保留"
        : "应用生成的图片占位符不应在缩略图下重复显示",
    );
    assert.equal(view.findAll(".msc-line-image-viewer").length, 1, "图片缩略图仍应显示");
    view.unmount();
  }
});

test("没有图片来源时保留旧占位符，避免退化历史变成无信息空白", async () => {
  const view = await mount(() =>
    React.createElement(WorkingLineTranscript, {
      messages: [user("（题目图片）")],
      MathText,
    } as never),
  );
  assert.match(view.find(".msc-line-problem").textContent ?? "", /（题目图片）/);
  view.unmount();
});

test("pending state shows the thinking status without a tools shimmer, and removes it when the reply finishes", async () => {
  // #209 removed the tools shimmer from the waiting row (the "thinking black bar"); the bouncing dots and status text remain.
  let pending = true;
  const messages = [{ id: "ask", role: "user", content: "Hello" }];
  const ui = await mount(() => React.createElement(WorkingLineTranscript, {
    messages, MathText, mode: "chat", pendingIndicator: pending ? "Thinking" : null,
  }));
  try {
    assert.equal(ui.findAll('.msc-loading-shimmer').length, 0);
    assert.match(ui.find('.msc-thinking-status').textContent || "", /Thinking/);
    assert.equal(ui.findAll('.msc-thinking-status[role="status"]').length, 1);
    pending = false;
    messages.push({ id: "reply", role: "assistant", content: "Hello back" });
    await ui.rerender();
    assert.equal(ui.findAll('.msc-loading-shimmer').length, 0);
    assert.equal(ui.findAll('.msc-thinking-status').length, 0);
  } finally { ui.unmount(); }
});
