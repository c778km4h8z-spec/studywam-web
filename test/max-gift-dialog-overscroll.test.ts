import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const css = readFileSync(new URL("../src/account/maxGift.css", import.meta.url), "utf8");

test("Max 礼物弹窗滚动链不外传", () => {
  assert.match(css, /\.max-gift-dialog \{[\s\S]*?overscroll-behavior: contain/);
});
