import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const css = readFileSync(new URL("../src/ui/diagramCard.css", import.meta.url), "utf8");

test("示意图卡有固定最小高度", () => {
  const rule = css.match(/\.msc-diagram\s*\{([\s\S]*?)\}/)?.[1] ?? "";
  assert.match(rule, /min-height:\s*120px/);
});
