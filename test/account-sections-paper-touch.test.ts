import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const css = readFileSync(new URL("../src/account/account.css", import.meta.url), "utf8");

test("账号页分组间距与按下态", () => {
  assert.match(css, /\.my-section[\s\S]*?padding:\s*20px/);
  assert.match(css, /\.my-link-row[\s\S]*?scale\(var\(--press-scale\)\)|\.my-page[\s\S]*?:not\(:disabled\):active[\s\S]*?scale\(var\(--press-scale\)\)/);
});
