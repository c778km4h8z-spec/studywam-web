import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const css = readFileSync(new URL("../src/help/help.css", import.meta.url), "utf8");

test("帮助章节锚点滚动留白收窄", () => {
  assert.match(css, /\.help-sections section \{[\s\S]*scroll-margin-top: 12px;/);
  assert.doesNotMatch(css, /scroll-margin-top:\s*96px/);
  assert.doesNotMatch(css, /scroll-margin-top:\s*76px/);
});
