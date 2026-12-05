import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const hook = readFileSync(new URL("../src/ui/useAutosizeTextarea.ts", import.meta.url), "utf8");
const paperSolve = readFileSync(new URL("../src/paper-solve.css", import.meta.url), "utf8");

test("自动增高在达到 max-height 后封顶，并在框内滚动", () => {
  assert.match(hook, /Math\.min\(next, cap\)/);
  assert.match(paperSolve, /\.paper-solve-page \.msc-composer-input[\s\S]*?max-height:\s*var\(--composer-max-height\)/);
  assert.match(paperSolve, /\.paper-solve-page \.msc-composer-input[\s\S]*?overflow-y:\s*auto/);
});
