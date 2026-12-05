import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

// Folding swaps the text for a shorter preview (shared/messageFold.ts); it never clips the box.
// A height cap or hidden overflow on the body cuts off any message taller than the cap — the
// regression of #480, where replies longer than one screen lost their ending with no way to see it.
const css = readFileSync(new URL("../src/ui/messageFold.css", import.meta.url), "utf8")
  .replace(/\/\*[\s\S]*?\*\//g, "");

test("message fold never clips the message box", () => {
  assert.doesNotMatch(css, /max-height\s*:/);
  assert.doesNotMatch(css, /(?<![\w-])height\s*:/);
  assert.doesNotMatch(css, /overflow(?:-y|-block)?\s*:\s*(?:hidden|clip)/);
});
