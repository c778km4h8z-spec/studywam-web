import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const css = readFileSync(new URL("../src/focus.css", import.meta.url), "utf8");

test("pure taps suppress stray focus ring but keyboard keeps :focus-visible", () => {
  assert.match(css, /:focus:not\(:focus-visible\)\s*\{[^}]*outline:\s*none/);
  assert.match(css, /:focus-visible\s*\{[\s\S]*?outline:\s*var\(--focus\)/);
  assert.match(css, /@media not \(any-pointer: fine\)[\s\S]*:focus-visible\s*\{[^}]*outline:\s*none/);
});
