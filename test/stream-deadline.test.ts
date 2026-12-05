import test, { mock } from "node:test";
import assert from "node:assert/strict";
import { readStudyApiStream, isRetryableAiError } from "../src/ai/studyApi.ts";
import { STUDY_STREAM_IDLE_MS, STUDY_TEXT_STREAM_TOTAL_MS } from "../src/ai/streamDeadline.ts";
import { encodeSseEvent } from "../shared/sse.ts";
import { streamDeepSeek } from "../cloudflare/api/ai/deepseek-billing.js";

const flush = async () => { for (let n = 0; n < 16; n++) await Promise.resolve(); };
function stream() {
  let channel!: ReadableStreamDefaultController<Uint8Array>;
  let cancels = 0;
  const body = new ReadableStream<Uint8Array>({ start(c) { channel = c; }, cancel() { cancels++; return new Promise(() => {}); } });
  return { body, send: (event: string, data: unknown) => channel.enqueue(new TextEncoder().encode(encodeSseEvent(event, data))), cancels: () => cancels, heartbeat: () => channel.enqueue(new TextEncoder().encode(": heartbeat\n\n")) };
}
const start = (s: ReturnType<typeof stream>, signal?: AbortSignal, onDelta?: (text: string) => void) => readStudyApiStream("/api/ask-claude", "fixture", {
  signal, onDelta, fetchImpl: async () => new Response(s.body, { headers: { "Content-Type": "text/event-stream" } }),
}, { method: "POST" });

test("lost thinking stream exits after inactivity even when cancel never settles; partial is kept and retry uses receipt", async () => {
  mock.timers.enable({ apis: ["setTimeout"] });
  try {
    const s = stream(); const visible: string[] = []; let failure: any;
    s.send("start", { requestId: "high-turn" }); s.send("thinking", {}); s.send("delta", { text: "A partial answer" });
    const pending = start(s, undefined, text => visible.push(text)).catch(error => { failure = error; });
    await flush(); mock.timers.tick(40); await flush();
    mock.timers.tick(STUDY_STREAM_IDLE_MS); await flush(); await pending;
    assert.equal(failure.reason, "study_stream_timeout"); assert.equal(isRetryableAiError(failure), true);
    assert.equal(failure.usageRefunded, undefined); assert.equal(visible.join(""), "A partial answer"); assert.equal(s.cancels(), 1);
  } finally { mock.timers.reset(); }
});

test("healthy heartbeats while high thinking keep waiting past the inactivity deadline, then complete without EOF", async () => {
  mock.timers.enable({ apis: ["setTimeout"] });
  try {
    const s = stream(); s.send("start", { requestId: "high-healthy" }); s.send("thinking", {});
    let settled = false; const pending = start(s).finally(() => { settled = true; }); await flush();
    for (let n = 0; n < 5; n++) {
      mock.timers.tick(20_000); s.heartbeat(); await flush();
      assert.equal(settled, false);
    }
    s.send("delta", { text: "Completed high reasoning" }); s.send("done", { finishReason: "stop" });
    assert.equal((await pending).text, "Completed high reasoning"); assert.equal(s.cancels(), 1);
  } finally { mock.timers.reset(); }
});

test("heartbeats do not remove the total text budget", async () => {
  mock.timers.enable({ apis: ["setTimeout"] });
  try {
    const s = stream(); s.send("start", { requestId: "forever" });
    let failure: any; const pending = start(s).catch(error => { failure = error; }); await flush();
    for (let elapsed = 0; elapsed < STUDY_TEXT_STREAM_TOTAL_MS - 20_000; elapsed += 20_000) {
      mock.timers.tick(20_000); s.heartbeat(); await flush();
    }
    mock.timers.tick(20_000); await flush(); await pending;
    assert.equal(failure.reason, "study_stream_timeout"); assert.equal(s.cancels(), 1);
  } finally { mock.timers.reset(); }
});

test("stop releases UI immediately despite a hanging transport cancel", async () => {
  const s = stream(); const controller = new AbortController(); s.send("start", { requestId: "stop" });
  const pending = start(s, controller.signal); await flush(); controller.abort();
  await assert.rejects(pending, { name: "AbortError" }); assert.equal(s.cancels(), 1);
});

