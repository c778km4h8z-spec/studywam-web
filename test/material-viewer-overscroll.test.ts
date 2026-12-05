import { assertScrollContained } from "./fixtures/scrollContainment.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const css = readFileSync(new URL("../src/notebookStudy/notebookMaterials.css", import.meta.url), "utf8");

test("资料阅读弹层内部滚动隔离过度滚动", () => {
  assert.match(css, /\.msc-material-viewer \{[\s\S]*?overscroll-behavior: contain;/);
  assertScrollContained(css, ".msc-material-page");
});
