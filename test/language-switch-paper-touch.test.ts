import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const css = readFileSync(new URL("../src/i18n/languageSwitch.css", import.meta.url), "utf8");

test("语言切换控件间距与按下态", () => {
  assert.match(css, /语言切换：间距、按下态、空态/);
  assert.match(css, /\.paper-language-switch[\s\S]*?gap:\s*6px/);
  assert.match(css, /\.paper-language-option:not\(:disabled\):active[\s\S]*?scale\(var\(--press-scale\)\)/);
});
