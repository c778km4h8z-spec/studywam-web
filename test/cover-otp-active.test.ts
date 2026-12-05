import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const css = readFileSync(new URL("../src/auth/cover.css", import.meta.url), "utf8");

test("验证码操作按钮有按下缩放", () => {
  assert.match(css, /\.swam-otp-actions button:not\(:disabled\):active \{ transform: scale\(var\(--press-scale\)\); \}/);
});
