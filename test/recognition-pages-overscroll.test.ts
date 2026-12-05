import { assertScrollContained } from "./fixtures/scrollContainment.ts";
import test from "node:test";
import { readFileSync } from "node:fs";

const css = readFileSync(new URL("../src/notebookStudy/notebookMaterialRecognition.css", import.meta.url), "utf8");

test("资料识别页码区滚动链不外传", () => {
  assertScrollContained(css, ".msc-recognition-pages");
});
