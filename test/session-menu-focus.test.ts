import test from "node:test";
import assert from "node:assert/strict";
import React, { act } from "react";
import { createServer } from "vite";
import { mount, window } from "./support-dom.ts";

const vite = await createServer({ server: { middlewareMode: true, hmr: false }, appType: "custom", logLevel: "silent" });
const { default: Actions } = await vite.ssrLoadModule("/src/history/HistorySessionActions.tsx");
const { default: Rename } = await vite.ssrLoadModule("/src/ui/InlineRename.tsx");
test.after(() => vite.close());

for (const composerFocused of [false, true]) {
  test(`菜单打开/关闭不滚动聚焦、不恢复 composer（原输入框聚焦=${composerFocused}）`, async () => {
    let renamed = 0;
    const view = await mount(() => React.createElement("div", null,
      React.createElement("textarea", { "aria-label": "composer" }),
      React.createElement(Actions, { title: "测试", linked: false, onRename: () => renamed++,
        onDelete: () => {}, triggerAriaLabel: "更多操作" }),
    ));
    const originalFocus = window.HTMLElement.prototype.focus;
    const calls: { element: HTMLElement; options?: FocusOptions }[] = [];
    try {
      if (composerFocused) (view.find("textarea") as HTMLElement).focus();
      window.HTMLElement.prototype.focus = function(options?: FocusOptions) {
        calls.push({ element: this, options });
        originalFocus.call(this, options);
      };
      // Synthetic pointer click intentionally does not first focus the button,
      // matching Safari's possible activeElement retention on a pointer tap.
      await view.click(".msc-history-menu-trigger");
      const menu = view.find('[role="menu"]');
      assert.equal(document.activeElement, menu.querySelector('[role="menuitem"]'));
      assert.equal(renamed, 0);
      assert.equal(calls[0].options?.preventScroll, true);
      await act(async () => document.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Tab", shiftKey: true, bubbles: true, cancelable: true })));
      assert.equal(document.activeElement, view.find(".msc-action-menu-cancel"));
      await act(async () => document.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Tab", bubbles: true, cancelable: true })));
      assert.equal(document.activeElement, menu.querySelector('[role="menuitem"]'));
      await act(async () => document.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })));
      assert.equal(view.findAll('[role="menu"]').length, 0);
      assert.equal(document.activeElement, view.find(".msc-history-menu-trigger"));
      await view.click(".msc-history-menu-trigger");
      await view.click(".msc-action-menu-backdrop");
      assert.equal(document.activeElement, view.find(".msc-history-menu-trigger"));
      assert.ok(calls.every(call => call.options?.preventScroll === true));
      assert.ok(calls.every(call => call.element.tagName !== "TEXTAREA"));
    } finally {
      window.HTMLElement.prototype.focus = originalFocus;
      view.unmount();
    }
  });
}

for (const composerFocused of [false, true]) {
  test(`重命名聚焦不滚动，输入时不重复聚焦，取消/保存不恢复旧输入框（原聚焦=${composerFocused}）`, async () => {
    let saved = "";
    function Probe() {
      const [editing, setEditing] = React.useState(false);
      return React.createElement("div", null, React.createElement("textarea"), editing
        ? React.createElement(Rename, { value: "原名", editing: true, preventFocusScroll: true,
          ariaLabel: "名称", onRequestClose: () => setEditing(false), onSave: (name: string) => { saved = name; } })
        : React.createElement(Actions, { title: "原名", linked: false, onRename: () => setEditing(true),
          onDelete: () => {}, triggerAriaLabel: "更多操作" }));
    }
    const view = await mount(() => React.createElement(Probe));
    const original = window.HTMLElement.prototype.focus;
    const inputCalls: FocusOptions[] = [];
    try {
      if (composerFocused) (view.find("textarea") as HTMLElement).focus();
      window.HTMLElement.prototype.focus = function(options?: FocusOptions) {
        if (this.tagName === "INPUT") inputCalls.push(options || {});
        original.call(this, options);
      };
      await view.click(".msc-history-menu-trigger");
      await view.click('.msc-action-menu > [role="menuitem"]');
      const input = view.find("input") as HTMLInputElement;
      assert.equal(document.activeElement, input);
      assert.deepEqual(inputCalls, [{ preventScroll: true }]);
      await view.rerender();
      assert.equal(inputCalls.length, 1, "render must not steal caret focus again");
      await view.click('[aria-label="取消重命名"]');
      assert.notEqual(document.activeElement?.tagName, "TEXTAREA");
      await view.click(".msc-history-menu-trigger");
      await view.click('.msc-action-menu > [role="menuitem"]');
      const second = view.find("input") as HTMLInputElement;
      await act(async () => {
        Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")!.set!.call(second, "新名");
        second.dispatchEvent(new window.Event("input", { bubbles: true }));
      });
      assert.equal(inputCalls.length, 2);
      await view.click('[aria-label="保存名称"]');
      assert.equal(saved, "新名");
      assert.equal(view.findAll("input").length, 0);
      assert.notEqual(document.activeElement?.tagName, "TEXTAREA");
    } finally { window.HTMLElement.prototype.focus = original; view.unmount(); }
  });
}
