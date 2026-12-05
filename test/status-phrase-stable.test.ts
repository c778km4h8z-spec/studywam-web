import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const source = readFileSync(new URL("../src/ui/StatusPhrase.tsx", import.meta.url), "utf8");

test("状态短句不换行重挂载，避免等待行跳动", () => {
  assert.doesNotMatch(source, /key=\{phrase\}/);
  assert.match(source, /whiteSpace:\s*"nowrap"/);
  assert.match(source, /minHeight:\s*"1\.35em"/);
});
