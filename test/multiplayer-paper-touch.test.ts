import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const css = readFileSync(new URL("../src/multiplayer/multiplayer.css", import.meta.url), "utf8");

test("联机房间页间距与按下态", () => {
  assert.match(css, /联机房间：间距、按下态、空态/);
  assert.match(css, /\.msc-rooms[\s\S]*?gap:\s*16px/);
  assert.match(css, /:not\(:disabled\):active[\s\S]*?scale\(var\(--press-scale-soft\)\)/);
});
