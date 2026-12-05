import { assertScrollContained } from "./fixtures/scrollContainment.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const css = readFileSync(new URL("../src/ui/diagramCard.css", import.meta.url), "utf8");

test("示意图灯箱内容滚动链不外传", () => {
  assertScrollContained(css, ".msc-diagram-modal-content");
  assert.match(css, /\.msc-diagram-modal-content \{ overflow:auto;/);
});
