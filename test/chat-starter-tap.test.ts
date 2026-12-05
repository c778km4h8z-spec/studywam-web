import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const css = readFileSync(new URL("../src/layout-refresh.css", import.meta.url), "utf8");

test("聊天空状态开头建议触控高度与按下反馈", () => {
  assert.match(css, /\.msc-chat-starter[\s\S]*?min-height: var\(--tap\)/);
  assert.match(css, /\.msc-chat-starter:active \{ transform: scale\(var\(--press-scale\)\);/);
});
