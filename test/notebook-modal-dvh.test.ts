import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const css = readFileSync(new URL("../src/notebooks/notebooks.css", import.meta.url), "utf8");

test("笔记本弹层最高高度按 dvh 计算", () => {
  assert.match(css, /\.msc-notebook-modal \{[\s\S]*?max-height:\s*min\(720px,\s*calc\(100dvh - 40px\)\)/);
  assert.match(css, /max-height:\s*88dvh/);
  assert.doesNotMatch(css, /\.msc-notebook-modal[\s\S]*?100vh - 40px/);
  assert.doesNotMatch(css, /max-height:\s*88vh;/);
});
