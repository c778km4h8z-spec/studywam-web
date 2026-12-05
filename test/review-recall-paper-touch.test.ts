import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const css = readFileSync(new URL("../src/review/reviewRecallCard.css", import.meta.url), "utf8");

test("复习翻转卡间距与按下态", () => {
  assert.match(css, /\.msc-review-binary-actions[\s\S]*?gap:\s*16px/);
  assert.match(css, /\.msc-review-binary-actions button:not\(:disabled\):active[\s\S]*?scale\(var\(--press-scale\)\)/);
});
