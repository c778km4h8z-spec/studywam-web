import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const css = readFileSync(new URL("../src/reviewChat/reviewChat.css", import.meta.url), "utf8");

test("复习评分保存/出错提示覆盖显示、不占文档流", () => {
  assert.match(css, /\.msc-review-chat-rate \{[\s\S]*?position: relative;/);
  assert.match(css, /\.msc-review-chat-rate > \.msc-review-chat-buttons ~ \.msc-review-chat-error \{[\s\S]*?position: absolute;/);
  assert.doesNotMatch(css, /msc-review-chat-rate[\s\S]*min-height:\s*var\(--tap\)/);
});
