import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const css = readFileSync(new URL("../src/reviewChat/reviewChat.css", import.meta.url), "utf8");

test("复习进度条内联出错不收进第二行顶栏", () => {
  assert.doesNotMatch(css, /\.msc-review-chat-bar\.is-inline\.has-error \{[\s\S]*?flex: 1 0 100%/);
  assert.doesNotMatch(css, /\.msc-session-header:has\(> \.msc-review-chat-bar\.has-error\)/);
  assert.match(css, /\.msc-review-chat-bar\.is-inline \.msc-error-msg \{[\s\S]*?text-overflow: ellipsis;/);
});
