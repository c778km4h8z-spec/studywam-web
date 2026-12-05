import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const css = readFileSync(new URL("../src/teammates/speaker.css", import.meta.url), "utf8");

test("发言徽章间距与按下态", () => {
  assert.match(css, /发言徽章：间距、按下态、空态/);
  assert.match(css, /\.msc-speaker-badge[\s\S]*?width:\s*24px/);
  assert.match(css, /:not\(:disabled\):active[\s\S]*?scale\(var\(--press-scale-soft\)\)/);
});
