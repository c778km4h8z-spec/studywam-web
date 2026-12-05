import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const css = readFileSync(new URL("../src/notebookStudy/notebookMaterials.css", import.meta.url), "utf8");

test("资料删除确认不撑破列表行", () => {
  const rule = css.match(/\.msc-material-remove \{[^}]+\}/)![0];
  assert.doesNotMatch(rule, /width: 100%/);
  assert.match(rule, /position: absolute;/);
});
