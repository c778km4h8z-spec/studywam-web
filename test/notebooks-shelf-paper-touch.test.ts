import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const css = readFileSync(new URL("../src/notebooks/notebooks.css", import.meta.url), "utf8");

test("笔记本书架间距与按下态", () => {
  assert.match(css, /\.msc-notebook-cover-open:not\(:disabled\):active[\s\S]*?scale\(var\(--press-scale-soft\)\)/);
  assert.match(css, /\.msc-shelf-empty[\s\S]*?padding:\s*32px 28px/);
});
