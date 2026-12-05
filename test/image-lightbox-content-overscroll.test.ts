import { assertScrollContained } from "./fixtures/scrollContainment.ts";
import test from "node:test";
import { readFileSync } from "node:fs";

const css = readFileSync(new URL("../src/msc-theme.css", import.meta.url), "utf8");

test("图片灯箱内容区滚动链不外传", () => {
  assertScrollContained(css, ".msc-image-lightbox-content");
});
