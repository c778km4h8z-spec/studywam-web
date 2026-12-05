import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const css = readFileSync(new URL("../src/annotation/marks.css", import.meta.url), "utf8");

test("批注标记间距与按下态", () => {
  assert.match(css, /批注标记：间距、按下态、空态/);
  assert.match(css, /\.msc-marked-reply[\s\S]*?gap:\s*10px/);
  assert.match(css, /\.msc-mark-badge:not\(:disabled\):active[\s\S]*?scale\(var\(--press-scale-soft\)\)/);
});
