import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const css = readFileSync(new URL("../src/flashcards/flashcards.css", import.meta.url), "utf8");

test("闪卡正反面间距与按下态", () => {
  assert.match(css, /\.msc-flashcard-answer[\s\S]*?border-top:\s*1px solid var\(--rule\)/);
  assert.match(css, /\.msc-flashcard-actions \.msc-btn:not\(:disabled\):active[\s\S]*?scale\(var\(--press-scale\)\)/);
});
