import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const tsx = readFileSync(new URL("../src/ui/Pagination.tsx", import.meta.url), "utf8");
const msc = readFileSync(new URL("../src/msc-theme.css", import.meta.url), "utf8");

test("分页控件数字用等宽数字", () => {
  assert.match(tsx, /msc-pagination-tabular/);
  assert.match(msc, /\.msc-pagination-tabular[\s\S]*?font-variant-numeric:\s*tabular-nums/);
  assert.match(msc, /\.msc-pagination-input[\s\S]*?font-variant-numeric:\s*tabular-nums/);
});
