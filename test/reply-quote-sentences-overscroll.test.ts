import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const css = readFileSync(new URL("../src/replyQuote/replyQuote.css", import.meta.url), "utf8");

test("引用选句面板滚动链不外传", () => {
  const rule = css.match(/\.msc-reply-quote-sentences \{[^}]+\}/)![0];
  assert.match(rule, /overscroll-behavior: contain/);
  // #570 起引用正文条自己也滚动链不外传（test/reply-quote-text-overscroll.test.ts 守着），此处不再要求它没有。
});
