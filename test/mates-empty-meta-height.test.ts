import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const css = readFileSync(new URL("../src/teammates/teammatesPage.css", import.meta.url), "utf8");

test("队友列表「还没有」占位与会话行同高", () => {
  assert.match(css, /\.msc-mates-list > \.msc-meta[\s\S]*?min-height:\s*56px/);
});
