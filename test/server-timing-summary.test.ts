import test from "node:test";
import assert from "node:assert/strict";
import { STUDY_TIMING_STAGES, type StudyTimingEvent, type StudyTimingStage } from "../shared/studyTiming.ts";
import { dedupeTimingEvents, extractTimingEvents, parseTimingInput, summarizeServerTiming } from "../scripts/perf/summarize-timing.ts";

const requestId = "11111111-1111-4111-8111-111111111111";
const spanA = "22222222-2222-4222-8222-222222222222";
const spanB = "33333333-3333-4333-8333-333333333333";
const spanJob = "44444444-4444-4444-8444-444444444444";

function event(spanId: string, stage: StudyTimingStage, elapsedMs: number, durationMs?: number, outcome: "ok" | "error" = "ok"): StudyTimingEvent {
  return { kind: "study_timing", version: 1, requestId, spanId, runtime: "cloudflare", stage, elapsedMs, outcome,
    ...(durationMs === undefined ? {} : { durationMs }) };
}

test("E12 stages are appended without renaming existing stages", () => {
  for (const stage of ["verify_token", "auth_get_user", "account_active", "admit_study_answer", "study_access_decision"]) {
    assert.ok((STUDY_TIMING_STAGES as readonly string[]).includes(stage), stage);
  }
  assert.equal(STUDY_TIMING_STAGES[0], "send_click");
  assert.ok((STUDY_TIMING_STAGES as readonly string[]).includes("memory_load"));
});

test("server-only summary reports our preparation time and DeepSeek first-token time per path", () => {
  const events = [
    event(spanA, "require_user", 80, 80),
    event(spanA, "reserve_token_usage", 200, 60),
    event(spanA, "provider_start", 300),
    event(spanA, "provider_first_answer", 1300),
    event(spanA, "provider_stream_complete", 5300),
    event(spanB, "require_user", 100, 100),
    event(spanB, "provider_start", 500),
    event(spanB, "provider_first_answer", 2500),
    event(spanJob, "job_claim", 40, 40),
    event(spanJob, "provider_start", 700),
    // A span that failed before calling the provider has no headline metric.
    event("55555555-5555-4555-8555-555555555555", "require_user", 30, 30, "error"),
    // Browser events never enter the server summary.
    { ...event(spanA, "first_answer_received", 9999), runtime: "browser" as const },
  ];
  const report = summarizeServerTiming(events);
  assert.match(report, /直连 · 我们的准备时间 ms \| 2 \| 300\.0 \| 500\.0 \| 500\.0/);
  assert.match(report, /直连 · DeepSeek 首字时间 ms \| 2 \| 1000\.0 \| 2000\.0 \| 2000\.0/);
  assert.match(report, /直连 · DeepSeek 完整输出 ms \| 1 \| 5000\.0/);
  assert.match(report, /后台任务 · 我们的准备时间 ms \| 1 \| 700\.0/);
  assert.match(report, /后台任务 · DeepSeek 首字时间 ms \| 0 \| — \| — \| —/);
  assert.match(report, /\| require_user \| 2 \| 1 \| 80\.0 \| 100\.0 \| 100\.0 \|/);
  assert.match(report, /\| reserve_token_usage \| 1 \| 0 \| 60\.0/);
  assert.doesNotMatch(report, /9999|first_answer_received/);
});

test("Workers Logs style exports are parsed, deduplicated and request wrappers are ignored", () => {
  const line = event(spanA, "admit_study_answer", 120, 45);
  const exported = {
    events: [
      { $metadata: { id: "a" }, source: line },
      { $metadata: { id: "b" }, source: line },
      { source: { message: JSON.stringify(event(spanA, "verify_token", 3, 2)) } },
      { request: { headers: { authorization: "secret" }, body: JSON.stringify(event(spanB, "require_user", 1, 1)) } },
    ],
  };
  const parsed = extractTimingEvents(parseTimingInput(JSON.stringify(exported)));
  assert.equal(parsed.length, 3);
  const unique = dedupeTimingEvents(parsed);
  assert.deepEqual(unique.map(e => e.stage).sort(), ["admit_study_answer", "verify_token"]);
  const report = summarizeServerTiming(parsed);
  assert.match(report, /\| admit_study_answer \| 1 \| 0 \| 45\.0/);
  assert.doesNotMatch(report, /secret|require_user/);
});
