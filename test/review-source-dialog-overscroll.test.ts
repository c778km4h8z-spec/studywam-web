import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const css = readFileSync(new URL("../src/review/reviewCardSource.css", import.meta.url), "utf8");

test("复习来源弹窗外层滚动链不外传", () => {
  assert.match(css, /\.msc-review-source-dialog \{[\s\S]*?overscroll-behavior: contain/);
});
