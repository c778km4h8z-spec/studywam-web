import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const css = readFileSync(new URL("../src/review/reviewQueue.css", import.meta.url), "utf8");

test("复习队列间距与按下态", () => {
  assert.match(css, /\.msc-review-empty-actions[\s\S]*?gap:\s*12px/);
  assert.match(css, /\.msc-review-page[\s\S]*?:not\(:disabled\):active[\s\S]*?scale\(var\(--press-scale\)\)/);
});
