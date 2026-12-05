import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const css = readFileSync(new URL("../src/memory/memory.css", import.meta.url), "utf8");

test("记忆页条目间距与按下态", () => {
  assert.match(css, /\.msc-memory-row[\s\S]*?padding:\s*16px 0/);
  assert.match(css, /\.msc-memory-page \.msc-btn:not\(:disabled\):active[\s\S]*?scale\(var\(--press-scale\)\)/);
});
