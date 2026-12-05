import { assertScrollContained } from "./fixtures/scrollContainment.ts";
import test from "node:test";
import { readFileSync } from "node:fs";

const css = readFileSync(new URL("../src/teammates/teammates.css", import.meta.url), "utf8");

test("队友「更多」面板滚到底不外传滚动链", () => {
  assertScrollContained(css, ".msc-teammates-more-panel");
});
