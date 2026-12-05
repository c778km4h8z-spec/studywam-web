// 学习回合流式事件的传输字节（docs/HARNESS_REPLY_PLAN.md 5a）。
//
// 5a 只统一事件的类型定义和编码入口，不改传输内容：下面的期望值是在改动前用原代码逐字节
// 记录下来的。旧版 PWA 读的就是这些字节，任何差异都会让它们失败。
import test, { mock } from "node:test";
import assert from "node:assert/strict";
import { createStudyStreamingBody, type NormalizedStreamDelta } from "../shared/studyStreaming.ts";
import { createStudyJobStream } from "../shared/studyJobStream.ts";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { decodeStudyStreamEvent, encodeStudyStreamEvent, STUDY_STREAM_EVENT_NAMES, STUDY_STREAM_HEARTBEAT } from "../shared/studyStreamEvents.ts";
import { SseParser } from "../shared/sse.ts";

const memoryOps = [{ op: "create", id: "mem-1", kind: "preference", content: "prefers diagrams" }];

async function wire(body: ReadableStream<Uint8Array>): Promise<string> {
  return new Response(body).text();
}

async function* provider(deltas: NormalizedStreamDelta[]) {
  for (const delta of deltas) yield delta;
}

test("text SSE success keeps its exact bytes", async () => {
  const body = createStudyStreamingBody({
    requestId: "req-1",
    providerStream: () => provider([
      { thinking: true },
      { text: "A" },
      { text: "", reasoning: "never sent" },
      { text: "B", providerRequestId: "provider-1" },
      { memoryOps: memoryOps as any, usage: { prompt_tokens: 3 }, finishReason: "stop" },
    ]),
    onComplete: async () => ({ usage: { remaining: 9 }, billing: { credits: 1 } }),
  });
  assert.equal(await wire(body),
    'event: start\ndata: {"requestId":"req-1"}\n\n'
    + "event: thinking\ndata: {}\n\n"
    + 'event: delta\ndata: {"text":"A"}\n\n'
    + 'event: delta\ndata: {"text":"B"}\n\n'
    + 'event: usage\ndata: {"usage":{"remaining":9},"billing":{"credits":1}}\n\n'
    + 'event: memory\ndata: {"operations":[{"op":"create","id":"mem-1","kind":"preference","content":"prefers diagrams"}]}\n\n'
    + 'event: done\ndata: {"finishReason":"stop"}\n\n');
});

test("text SSE without settlement usage or memory omits those events", async () => {
  const body = createStudyStreamingBody({
    requestId: "req-2",
    providerStream: () => provider([{ text: "A", finishReason: "stop" }]),
    onComplete: async () => ({}),
  });
  assert.equal(await wire(body),
    'event: start\ndata: {"requestId":"req-2"}\n\n'
    + 'event: delta\ndata: {"text":"A"}\n\n'
    + 'event: done\ndata: {"finishReason":"stop"}\n\n');
});

test("text SSE delivers choices as a live event without putting them in the settled state", async () => {
  let settled: unknown;
  const body = createStudyStreamingBody({
    requestId: "choice-request",
    providerStream: () => provider([{ text: "Pick a step." }, { choices: { options: [{ label: "Expand" }, { label: "Factor" }] } }, { finishReason: "stop" }]),
    onComplete: async state => { settled = state; return {}; },
  });
  const events = new SseParser().push(await wire(body)).map(decodeStudyStreamEvent);
  assert.deepEqual(events.find(event => event?.event === "choices"), { event: "choices", data: { options: [{ label: "Expand" }, { label: "Factor" }] } });
  assert.equal(events.at(-1)?.event, "done");
  assert.doesNotMatch(JSON.stringify(settled), /choices|Expand|Factor/);
});

test("text SSE failure keeps its exact bytes and safe error codes", async () => {
  for (const [reason, refunded, code] of [
    ["provider_timeout", true, "provider_timeout"],
    ["network_error", false, "provider_network_error"],
    ["Not A Code", false, "stream_failed"],
  ] as const) {
    const body = createStudyStreamingBody({
      requestId: "req-3",
      providerStream: async function* () {
        yield { text: "A" };
        throw Object.assign(new Error("boom"), { reason });
      },
      onComplete: async () => ({}),
      onFailure: async () => (refunded ? { usageRefunded: true } : {}),
    });
    assert.equal(await wire(body),
      'event: start\ndata: {"requestId":"req-3"}\n\n'
      + 'event: delta\ndata: {"text":"A"}\n\n'
      + `event: error\ndata: ${JSON.stringify({ code, ...(refunded ? { usageRefunded: true } : {}) })}\n\n`);
  }
});

