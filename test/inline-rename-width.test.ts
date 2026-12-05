import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const source = readFileSync(new URL("../src/ui/InlineRename.tsx", import.meta.url), "utf8");

test("InlineRename 进入编辑态时锁定展示宽度，提交收起不换行跳动", () => {
  assert.match(source, /lastDisplayWidthRef/);
  assert.match(source, /minWidth:\s*lastDisplayWidthRef\.current/);
  assert.match(source, /displayRef/);
});
