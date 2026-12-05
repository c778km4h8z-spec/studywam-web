import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const css = readFileSync(new URL("../src/pwa/pwa.css", import.meta.url), "utf8");

test("PWA 安装引导滚动链不外传", () => {
  assert.match(css, /\.pwa-install-guide \{[\s\S]*?overscroll-behavior: contain/);
});
