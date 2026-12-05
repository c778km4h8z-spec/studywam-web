import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const css = readFileSync(new URL("../src/notebookStudy/notebookMaterialRecognition.css", import.meta.url), "utf8");

test("资料识别进度间距与按下态", () => {
  assert.match(css, /\.msc-recognition-pages[\s\S]*?gap:\s*12px 18px/);
  assert.match(css, /\.msc-material-recognition[\s\S]*?:not\(:disabled\):active[\s\S]*?scale\(var\(--press-scale\)\)/);
});
