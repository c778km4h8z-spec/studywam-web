import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const page = readFileSync(new URL("../src/teammates/TeammatesPage.tsx", import.meta.url), "utf8");

test("侧栏预览刷新保留会话列表 scrollTop", () => {
  assert.match(page, /matesListRef/);
  assert.match(page, /applyPreviews[\s\S]*?list\.scrollTop = scrollTop/);
  assert.match(page, /ref=\{matesListRef\}[\s\S]*?msc-mates-list/);
});
