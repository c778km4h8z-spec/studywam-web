import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const css = readFileSync(new URL("../src/help/onboarding.css", import.meta.url), "utf8");

test("新手引导间距与按下态", () => {
  assert.match(css, /\.help-onboarding-step[\s\S]*?padding:\s*28px/);
  assert.match(css, /\.help-onboarding-dialog \.msc-btn:not\(:disabled\):active[\s\S]*?scale\(var\(--press-scale\)\)/);
});
