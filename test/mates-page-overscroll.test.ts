import { assertScrollContained } from "./fixtures/scrollContainment.ts";
import test from "node:test";
import { readFileSync } from "node:fs";

const css = readFileSync(new URL("../src/teammates/teammatesPage.css", import.meta.url), "utf8");

test("同学页列表与编辑器滚动链不外传", () => {
  assertScrollContained(css, ".msc-mates-list");
  assertScrollContained(css, ".msc-mates-editor");
});
