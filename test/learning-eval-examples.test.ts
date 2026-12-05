import test from "node:test";
import assert from "node:assert/strict";
import { handwrittenRecording } from "../scripts/prompt-eval/fixtures/handwritten.ts";
import { replayLearningEval } from "../scripts/prompt-eval/learningEngine.ts";
import { buildReport, compareReports, markdownReport } from "../scripts/prompt-eval/learningReport.ts";
// Include standalone entrypoints in the normal test TypeScript dependency graph.
// Type-only imports never execute either CLI during verification.
import type {} from "../scripts/prompt-eval/learningRun.ts";
import type {} from "../scripts/prompt-eval/learningExample.ts";

test("handwritten example replays all three subjects and levels without a model request", async () => {
  const previous = globalThis.fetch;
  let attempted = 0;
  globalThis.fetch = async () => { attempted++; throw new Error("Network forbidden in example test"); };
  try {
    const recording = await handwrittenRecording();
    const results = await replayLearningEval(recording);
    const report = buildReport(recording.manifest, results, recording.calls);
    assert.equal(results.length, 18);
    assert.equal(recording.calls.length, 90);
    assert.equal(report.coverage.complete, true);
    assert.equal(report.summary.overall.studywam.transfer.numerator, 7);
    assert.equal(report.summary.overall.baseline.transfer.numerator, 4);
    assert.equal(report.usefulness.useful, false);
    assert.equal(report.usefulness.reason, "fixture-not-evidence");
    assert.equal(report.recording.inputTokens, 0);
    assert.equal(attempted, 0);
    assert.match(markdownReport(report, "zh"), /手写夹具/);
    assert.match(markdownReport(report, "en"), /fixture/i);
    for (const result of report.worstStudywam) {
      const md = markdownReport(report, "zh");
      assert.ok(md.includes(result.transcript.at(-1)!.response.utterance));
      assert.ok(md.includes(result.transfer.response.utterance));
    }
  } finally { globalThis.fetch = previous; }
});

test("example comparison recomputes paired outcomes rather than trusting summary fields", async () => {
  const [left, right] = await Promise.all([handwrittenRecording("before"), handwrittenRecording("after")]);
  const [leftResults, rightResults] = await Promise.all([replayLearningEval(left), replayLearningEval(right)]);
  const before = buildReport(left.manifest, leftResults, left.calls);
  const after = buildReport(right.manifest, rightResults, right.calls);
  before.summary.overall.studywam.transfer.rate = 1;
  const comparison = compareReports(before, after);
  assert.equal(comparison.fixtureOnly, true);
  assert.equal(comparison.summary.overall.before.studywam.transfer.numerator, 3);
  assert.equal(comparison.summary.overall.after.studywam.transfer.numerator, 7);
  assert.ok(Math.abs(comparison.summary.overall.delta.studywam.transfer! - 4 / 9) < 1e-10);
});
