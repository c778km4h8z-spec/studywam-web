import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

// ROADMAP F23 S1 + S5: on a phone the home teacher conversation has no title row of its own: the app's top bar carries the teacher's name
// (centre), the "..." menu (right) and the review progress (second line), and there is no back arrow. Source-level checks, in the style of the other
// layout tests; the rendered return paths are covered by test/home-page.test.ts and the review bar's parts by test/review-chat-flow.test.ts.
const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const solve = read("src/solve/SolvePage.tsx");
const teammates = read("src/teammates/TeammatesPage.tsx");
const back = read("src/home/homePaneBack.tsx");
const shell = read("src/app/AppShell.tsx");
const slot = read("src/app/headerSlot.tsx");
const phoneSlim = read("src/app/phoneSlim.css");
const paneHistory = read("src/teammates/paneHistory.ts");
const headerOf = () => solve.slice(solve.indexOf('<header className="msc-session-header">'), solve.indexOf("</header>"));
const TEACHER = ':root\\[data-home-view="pane"\\]\\[data-home-pane="teacher"\\] \\.msc-app';

test("S5：单栏不再渲染返回箭头；homePaneBack 只剩「在主页老师窗格」的信号", () => {
  assert.doesNotMatch(teammates, /msc-home-back/);
  assert.match(teammates, /<HomePaneBackProvider value=\{homePaneBack\}>\{home\.pane\}<\/HomePaneBackProvider>/);
  assert.match(teammates, /backToListRef\.current = backToList;/);
  assert.doesNotMatch(solve, /HomePaneBackButton/);
  assert.doesNotMatch(back, /HomePaneBackButton|msc-home-pane-back|ChevronLeft/);
  assert.doesNotMatch(phoneSlim, /msc-home-pane-back/);
  assert.doesNotMatch(headerOf(), /homeBack|homePane/);
  assert.match(solve, /const homePane = useHomePaneBack\(\);/);
  // 回列表的两条路都还在：断点与 HOME_SINGLE_COLUMN_QUERY 一致（返回键走 push 的历史记录，☰ → 主页走 locationReaction）。
  assert.match(paneHistory, /HOME_SINGLE_COLUMN_QUERY = "\(max-width: 1023px\)"/);
});

test("S5：AppShell 顶栏有空插槽，SolvePage 在老师窗格里用 portal 把老师名字和「…」放进去", () => {
  assert.match(slot, /export function HeaderSlotProvider/);
  assert.match(slot, /<div className="msc-header-pane-slot" ref=\{setSlot\} \/>/);
  const row = shell.slice(shell.indexOf('<div className="msc-title-row">'), shell.indexOf("</header>"));
  assert.match(row, /<HeaderSlotTarget setSlot=\{setHeaderSlot\} \/>/, "插槽在 .msc-title-row 里");
  assert.match(shell, /<HeaderSlotProvider slot=\{headerSlot\}>[\s\S]*?\{children\}[\s\S]*?<\/HeaderSlotProvider>/);
  assert.match(solve, /const slotted = Boolean\(homePane && headerSlot\);/);
  const portal = solve.slice(solve.indexOf("{slotted && createPortal("), solve.indexOf("headerSlot as HTMLElement"));
  assert.match(portal, /<TeacherByline \/>/);
  assert.match(portal, /reviewBar\("progress"\)/);
  assert.match(portal, /\{headerSessionActions && <div className="msc-header-pane-slot-actions">\{headerSessionActions\}<\/div>\}/);
  // 窗格里原来的标题行仍在（宽屏照旧），带着老师名字、完整复习条和「…」。
  const header = headerOf();
  assert.match(header, /<TeacherByline \/>/);
  assert.match(header, /\{reviewBar\("all", true\)\}/);
  assert.match(header, /\{headerSessionActions\}/);
  assert.ok(header.indexOf("reviewBar") > header.indexOf("msc-session-header-start") && header.indexOf("reviewBar") < header.indexOf("{headerSessionActions}"));
  // 复习出错：单栏时错误和「重试」在对话区顶部（只在出错时渲染）。
  assert.match(solve, /\{homePane && reviewChat\?\.view\.error \? reviewBar\("error"\) : null\}/);
  assert.equal(solve.match(/<ReviewChatBar/g)?.length, 1, "复习条只在 reviewBar() 里创建");
  assert.match(read("src/reviewChat/ReviewChatBar.tsx"), /part\?: "all" \| "progress" \| "error"/);
});

