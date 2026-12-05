import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const slim = readFileSync(new URL("../src/app/phoneSlim.css", import.meta.url), "utf8");

test("slim 老师气泡视图输入条与滚动区同为 12px（含安全区）", () => {
  assert.match(
    slim,
    /is-teacher-bubbles \.msc-conversation-scroll[\s\S]*?padding-left:\s*max\(12px, var\(--msc-safe-left\)\)/,
  );
  assert.match(
    slim,
    /is-teacher-bubbles > \.msc-chat-composer\.msc-composer[\s\S]*?margin-left:\s*max\(12px, var\(--msc-safe-left\)\)/,
  );
});
