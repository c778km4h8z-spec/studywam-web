import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const css = readFileSync(new URL("../src/solve/paperBatch.css", import.meta.url), "utf8");

test("批量检查结果顶栏预留缩略图行高，避免照片条加载时整页跳动", () => {
  assert.match(css, /\.paper-batch-header\s*\{[\s\S]*?min-height:\s*var\(--strip-compact-row-min-height/);
});
