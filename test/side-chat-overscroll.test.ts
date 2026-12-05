import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const css = readFileSync(new URL("../src/sideChat/sideChat.css", import.meta.url), "utf8");

test("手机侧聊滚动链不外传", () => {
  const rule = css.match(/\.msc-side-chat-entry\.is-open \{[^}]+\}/s)![0];
  assert.match(rule, /overscroll-behavior: contain/);
});
