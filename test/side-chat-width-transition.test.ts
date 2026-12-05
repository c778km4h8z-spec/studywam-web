import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const css = readFileSync(new URL("../src/sideChat/sideChat.css", import.meta.url), "utf8");

test("旁支面板宽度与高度变化带过渡，桌面 max-height 用 dvh", () => {
  assert.match(css, /\.msc-side-chat-entry\s*\{[\s\S]*?transition:[\s\S]*?inline-size/);
  assert.match(css, /\.msc-side-chat\s*\{[\s\S]*?max-height:\s*50dvh/);
  assert.match(css, /\.msc-side-chat\s*\{[\s\S]*?transition:[\s\S]*?max-height/);
});
