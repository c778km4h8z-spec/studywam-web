import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const css = readFileSync(new URL("../src/pwa/pwa.css", import.meta.url), "utf8");

test("PWA 安装提示间距与按下态", () => {
  assert.match(css, /PWA 安装提示：间距、按下态、空态/);
  assert.match(css, /\.pwa-install-banner[\s\S]*?gap:\s*12px/);
  assert.match(css, /:not\(:disabled\):active[\s\S]*?scale\(var\(--press-scale\)\)/);
});