test("text SSE heartbeat is an SSE comment line", async () => {
  mock.timers.enable({ apis: ["setInterval"] });
  try {
    let release!: () => void;
    const held = new Promise<void>(resolve => { release = resolve; });
    const body = createStudyStreamingBody({
      requestId: "req-4",
      providerStream: async function* () { await held; yield { text: "A", finishReason: "stop" }; },
      onComplete: async () => ({}),
    });
    const reader = body.getReader();
    const decoder = new TextDecoder();
    assert.equal(decoder.decode((await reader.read()).value), 'event: start\ndata: {"requestId":"req-4"}\n\n');
    mock.timers.tick(15_000);
    assert.equal(decoder.decode((await reader.read()).value), ": heartbeat\n\n");
    release();
    let rest = "";
    for (let chunk = await reader.read(); !chunk.done; chunk = await reader.read()) rest += decoder.decode(chunk.value);
    assert.equal(rest, 'event: delta\ndata: {"text":"A"}\n\nevent: done\ndata: {"finishReason":"stop"}\n\n');
  } finally {
    mock.timers.reset();
  }
});

test("image job stream success keeps its exact bytes", async () => {
  const result = { content: [{ type: "text", text: "AB" }], usage: { remaining: 9 }, billing: null, memory: memoryOps };
  const body = createStudyJobStream({
    jobId: "job-1",
    run: async (emit, _signal, thinking) => { thinking(); emit("A"); emit(""); emit("B"); return result; },
  });
  assert.equal(await wire(body),
    'event: start\ndata: {"requestId":"job-1"}\n\n'
    + "event: thinking\ndata: {}\n\n"
    + 'event: delta\ndata: {"text":"A"}\n\n'
    + 'event: delta\ndata: {"text":"B"}\n\n'
    + 'event: usage\ndata: {"usage":{"remaining":9},"billing":null}\n\n'
    + `event: done\ndata: ${JSON.stringify({ finishReason: "stop", result })}\n\n`);
});

test("image job stream without usage sends nulls, and failures keep safe codes", async () => {
  const quiet = createStudyJobStream({ jobId: "job-2", run: async () => ({ content: [{ type: "text", text: "A" }] }) });
  assert.equal(await wire(quiet),
    'event: start\ndata: {"requestId":"job-2"}\n\n'
    + 'event: usage\ndata: {"usage":null,"billing":null}\n\n'
    + 'event: done\ndata: {"finishReason":"stop","result":{"content":[{"type":"text","text":"A"}]}}\n\n');
  for (const [reason, refunded, code] of [
    ["study_stream_timeout", true, "study_stream_timeout"],
    ["Not A Code", false, "stream_failed"],
  ] as const) {
    const failed = createStudyJobStream({ jobId: "job-3", run: async () => { throw Object.assign(new Error("boom"), { reason, usageRefunded: refunded }); } });
    assert.equal(await wire(failed),
      'event: start\ndata: {"requestId":"job-3"}\n\n'
      + `event: error\ndata: ${JSON.stringify({ code, ...(refunded ? { usageRefunded: true } : {}) })}\n\n`);
  }
});

// ---------------------------------------------------------------------------
// 共用的事件定义（shared/studyStreamEvents.ts）

const sse = (event: string, data: string) => ({ event, data });

