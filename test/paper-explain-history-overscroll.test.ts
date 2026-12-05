import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const css = readFileSync(new URL("../src/explain/paperExplain.css", import.meta.url), "utf8");

test("讲题历史抽屉滚动链不外传", () => {
  assert.match(css, /\.paper-explain-history \{[^}]*overscroll-behavior: contain/);
});
