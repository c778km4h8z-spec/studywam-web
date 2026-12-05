import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const css = readFileSync(new URL("../src/images/studyImageUpload.css", import.meta.url), "utf8");

test("图片上传状态标签有内边距", () => {
  assert.match(css, /\.msc-study-image-label \{[\s\S]*?padding: 4px 8px;/);
});
