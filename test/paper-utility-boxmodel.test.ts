import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const css = readFileSync(new URL("../src/paper-utility.css", import.meta.url), "utf8");

test("utility 页 hover/active 不改变边框盒宽度", () => {
  assert.match(css, /\.paper-utility-page \.subscription-card \{ border: 1\.8px solid var\(--rule\); \}/);
  assert.match(css, /:active:not\(:disabled\) \{\s*border-width: 1\.8px;/);
  assert.match(css, /@media \(hover: hover\) \{[^{}]*:hover:not\(:disabled\) \{\s*border-width: 1\.8px;/);
});
