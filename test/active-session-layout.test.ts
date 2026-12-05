import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const solve = await readFile(new URL("../src/solve/SolvePage.tsx", import.meta.url), "utf8");
const conversation = await readFile(new URL("../src/ui/ConversationScroll.tsx", import.meta.url), "utf8");
const scrollModel = await readFile(new URL("../src/ui/conversationScroll.ts", import.meta.url), "utf8");
const keyboard = await readFile(new URL("../src/pwa/keyboardViewport.ts", import.meta.url), "utf8");
const css = await readFile(new URL("../src/msc-theme.css", import.meta.url), "utf8");
const desktop = await readFile(new URL("../src/desktop-shell.css", import.meta.url), "utf8");
const sessionActions = await readFile(new URL("../src/history/HistorySessionActions.tsx", import.meta.url), "utf8");

const shell = await readFile(new URL("../src/app/AppShell.tsx", import.meta.url), "utf8");
const rootCss = await readFile(new URL("../src/index.css", import.meta.url), "utf8");

const drawerCss = await readFile(new URL("../src/app/navDrawer.css", import.meta.url), "utf8");

test("Active Session 与 PRE_SESSION 分开：首条消息后只保留 compact header、conversation 和 composer", () => {
  assert.match(solve, /sessionActive = conversation\.length > 0 && !sessionCompleted/);
  assert.match(solve, /msc-session-back/);
  assert.match(solve, /aria-label=\{isRedo \? t\.nextProblem : t\.exitSession\}/);
  assert.doesNotMatch(
    solve,
    /msc-desktop-problem-actions[\s\S]{0,180}换一题|msc-action-menu[\s\S]{0,900}换一题/,
    "换一题不应继续堵在 conversation 底部操作区",
  );
  assert.doesNotMatch(
    solve.slice(solve.indexOf(") : isRedo ? (")),
    /ProblemBar|msc-session-mode-row|msc-session-secondary-tool/,
    "Active 分支不应重新渲染题目预览或开始前配置工具",
  );
  assert.doesNotMatch(solve, /msc-redo-completion-actions|msc-desktop-problem-actions|msc-mobile-problem-actions/);
  assert.match(sessionActions, /renderExtraActions/);
  assert.match(sessionActions, /ActionMenu/);
});

test("Active Session shell 使用主列宽度，正文和 composer 单独保留 readable measure", () => {
  assert.match(
    css,
    /\.msc-solve-page\.is-active > \.msc-conversation-column,[\s\S]*?\.msc-solve-page\.is-active > \.msc-redo-layout\s*\{[\s\S]*?width:\s*100%;[\s\S]*?max-width:\s*none/,
  );
  assert.match(css, /width:\s*min\(100%,\s*var\(--msc-session-readable-max\)\)/);
  assert.match(css, /width:\s*min\(100%,\s*var\(--msc-session-composer-max\)\)/);
  assert.match(css, /--msc-composer-max:\s*72rem/);
  assert.match(css, /\.msc-home-composer\s*\{[\s\S]*?width:\s*min\(100%,\s*var\(--msc-composer-max\)\)/);
  assert.match(css, /\.msc-composer\s*\{[\s\S]*?width:\s*min\(100%,\s*var\(--msc-composer-max\)\)/);
  assert.match(css, /\.msc-solve-page\.is-active \.msc-working-line\s*\{[\s\S]*?max-width:\s*var\(--msc-session-readable-max\)/);
  assert.match(
    desktop,
    /\.msc-solve-page:not\(\.is-active\) > \.msc-conversation-column/,
    "桌面窄容器只应保留给 PRE_SESSION",
  );
});

test("Active session keeps mobile navigation reachable while desktop uses its compact header", () => {
  assert.match(css, /@media \(min-width: 1024px\) \{\s*:root\[data-solve-active\] \.msc-app > \.msc-main-column > \.msc-header \{ display: none; \}/);
  assert.match(css, /:root\[data-solve-active\] \.msc-app \.msc-session-header\s*\{[\s\S]*?display:\s*flex/);
});

test("键盘视口同步只发布 shell 几何，conversation 自己恢复 bottom/history anchor", () => {
  // 外壳从不滚动整页：iOS 为露出输入框做的页面平移由 holdPageAtTop 按回 0（只在 iOS、只在 msc-app 外壳内，见
  // keyboard-viewport.test.ts）。除此之外不碰任何滚动：不用 window.scrollTo / resetOuterScroll，对话区的滚动位置归它自己。
  assert.doesNotMatch(keyboard, /window\.scrollTo|resetOuterScroll/);
  assert.equal((keyboard.match(/target\.scrollTo\(/g) ?? []).length, 1);
  assert.equal((keyboard.match(/resetDocumentScroll\(\)/g) ?? []).length, 1);
  assert.match(keyboard, /if \(!ios \|\| disposed \|\| zoomed\(\) \|\| !shellMounted\(\)\) return;/);
  assert.match(keyboard, /if \(ios\) target\.addEventListener\("scroll", sync\)/);
  assert.equal((keyboard.match(/target\.addEventListener\(\s*["']scroll/g) ?? []).length, 1);
  assert.match(conversation, /viewport\.addEventListener\(\s*["']resize/);
  assert.match(conversation, /captureConversationResizeAnchor/);
  assert.match(conversation, /restoreConversationResizeScrollTop/);
  assert.match(scrollModel, /wasAtBottom/);
});

test("移动抽屉在滚动正文外，移除 dock 后保留安全区与 Safari shell 几何", () => {
  const boundary = shell.indexOf("      </div>\n\n      <Presence durationToken=\"--dur-slow\">");
  assert.ok(boundary > shell.indexOf('<div className="msc-main-column">'));
  assert.doesNotMatch(shell, /MobileDock/);
  assert.doesNotMatch(css, /\.msc-tabs/);
  assert.match(css, /--msc-dock-clearance: calc\(16px \+ var\(--msc-safe-bottom\)\)/);
  assert.match(drawerCss, /\.msc-nav-layer \{ position: fixed; inset: 0/);
  assert.match(drawerCss, /width: calc\(min\(318px, 84vw\) \+ 8px\)/); // 可见宽度仍是 min(318px, 84vw)，左侧 8px 衬底供弹簧过冲
  assert.match(css, /\.msc-app\s*\{[\s\S]*?position:\s*fixed/);
  assert.match(css, /\.msc-page\s*\{[\s\S]*?overflow-y:\s*auto/);
  assert.match(rootCss, /html\[data-root-shell~="msc-app"\],\s*:where\(html\)\[data-root-shell~="msc-app"\] body\s*\{[\s\S]*?overflow:\s*hidden/);
  assert.match(rootCss, /:where\(html\)\[data-root-shell~="msc-app"\] body\s*\{[\s\S]*?position:\s*fixed/);
});
