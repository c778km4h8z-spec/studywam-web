import { assertScrollContained } from "./fixtures/scrollContainment.ts";
import test from "node:test";
import { readFileSync } from "node:fs";

const css = readFileSync(new URL("../src/report/report.css", import.meta.url), "utf8");

test("报告洞察条目列表滚动链不外传", () => {
  assertScrollContained(css, ".max-insights-entry-list");
});
