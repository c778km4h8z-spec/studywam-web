import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const byline = readFileSync(new URL("../src/teacher/teacherByline.css", import.meta.url), "utf8");
const phoneSlim = readFileSync(new URL("../src/app/phoneSlim.css", import.meta.url), "utf8");

test("教师 byline 与顶栏插槽中心预留高度", () => {
  assert.match(byline, /\.msc-teacher-byline\s*\{[\s\S]*?min-height:\s*28px/);
  assert.match(byline, /\.msc-session-header-start\s*\{[\s\S]*?min-height:\s*28px/);
  assert.match(phoneSlim, /\.msc-header-pane-slot-center\s*\{[\s\S]*?min-height:\s*44px/);
});
