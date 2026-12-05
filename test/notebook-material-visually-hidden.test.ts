import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const panel = readFileSync(new URL("../src/notebookStudy/NotebookMaterialPanel.tsx", import.meta.url), "utf8");

test("笔记本添加资料用 msc-visually-hidden 文件框", () => {
  assert.match(panel, /activateHiddenFileInput/);
  assert.match(panel, /className="msc-visually-hidden"/);
  assert.doesNotMatch(panel, /\bhidden\b type="file"/);
  assert.doesNotMatch(panel, /fileInput\.current\?\.click\(\)/);
});
