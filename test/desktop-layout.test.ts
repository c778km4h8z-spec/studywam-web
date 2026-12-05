import { readAppFile, readAppHostSources } from "./helpers/appSources.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import React from "react";
import { createServer } from "vite";
import { renderToHtml } from "./support-route-render.ts";

/*
 * V2 Row 3 桌面端（Screens.dc.html / Screens V2.dc.html 的 3A）
 *
 * 实测的几何与结构（两份设计稿一致）：
 *   侧边栏            flex: 0 0 240px，底部放"本次会话"进度条
 *   转录列            max-width 720px 居中，两侧 40px
 *   正文缩进          padding-left 40px（脊线在列内容盒左边缘）
 *   页边步骤号        `01 · 21:04`，宽 64px、右对齐、mono
 *   学生的话          max-width 78%
 *   轮间距            32px
 *   进度条            已完成=青实心，当前=墨色描边空圆（更粗一圈），
 *                     未到=中性描边空圆——当前这一题还没有结果，不能提前
 *                     用朱色（契约 §A1，P2 review 已修正原稿的朱色描边）
 */

const css = await readFile(new URL("../src/msc-theme.css", import.meta.url), "utf8");
const desktop = await readFile(new URL("../src/desktop-shell.css", import.meta.url), "utf8");

test("桌面端侧边栏是 240px（V2 3A 实测）", () => {
  const rule = desktop.match(/\.msc-desktop-sidebar\s*\{[^}]*\}/);
  assert.ok(rule, "缺少桌面侧边栏样式");
  assert.match(rule[0], /width:\s*240px/);
  assert.match(rule[0], /flex:\s*0 0 240px/);
});

test("键盘遮挡修复：.msc-app / 侧边栏 / 主列的高度都跟随 --msc-app-height，不是硬编码 100dvh", () => {
  // 根因：iOS 键盘不会让 100dvh/100svh 收缩，src/pwa/keyboardViewport.ts
  // 把 window.visualViewport.height 实时写成 --msc-app-height；这里的三处
  // 都必须消费这个变量（100dvh 只作兜底），否则键盘弹出时布局依旧纹丝
  // 不动。桌面宽度断点同样要修——iPad 横屏也会弹出会遮挡内容的软键盘。
  // #424 起文件前面多了一条只放滚动条变量的 `.msc-app {}`，所以取所有 `.msc-app {}` 里带 height 的那条。
  const appRule = [...css.matchAll(/(?:^|\n)\.msc-app\s*\{[^}]*\}/g)].find((m) => /(?:^|[\s;])height:/.test(m[0]));
  assert.ok(appRule, "缺少 .msc-app 样式");
  assert.match(appRule[0], /height:\s*var\(--msc-app-height,\s*100dvh\)/);
  assert.match(appRule[0], /min-height:\s*var\(--msc-app-height,\s*100svh\)/);

  const desktopBlock = desktop.slice(desktop.indexOf("@media (min-width: 1024px)"));
  const desktopAppRule = desktopBlock.match(/\.msc-app\s*\{[^}]*\}/);
  assert.ok(desktopAppRule, "缺少桌面端 .msc-app 样式");
  assert.match(desktopAppRule[0], /height:\s*var\(--msc-app-height,\s*100dvh\)/);
  assert.match(desktopAppRule[0], /min-height:\s*var\(--msc-app-height,\s*100dvh\)/);

  const sidebarRule = desktopBlock.match(/\.msc-desktop-sidebar\s*\{[^}]*\}/);
  assert.ok(sidebarRule, "缺少桌面侧边栏样式");
  assert.match(sidebarRule[0], /height:\s*var\(--msc-app-height,\s*100dvh\)/);

  const mainColumnRule = desktopBlock.match(/\.msc-main-column\s*\{[^}]*\}/);
  assert.ok(mainColumnRule, "缺少 .msc-main-column 样式（承载 header + composer 的那一列）");
  assert.match(mainColumnRule[0], /height:\s*var\(--msc-app-height,\s*100dvh\)/);
});

test("桌面端转录列 720px 居中，正文缩进 40px（V2 3A 实测）", () => {
  // 文件里有多条 min-width:720px 媒体查询，取最后一段（响应式覆盖在后面）
  const desktopBlock = css.slice(css.lastIndexOf("@media (min-width: 720px)"));
  const rule = desktopBlock.match(/\.msc-working-line\s*\{[^}]*\}/);
  assert.ok(rule, "缺少桌面端转录样式");
  assert.match(rule[0], /--msc-line-x:\s*40px/);
  assert.match(rule[0], /max-width:\s*720px/);
  assert.match(rule[0], /margin-inline:\s*auto/);
  // 页边要放 `01 · 21:04`，所以左边留出 64px
  assert.match(rule[0], /padding-left:\s*64px/);
});

