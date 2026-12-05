import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const paperSolveCss = readFileSync(new URL("../src/paper-solve.css", import.meta.url), "utf8");
const voiceButton = readFileSync(new URL("../src/VoiceInputButton.tsx", import.meta.url), "utf8");

test("composer 图片钮与语音钮共用按压缩放与底色反馈", () => {
  const block =
    ".msc-app .msc-composer .msc-chat-composer-row .msc-chat-image-button:not(:disabled):active";
  assert.match(paperSolveCss, new RegExp(block.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "[\\s\\S]*?transform:\\s*scale\\(var\\(--press-scale\\)\\)"));
  assert.match(
    paperSolveCss,
    /\.msc-voice-input-button:not\(:disabled\):active[\s\S]*?transform:\s*scale\(var\(--press-scale\)\)/,
  );
  assert.match(
    paperSolveCss,
    /\.msc-voice-input-button:not\(:disabled\):active[\s\S]*?background:\s*color-mix\(in oklab, var\(--ink\) 10%/,
  );
});

test("语音按钮仍挂 ghost 小按钮与 msc-voice-input-button 类", () => {
  assert.match(voiceButton, /className=\{`msc-btn msc-btn-ghost msc-btn-sm msc-voice-input-button/);
});
