import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import React from "react";
import { createServer } from "vite";
import { renderToHtml } from "./support-route-render.ts";
import { PRIMARY_NAV_ITEMS, ROUTE_CONFIG, primaryTabForRoute } from "../src/app/routeConfig.ts";

/*
 * W11 三主入口整合：手机抽屉 与桌面侧边栏必须用**同一套**主入口语义。
 *
 * 讲题检查、错题本、学习卡片和聊天仍由上下文动作打开，但不再重复出现在
 * 三主入口 drawer/sidebar 中。这里用真实渲染断言，而不是只匹配源码文本。
 */

const vite = await createServer({
  server: { middlewareMode: true },
  appType: "custom",
  logLevel: "silent",
});

const { PrimaryNavigation, DesktopSidebar } = await vite.ssrLoadModule("/src/app/AppShell.tsx");

test.after(async () => {
  await vite.close();
});

const hasFeature = () => true;
const baseProps = {
  tab: "solve",
  entitlement: {},
  onTabChange: () => {},
  hasFeature,
  dueCount: 0,
  dueCardCount: 0,
};

function buttons(html: string): Array<{ label: string; attrs: string }> {
  return [...html.matchAll(/<button\b([^>]*)>([\s\S]*?)<\/button>/g)].map((match) => ({
    attrs: match[1],
    label: match[2].replace(/<[^>]*>/g, "").replace(/\s+/g, " ").trim(),
  }));
}

async function render(element: React.ReactElement) {
  return renderToHtml(React.createElement(React.StrictMode, null, element));
}

test("手机抽屉：已解锁的入口不宣称 aria-disabled", async () => {
  const html = await render(React.createElement(PrimaryNavigation, {...baseProps,variant:"drawer"}));
  const rows = buttons(html);
  assert.deepEqual(
    rows.map((row) => row.label),
    ["主页", "书架", "我的"],
    "drawer 应渲染三个并列主入口，顺序固定（讲题、聊天、复习都不单列；F19 R3 复习搬进老师对话；F20 H1 队友并进主页）",
  );
  for (const row of rows) {
    assert.doesNotMatch(row.attrs, /aria-disabled="true"/, `主入口不应带 aria-disabled="true"：${row.attrs}`);
  }
});

test("书架留在主导航，聊天和讲题不再占一格", async () => {
  const html = await render(React.createElement(PrimaryNavigation, {...baseProps,variant:"drawer"}));
  const rows = buttons(html);
  assert.equal(rows.filter((row) => row.label === "书架").length, 1);
  for (const hiddenLabel of ["聊天", "做题", "错题本", "学习卡片", "讲题检查", "我来讲", "复习"]) {
    assert.ok(!rows.some((row) => row.label.includes(hiddenLabel)), `「${hiddenLabel}」不应出现在主导航`);
  }
  assert.deepEqual(PRIMARY_NAV_ITEMS.map((item) => item.tab), ["solve", "notebooks", "mine"]);
  // F19 R3：/review 地址保留（转到老师页开始复习），侧栏不再单列。
  assert.equal(ROUTE_CONFIG.find((item) => item.tab === "review")?.navigation, "hidden");
  assert.equal(ROUTE_CONFIG.find((item) => item.tab === "review")?.path, "/review");
  assert.equal(ROUTE_CONFIG.find((item) => item.tab === "chat")?.navigation, "hidden");
  assert.equal(ROUTE_CONFIG.find((item) => item.tab === "chat")?.path, "/chat");
});

test("深链归属在桌面侧边栏和移动抽屉 中一致", () => {
  assert.deepEqual(
    ["chat", "explain", "notebooks", "review", "teammates", "subscription", "backup", "history", "report", "admin"]
      .map((tab) => primaryTabForRoute(tab)),
    ["solve", "solve", "notebooks", "solve", "solve", "mine", "mine", "mine", "mine", null],
  );
});

