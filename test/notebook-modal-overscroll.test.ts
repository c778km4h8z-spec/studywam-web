import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const css = readFileSync(new URL("../src/notebooks/notebooks.css", import.meta.url), "utf8");

test("笔记本弹层滚动链不外传", () => {
  assert.match(css, /\.msc-notebook-modal \{[^}]*overscroll-behavior: contain/);
});
