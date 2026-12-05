import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const css = readFileSync(new URL("../src/teammates/teammatesPage.css", import.meta.url), "utf8");

test("会话列表行间距加大减少误触相邻行", () => {
  assert.match(css, /\.msc-mates-list ul[\s\S]*?gap:\s*6px/);
});
