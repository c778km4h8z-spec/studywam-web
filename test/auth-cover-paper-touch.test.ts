import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const css = readFileSync(new URL("../src/auth/cover.css", import.meta.url), "utf8");

test("登录封面间距与按下态", () => {
  assert.match(css, /登录封面：间距、按下态、空态/);
  assert.match(css, /\.swam-module[\s\S]*?padding:\s*16px 18px/);
  assert.match(css, /:not\(:disabled\):active[\s\S]*?scale\(var\(--press-scale\)\)/);
});