test("桌面端轮间距 32px、学生的话 78% 宽", () => {
  const desktopBlock = css.slice(css.lastIndexOf("@media (min-width: 720px)"));
  assert.match(desktopBlock, /\.msc-line-list,\s*\.msc-line-expanded-list\s*\{\s*gap:\s*32px/);
  assert.match(desktopBlock, /\.msc-line-answer\s*\{\s*max-width:\s*78%/);
});

test("桌面端不隐藏历史会话的操作菜单", () => {
  assert.doesNotMatch(
    css,
    /\.msc-solve-page \.msc-action-menu-layer\s*\{\s*display:\s*none;?\s*\}/,
    "Active Session 的右上角本题菜单在桌面端也必须可见",
  );
  assert.doesNotMatch(
    css,
    /(?:^|\n)\s*\.msc-action-menu-layer\s*\{\s*display:\s*none;?\s*\}/,
    "历史/会话管理菜单在桌面端不能被共用规则隐藏",
  );
});

test("步骤号在所有屏宽均已移除", () => {
  assert.doesNotMatch(css, /msc-line-margin|msc-line-ordinal|paper-pencil-spine/);
  assert.doesNotMatch(css, /\.msc-line-collapsed-row[^{]*\.msc-node-mark/);
});

test("侧栏「本次会话」进度条的样式已删除（用户 2026-10-25：和对话重复）", () => {
  assert.doesNotMatch(desktop, /msc-session-node|msc-session-link|msc-sidebar-session/);
});

test("侧栏不再渲染「本次会话」卡，有没有拆题队列都一样", async () => {
  const vite = await createServer({ server: { middlewareMode: true }, appType: "custom", logLevel: "silent" });
  try {
    const { DesktopSidebar } = await vite.ssrLoadModule("/src/app/AppShell.tsx");
    const baseProps = {
      tab: "solve",
      entitlement: {},
      onTabChange: () => {},
      hasFeature: () => true,
      dueCount: 0,
      dueCardCount: 0,
    };
    const withQueue = await renderToHtml(
      React.createElement(DesktopSidebar, {
        ...baseProps,
        session: { completedTurns: 1, awaitingStudent: true, problemsDone: 2, problemsTotal: 5 },
      }),
    );
    assert.doesNotMatch(withQueue, /msc-sidebar-session|msc-session-node|本次会话|待你作答|03／05/);
    const empty = await renderToHtml(React.createElement(DesktopSidebar, baseProps));
    assert.doesNotMatch(empty, /msc-sidebar-session|本次会话/);
  } finally {
    await vite.close();
  }
});

test("侧栏会话数据源已删除，App 不再构造它", async () => {
  const source = await readAppFile();
  assert.doesNotMatch(source, /buildSidebarSession|sidebarSession/);
  assert.equal(existsSync(new URL("../src/app/runtime/sidebarSession.ts", import.meta.url)), false);
  const shell = await readFile(new URL("../src/app/AppShell.tsx", import.meta.url), "utf8");
  assert.doesNotMatch(shell, /durationLabel|shellCopy\.duration|SidebarSession|session\??:\s*SidebarSession/, "侧栏不再渲染用时或会话进度");
});

test("桌面端步骤号取序号 + 本地时间，没有时间就只给序号", async () => {
  const { turnMarginLabel, clockLabelFor } = await import("../src/ui/workingLineModel.ts");
  // turnMarginLabel 只读 ordinal 与 at，这里传最小可用形状
  const withAt = (ordinal: number, at: string) =>
    ({ ordinal, student: { at } }) as Parameters<typeof turnMarginLabel>[0];
  assert.equal(turnMarginLabel(withAt(1, "2026-09-13T21:04:00")), "01 · 21:04");
  assert.equal(turnMarginLabel({ ordinal: 3 }), "03");
  assert.equal(turnMarginLabel(withAt(3, "坏数据")), "03");
  assert.equal(turnMarginLabel({}), "");
  assert.equal(clockLabelFor(undefined), "");
  assert.equal(clockLabelFor("2026-09-13T09:05:00"), "09:05");
});

test("已删除的节点不再占据首行定位样式", () => {
  assert.doesNotMatch(css, /msc-line-margin|msc-line-ordinal|paper-pencil-spine/);
  assert.doesNotMatch(css, /\.msc-line-collapsed-row[^{]*\.msc-node-mark/);
});

test("图片条必须有显式宽度（width:auto 会让缩略图塌掉）", () => {
  const rule = css.match(/\.msc-image-preview-item,\s*\n\.msc-image-add-placeholder\s*\{[^}]*\}/);
  assert.ok(rule, "缺少图片条样式");
  assert.match(rule[0], /height:\s*var\(--strip\)/);
  // 里面的 img 用 width:100%，父级若是 auto 宽度就会塌成一条边
  assert.match(rule[0], /width:\s*calc\(var\(--strip\)/, "图片条宽度必须显式给出，不能依赖 auto");

  // #402 起 compact 行自己只预留 min-height，宽度写在行内的缩略图 / 占位项规则上。
  const compact = css.match(/\.msc-image-preview-row\.is-compact \.msc-image-preview-item,[^{]*\{[^}]*\}/);
  assert.ok(compact, "缺少 compact 图片条样式");
  assert.match(compact[0], /width:\s*calc\(var\(--strip-compact\)/);
});

test("重做操作区与底部对话框同列，不越过内容列左边界", () => {
  const rule = css.match(/\.msc-redo-completion-actions\s*\{[^}]*\}/);
  assert.ok(rule, "缺少重做操作区样式");
  assert.match(rule[0], /width:\s*min\(760px,\s*100%\)/);
  assert.match(rule[0], /max-width:\s*760px/);
  assert.match(rule[0], /align-self:\s*center/);
});

// ── 本轮审计提出的四项 ─────────────────────────────────────────

test("追加新消息不得重置展开状态（只看第一条消息做会话标识）", async () => {
  const { transcriptSessionKey } = await import("../src/ui/workingLineModel.ts");
  const base = [
    { role: "user", displayText: "题", at: "2026-09-13T21:00:00" },
    { role: "assistant", displayText: "问1", at: "2026-09-13T21:00:30" },
    { role: "user", displayText: "答1", at: "2026-09-13T21:01:00" },
  ];
  const before = transcriptSessionKey(base);
  const afterAppend = transcriptSessionKey([
    ...base,
    { role: "assistant", displayText: "问2", at: "2026-09-13T21:02:00" },
  ]);
  assert.equal(afterAppend, before, "追加新消息不能改变会话标识");

  // 换一条会话（第一条不同）必须改变标识
  const other = transcriptSessionKey([
    { role: "user", displayText: "换一题", at: "2026-09-13T22:00:00" },
  ]);
  assert.notEqual(other, before, "换题必须改变会话标识");

  // 没有时间戳时退回首条正文，仍然只看第一条
  assert.equal(
    transcriptSessionKey([{ role: "user", displayText: "A" }, { role: "user", displayText: "B" }]),
    transcriptSessionKey([{ role: "user", displayText: "A" }, { role: "assistant", displayText: "C" }]),
    "没有时间戳时应只看第一条消息",
  );
  assert.equal(transcriptSessionKey([]), "");
  assert.equal(transcriptSessionKey(undefined), "");
});

test("历史轮数按 historyType 选模式，聊天不会被算成未完成一轮", async () => {
  // 这两个判定函数现在都在 src/history/HistorySessionList.tsx 里（History =
  // continuation 之后卡片不再有独立的正文转录预览，点开就是完整的原始对话
  // 本身），不再是 App.jsx 的一部分。
  const source = await readFile(new URL("../src/history/HistorySessionList.tsx", import.meta.url), "utf8");
  assert.match(source, /function historyTranscriptMode\(session[^)]*\)/, "缺少统一的历史模式判定");
  assert.match(source, /turnsFromMessages\(historyMessagesFor\(session\), historyTranscriptMode\(session\)\)/,
    "轮数统计必须按会话模式计算");
  assert.doesNotMatch(source, /turnsFromMessages\(historyMessagesFor\(session\), "solve"\)/,
    "历史轮数不得写死 solve");
});

test("有 imageIds 不等于图片能读到：组件必须能上报失败，不能静默返回 null", async () => {
  // History = continuation 之后，历史列表不再单独维护一份"读到了/读不出来/
  // 仅摘要"的正文状态机（原来挂在已删除的 HistorySessionBody 上）——点开
  // 卡片就是完整的原始对话，图片状态由那条会话自己的转录组件处理。这里只
  // 锁定 StoredImageGallery 这个共享组件本身仍然如实上报状态，它还在被
  // 错题本等其他地方使用，这条契约依然通用。
  const { StoredImageGallery } = await readFile(
    new URL("../src/ui/StoredImageGallery.tsx", import.meta.url),
    "utf8",
  ).then((text) => ({ StoredImageGallery: text }));

  assert.match(StoredImageGallery, /export type StoredImageStatus/, "缺少图片状态类型");
  assert.match(StoredImageGallery, /"missing"/, "缺少 missing 状态（有引用但读不出来）");
  assert.match(StoredImageGallery, /onStatusChange/, "缺少状态上报");
});

test("侧栏不再有会话进度块，也没有拼出来的混合分数", async () => {
  const shell = await readFile(new URL("../src/app/AppShell.tsx", import.meta.url), "utf8");
  assert.doesNotMatch(shell, /SidebarSessionProgress|problemProgress|chatAwaiting|completedTurns/);
  assert.doesNotMatch(await readAppHostSources(), /totalTurns/, "App 里不该再拼 totalTurns");
});
