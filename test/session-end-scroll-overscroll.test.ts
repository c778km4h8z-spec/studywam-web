import { assertScrollContained } from "./fixtures/scrollContainment.ts";
import test from "node:test";
import { readFileSync } from "node:fs";

const css = readFileSync(new URL("../src/solve/sessionEnd.css", import.meta.url), "utf8");

test("回合结束页滚动链不外传", () => {
  assertScrollContained(css, ".msc-session-end-scroll");
});
