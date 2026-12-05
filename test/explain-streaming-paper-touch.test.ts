import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const css = readFileSync(new URL("../src/explain/streamingFeedback.css", import.meta.url), "utf8");

test("讲题流式反馈间距与按下态", () => {
  assert.match(css, /\.msc-explain-stream-scroll[\s\S]*?padding:\s*16px 8px 24px/);
  assert.match(css, /\.msc-session-footer \.msc-btn:not\(:disabled\):active[\s\S]*?scale\(var\(--press-scale\)\)/);
});
