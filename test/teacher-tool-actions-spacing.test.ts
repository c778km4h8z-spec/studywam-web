import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const css = readFileSync(new URL("../src/solve/teacherToolActions.css", import.meta.url), "utf8");

test("老师工具确认行与选项按钮留足间距", () => {
  assert.match(css, /\.msc-teacher-offer[\s\S]*?gap:\s*10px 12px/);
  assert.match(css, /\.msc-teacher-choices\s*\{[\s\S]*?gap:\s*10px 12px/);
});
