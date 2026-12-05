import test from "node:test";
import assert from "node:assert/strict";
import { createStudyTiming, type StudyTimingEvent } from "../shared/studyTiming.ts";
import { withStudyTiming, currentStudyTiming, timedStudyStage } from "../cloudflare/compat/_lib/study-timing.ts";
import { imageReplyJob } from "../src/ai/imageReplyJob.ts";
import { readStudyApiStream } from "../src/ai/studyApi.ts";
import * as cfProvider from "../cloudflare/api/ai/deepseek-billing.js";
import { rememberImagePreparation, takeImagePreparationDurations } from "../src/images/imagePreparationTiming.ts";
const id = "11111111-1111-4111-8111-111111111111";
const other = "22222222-2222-4222-8222-222222222222";

test("P5 image preparation is linked only to exact sent bytes, reported once, before submission", () => {
  const blob = new Blob(["processed-image"]);
  const cropped = new Blob(["new-version"]);
  const images = [{ blob, base64: "old-version" }, { blob: cropped, base64: "new-version" }];
  rememberImagePreparation(blob, 40);
  rememberImagePreparation(cropped, 73);
  const messages = [{ content: [{ type: "image", source: { type: "base64", data: "new-version" } }] }];
  assert.deepEqual(takeImagePreparationDurations(images, messages), [73]);
  assert.deepEqual(takeImagePreparationDurations(images, messages), []);
  const events: StudyTimingEvent[] = [];
  const timing = createStudyTiming({ requestId: id, runtime: "browser", clock: () => 100, sink: e => events.push(e) });
  timing.preparedImage(73); timing.preparedImage(NaN); timing.preparedImage(-1);
  assert.equal(events.length, 1);
  assert.equal(events[0].durationMs, 73);
  assert.equal(events[0].elapsedMs, 0);
  assert.equal(events[0].durationOrigin, "before_submission");
  assert.doesNotMatch(JSON.stringify(events), /old-version|new-version|processed-image/);
});

test("P5 timings are local-clock, allowlisted, content-free, and never change errors/results", async () => {
  let clock = 100;
  const events: StudyTimingEvent[] = [];
  const t = createStudyTiming({ requestId: id, runtime: "browser", clock: () => clock, sink: e => events.push(e) });
  assert.equal(await t.timed("upload_roundtrip", () => { clock += 37; return "private result"; }), "private result");
  const cause = new Error("private error / api key");
  await assert.rejects(t.timed("poll_roundtrip", () => { clock += 12; throw cause; }), e => e === cause);
  await t.timed("private image/base64", () => "secret");
  t.mark("first_answer_received"); t.mark("first_answer_received");
  assert.deepEqual(events.map(e => [e.stage, e.durationMs, e.outcome]), [
    ["upload_roundtrip", 37, "ok"], ["poll_roundtrip", 12, "error"], ["first_answer_received", undefined, "ok"],
  ]);
  assert.doesNotMatch(JSON.stringify(events), /private|secret|base64|api key/);
  const broken = createStudyTiming({ runtime: "browser", sink: () => { throw Error("sink failed"); } });
  assert.equal(await broken.timed("request", () => 123), 123);
});

test("P5 backend AsyncLocalStorage isolates simultaneous requests and disabled diagnostics", async () => {
  const lines: string[] = []; const log = console.log;
  console.log = (...args) => { lines.push(String(args[0])); };
  try {
    assert.equal(withStudyTiming({}, "cloudflare", false, () => currentStudyTiming()), undefined);
    await Promise.all([id, other].map(requestId => withStudyTiming({ headers: { "x-study-request-id": requestId } }, "cloudflare", true, async () => {
      await new Promise(r => setTimeout(r, requestId === id ? 3 : 1));
      assert.equal(currentStudyTiming()?.requestId, requestId);
      await timedStudyStage("settle_token_usage(attempt 1)", () => 9);
    })));
    assert.equal(currentStudyTiming(), undefined);
    const events = lines.map(s => JSON.parse(s));
    assert.equal(events.length, 2);
    assert.deepEqual(new Set(events.map(e => e.requestId)), new Set([id, other]));
    assert.ok(events.every(e => e.stage === "settle_token_usage"));
    assert.notEqual(events[0].spanId, events[1].spanId);
  } finally { console.log = log; }
});

test("P5 queue wait uses only first-claim database timestamps, never local/server clock subtraction", () => {
  const events: StudyTimingEvent[] = [];
  const timing = createStudyTiming({ runtime: "cloudflare", clock: () => 999999999, sink: e => events.push(e) });
  timing.databaseQueueWait("2026-09-16T00:00:00Z", "2026-09-16T00:00:02Z", 1);
  timing.databaseQueueWait("2026-09-16T00:00:00Z", "2026-09-16T00:00:10Z", 2);
  timing.databaseQueueWait("invalid", "invalid", 1);
  assert.equal(events.length, 1); assert.equal(events[0].durationMs, 2000);
  assert.equal(events[0].clockSource, "database"); assert.equal(events[0].elapsedMs, 0);
});

