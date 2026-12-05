import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const source = readFileSync(new URL("../src/explain/ExplainPage.tsx", import.meta.url), "utf8");

test("讲题追问框聚焦不再 scrollIntoView", () => {
  assert.match(source, /followUpInputRef\.current\?\.focus\(\{ preventScroll: true \}\)/);
  assert.doesNotMatch(source, /followUpInputRef\.current\?\.scrollIntoView/);
});
