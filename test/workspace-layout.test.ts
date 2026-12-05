import test from "node:test";
import assert from "node:assert/strict";
import React, { act } from "react";
import { MemoryRouter } from "react-router-dom";
import { createServer } from "vite";
import react from "@vitejs/plugin-react";
import { window, mount } from "./support-dom.ts";
import { workspaceLayout, workspaceKeyboardWidth, WORKSPACE_MIN_CHAT } from "../src/app/workspaceLayout.ts";

window.matchMedia = (() => ({ matches: false, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia;
const vite = await createServer({ configFile: false, envFile: false, plugins: [react()], server: { middlewareMode: true, hmr: false, watch: null }, appType: "custom", logLevel: "silent", optimizeDeps: { noDiscovery: true, include: [] } });
const { default: AppShell } = await vite.ssrLoadModule("/src/app/AppShell.tsx");
test.after(() => vite.close());

test("width stays bounded, chat has priority, narrow layouts use pane navigation", () => {
  for (const home of [true, false]) for (const viewport of [390, 768, 1023, 1024, 1280, 1920]) for (const width of [-20, 220, 280, 420, 9999, NaN]) {
    const layout = workspaceLayout(viewport, width, home);
    assert.ok(layout.width >= 220 && layout.width <= 420);
    if (layout.docked) assert.ok(layout.chat >= WORKSPACE_MIN_CHAT);
    if (viewport < 1024) { assert.equal(layout.docked, false); assert.equal(layout.auxiliary, false); }
  }
  assert.equal(workspaceLayout(1024, 420, true).auxiliary, false);
  assert.equal(workspaceLayout(1920, 420, true).auxiliary, true);
});
test("keyboard bounds and coarse adjustment", () => {
  assert.equal(workspaceKeyboardWidth("ArrowLeft", 220, 420), 220);
  assert.equal(workspaceKeyboardWidth("ArrowRight", 400, 420, true), 420);
  assert.equal(workspaceKeyboardWidth("Home", 300, 420), 220);
  assert.equal(workspaceKeyboardWidth("End", 300, 420), 420);
  assert.equal(workspaceKeyboardWidth("Escape", 300, 420), null);
});
async function open() {
  let tab = "solve";
  const view = await mount(() => React.createElement(MemoryRouter, { future: { v7_startTransition: true, v7_relativeSplatPath: true } }, React.createElement(AppShell, {
    tab, theme: "light", entitlement: true, onTabChange: () => {}, hasFeature: () => true, onDismissStopConfirm: () => {},
  }, React.createElement("div", { className: "msc-home-page" }))));
  return { view, navigate: async (next: string) => { tab = next; await view.rerender(); } };
}
async function resize(width: number) {
  await act(async () => { Object.defineProperty(window, "innerWidth", { configurable: true, value: width }); window.dispatchEvent(new window.Event("resize")); });
}
test("real separator supports keyboard, pointer and cancellation, keeps widths per route during this session", async () => {
  await resize(1280);
  const { view, navigate } = await open();
  try {
    const separator = view.find('[role="separator"]') as HTMLElement;
    assert.equal(separator.getAttribute("aria-valuenow"), "280");
    await act(async () => { separator.dispatchEvent(new window.KeyboardEvent("keydown", { key: "ArrowRight", shiftKey: true, bubbles: true })); });
    assert.equal(separator.getAttribute("aria-valuenow"), "320");
    Object.assign(separator, { setPointerCapture() {}, releasePointerCapture() {} });
    const pointer = (type: string, x: number) => { const event = new window.MouseEvent(type, { bubbles: true, clientX: x, button: 0 }); Object.defineProperty(event, "pointerId", { value: 7 }); separator.dispatchEvent(event); };
    await act(async () => { pointer("pointerdown", 320); pointer("pointermove", 380); });
    assert.equal(separator.getAttribute("aria-valuenow"), "380");
    await act(async () => { pointer("pointercancel", 380); pointer("pointermove", 420); });
    assert.equal(separator.getAttribute("aria-valuenow"), "380");
    await navigate("mine"); assert.equal(view.find('[role="separator"]').getAttribute("aria-valuenow"), "240");
    await navigate("solve"); assert.equal(view.find('[role="separator"]').getAttribute("aria-valuenow"), "380");
    assert.equal(view.findAll(".msc-desktop-sidebar").length, 0);
    await resize(390); assert.equal(view.findAll('[role="separator"]').length, 0);
    await resize(1280); assert.equal(view.find('[role="separator"]').getAttribute("aria-valuenow"), "380");
  } finally { view.unmount(); }
});
