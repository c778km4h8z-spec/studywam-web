import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { readRecording, replayLearningEval } from "../scripts/prompt-eval/learningEngine.ts";
import { buildReport, compareReports, markdownComparison, markdownReport } from "../scripts/prompt-eval/learningReport.ts";

const examples = new URL("../docs/verification/t1/examples/", import.meta.url);
const read = (path: string) => readFileSync(new URL(path, examples), "utf8");

for (const version of ["before", "after"] as const) test(`committed ${version} recording exactly regenerates JSON and both language reports with fetch forbidden`, async () => {
  const previous = globalThis.fetch;
  globalThis.fetch = async () => { throw new Error("Network must never run in deliverable replay"); };
  try {
    const recording = readRecording(new URL(`${version}/recording/`, examples).pathname);
    assert.equal(recording.manifest.provenance, "handwritten-fixture");
    const results = await replayLearningEval(recording);
    const report = buildReport(recording.manifest, results, recording.calls);
    assert.deepEqual(JSON.parse(read(`${version}/report.json`)), report);
    assert.equal(report.usefulness.useful, false);
    assert.equal(report.results.length, 18);
    for (const locale of ["zh", "en"] as const) assert.equal(read(`${version}/report-${locale}.md`), markdownReport(report, locale));
  } finally { globalThis.fetch = previous; }
});

test("committed comparison exactly regenerates its JSON and both language reports", () => {
  const before = JSON.parse(read("before/report.json"));
  const after = JSON.parse(read("after/report.json"));
  const comparison = compareReports(before, after);
  assert.deepEqual(JSON.parse(read("comparison.json")), comparison);
  assert.equal(comparison.fixtureOnly, true);
  for (const locale of ["zh", "en"] as const) assert.equal(read(`comparison-${locale}.md`), markdownComparison(comparison, locale));
});
