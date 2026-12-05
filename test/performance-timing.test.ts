import test from "node:test";
import assert from "node:assert/strict";
import { createStudyTiming, type StudyTimingEvent } from "../shared/studyTiming.ts";
import { createTimingBuffer, timeStudySave, browserStudyTiming } from "../src/ai/studyTiming.ts";
import { currentStudyTiming, withRequestBodyTiming } from "../cloudflare/compat/_lib/study-timing.ts";
import { parseTimingInput, extractTimingEvents, percentile, summarizeTiming } from "../scripts/perf/summarize-timing.ts";
const id = "11111111-1111-4111-8111-111111111111";
const job = "22222222-2222-4222-8222-222222222222";

test("E8 stages cover pre-send work, forked calls retain origin, failed saves never complete", async () => {
  let now = 10;
  const events: StudyTimingEvent[] = [];
  const t = createStudyTiming({ requestId: id, runtime: "browser", clock: () => now, sink: e => events.push(e) });
  t.mark("send_click"); now += 240; t.mark("context_ready"); now += 100; t.mark("extraction_complete");
  const child = t.fork(); now += 200; child.mark("first_answer_received");
  await assert.rejects(timeStudySave(child, async () => { throw new Error("save failed"); }));
  await timeStudySave(child, async () => false);
  assert.equal(events.some(e => e.stage === "save_complete"), false);
  await timeStudySave(child, async () => { now += 60; return true; });
  assert.equal(events.find(e => e.stage === "context_ready")?.elapsedMs, 240);
  assert.equal(events.find(e => e.stage === "first_answer_received")?.elapsedMs, 540);
  assert.equal(events.find(e => e.stage === "save_complete")?.elapsedMs, 600);
  assert.equal(events.filter(e => e.stage === "send_click").length, 2);
});

test("E8 buffer keeps only 500 safe events and export is a detached JSON snapshot", () => {
  const buffer = createTimingBuffer();
  const t = createStudyTiming({ runtime: "browser", sink: e => buffer.push(Object.assign(e, { content: "private", userId: "private", image: "private" })) });
  for (let i = 0; i < 510; i++) t.requestAttempt(i);
  const output = buffer.export();
  const parsed = JSON.parse(output);
  assert.equal(parsed.length, 500); assert.equal(parsed[0].payloadBytes, 10);
  assert.doesNotMatch(output, /private|content|userId|image/);
  parsed.pop(); assert.equal(JSON.parse(buffer.export()).length, 500);
  buffer.clear(); assert.deepEqual(JSON.parse(buffer.export()), []);
  assert.equal(browserStudyTiming(), undefined);
});

test("E8 request body measurement includes asynchronous read and preserves Queue identity", async () => {
  const events: StudyTimingEvent[] = []; const log = console.log;
  console.log = value => events.push(JSON.parse(value));
  try {
    const request = new Request("https://local.invalid", { method: "POST", headers: { "x-study-request-id": id }, body: JSON.stringify({ jobId: job, secret: "private" }) });
    const result = await withRequestBodyTiming(request, true, async body => {
      assert.equal(JSON.parse(body).secret, "private");
      assert.equal(currentStudyTiming()?.requestId, job);
      currentStudyTiming()?.mark("provider_start");
      return 42;
    });
    assert.equal(result, 42);
    assert.equal(events[0].stage, "request_body_read");
    assert.equal(events[0].requestId, job);
    assert.ok(events[0].durationMs! >= 0);
    assert.equal(events[0].spanId, events[1].spanId);
    assert.doesNotMatch(JSON.stringify(events), /private|secret/);
    assert.equal(currentStudyTiming(), undefined);
  } finally { console.log = log; }
});

test("E8 summarize parses Wrangler streams, correlates adopted IDs and never crosses clocks", () => {
  let now = 0; const events: StudyTimingEvent[] = [];
  const t = createStudyTiming({ requestId: id, runtime: "browser", clock: () => now, sink: e => events.push(e) });
  t.mark("send_click"); now = 100; t.mark("context_ready"); t.identify(job); t.requestAttempt(1234); t.requestAttempt(1234);
  now = 500; t.mark("first_answer_received"); now = 550; t.mark("first_visible_frame"); now = 900; t.mark("response_complete"); now = 1000; t.mark("save_complete");
  const server = { ...events[0], spanId: id, runtime: "cloudflare", stage: "request_body_read", elapsedMs: 9000000, durationMs: 31, requestId: job };
  const tail = { logs: [{ message: [JSON.stringify(server)] }], request: { headers: { secret: "private" } } };
  const parsed = extractTimingEvents(parseTimingInput(`${JSON.stringify(events, null, 2)}\n${JSON.stringify(tail, null, 2)}\n`));
  const report = summarizeTiming(parsed, [{ requestId: job, scenario: "单图" }]);
  assert.match(report, /单图 \| 到首字 ms \| 1 \| 500.0 \| 500.0/);
  assert.match(report, /cloudflare\/request_body_read ms \| 1 \| 31.0 \| 31.0/);
  assert.match(report, /重试次数 \| 1 \| 1.0 \| 1.0/);
  assert.match(report, /载荷 bytes \| 1 \| 1234.0 \| 1234.0/);
  assert.doesNotMatch(report, /9000000|private|secret/);
  assert.equal(percentile([10, 20, 30, 40], .5), 20);
  assert.equal(percentile(Array.from({ length: 100 }, (_, i) => i + 1), .95), 95);
  assert.equal(percentile([], .95), undefined);
  assert.throws(() => parseTimingInput('{"logs": ['));
  assert.match(summarizeTiming([events.at(-1)!]), /到首字 ms \| 0 \| — \| —/);
});


test("E8 browser export is available after opt-in, detached and clearable", () => {
  const storage = Object.getOwnPropertyDescriptor(globalThis, "sessionStorage");
  const win = Object.getOwnPropertyDescriptor(globalThis, "window");
  const debug = console.debug;
  const host: { __studywamTimingExport?: () => StudyTimingEvent[]; __studywamTimingClear?: () => void } = {};
  Object.defineProperty(globalThis, "window", { configurable: true, value: host });
  Object.defineProperty(globalThis, "sessionStorage", { configurable: true, value: { getItem: () => "1" } });
  console.debug = () => {};
  try {
    const t = browserStudyTiming();
    assert.deepEqual(host.__studywamTimingExport?.(), []);
    t?.mark("send_click");
    const snapshot = host.__studywamTimingExport!(); snapshot.pop();
    assert.equal(host.__studywamTimingExport!().length, 1);
    host.__studywamTimingClear!();
    assert.deepEqual(host.__studywamTimingExport!(), []);
  } finally {
    console.debug = debug;
    if (storage) Object.defineProperty(globalThis, "sessionStorage", storage); else Reflect.deleteProperty(globalThis, "sessionStorage");
    if (win) Object.defineProperty(globalThis, "window", win); else Reflect.deleteProperty(globalThis, "window");
  }
});
