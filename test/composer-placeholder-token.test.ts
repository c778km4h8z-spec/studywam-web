import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const paperSolve = readFileSync(new URL("../src/paper-solve.css", import.meta.url), "utf8");

test("做题页 composer 占位符统一用 --ink-faint", () => {
  const placeholders = paperSolve.match(/::placeholder\s*\{[^}]+\}/g) ?? [];
  assert.ok(placeholders.length >= 2, "应覆盖主页与对话 composer 占位符");
  for (const block of placeholders) {
    assert.match(block, /color:\s*var\(--ink-faint\)/);
    assert.doesNotMatch(block, /pencil-text/);
  }
});
