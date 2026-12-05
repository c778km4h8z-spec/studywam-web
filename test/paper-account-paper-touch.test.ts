import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const css = readFileSync(new URL("../src/account/paperAccount.css", import.meta.url), "utf8");

test("账号纸面间距与按下态", () => {
  assert.match(css, /账号纸面表单：间距、按下态、空态/);
  assert.match(css, /scale\(var\(--press-scale\)\)/);
  assert.match(css, /\.my-card[\s\S]*?padding:\s*26px/);
});
