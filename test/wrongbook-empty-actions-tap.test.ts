import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const css = readFileSync(new URL("../src/desktop-shell.css", import.meta.url), "utf8");

test("错题本列表顶栏按钮满足触摸命中高度", () => {
  assert.match(
    css,
    /\.msc-wrongbook-list-heading \.community-actions \.msc-btn[\s\S]*?min-height:\s*var\(--tap\)/,
  );
});
