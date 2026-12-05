import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const css = readFileSync(new URL("../src/notebookStudy/notebookMessageMaterial.css", import.meta.url), "utf8");

test("消息存图预览固定盒高", () => {
  assert.match(css, /\.msc-message-material-previews img \{[\s\S]*?height: 220px;/);
  assert.match(css, /width: min\(180px,55vw\);/);
});
