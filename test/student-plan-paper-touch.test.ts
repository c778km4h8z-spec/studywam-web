import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const css = readFileSync(new URL("../src/studentPlan/studentPlan.css", import.meta.url), "utf8");

test("学习计划间距与按下态", () => {
  assert.match(css, /学习计划：间距、按下态、空态/);
  assert.match(css, /\.student-plan form[\s\S]*?gap:\s*1\.15rem/);
  assert.match(css, /button:not\(:disabled\):active[\s\S]*?scale\(var\(--press-scale\)\)/);
});