test("在 /chat（聊天页）时侧栏和抽屉高亮「主页」，聊天不在侧栏", async () => {
  const props = { ...baseProps, tab: "chat" };
  const [drawerHtml, sideHtml] = await Promise.all([
    render(React.createElement(PrimaryNavigation, { ...props, variant: "drawer" })),
    render(React.createElement(DesktopSidebar, props)),
  ]);
  for (const html of [drawerHtml, sideHtml]) {
    const rows = buttons(html);
    const current = rows.filter((row) => /aria-current="page"/.test(row.attrs));
    assert.deepEqual(current.map((row) => row.label), ["主页"]);
    assert.ok(!rows.some((row) => row.label.includes("聊天")), "侧栏不应有「聊天」一项");
  }
});

test("复习红点挂在「主页」上（F19 R3：复习在老师对话里做），其他项没有红点", async () => {
  const props = { ...baseProps, reviewDueCount: 3, dueCount: 0, dueCardCount: 0 };
  const [drawerHtml, sideHtml] = await Promise.all([
    render(React.createElement(PrimaryNavigation, { ...props, variant: "drawer" })),
    render(React.createElement(DesktopSidebar, props)),
  ]);
  for (const html of [drawerHtml, sideHtml]) {
    const rows = buttons(html);
    assert.deepEqual(rows.filter((row) => /\d$/.test(row.label)).map((row) => row.label), ["主页3"]);
    assert.equal(html.match(/class="msc-sidebar-badge"/g)?.length, 1); // #401 起每行另有固定槽位 msc-sidebar-badge-slot
  }
});

test("桌面侧边栏与手机抽屉 的 locked 语义一致", async () => {
  const [drawerHtml, sideHtml] = await Promise.all([
    render(React.createElement(PrimaryNavigation, {...baseProps,variant:"drawer"})),
    render(React.createElement(DesktopSidebar, { ...baseProps, tab: "account" })),
  ]);
  const drawer = buttons(drawerHtml);
  const side = buttons(sideHtml);
  for (const label of ["主页", "书架", "我的"]) {
    const drawerRow = drawer.find((b) => b.label.includes(label));
    const sideRow = side.find((b) => b.label.includes(label));
    assert.ok(drawerRow && sideRow, `两处导航都应渲染「${label}」`);
    const drawerDisabled = /aria-disabled="true"/.test(drawerRow.attrs);
    const sideDisabled = /aria-disabled="true"/.test(sideRow.attrs);
    assert.equal(
      drawerDisabled,
      sideDisabled,
      `「${label}」在两处导航的 aria-disabled 不一致：drawer=${drawerDisabled} sidebar=${sideDisabled}`,
    );
  }
});

test("F19 R3：复习不再单独高亮，主页就高亮「主页」；App 和导航都不再有 reviewActive", async () => {
  const [drawerHtml, sideHtml] = await Promise.all([
    render(React.createElement(PrimaryNavigation, { ...baseProps, tab: "solve", variant: "drawer" })),
    render(React.createElement(DesktopSidebar, { ...baseProps, tab: "review" })),
  ]);
  for (const html of [drawerHtml, sideHtml]) {
    const current = buttons(html).filter((row) => /aria-current="page"/.test(row.attrs));
    assert.deepEqual(current.map((row) => row.label), ["主页"]);
  }
  const [app, shell, routes] = await Promise.all([
    readFile(new URL("../src/App.tsx", import.meta.url), "utf8"),
    readFile(new URL("../src/app/AppShell.tsx", import.meta.url), "utf8"),
    readFile(new URL("../src/app/routeConfig.ts", import.meta.url), "utf8"),
  ]);
  for (const source of [app, shell, routes]) assert.doesNotMatch(source, /reviewActive/);
});

test("entitlement 未就绪时两处导航都被原生禁用", async () => {
  const props = { ...baseProps, entitlement: null };
  const [drawerHtml, sideHtml] = await Promise.all([
    render(React.createElement(PrimaryNavigation, {...props,variant:"drawer"})),
    render(React.createElement(DesktopSidebar, props)),
  ]);
  for (const [name, html] of [["drawer", drawerHtml], ["sidebar", sideHtml]] as const) {
    const disabled = buttons(html).filter((b) => /\sdisabled(?:="")?(?=\s|$)/.test(b.attrs));
    assert.ok(disabled.length > 0, `${name} 在 entitlement 未就绪时应禁用入口`);
  }
});
