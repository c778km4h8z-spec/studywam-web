import { assertScrollContained } from "./fixtures/scrollContainment.ts";
import test from "node:test";
import { readFileSync } from "node:fs";

const css = readFileSync(new URL("../src/replyQuote/replyQuote.css", import.meta.url), "utf8");

test("回复引用正文滚动链不外传", () => {
  assertScrollContained(css, ".msc-reply-quote-text");
});
