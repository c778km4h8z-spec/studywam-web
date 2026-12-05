import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const css = readFileSync(new URL("../src/teacherThread/teacherThread.css", import.meta.url), "utf8");

test("加载更早对话状态条覆盖在顶部、不占文档流", () => {
  assert.match(css, /\.teacher-thread > \.teacher-thread-status \{[\s\S]*?position: absolute;/);
  assert.match(css, /\.teacher-thread \{[\s\S]*?position: relative;/);
});