for (const [runtime, provider] of [["cloudflare", cfProvider]] as const) {
  test(`P5 ${runtime} first-answer timing ignores reasoning/heartbeat/headers`, async () => {
    const log = console.log; const events: StudyTimingEvent[] = [];
    console.log = s => { events.push(JSON.parse(s)); };
    let calls = 0;
    try {
      await withStudyTiming({ headers: { "x-study-request-id": id } }, runtime, true, async () => {
        let push!: ReadableStreamDefaultController<Uint8Array>;
        const body = new ReadableStream<Uint8Array>({ start(c) { push = c; } });
        const send = (data: string) => push.enqueue(new TextEncoder().encode(data));
        const iter = provider.streamDeepSeek([{ role: "user", content: "private problem" }], "system", {
          apiKey: "secret", fetchImpl: async () => { calls++; return new Response(body); },
        });
        const next = iter.next();
        send(': heartbeat\n\ndata: {"choices":[{"delta":{"reasoning_content":"private thinking"}}]}\n\n');
        await new Promise(r => setTimeout(r, 1));
        assert.ok(!events.some(e => e.stage === "provider_first_answer"));
        assert.equal((await next).value?.text, undefined);
        const answer = iter.next();
        send('data: {"choices":[{"delta":{"content":"正文"}}]}\n\n');
        assert.equal((await answer).value?.text, "正文");
        assert.equal(events.filter(e => e.stage === "provider_first_answer").length, 1);
        send('data: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n'); push.close();
        for await (const _delta of iter) { /* drain */ }
      });
      assert.equal(calls, 1);
      assert.ok(events.some(e => e.stage === "provider_stream_complete"));
      assert.doesNotMatch(JSON.stringify(events), /正文|thinking|problem|secret/);
    } finally { console.log = log; }
  });
}

test("P5 browser receives real text before done; malformed EOF never reports complete", async () => {
  const events: StudyTimingEvent[] = []; const deltas: string[] = [];
  const timing = createStudyTiming({ requestId: id, runtime: "browser", sink: e => events.push(e) });
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  const body = new ReadableStream<Uint8Array>({ start(c) { controller = c; } });
  const send = (s: string) => controller.enqueue(new TextEncoder().encode(s));
  const running = readStudyApiStream("/api/ask-claude", "test-token", {
    timing, onDelta: d => deltas.push(d), fetchImpl: async () => new Response(body, { headers: { "Content-Type": "text/event-stream" } }),
  }, { method: "POST" });
  send('event: start\ndata: {}\n\n: heartbeat\n\n');
  await new Promise(r => setTimeout(r, 1));
  assert.deepEqual(events.map(e => e.stage), ["context_ready", "request_attempt"]);
  send('event: delta\ndata: {"text":"真实正文"}\n\n');
  await new Promise(r => setTimeout(r, 60));
  assert.deepEqual(deltas, ["真实正文"]);
  assert.ok(events.some(e => e.stage === "first_ui_delivery"));
  assert.ok(!events.some(e => e.stage === "first_visible_frame" || e.stage === "response_complete"));
  controller.close();
  await assert.rejects(running, { reason: "stream_malformed" });
  assert.ok(!events.some(e => e.stage === "response_complete"));
});

test("P5 Queue diagnostics preserve one submission/payload/job ID and expose polling sleep separately", async () => {
  let ms = 0; let posts = 0; let polls = 0; let jobId = "";
  const events: StudyTimingEvent[] = [];
  const timing = createStudyTiming({ runtime: "browser", clock: () => ms, sink: e => events.push(e) });
  const payload = { messages: [{ role: "user", content: "private" }] };
  const result = await imageReplyJob(payload, "test-token", async (_path, init) => {
    ms += 10;
    const headers = new Headers(init.headers);
    if (init.method === "POST") {
      posts++; const sent = JSON.parse(String(init.body)); jobId = sent.jobId;
      assert.deepEqual(sent.messages, payload.messages);
      assert.deepEqual(Object.keys(sent).sort(), ["jobId", "messages", "recoveryProtocol"]);
      assert.equal(headers.get("x-study-request-id"), jobId);
      return { jobId, status: "queued" };
    }
    polls++; assert.equal(headers.get("x-study-request-id"), jobId);
    return polls === 1 ? { jobId, status: "running" } : { jobId, status: "succeeded", response: { statusCode: 200, body: '{"text":"result"}' } };
  }, { timing, storage: undefined, now: () => ms, pause: async delay => { ms += delay; } });
  assert.equal(result.text, "result"); assert.equal(posts, 1); assert.equal(polls, 2);
  assert.deepEqual(events.map(e => e.durationMs), [10, 10, 1500, 10]);
  assert.ok(events.every(e => e.requestId === jobId));
});
