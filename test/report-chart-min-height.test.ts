import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const css = readFileSync(new URL("../src/report/report.css", import.meta.url), "utf8");

test("报告页柱图 ResponsiveContainer 预留最小高度", () => {
  assert.match(css, /\.paper-report-page \.recharts-responsive-container\s*\{[\s\S]*?min-height:\s*210px/);
});
