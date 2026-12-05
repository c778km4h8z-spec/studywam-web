import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const css = readFileSync(new URL("../src/auth/paperAuth.css", import.meta.url), "utf8");

test("安卓下载链接触发按下缩放", () => {
  assert.match(css, /\.swam-android-download__link:active \{ transform: scale\(var\(--press-scale\)\); \}/);
});
