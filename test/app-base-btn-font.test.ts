import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const base = readFileSync(new URL("../src/app-base.css", import.meta.url), "utf8");

test("base 层按钮继承手写字体族与字重", () => {
  const btn = base.match(/\.msc-btn\s*\{([\s\S]*?)\n\s+\}/)?.[1] ?? "";
  assert.match(btn, /font-family:\s*inherit/);
  assert.match(btn, /font-weight:\s*inherit/);
});
