import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const css = readFileSync(new URL("../src/account/maxGift.css", import.meta.url), "utf8");

test("我的页 Max 礼物区内嵌块预留最小高度", () => {
  assert.match(css, /\.my-section\.max-gift-section\s*\{[\s\S]*?min-height:\s*11rem/);
  assert.match(css, /\.my-section\.max-gift-section h2\s*\{[\s\S]*?min-height:\s*4\.75rem/);
});
