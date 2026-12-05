import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const voiceButton = readFileSync(new URL("../src/VoiceInputButton.tsx", import.meta.url), "utf8");
const theme = readFileSync(new URL("../src/msc-theme.css", import.meta.url), "utf8");

test("录音中脉冲尊重减弱动效开关", () => {
  assert.match(voiceButton, /prefersReducedMotion/);
  assert.match(voiceButton, /is-listening-pulse/);
  assert.match(
    theme,
    /\.msc-voice-input-button\.is-listening-pulse[\s\S]*?animation:\s*msc-skeleton-pulse/,
  );
  assert.match(
    theme,
    /@media \(prefers-reduced-motion: reduce\)[\s\S]*?\.msc-voice-input-button\.is-listening-pulse[\s\S]*?animation:\s*none/,
  );
  assert.match(
    theme,
    /:root\[data-motion="reduce"\][\s\S]*?\.msc-voice-input-button\.is-listening-pulse[\s\S]*?animation:\s*none/,
  );
});
