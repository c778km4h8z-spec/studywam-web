import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const theme = readFileSync(new URL("../src/msc-theme.css", import.meta.url), "utf8");
const transcript = readFileSync(new URL("../src/ui/WorkingLineTranscript.tsx", import.meta.url), "utf8");
const copy = readFileSync(new URL("../src/copy/conversation.ts", import.meta.url), "utf8");

test("回复未完成提示在流式阶段预留占位", () => {
  assert.match(theme, /\.msc-line-break-note-slot\s*\{[^}]*min-height:\s*3\.35rem/);
  assert.match(copy, /replyIncompleteSlotClass:\s*"msc-line-break-note-slot"/);
  assert.match(transcript, /replyIncompleteSlotClass/);
  assert.match(transcript, /generationStatus === "incomplete" \|\| assistantLive/);
});
