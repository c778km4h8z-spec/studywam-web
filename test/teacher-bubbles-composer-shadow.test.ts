import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const css = readFileSync(new URL("../src/teacherThread/teacherBubbles.css", import.meta.url), "utf8");

test("老师气泡 composer 贴底用纸面渐变，不用透明玻璃阴影", () => {
  const block = css.match(
    /\.msc-conversation-column\.is-teacher-bubbles > \.msc-chat-composer\.msc-composer::before\s*\{[^}]*\}/,
  );
  assert.ok(block, "缺少贴底纸面托层");
  assert.match(block![0], /var\(--paper\)/);
  assert.doesNotMatch(block![0], /box-shadow/);
  assert.doesNotMatch(block![0], /backdrop-filter/);
});
