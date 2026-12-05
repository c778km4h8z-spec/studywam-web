import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const source = readFileSync(new URL("../src/notebookStudy/NotebookMessageMaterialButton.tsx", import.meta.url), "utf8");

test("消息存图选本地文件用 msc-visually-hidden", () => {
  assert.match(source, /activateHiddenFileInput/);
  assert.match(source, /className="msc-visually-hidden"/);
  assert.doesNotMatch(source, /fileInput\.current\?\.click\(\)/);
});
