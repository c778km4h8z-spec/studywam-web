import { readAppFile, readAppHostSources, readSource } from "./helpers/appSources.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { PRIMARY_NAV_ITEMS, ROUTE_CONFIG } from "../src/app/routeConfig.ts";

// AppShell 中的桌面侧边栏和手机抽屉 都必须从同一个 route config 渲染。
const appSource = await readAppFile();
const appShellSource = await readFile(new URL("../src/app/AppShell.tsx", import.meta.url), "utf8");
const { HAND_ICON_PATHS, TAB_HAND_ICONS } = await import("../src/ui/handIconPaths.ts");

test("手机抽屉 和侧边栏提供同一组去处", () => {
  const configuredTabs = PRIMARY_NAV_ITEMS.map((item) => item.tab);
  assert.deepEqual(configuredTabs, ["solve", "notebooks", "mine"]);
  assert.equal(ROUTE_CONFIG.find((item) => item.tab === "explain")?.path, "/explain");
  assert.equal(ROUTE_CONFIG.find((item) => item.tab === "explain")?.navigation, "hidden");
  assert.match(appShellSource, /function PrimaryNavigation[\s\S]*PRIMARY_NAV_ITEMS\.map/);
  assert.match(appShellSource, /function DesktopSidebar[\s\S]*<PrimaryNavigation/);
  assert.match(appShellSource, /<PrimaryNavigation variant="drawer"/);
  assert.doesNotMatch(appShellSource, /MobileDock/);
  for (const expected of ["solve", "notebooks", "mine"]) {
    assert.ok(configuredTabs.includes(expected), `route config 里少了 ${expected}`);
  }
  // 2026-10-24（F18 U7）：聊天并进老师页，不再单列；/chat 地址保留。
  assert.equal(ROUTE_CONFIG.find((item) => item.tab === "chat")?.navigation, "hidden");
  assert.equal(ROUTE_CONFIG.find((item) => item.tab === "chat")?.path, "/chat");
  assert.ok(!configuredTabs.includes("chat"));
  // 2026-10-27（F19 R3）：复习搬进老师对话，不再单列；/review 地址保留。
  assert.equal(ROUTE_CONFIG.find((item) => item.tab === "review")?.navigation, "hidden");
  assert.equal(ROUTE_CONFIG.find((item) => item.tab === "review")?.path, "/review");
  assert.ok(!configuredTabs.includes("review"));
  // 2026-10-29（F20 H1）：队友并进主页（老师在列表第一行），侧栏不再单列；/teammates 地址保留并转到 /。
  assert.equal(ROUTE_CONFIG.find((item) => item.tab === "teammates")?.navigation, "hidden");
  assert.equal(ROUTE_CONFIG.find((item) => item.tab === "teammates")?.path, "/teammates");
  assert.ok(!configuredTabs.includes("teammates"));
});

test("两处导航用到的图标均有非空的手绘路径", () => {
  const icons = new Set(PRIMARY_NAV_ITEMS.map((item) => item.icon).filter(Boolean));
  assert.ok(icons.has("teacher"));
  for (const icon of icons) {
    // 缺路径会让导航空白，路由与手绘图标映射必须完整。
    assert.ok(HAND_ICON_PATHS[TAB_HAND_ICONS[icon]]?.length > 0, `缺少 ${icon} 手绘路径`);
  }
});

test("三个对话页和宽屏顶栏都不再提供模型选择入口", async () => {
  assert.doesNotMatch(await readAppHostSources(), /ModelPicker|msc-desktop-model-picker|handleSolveModelChange|handleChatModelChange|handleExplainModelChange/);
  for (const page of [
    "../src/solve/SolvePage.tsx",
    "../src/chat/ChatPage.tsx",
    "../src/explain/ExplainPage.tsx",
  ]) {
    const source = await readFile(new URL(page, import.meta.url), "utf8");
    assert.doesNotMatch(source, /ModelPicker|handleModelChange|handleSolveModelChange|handleChatModelChange|handleExplainModelChange/);
  }
});

test("AI 卡片和针对性练习只按服务端同名 feature gate 开放，界面不暴露点数", async () => {
  const [cardGenerator, practiceGenerator] = await Promise.all([
    readFile(new URL("../src/flashcards/CardGenerator.tsx", import.meta.url), "utf8"),
    readFile(new URL("../src/wrongBook/PracticeGenerator.tsx", import.meta.url), "utf8"),
  ]);

  // Phase 5 起这两页由 route props 传入，写法从 JSX prop 变成对象属性，gate 不变。
  assert.match(await readSource("src/app/runtime/routes/cards.ts"), /paid: Boolean\(entitlement\?\.features\?\.aiCardGeneration\)/);
  assert.match(await readSource("src/app/runtime/routes/wrongBook.ts"), /paid: Boolean\(entitlement\?\.features\?\.aiPracticeGeneration\)/);
  assert.match(cardGenerator, /!paid && !allFree \? \(\s*<p>\{flashcardsCopy\.needsPlan\}<\/p>/);
  assert.match(practiceGenerator, /!paid && !allFree \? \(\s*<p className="msc-meta">\{wrongBookCopy\.practiceNeedsPlan\}<\/p>/);
  for (const source of [cardGenerator, practiceGenerator]) {
    assert.doesNotMatch(source, /PRACTICE_CREDIT_COST|CARD_CREDIT_COST|charged_credits|消耗\s*\$?\{/);
  }
});
