import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const html = readFileSync(new URL("../index.html", import.meta.url), "utf8");

test("viewport meta 声明 overlays-content 并附说明注释", () => {
  assert.match(html, /interactive-widget=overlays-content/);
  assert.match(html, /keyboardViewport\.ts/);
});
