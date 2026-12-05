import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import React, { act } from "react";
import { createServer } from "vite";
import { mount, window } from "./support-dom.ts";

const vite = await createServer({ server: { middlewareMode: true, hmr: false }, appType: "custom", logLevel: "silent" });
const { default: ActionMenu } = await vite.ssrLoadModule("/src/ui/ActionMenu.tsx");
test.after(() => vite.close());

const key = async (value: string, shiftKey = false) => {
  await act(async () => (document.activeElement || document).dispatchEvent(new window.KeyboardEvent("keydown", {
    key: value, shiftKey, bubbles: true, cancelable: true,
  })));
};

test("ActionMenu 使用 menu 语义、危险项置底，方向键跳过禁用项", async () => {
  const selected: string[] = [];
  const view = await mount(() => React.createElement(ActionMenu, {
    title: "测试书本",
    triggerAriaLabel: "测试书本的更多操作",
    menuAriaLabel: "测试书本 · 操作",
    items: [
      { id: "delete", label: "删除", danger: true, onSelect: () => selected.push("delete") },
      { id: "rename", label: "重命名", onSelect: () => selected.push("rename") },
      { id: "disabled", label: "不可用", disabled: true, onSelect: () => selected.push("disabled") },
      { id: "move", label: "移动", onSelect: () => selected.push("move") },
    ],
  }));
  try {
    const trigger = view.find(".msc-action-menu-trigger");
    assert.equal(trigger.getAttribute("aria-haspopup"), "menu");
    assert.equal(trigger.getAttribute("aria-expanded"), "false");
    await view.click(".msc-action-menu-trigger");
    const menu = view.find('[role="menu"]');
    assert.equal(menu.getAttribute("aria-label"), "测试书本 · 操作");
    assert.equal(trigger.getAttribute("aria-expanded"), "true");
    const items = view.findAll('[role="menuitem"]') as HTMLButtonElement[];
    assert.deepEqual(items.map((item) => item.textContent), ["重命名", "不可用", "移动", "删除"]);
    assert.equal(items[1].disabled, true);
    assert.equal(document.activeElement, items[0]);
    await key("ArrowDown");
    assert.equal(document.activeElement, items[2]);
    await key("End");
    assert.equal(document.activeElement, items[3]);
    await key("Home");
    assert.equal(document.activeElement, items[0]);
    await view.click('.msc-action-menu-danger [role="menuitem"]');
    assert.deepEqual(selected, ["delete"]);
    assert.equal(view.findAll('[role="menu"]').length, 0);
    assert.equal(document.activeElement, trigger);
  } finally { view.unmount(); }
});

test("ActionMenu 支持 Escape、点外部与 Tab 焦点陷阱，关闭后回到触发按钮", async () => {
  const view = await mount(() => React.createElement(ActionMenu, {
    triggerAriaLabel: "更多操作", menuAriaLabel: "操作",
    items: [{ id: "edit", label: "编辑", onSelect() {} }, { id: "delete", label: "删除", danger: true, onSelect() {} }],
  }));
  try {
    const trigger = view.find(".msc-action-menu-trigger");
    await view.click(".msc-action-menu-trigger");
    await key("Escape");
    assert.equal(view.findAll('[role="menu"]').length, 0);
    assert.equal(document.activeElement, trigger);
    await view.click(".msc-action-menu-trigger");
    await key("Tab", true);
    assert.equal(document.activeElement, view.find(".msc-action-menu-cancel"));
    await key("Tab");
    assert.equal(document.activeElement, view.find('[role="menuitem"]'));
    await view.click(".msc-action-menu-backdrop");
    assert.equal(view.findAll('[role="menu"]').length, 0);
    assert.equal(document.activeElement, trigger);
  } finally { view.unmount(); }
});

test("ActionMenu 触发和菜单点击不冒泡，额外操作可主动关闭", async () => {
  let parentClicks = 0;
  let extraClicks = 0;
  const view = await mount(() => React.createElement("div", { onClick: () => parentClicks++ },
    React.createElement(ActionMenu, {
      triggerAriaLabel: "更多操作", menuAriaLabel: "操作",
      items: [{ id: "rename", label: "重命名", onSelect() {} }],
      children: (close: () => void) => React.createElement("button", { type: "button", className: "msc-btn",
        onClick: () => { extraClicks++; close(); } }, "额外操作"),
    }),
  ));
  try {
    await view.click(".msc-action-menu-trigger");
    assert.equal(parentClicks, 0);
    await view.click(".msc-action-menu-extra button");
    assert.equal(extraClicks, 1);
    assert.equal(parentClicks, 0);
    assert.equal(view.findAll('[role="menu"]').length, 0);
  } finally { view.unmount(); }
});

test("按钮令牌与四层样式集中定义，桌面/触屏高度及手机底部菜单由媒体条件切换", async () => {
  const [theme, base, app, menu] = await Promise.all([
    readFile(new URL("../src/theme.css", import.meta.url), "utf8"),
    readFile(new URL("../src/app-base.css", import.meta.url), "utf8"),
    readFile(new URL("../src/msc-theme.css", import.meta.url), "utf8"),
    readFile(new URL("../src/ui/actionMenu.css", import.meta.url), "utf8"),
  ]);
  for (const [token, value] of [["btn-h", "44px"], ["btn-h-touch", "46px"], ["btn-pad-x", "16px"], ["btn-gap", "8px"]]) {
    assert.match(theme, new RegExp(`--${token}:\\s*${value.replace("px", "px")}`));
  }
  for (const source of [base, app]) {
    assert.match(source, /min-height:\s*var\(--btn-h-touch\)/);
    assert.match(source, /@media \(pointer: fine\)[\s\S]*min-height:\s*var\(--btn-h\)/);
    assert.match(source, /\.msc-btn-ghost[\s\S]*border-color:\s*var\(--edge\)/);
    assert.match(source, /\.msc-btn-text/);
    assert.match(source, /\.msc-btn-icon/);
  }
  assert.match(menu, /\.msc-action-menu\s*\{[\s\S]*position:\s*fixed/);
  assert.match(
    menu,
    /@media \(max-width: 640px\)[\s\S]*\.msc-action-menu\s*\{[\s\S]*position:\s*absolute[\s\S]*max-height:\s*calc\(100% - 16px\)/,
    "手机菜单相对 visual viewport layer 定位，不用 dvh",
  );
  assert.match(menu, /\.msc-action-menu-item\.is-danger[\s\S]*color:\s*var\(--ink\)/);
  assert.doesNotMatch(menu, /\.is-danger[\s\S]{0,160}var\(--zhu\)/);
});
