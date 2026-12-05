import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const css = readFileSync(new URL("../src/auth/auth.css", import.meta.url), "utf8");

test("登录表单间距与按下态", () => {
  assert.match(css, /登录表单：间距、按下态、空态/);
  assert.match(css, /\.auth-form[\s\S]*?gap:\s*18px/);
  assert.match(css, /\.auth-page[\s\S]*?:not\(:disabled\):active[\s\S]*?scale\(var\(--press-scale\)\)/);
});
