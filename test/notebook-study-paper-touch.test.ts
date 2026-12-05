import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const css = readFileSync(new URL("../src/notebookStudy/notebookStudy.css", import.meta.url), "utf8");

test("笔记本学习对话间距与按下态", () => {
  assert.match(css, /\.msc-notebook-study-modes[\s\S]*?gap:\s*12px/);
  assert.match(css, /\.msc-notebook-study-mode-actions \.msc-btn:not\(:disabled\):active[\s\S]*?scale\(var\(--press-scale\)\)/);
});
