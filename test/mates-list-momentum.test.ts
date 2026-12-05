import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const css = readFileSync(new URL("../src/teammates/teammatesPage.css", import.meta.url), "utf8");

test("队友会话列表启用 touch 惯性滚动", () => {
  assert.match(css, /\.msc-mates-list[\s\S]*?-webkit-overflow-scrolling:\s*touch/);
});
