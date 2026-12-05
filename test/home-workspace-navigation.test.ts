import test from "node:test";
import assert from "node:assert/strict";
import { readFile, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import React, { act } from "react";
import { MemoryRouter } from "react-router-dom";
import { createServer } from "vite";
import react from "@vitejs/plugin-react";
import { window, mount } from "./support-dom.ts";
import type { AppTab } from "../src/app/routeConfig.ts";

// Exercise the real shell, drawer, focus hook and navigation together; no browser driver required.
let wide = true;
const listeners = new Set<() => void>();
window.matchMedia = ((query: string) => ({
  media: query,
  get matches() { return query.includes("min-width: 1024px") ? wide : query.includes("prefers-reduced-motion"); },
  addEventListener: (_: string, listener: () => void) => { if (query.includes("min-width")) listeners.add(listener); },
  removeEventListener: (_: string, listener: () => void) => { listeners.delete(listener); },
})) as typeof window.matchMedia;
const cacheDir = await mkdtemp(resolve(tmpdir(), "studywam-home-nav-"));
const vite = await createServer({
  configFile: false, envFile: false, cacheDir, plugins: [react()],
  server: { middlewareMode: true, hmr: false, watch: null }, appType: "custom", logLevel: "silent",
  optimizeDeps: { noDiscovery: true, include: [] },
});
const { default: AppShell } = await vite.ssrLoadModule("/src/app/AppShell.tsx");
test.after(async () => { await vite.close(); await rm(cacheDir, { recursive: true, force: true }); });

async function open(initial: AppTab = "solve") {
  let tab = initial;
  let newProblems = 0;
  const view = await mount(() => React.createElement(MemoryRouter, { future: { v7_startTransition: true, v7_relativeSplatPath: true } },
    React.createElement(AppShell, {
      tab, theme: "light", entitlement: true, hasFeature: () => true,
      onTabChange: (next: AppTab) => { tab = next; },
      onNewProblem: () => { newProblems += 1; }, onDismissStopConfirm: () => {},
      pageClassName: "msc-page msc-page-session",
    }, React.createElement("div", { className: "msc-home-page", "data-pane": "teacher" },
      React.createElement("div", { className: "msc-solve-page is-active" })))));
  return { view, navigate: async (next: AppTab) => { tab = next; await view.rerender(); }, newProblems: () => newProblems };
}
const expanded = (view: Awaited<ReturnType<typeof open>>["view"]) => view.find(".msc-mobile-menu").getAttribute("aria-expanded");

test("主页首帧就移除常驻导航，菜单打开抽屉且可新建", async () => {
  const { view, newProblems } = await open();
  try {
    assert.equal(view.find(".msc-app").getAttribute("data-home-workspace"), "true");
    assert.equal(view.findAll(".msc-desktop-sidebar").length, 0);
    assert.equal(view.findAll(".msc-nav-drawer").length, 0);
    await view.click(".msc-mobile-new");
    assert.equal(newProblems(), 1);
    await view.click(".msc-mobile-menu");
    assert.equal(expanded(view), "true");
    assert.equal(view.find(".msc-nav-drawer").getAttribute("role"), "dialog");
    assert.equal(view.findAll(".msc-sidebar-nav.is-drawer .msc-sidebar-item").length, 3);
    assert.equal(window.document.activeElement, view.find(".msc-sidebar-item"));
  } finally { view.unmount(); }
});

test("抽屉选择书架或我的后关闭，独立页面恢复常驻导航，回主页仍折叠", async () => {
  for (const [index, next] of [[1, "notebooks"], [2, "mine"]] as const) {
    const { view, navigate } = await open();
    try {
      await view.click(".msc-mobile-menu");
      await act(async () => { (view.findAll(".msc-sidebar-nav.is-drawer .msc-sidebar-item")[index] as HTMLElement).click(); });
      await view.rerender();
      assert.equal(expanded(view), "false");
      assert.equal(view.find(".msc-app").getAttribute("data-home-workspace"), "false");
      assert.equal(view.findAll(".msc-desktop-sidebar").length, 1);
      await navigate("solve");
      assert.equal(view.findAll(".msc-desktop-sidebar").length, 0);
      assert.equal(expanded(view), "false");
      assert.equal(view.findAll(".msc-nav-drawer").length, 0);
      // Route-driven navigation also closes the drawer, including changes outside PrimaryNavigation.
      await view.click(".msc-mobile-menu");
      await navigate(next);
      assert.equal(expanded(view), "false");
    } finally { view.unmount(); }
  }
});

test("主页抽屉跨过桌面断点仍打开；其他页面维持旧的宽屏关闭行为", async () => {
  wide = false;
  const { view, navigate } = await open();
  try {
    await view.click(".msc-mobile-menu");
    await act(async () => { wide = true; for (const listener of listeners) listener(); });
    assert.equal(expanded(view), "true");
    await navigate("mine");
    wide = false;
    await view.click(".msc-mobile-menu");
    await act(async () => { wide = true; for (const listener of listeners) listener(); });
    assert.equal(expanded(view), "false");
  } finally { view.unmount(); wide = true; }
});

test("主页复用抽屉的 Escape、遮罩和焦点返回", async () => {
  const { view } = await open();
  try {
    await view.click(".msc-mobile-menu");
    await act(async () => { window.document.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true })); });
    await view.rerender();
    assert.equal(expanded(view), "false");
    assert.equal(window.document.activeElement, view.find(".msc-mobile-menu"));
    await view.click(".msc-mobile-menu");
    await view.click(".msc-nav-backdrop");
    assert.equal(expanded(view), "false");
    assert.equal(window.document.activeElement, view.find(".msc-mobile-menu"));
  } finally { view.unmount(); }
});

test("宽屏主页样式覆盖活动会话隐藏顶栏，布局规则不泄漏到手机", async () => {
  const css = await readFile(new URL("../src/home/home.css", import.meta.url), "utf8");
  const rules = css.slice(css.indexOf("/* The home workspace owns"));
  assert.match(rules, /@media \(min-width: 1024px\)/);
  assert.match(rules, /:root\[data-solve-active\] \.msc-app\[data-home-workspace="true"\] > \.msc-main-column > \.msc-header\s*\{\s*display: flex/);
  assert.match(rules, /\.msc-mobile-new \.paper-pencil-wave \{ filter: none/);
  assert.match(rules, /grid-template-columns: minmax\(220px, 280px\) minmax\(0, 1fr\)/);
  assert.match(rules, /> main \{\s*padding-inline:/);
  assert.doesNotMatch(rules, /\.msc-home-teacher|\.msc-mates-row|\.msc-composer/);
});
