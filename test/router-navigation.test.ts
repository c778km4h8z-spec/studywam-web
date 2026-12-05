import test from "node:test";
import assert from "node:assert/strict";
import React from "react";
import { MemoryRouter } from "react-router-dom";
import { createServer } from "vite";
import { mount, window } from "./support-dom.ts";
import { PRIMARY_NAV_ITEMS, ROUTE_CONFIG, primaryTabForRoute } from "../src/app/routeConfig.ts";
import { ALIAS_ROUTES } from "../src/app/routePolicy.ts";

/**
 * Phase 8 的最终导航回归：侧边栏、手机抽屉 和标题栏只认 Router location。
 *
 * 这里不读任何 tab state，也不复制一张路由表：harness 在真实地址上渲染真实的
 * AppShell，tab 由 useRouteTab() 从 location 推导，和产品里是同一条路径。
 */
type ShellModule = { default: React.ComponentType<Record<string, unknown>> };
type GuardsModule = { useRouteTab: () => string };

window.matchMedia = (query: string): MediaQueryList => ({
  media: query,
  matches: query.includes("min-width: 1024px") || query.includes("prefers-reduced-motion"),
  onchange: null,
  addListener: () => {},
  removeListener: () => {},
  addEventListener: () => {},
  removeEventListener: () => {},
  dispatchEvent: () => true,
});

const createTestServer = () => createServer({ configFile: false, envFile: false,
  server: { middlewareMode: true, hmr: false, watch: null }, appType: "custom", logLevel: "silent",
  optimizeDeps: { noDiscovery: true, include: [] } });

async function renderShellAt(
  vite: Awaited<ReturnType<typeof createServer>>,
  path: string,
): Promise<string> {
  const [{ default: AppShell }, { useRouteTab }] = (await Promise.all([
    vite.ssrLoadModule("/src/app/AppShell.tsx"),
    vite.ssrLoadModule("/src/app/routeGuards.tsx"),
  ])) as [ShellModule, GuardsModule];

  let currentTab = "";
  function ShellAtLocation() {
    // 唯一的页面状态来源：当前 URL。
    const tab = useRouteTab();
    currentTab = tab;
    return React.createElement(AppShell, {
      tab,
      theme: "day",
      entitlement: true,
      onTabChange: () => {},
      onDismissStopConfirm: () => {},
      hasFeature: () => true,
      dueCount: 0,
      dueCardCount: 0,
      pageClassName: "msc-page",
      children: React.createElement("div", null, `route:${tab}`),
    });
  }

  const view = await mount(() =>
    React.createElement(
      MemoryRouter,
      { initialEntries: [path], future: { v7_startTransition: true, v7_relativeSplatPath: true } },
      React.createElement(ShellAtLocation),
    ),
  );
  try {
    // 主页不挂常驻侧栏，选中入口在用户打开菜单后才出现；用真实抽屉检查同一份导航。
    const homeWorkspace = currentTab === "solve";
    assert.equal(view.find(".msc-app").getAttribute("data-home-workspace"), String(homeWorkspace));
    assert.equal(view.findAll(".msc-desktop-sidebar").length, homeWorkspace ? 0 : 1);
    assert.equal(view.findAll(".msc-nav-drawer").length, 0, "导航抽屉初始必须关闭");
    if (homeWorkspace) {
      await view.click(".msc-mobile-menu");
      assert.equal(view.find(".msc-mobile-menu").getAttribute("aria-expanded"), "true");
      assert.equal(view.findAll(".msc-nav-drawer .msc-sidebar-nav.is-drawer").length, 1);
    }
    return view.html();
  } finally { view.unmount(); }
}

/** 只读取当前实际导航的标签，图标和角标不参与入口名称比较。 */
function activeCount(html: string, title: string): number {
  const template = window.document.createElement("template");
  template.innerHTML = html;
  return [...template.content.querySelectorAll('.msc-sidebar-nav .msc-sidebar-item[aria-current="page"] .msc-sidebar-label')]
    .filter(label => label.textContent?.trim() === title).length;
}

const ACCOUNT_TITLE = "我的";

test("每个 canonical 地址都由 Router 决定页面，标题和主导航同时跟着走", async () => {
  const vite = await createTestServer();
  try {
    for (const route of ROUTE_CONFIG) {
      const html = await renderShellAt(vite, route.path);
      assert.match(html, new RegExp(`route:${route.tab}`), `${route.path} 没有解析到 ${route.tab}`);
      assert.match(
        html,
        new RegExp(`msc-desktop-page-title">${route.title}<`),
        `${route.path} 的标题不是 ${route.title}`,
      );

      // 每条深链按 routeConfig 的归属点亮主入口：chat／explain→主页，错题本／卡片→书架，
      // 账号子页→我的；admin 没有主入口归属。
      const expectedPrimaryTab = primaryTabForRoute(route.tab);
      const expectedActiveTitle = expectedPrimaryTab === "mine"
        ? ACCOUNT_TITLE
        : PRIMARY_NAV_ITEMS.find((item) => item.tab === expectedPrimaryTab)?.title || null;
      for (const item of PRIMARY_NAV_ITEMS) {
        const expected = item.title === expectedActiveTitle ? 1 : 0;
        assert.equal(
          activeCount(html, item.title),
          expected,
          `${route.path}：${item.title} 的选中状态不对`,
        );
      }
    }
  } finally {
    await vite.close();
  }
});

test("direct URL / 刷新 / 重复解析同一个地址，结果完全一致", async () => {
  const vite = await createTestServer();
  try {
    // 刷新就是在同一个地址上重新解析一次：没有残留状态，两次渲染必须一样。
    const first = await renderShellAt(vite, "/wrong-book");
    const second = await renderShellAt(vite, "/wrong-book");
    assert.equal(first, second);

    // query 和 hash 不参与页面选择，也不该把导航打乱。
    const withSearch = await renderShellAt(vite, "/reports?subject=biology#top");
    assert.match(withSearch, /route:report/);
    assert.equal(activeCount(withSearch, ACCOUNT_TITLE), 1);
  } finally {
    await vite.close();
  }
});

test("alias 和未知地址在渲染层也落到正确的页面，不会出现空白导航", async () => {
  const vite = await createTestServer();
  try {
    for (const alias of ALIAS_ROUTES) {
      const html = await renderShellAt(vite, alias.from);
      assert.match(html, new RegExp(`route:${alias.tab}`), `${alias.from} 没有解析到 ${alias.tab}`);
      const route = ROUTE_CONFIG.find(item => item.tab === alias.tab)!;
      assert.match(html, new RegExp(`msc-desktop-page-title">${route.title}<`));
      const expectedPrimaryTab = primaryTabForRoute(alias.tab);
      for (const item of PRIMARY_NAV_ITEMS) {
        assert.equal(activeCount(html, item.title), item.tab === expectedPrimaryTab ? 1 : 0,
          `${alias.from}：${item.title} 的选中状态不对`);
      }
    }
    // 未知地址退回默认页，而不是白屏。
    const unknown = await renderShellAt(vite, "/nope");
    assert.match(unknown, /route:solve/);
    assert.equal(activeCount(unknown, "主页"), 1);
  } finally {
    await vite.close();
  }
});
