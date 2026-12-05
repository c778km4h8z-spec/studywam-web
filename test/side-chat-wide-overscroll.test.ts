import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const css = readFileSync(new URL("../src/sideChat/sideChat.css", import.meta.url), "utf8");

test("宽屏侧聊面板滚动链不外传", () => {
  const wide = css.match(/@media \(min-width: 768px\) \{[\s\S]*?\}/)![0];
  assert.match(wide, /\.msc-side-chat \{ overscroll-behavior: contain; \}/);
  const mobileOpen = css.match(/@media \(max-width: 767px\) \{[\s\S]*?\.msc-side-chat-entry\.is-open \{[^}]+\}/)![0];
  assert.doesNotMatch(mobileOpen, /\.msc-side-chat \{[^}]*overscroll-behavior/);
});
