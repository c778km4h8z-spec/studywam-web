import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const css = readFileSync(new URL("../src/teacherThread/teacherBubbles.css", import.meta.url), "utf8");

test("老师气泡视图保留不规则圆角并加大间距", () => {
  assert.match(css, /\.teacher-bubble-lane[\s\S]*?gap:\s*14px/);
  assert.match(css, /border-radius:\s*var\(--radius-hand\)/);
  assert.match(css, /border-radius:\s*var\(--radius-pencil\)/);
  assert.match(css, /\.msc-line-body[\s\S]*?gap:\s*12px/);
});