test("S5：显示条件全在 CSS：≤1023px 且老师窗格在屏幕上才显示插槽、隐藏字标和窗格标题行；其它情况插槽不显示", () => {
  assert.match(phoneSlim, /\.msc-header-pane-slot \{ display: none; \}\n@media \(max-width: 1023px\) \{/);
  const start = phoneSlim.indexOf("/* 6. 主页老师对话");
  const six = phoneSlim.slice(start, phoneSlim.indexOf("/* 7. ", start));
  assert.match(six, new RegExp(`${TEACHER} \\.msc-mobile-brand \\{[^}]*clip-path: inset\\(50%\\)`), "字标不占位、不显示");
  assert.match(six, new RegExp(`${TEACHER} \\.msc-header-pane-slot \\{\\s*display: block; position: absolute; inset: 0;`));
  assert.match(six, new RegExp(`\\.msc-home-teacher \\.paper-solve-page > \\.msc-session-header \\{ display: none; \\}`), "窗格标题行在单栏老师窗格里隐藏（display: none，不进无障碍树）");
  // 居中相对整条顶栏，给左右按钮让出位置；长名字由 byline 的省略号截断。
  assert.match(six, /\.msc-header-pane-slot-center \{\s*position: absolute; left: 50%; top: 50%; transform: translate\(-50%, -50%\);/);
  assert.match(six, /max-width: calc\(100% - 200px\)/);
  assert.match(six, /\.msc-header-pane-slot-actions \{ position: absolute; right: 0;/);
  // 「先停」点击区 ≥ 44px 高（设计检查要求主要点击目标 ≥ 46px）。
  assert.match(six, /\.is-slot \.msc-btn \{ min-height: 46px;/);
  // 复习出错那一行：默认隐藏，单栏老师窗格里才显示。
  assert.match(read("src/reviewChat/reviewChat.css"), /\.msc-review-chat-bar\.is-top-error \{ display: none; \}/);
  assert.match(six, /\.msc-review-chat-bar\.is-top-error \{\s*display: flex;/);
  // 宽屏：插槽整个不出现（默认 display: none，打开规则只在 max-width: 1023px 里）。
  const widePart = phoneSlim.slice(phoneSlim.indexOf(".msc-header-pane-slot { display: none; }"), phoneSlim.indexOf("@media (max-width: 1023px)", phoneSlim.indexOf(".msc-header-pane-slot { display: none; }")));
  assert.doesNotMatch(widePart, /display: block/);
  // 没有 box-shadow，动画不新增。
  assert.doesNotMatch(six, /box-shadow|animation|transition/);
});

test("S5：横线纸左右铺满到屏幕边缘（含安全区），文字位置不变，输入框两边仍留白", () => {
  const start = phoneSlim.indexOf("/* 7. 单栏老师对话");
  const seven = phoneSlim.slice(start);
  assert.match(seven, /--msc-safe-bleed-l: calc\(max\(16px, var\(--msc-safe-left\)\) \+ var\(--msc-safe-bleed-pad\)\);/);
  assert.match(seven, /--msc-safe-bleed-r: calc\(max\(16px, var\(--msc-safe-right\)\) \+ var\(--msc-safe-bleed-pad\)\);/);
  assert.match(seven, /\.msc-page\.msc-page-session \{\s*margin-inline: 0; padding-inline: 0;/);
  assert.match(seven, /\.paper-solve-page\.is-active \{\s*padding-inline: 0;/, "页面内边距为 0，对话列与视口是整屏宽");
  assert.doesNotMatch(seven, /margin-inline: calc\(-1 \*/, "不用负外边距（对话列 overflow: hidden 会裁掉）");
  assert.match(seven, /\.msc-conversation-column > :not\(\.msc-conversation-viewport\),[\s\S]*?\.paper-solve-page\.is-active > :not\(\.msc-conversation-column, \.msc-redo-layout, \.msc-session-header\),[\s\S]*?\.msc-redo-layout > :not\(\.msc-conversation-column\) \{\s*margin-inline: var\(--msc-safe-bleed-l, 18px\) var\(--msc-safe-bleed-r, 18px\);/, "输入框等各自留白");
  assert.match(seven, /\.msc-conversation-column > :not\(\.msc-conversation-viewport\) \{\s*width: auto; align-self: stretch;/);
  assert.match(seven, /\.msc-conversation-viewport > \.msc-jump-to-latest \{\s*margin-right: var\(--msc-safe-bleed-r, 18px\);/, "回到最新不被裁");
  assert.match(seven, /\.msc-conversation-scroll \{\s*padding-left: var\(--msc-safe-bleed-l, 18px\); padding-right: calc\(10px \+ var\(--msc-safe-bleed-r, 18px\)\);/);
  // main 在 720–959px 的内边距是 20px，不是 2px。
  assert.match(seven, /@media \(min-width: 720px\) and \(max-width: 959px\) \{[^@]*--msc-safe-bleed-pad: 20px;/);
  assert.match(read("src/desktop-shell.css"), /@media \(min-width: 720px\) and \(max-width: 959px\) \{[\s\S]*?\.msc-page-session \{\s*padding: 0 20px 20px;/);
  assert.doesNotMatch(seven, /box-shadow/);
  // 只在单栏老师窗格里（不碰队友 / 群聊 / 房间 / 宽屏）。
  assert.doesNotMatch(seven.replace(/@media \(max-width: 1023px\)/g, ""), /^\.msc-app \.msc-page/m);
});

test("全局错误行可以关掉，文案中英两份", () => {
  assert.match(solve, /className="msc-session-global-error-close" aria-label=\{t\.dismissError\}[^>]*onClick=\{\(\) => setLocalStorageError\(""\)\}/);
  assert.equal(read("src/copy/solvePage.ts").match(/dismissError:/g)?.length, 2);
  assert.match(phoneSlim, /-webkit-line-clamp: 2;[^}]*font-size: var\(--meas-size\)/);
});

test("ChatComposer 手机上工具收进「+」，不再有第二行；宽屏不变", () => {
  const parts = read("src/solve/conversationParts.tsx");
  assert.match(parts, /import ComposerToolsMenu from "\.\.\/ui\/ComposerToolsMenu\.tsx"/);
  assert.match(parts, /<div className="msc-chat-phone-tools">\s*<ComposerToolsMenu leading=\{renderAddImageItem\}><ThinkingToggle \/><SearchToggle \/>\{showSocraticTutor && <SocraticTutorToggle \/>\}<\/ComposerToolsMenu>\s*<ThinkingToggle \/><SearchToggle \/>\{showSocraticTutor && <SocraticTutorToggle \/>\}\s*<\/div>/); // 5b5fddbd 起多了可选的苏格拉底开关
  // 图片入口：面板第一项，点击里同步 click 常驻的隐藏 input；input 不在面板里、不在 label 里。
  assert.match(parts, /className="msc-chat-file-input[^"]*"[\s\S]{0,200}type="file"[\s\S]{0,80}accept="image\/\*"[\s\S]{0,40}multiple/);
  assert.match(parts, /fileInputRef\.current\?\.click\(\);\s*close\(\);/);
  assert.match(parts, /if \(!canUploadImages\) \{ close\(\); onOpenSubscription\?\.\(\); return; \}/);
  // #536 起宽屏的 label 直接包着隐藏 input（键盘激活走 activateHiddenFileInput，不再用 htmlFor）；面板项仍通过 fileInputRef 点同一个 input，input 不在会卸载的面板里。
  assert.match(parts, /<label\s+className="msc-btn msc-btn-ghost msc-btn-sm msc-chat-image-button"[\s\S]*?onKeyDown=\{activateHiddenFileInput\}[\s\S]*?ref=\{fileInputRef\}[\s\S]*?<\/label>/, "宽屏的 label 与面板项共用同一个 input");
  assert.match(phoneSlim, /\.msc-chat-composer-row > \.msc-chat-image-button \{ display: none; \}/);
  assert.match(phoneSlim, /grid-template-columns: auto minmax\(0, 1fr\) auto auto; align-items: end;/);
  assert.match(read("src/ui/ComposerToolsMenu.tsx"), /\{leading\?\.\(close\)\}\{children\}/);
  assert.match(parts, /<div className="msc-composer-tools"><ThinkingToggle \/><SearchToggle \/>\{showSocraticTutor && <SocraticTutorToggle \/>\}<\/div>/, "宽屏的第二行照旧");
  assert.match(phoneSlim, /\.msc-chat-phone-tools \{ display: none; \}\n@media \(max-width: 560px\) \{\n  \.msc-app \.msc-composer > \.msc-composer-tools \{ display: none; \}/);
  assert.match(phoneSlim, /\.msc-chat-phone-tools > :is\(\.msc-thinking-toggle, \.msc-search-toggle\):not\(\.is-on\) \{ display: none; \}/);
});

test("旁支入口进了「…」菜单；没有菜单时保留原来的按钮；手机上面板是底部面板", () => {
  assert.match(solve, /data-session-menu-action="side-chat"[\s\S]{0,200}requestSideQuestion\(""\)/);
  assert.match(solve, /const renderSideChatMenuAction = /);
  assert.match(solve, /role="menuitem"\s+className="msc-action-menu-item"\s+data-session-menu-action="side-chat"/, "ActionMenu 的方向键只认 role=menuitem");
  assert.match(solve, /pageActions: renderSideChatMenuAction,/, "ActiveSessionMenu 只接 pageActions");
  assert.doesNotMatch(solve.slice(solve.indexOf("const renderActiveSessionMenuActions"), solve.indexOf("const headerSessionActions")), /side-chat/);
  assert.match(solve, /<SideChat [^>]*entryInMenu=\{sessionActive && isValidElement\(sessionActions\)\}/);
  const side = read("src/sideChat/SideChat.tsx");
  assert.match(side, /if \(entryInMenu && !snapshot\) return null;/);
  assert.match(side, /onClick=\{open\}>\{copy\.open\}/, "按钮仍在，供没有菜单的页面使用");
  assert.match(read("src/sideChat/sideChat.css"), /@media \(max-width: 767px\) \{\n  \.msc-side-chat-entry\.is-open \{\n    position: fixed;[^}]*max-height: 70dvh;[^}]*background: var\(--paper\)/);
});
