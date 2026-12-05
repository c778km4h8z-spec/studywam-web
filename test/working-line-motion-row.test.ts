import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const transcript = readFileSync(new URL("../src/ui/WorkingLineTranscript.tsx", import.meta.url), "utf8");
const theme = readFileSync(new URL("../src/theme.css", import.meta.url), "utf8");
const motionRow = readFileSync(new URL("../src/ui/MotionRow.tsx", import.meta.url), "utf8");

test("WorkingLine 等待行用 MotionRow 缓出高度，不再瞬时撑开转录", () => {
  assert.match(transcript, /import MotionRow from "\.\/MotionRow\.tsx"/);
  assert.match(transcript, /const pendingPresence = usePresence\(waiting\.present\)/);
  assert.match(transcript, /<MotionRow present=\{waiting\.present\} className="is-line-height">/);
  assert.doesNotMatch(transcript, /import Presence.*MotionListItem/);
});

test("Working Line 的 MotionRow 高度过渡使用共享时长", () => {
  assert.match(theme, /\.msc-working-line \.msc-motion-row\.is-line-height:not\(\.is-leaving\)[\s\S]*?height: var\(--motion-row-height\)/);
  assert.match(theme, /\.msc-working-line \.msc-motion-row\.is-line-height:not\(\.is-leaving\)[\s\S]*?transition: height var\(--dur\)/);
  assert.match(theme, /@keyframes msc-row-in[\s\S]*?height: var\(--motion-row-height\)/);
  assert.match(motionRow, /className\?:string/);
});
