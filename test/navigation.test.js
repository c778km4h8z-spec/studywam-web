import test from "node:test";
import assert from "node:assert/strict";
import {
  pathForTab,
  routeAccessForTab,
  tabForPath,
} from "../src/navigation.ts";

test("所有正式一级页面都有稳定的 URL 与 tab 映射", () => {
  const routes = {
    solve: "/",
    chat: "/chat",
    explain: "/explain",
    notebooks: "/notebooks",
    review: "/review",
    mine: "/account",
    subscription: "/subscription",
    backup: "/backup",
    history: "/history",
    report: "/reports",
    admin: "/admin",
  };

  for (const [tab, path] of Object.entries(routes)) {
    assert.equal(pathForTab(tab), path, `${tab} 的 canonical path 不正确`);
    assert.equal(tabForPath(path), tab, `${path} 没有映射回 ${tab}`);
  }
});

test("历史和报告保留可直接访问的地址", () => {
  assert.equal(tabForPath("/history"), "history");
  assert.equal(tabForPath("/history/"), "history");
  assert.equal(tabForPath("/reports"), "report");
  assert.equal(tabForPath("/reports?subject=biology"), "report");
  assert.equal(tabForPath("/unknown"), "solve");
});

test("旧的常见书签可以初始化，但有唯一 canonical path", () => {
  assert.equal(tabForPath("/solve"), "solve");
  assert.equal(tabForPath("/mine"), "mine");
  assert.equal(tabForPath("/wrongbook"), "notebooks");
  assert.equal(tabForPath("/flashcards"), "notebooks");
  assert.equal(tabForPath("/notebooks/nb-physics"), "notebooks");
});

test("Free 直接打开锁定页面时统一跳到 subscription", () => {
  const freeFeatures = {
    solve: true,
    wrongBook: false,
    flashcards: false,
    history: false,
    explain: false,
    report: false,
  };

  for (const tab of ["explain", "notebooks", "history", "report"]) {
    const result = routeAccessForTab(tab, {
      features: freeFeatures,
      permissionsReady: true,
    });
    assert.equal(result.allowed, false, `${tab} 不应渲染 Free 锁定页面`);
    assert.equal(result.redirectTab, "subscription");
    assert.equal(result.reason, "feature");
  }
});

test("付费直接打开页面和 all-free 模式的页面规则与点击入口一致", () => {
  const paidFeatures = {
    solve: true,
    wrongBook: true,
    flashcards: true,
    history: true,
    explain: true,
    report: true,
  };

  assert.equal(routeAccessForTab("report", {
    features: paidFeatures,
    permissionsReady: true,
  }).allowed, true);
  assert.equal(routeAccessForTab("subscription", {
    features: paidFeatures,
    allFreeMode: true,
    permissionsReady: true,
  }).redirectTab, "mine");
  assert.equal(routeAccessForTab("report", {
    allFreeMode: true,
    permissionsReady: true,
  }).allowed, true);
  assert.equal(routeAccessForTab("report", {
    features: { report: false },
    localUnlimited: true,
    permissionsReady: true,
  }).allowed, true);
});

test("权限尚未确认时不把未知状态误判成可渲染或锁定", () => {
  const result = routeAccessForTab("report", { permissionsReady: false });
  assert.equal(result.allowed, true);
  assert.equal(result.redirectTab, null);
});
