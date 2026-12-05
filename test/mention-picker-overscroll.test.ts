import { assertScrollContained } from "./fixtures/scrollContainment.ts";
import test from "node:test";
import { readFileSync } from "node:fs";

const css = readFileSync(new URL("../src/teammates/teammates.css", import.meta.url), "utf8");

test("@ 提及列表滚动链不外传", () => {
  assertScrollContained(css, ".msc-mention-picker");
});
