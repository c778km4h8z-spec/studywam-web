import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const css = readFileSync(new URL("../src/teammates/botProfiles.css", import.meta.url), "utf8");

test("队友人设表单聚焦描边与过渡", () => {
  assert.match(
    css,
    /\.msc-bot-profile-field input, \.msc-bot-profile-field textarea \{[\s\S]*?transition: border-color var\(--dur-fast\) var\(--ease\), outline-color var\(--dur-fast\) var\(--ease\);/,
  );
  assert.match(
    css,
    /\.msc-bot-profile-field input:focus-visible,\s*\n\.msc-bot-profile-field textarea:focus-visible \{ outline: var\(--focus\); outline-offset: var\(--focus-offset\); border-color: var\(--edge\); \}/,
  );
});
