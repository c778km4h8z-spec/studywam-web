import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const css = readFileSync(new URL("../src/ui/LoadingShimmer.css", import.meta.url), "utf8");

test("对话流里的 context/tools 骨架在收起前预留稳定高度", () => {
  assert.match(css, /\.msc-loading-shimmer\.is-context \.msc-loading-shimmer-shapes[\s\S]*?min-height:/);
  assert.match(css, /\.msc-loading-shimmer\.is-tools \.msc-loading-shimmer-shapes[\s\S]*?min-height:/);
  assert.match(
    css,
    /:is\(\.msc-working-line, \.msc-conversation-column\) \.msc-loading-shimmer\.is-context \.msc-loading-shimmer-shapes[\s\S]*?var\(--msc-first-line-size/,
  );
  assert.match(
    css,
    /:is\(\.msc-working-line, \.msc-conversation-column\) \.msc-loading-shimmer \{[\s\S]*?margin-block:\s*0/,
  );
});
