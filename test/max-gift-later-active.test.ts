import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const css = readFileSync(new URL("../src/account/maxGift.css", import.meta.url), "utf8");

test("Max 礼物「以后再说」按下缩小", () => {
  assert.match(css, /\.max-gift-later:not\(:disabled\):active[\s\S]*?transform: scale\(var\(--press-scale\)\)/);
  assert.match(css, /@media \(prefers-reduced-motion: reduce\)[\s\S]*?\.max-gift-later:not\(:disabled\):active[\s\S]*?transform: none/);
});
