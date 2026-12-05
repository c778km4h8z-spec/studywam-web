import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const css = readFileSync(new URL("../src/images/studyImageUpload.css", import.meta.url), "utf8");

test("图片上传重试按钮按下缩放", () => {
  assert.match(css, /\.msc-study-image-status \.msc-study-image-retry:active \{ transform: scale\(var\(--press-scale\)\); \}/);
});
