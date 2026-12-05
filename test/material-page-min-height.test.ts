import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const css = readFileSync(new URL("../src/notebookStudy/notebookMaterials.css", import.meta.url), "utf8");

test("有图资料页仅用 min-height 占位、不用 aspect-ratio", () => {
  assert.match(css, /\.msc-material-page:has\(canvas, img\) \{ min-height: min\(240px, 42vh\); \}/);
  assert.doesNotMatch(css, /aspect-ratio/);
});
