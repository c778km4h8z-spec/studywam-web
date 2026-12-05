import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const css = readFileSync(new URL("../src/teammates/teammates.css", import.meta.url), "utf8");

test("队友页底栏使用键盘合成 bottom pad", () => {
  assert.match(css, /\.msc-teammates-foot \{[\s\S]*padding-bottom: max\(8px, var\(--msc-composer-bottom-pad/);
});
