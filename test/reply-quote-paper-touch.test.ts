import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const css = readFileSync(new URL("../src/replyQuote/replyQuote.css", import.meta.url), "utf8");

test("引用条间距与按下态", () => {
  assert.match(css, /引用条：间距、按下态、空态/);
  assert.match(css, /\.msc-reply-quote-preview[\s\S]*?padding:\s*8px 14px 12px/);
  assert.match(css, /:not\(:disabled\):active[\s\S]*?scale\(var\(--press-scale-soft\)\)/);
});


test("极窄且矮的讲题页让反馈 viewport 随整页展开，不裁掉反馈内容", () => {
  const shortViewportRules = css.split("@media (max-width: 319px) and (max-height: 520px) {")[1]?.split("/* 引用条：")[0];
  assert.ok(shortViewportRules, "保留极窄且矮屏的专用媒体查询");
  assert.match(shortViewportRules, /\.msc-explain-page > \.msc-explain-feedback-stage > \.msc-conversation-viewport\s*\{\s*flex: 0 0 auto;\s*overflow: visible;\s*\}/);
  assert.match(shortViewportRules, /\.msc-explain-page \.msc-feedback-scroll\s*\{\s*flex: 0 0 auto;\s*overflow: visible;\s*\}/);
});
