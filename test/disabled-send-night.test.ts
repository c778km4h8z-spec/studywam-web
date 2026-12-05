import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const polish = readFileSync(new URL("../src/paper-polish.css", import.meta.url), "utf8");

test("夜间禁用主按钮虚线框对比度提高", () => {
  assert.match(
    polish,
    /\.msc-app\[data-theme="night"\] \.msc-btn-primary:disabled[\s\S]*?border-color:\s*color-mix/,
  );
  assert.match(
    polish,
    /\.msc-app\[data-theme="night"\] \.msc-btn-primary:disabled[\s\S]*?color:\s*var\(--ink-soft\)/,
  );
});
