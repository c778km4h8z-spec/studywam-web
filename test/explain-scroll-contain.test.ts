import test from "node:test";
import { assertScrollContained } from "./fixtures/scrollContainment.ts";
import { readFileSync } from "node:fs";

const css = readFileSync(new URL("../src/explain/contextualExplain.css", import.meta.url), "utf8");

test("讲题内部滚动区隔离过度滚动", () => {
  const blocks = [
    ".msc-explain-context-reference > div",
    ".msc-explain-annotated-source",
    ".msc-explain-math-preview > div",
    ".msc-explain-annotation-list",
    ".msc-explain-revision pre",
  ];
  for (const sel of blocks) {
    assertScrollContained(css, sel);
  }
});