test("missing response headers and hanging JSON fallback obey the same deadline", async () => {
  mock.timers.enable({ apis: ["setTimeout"] });
  try {
    for (const headers of [false, true]) {
      let failure: any;
      const pending = readStudyApiStream("/api/ask-claude", "fixture", { fetchImpl: async () => {
        if (!headers) return new Promise<Response>(() => {});
        return { ok: true, status: 200, headers: new Headers({ "Content-Type": "application/json" }), json: () => new Promise(() => {}) } as unknown as Response;
      } }, { method: "POST" }).catch(error => { failure = error; });
      await flush(); mock.timers.tick(STUDY_STREAM_IDLE_MS); await flush(); await pending;
      assert.equal(failure.reason, "study_stream_timeout");
    }
  } finally { mock.timers.reset(); }
});

for (const [label, provider] of [["Worker", streamDeepSeek]] as const) {
  test(`${label}: provider timeout reaches failure/settlement even with stuck read and cancel promises`, async () => {
    mock.timers.enable({ apis: ["setTimeout"] });
    try {
      let cancelled = false;
      const reader = { read: () => new Promise(() => {}), cancel: () => { cancelled = true; return new Promise(() => {}); }, releaseLock() {} };
      const response = { ok: true, status: 200, body: { getReader: () => reader } } as unknown as Response;
      let failure: any;
      const pending = (async () => { for await (const _ of provider([{ role: "user", content: "Follow up" }], "Tutor", {
        apiKey: "fixture", thinkingEnabled: true, timeoutMs: 100, fetchImpl: async () => response,
      })) {} })().catch(error => { failure = error; });
      await flush(); mock.timers.tick(100); await flush(); await pending;
      assert.equal(failure.reason, "ai_provider_timeout"); assert.equal(cancelled, true);
    } finally { mock.timers.reset(); }
  });
}

// HARNESS_PLAN 第 1 批：带图流式与纯文字流式共用同一个无活动截止，这里单独固定带图那条路径。
const imageJobId = "11111111-1111-4111-8111-111111111111";
const startImage = (s: ReturnType<typeof stream>, onDelta?: (text: string) => void) => readStudyApiStream(`/api/study-reply-stream?jobId=${imageJobId}`, "fixture", {
  expectedJobId: imageJobId, onDelta, fetchImpl: async () => new Response(s.body, { headers: { "Content-Type": "text/event-stream" } }),
}, { method: "GET" });

test("image live channel also exits after inactivity with a retryable timeout and keeps the partial answer", async () => {
  mock.timers.enable({ apis: ["setTimeout"] });
  try {
    const s = stream(); const visible: string[] = []; let failure: any;
    s.send("start", { requestId: imageJobId }); s.send("delta", { text: "A partial image answer" });
    const pending = startImage(s, text => visible.push(text)).catch(error => { failure = error; });
    await flush(); mock.timers.tick(40); await flush();
    mock.timers.tick(STUDY_STREAM_IDLE_MS); await flush(); await pending;
    assert.equal(failure.reason, "study_stream_timeout"); assert.equal(isRetryableAiError(failure), true);
    assert.equal(visible.join(""), "A partial image answer"); assert.equal(s.cancels(), 1);
  } finally { mock.timers.reset(); }
});

test("image live channel heartbeats keep waiting past the inactivity deadline", async () => {
  mock.timers.enable({ apis: ["setTimeout"] });
  try {
    const s = stream(); s.send("start", { requestId: imageJobId });
    let settled = false; const pending = startImage(s).finally(() => { settled = true; }); await flush();
    for (let n = 0; n < 5; n++) {
      mock.timers.tick(20_000); s.heartbeat(); await flush();
      assert.equal(settled, false);
    }
    s.send("delta", { text: "Image answer" });
    s.send("done", { finishReason: "stop", result: { content: [{ type: "text", text: "Image answer" }] } });
    assert.equal((await pending).text, "Image answer");
  } finally { mock.timers.reset(); }
});
