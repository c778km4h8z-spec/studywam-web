import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const css = readFileSync(new URL("../src/backup/newDevicePrompt.css", import.meta.url), "utf8");

test("新设备提示间距与按下态", () => {
  assert.match(css, /新设备提示：间距、按下态、空态/);
  assert.match(css, /\.msc-new-device-prompt[\s\S]*?padding:\s*16px 18px/);
  assert.match(css, /\.msc-new-device-actions \.msc-btn:not\(:disabled\):active[\s\S]*?scale\(var\(--press-scale\)\)/);
});
