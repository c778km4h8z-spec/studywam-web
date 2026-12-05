import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const theme = readFileSync(new URL("../src/theme.css", import.meta.url), "utf8");

test("主题切换时纸面根背景与 body 同步过渡，避免闪白", () => {
  assert.match(
    theme,
    /:root\.msc-theme-changing,\s*:root\.msc-theme-changing body \{[\s\S]*?transition:\s*background-color var\(--dur-slow\)/,
  );
  assert.match(
    theme,
    /:root\.msc-theme-changing \.msc-app,[\s\S]*?transition:\s*background-color var\(--dur-slow\)/,
  );
});