test("every encoded event decodes back to the same data", () => {
  const samples = {
    start: { requestId: "req-1" },
    thinking: {},
    delta: { text: "A" },
    status: { text: "Looking at your second step" },
    search: { status: "searching" },
    recall: { status: "done", query: "考试 时间", found: 2 },
    teacherTool: { status: "running", kind: "insight" },
    choices: { question: "Which part?", options: [{ label: "First" }, { label: "Second" }] },
    offer: { token: "payload.signature", action: "insight_long_term_report", costPoints: 8 },
    followUp: { items: [{ kind: "open_report" }, { kind: "open_shelf", notebookId: "nb-1" }] },
    placement: { notebookId: "nb-1", studyMode: "review" },
    explainCheck: {
      verdict: "Step 2 drops a sign.", correct: ["Set up the equation"], missed: ["The sign in step 2"], next: "Recheck step 2.",
      score: { earned: 2, total: 4 }, annotations: [{ quote: "x = -3", start: 5, end: 11, comment: "Sign?", kind: "question" }],
      takeaway: "Track signs", sourceText: "Then x = -3 follows.",
    },
    homeworkCheck: {
      status: "done", jobId: "11111111-1111-5111-8111-111111111111",
      result: {
        rawText: "", issues: [{ imageIndex: 1, number: 3, status: "problem", confidence: "certain", errorType: "calculation", transcript: "3. 2x+3=7, x=3", hasFigure: false }],
        unreadable: [], allClear: false, hasRemainder: true, parseFailureCode: null, parseFailed: false, complete: true, imageCount: 1,
      },
    },
    usage: { usage: { remaining: 9 }, billing: { credits: 1 } },
    memory: { operations: memoryOps },
    done: { finishReason: "stop", result: { content: [] } },
    error: { code: "provider_timeout", usageRefunded: true },
  } as const;
  assert.deepEqual(Object.keys(samples), [...STUDY_STREAM_EVENT_NAMES]);
  for (const name of STUDY_STREAM_EVENT_NAMES) {
    const [parsed] = new SseParser().push(encodeStudyStreamEvent(name, samples[name] as never));
    assert.deepEqual(decodeStudyStreamEvent(parsed), { event: name, data: samples[name] }, name);
  }
  assert.deepEqual(new SseParser().push(STUDY_STREAM_HEARTBEAT), [], "heartbeat never becomes an event");
});

test("the decoder keeps the client's previous validation rules", () => {
  assert.deepEqual(decodeStudyStreamEvent(sse("future-metadata", "not json")), { event: "unknown", name: "future-metadata" });
  assert.deepEqual(decodeStudyStreamEvent(sse("thinking", "not json")), { event: "thinking", data: {} });
  for (const name of ["start", "delta", "usage", "memory", "done", "error"]) {
    assert.equal(decodeStudyStreamEvent(sse(name, "not json")), null, `${name} malformed`);
    assert.equal(decodeStudyStreamEvent(sse(name, "[1]")), null, `${name} array`);
  }
  // The explanation check is decorative like the other teacher events: a body of the wrong shape is skipped (unknown), not an error.
  for (const body of ["{}", '{"sourceText":"x"}', '{"verdict":"v"}', '{"verdict":"v","sourceText":"  "}']) {
    assert.deepEqual(decodeStudyStreamEvent(sse("explainCheck", body)), { event: "unknown", name: "explainCheck" }, body);
  }
  assert.equal(decodeStudyStreamEvent(sse("explainCheck", "[1]")), null, "not an object, like every other event");
  assert.equal(decodeStudyStreamEvent(sse("delta", '{"text":1}')), null);
  assert.equal(decodeStudyStreamEvent(sse("usage", '{"usage":"x"}')), null);
  assert.equal(decodeStudyStreamEvent(sse("usage", "{}")), null, "usage must be present (null or object)");
  assert.deepEqual(decodeStudyStreamEvent(sse("usage", '{"usage":null,"billing":[1]}')), { event: "usage", data: { usage: null, billing: [1] } });
  assert.deepEqual(decodeStudyStreamEvent(sse("usage", '{"usage":null,"billing":"x"}')), { event: "usage", data: { usage: null, billing: null } });
  assert.equal(decodeStudyStreamEvent(sse("done", '{"finishReason":1}')), null);
  assert.deepEqual(decodeStudyStreamEvent(sse("done", "{}")), { event: "done", data: { result: undefined } });
  assert.deepEqual(decodeStudyStreamEvent(sse("error", '{"code":7,"usageRefunded":"yes"}')), { event: "error", data: { code: "stream_failed" } });
});

test("production code sends and reads study stream events only through the shared definitions", () => {
  const root = fileURLToPath(new URL("../", import.meta.url));
  const files = (dir: string): string[] => readdirSync(join(root, dir), { withFileTypes: true }).flatMap(entry =>
    entry.isDirectory() ? files(join(dir, entry.name)) : /\.(ts|tsx|js)$/.test(entry.name) ? [join(dir, entry.name)] : []);
  const allowed = new Set(["shared/sse.ts", "shared/studyStreamEvents.ts"]);
  const offenders = ["src", "shared", "cloudflare"].flatMap(files)
    .filter(file => !allowed.has(file) && /\bencodeSseEvent\b|: heartbeat\\n/.test(readFileSync(join(root, file), "utf8")));
  assert.deepEqual(offenders, []);
  const client = readFileSync(join(root, "src/ai/studyApi.ts"), "utf8");
  assert.match(client, /decodeStudyStreamEvent\(sse\)/);
});
