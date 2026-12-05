import test from "node:test";
import assert from "node:assert/strict";
import { askClaude, StudyApiError, type StudyMode } from "../src/ai/studyApi.ts";
import { encodeStudyStreamEvent } from "../shared/studyStreamEvents.ts";
import type { TeachingReplyOptions, TeachingReplySnapshot } from "../shared/teachingReply.ts";
import type { MemoryOperation } from "../shared/learningMemory.ts";

// Synthetic responses terminate at fetch doubles. No provider, account,
// attachment service, credentials, or production requests are used.
const target = "student-current";
const student = "Compare x+1.";
const context: TeachingReplyOptions = { student, expectedTargetMessageId: target, evaluation: true };
const plot = { schemaVersion: 1, type: "plot", title: "Line", alt: "Compare the height.", x: [0, 3],
  fns: [{ expr: "x+1", label: "Given line", role: "given" }] };
const diagram = `<diagram>${JSON.stringify(plot)}</diagram>`;
const node = `<node-evaluation>${JSON.stringify({ schemaVersion: 1, source: "ai", verdict: "stuck", stuckPoint: "Compare the heights" })}</node-evaluation>`;
const raw = `<题目原文 图形="无">${student}</题目原文>\nBefore${diagram}After\n${node}\nTitle: Compare lines`;
const visibleImageStream = `Before${diagram}After`;
const usage = { remaining: 9 };
const memory: MemoryOperation[] = [{ op: "add", memoryId: "offline-memory", content: "Compare the original expression." }];
const dataFor = (text: string) => ({ content: [{ type: "text", text }], usage, memory });
const textMessages = [{ role: "user", content: student }];
const imageMessages = [{ role: "user", content: [{ type: "image", source: { type: "base64", media_type: "image/png", data: "AQID" } }, { type: "text", text: student }] }];
type Delivery = "json" | "sse" | "image-status" | "image-stream";
type SnapshotDelivery = "initial" | "delta" | "stop" | undefined;
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

function safeSnapshot(snapshot: TeachingReplySnapshot) {
  assert.equal(snapshot.apiContent, snapshot.displayText);
  assert.doesNotMatch(snapshot.displayText, /node-evaluation|schemaVersion|stuckPoint|Title:|题目原文|已正确待确认/);
  assert.equal(Object.hasOwn(snapshot, "evaluation"), false);
  assert.equal(Object.hasOwn(snapshot, "replyKind"), false);
}

function chunks(wire: string): ReadableStream<Uint8Array> {
  const bytes = new TextEncoder().encode(wire);
  return new ReadableStream({ start(controller) {
    for (let index = 0; index < bytes.length; index += 7) controller.enqueue(bytes.slice(index, index + 7));
    controller.close();
  } });
}

function wireFor(text: string, result?: Record<string, unknown>, requestId = "offline-text") {
  let wire = encodeStudyStreamEvent("start", { requestId });
  for (let index = 0; index < text.length; index += 11) wire += encodeStudyStreamEvent("delta", { text: text.slice(index, index + 11) });
  wire += encodeStudyStreamEvent("usage", { usage, billing: { state: "settled" } });
  if (!result) wire += encodeStudyStreamEvent("memory", { operations: memory });
  return wire + encodeStudyStreamEvent("done", { finishReason: "stop", ...(result ? { result } : {}) });
}

function deliveryFetch(delivery: Delivery, text = raw) {
  let jobId = "";
  const calls: Array<{ path: string; body?: Record<string, unknown> }> = [];
  return { calls, fetchImpl: (async (path, init) => {
    const body = typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
    calls.push({ path: String(path), body });
    if (delivery === "json") return Response.json(dataFor(text));
    if (delivery === "sse") return new Response(chunks(wireFor(text)), { headers: { "Content-Type": "text/event-stream" } });
    if (init?.method === "POST") {
      jobId = body.jobId;
      return Response.json({ jobId, status: "queued", transport: delivery === "image-status" ? "queue" : "stream" });
    }
    if (String(path).includes("study-reply-status")) return Response.json(delivery === "image-status"
      ? { jobId, status: "succeeded", response: { statusCode: 200, body: JSON.stringify(dataFor(text)) } }
      : { jobId, status: "queued", transport: "stream" });
    assert.equal(String(path), `/api/study-reply-stream?jobId=${jobId}`);
    return new Response(chunks(wireFor(visibleImageStream, dataFor(text), jobId)), { headers: { "Content-Type": "text/event-stream" } });
  }) as typeof fetch };
}

for (const delivery of ["json", "sse", "image-status", "image-stream"] as const) {
  test(`askClaude ${delivery} projects canonical teaching data and preserves usage, memory and timing`, async () => {
    const f = deliveryFetch(delivery);
    const received: Array<{ reply: TeachingReplySnapshot; delivery: SnapshotDelivery; original: TeachingReplySnapshot }> = [];
    const stages: string[] = [];
    let fetched = false;
    const result = await askClaude(delivery.startsWith("image") ? imageMessages : textMessages, "math", "solve", "offline-token", "default", {
      replyContext: context,
      onReply(reply, kind) {
        safeSnapshot(reply);
        if (kind === "initial") assert.equal(fetched, false, "initial projection precedes the first request");
        received.push({ reply, delivery: kind, original: structuredClone(reply) });
      },
      onTiming: event => stages.push(event.stage),
      fetchImpl: async (path, init) => { fetched = true; return f.fetchImpl(path, init); },
    });
    assert.equal(result.text, "BeforeAfter", "teaching results cannot expose raw metadata through the text field");
    assert.deepEqual(result.usage, usage);
    // The pre-existing stream-to-JSON compatibility path omits memory events.
    assert.deepEqual(result.memory, delivery === "json" ? [] : memory);
    assert.ok(result.reply);
    assert.equal(result.reply.displayText, "BeforeAfter");
    assert.equal(result.reply.apiContent, "BeforeAfter");
    assert.equal(result.reply.title, "Compare lines");
    assert.equal(result.reply.transcript, student);
    assert.equal(result.reply.hasFigure, false);
    assert.equal(result.reply.hasVisibleAnswer, true);
    assert.equal(result.reply.replyKind, "guidance");
    assert.equal(result.reply.evaluation?.targetMessageId, target);
    assert.equal(result.reply.evaluation?.verdict, "stuck");
    assert.equal(result.reply.diagrams?.length, 1);
    assert.equal(result.reply.diagrams?.[0].at, "Before".length);
    assert.equal(result.reply.diagrams?.[0].spec?.type, "plot");
    assert.equal(received[0].delivery, "initial");
    assert.ok(stages.includes("response_complete"));
    assert.ok(stages.includes("first_answer_received"));
    for (const item of received) assert.deepEqual(item.reply, item.original, "later delivery never mutates an earlier snapshot");
    assert.equal(received.some(item => item.delivery === "delta"), delivery !== "image-status");
    for (const call of f.calls.filter(call => call.body)) {
      assert.equal(Object.hasOwn(call.body!, "replyContext"), false);
      assert.equal(Object.hasOwn(call.body!, "expectedTargetMessageId"), false);
      assert.equal(Object.hasOwn(call.body!, "evaluation"), false);
      assert.equal(Object.hasOwn(call.body!, "onReply"), false);
    }
  });
}

for (const delivery of ["sse", "image-stream"] as const) test(`onReply alone selects the ${delivery} transport`, async () => {
  const f = deliveryFetch(delivery);
  const snapshots: TeachingReplySnapshot[] = [];
  const result = await askClaude(delivery === "image-stream" ? imageMessages : textMessages, "math", "solve", "offline-token", "default", {
    replyContext: context, onReply: reply => snapshots.push(reply), fetchImpl: f.fetchImpl,
  });
  assert.equal(f.calls[0].body?.stream, true);
  assert.ok(snapshots.length > 1);
  assert.equal(result.reply?.displayText, "BeforeAfter");
  if (delivery === "image-stream") assert.equal(f.calls.filter(call => call.path.includes("study-reply-stream")).length, 1);
});

test("replyContext alone projects a non-stream JSON response and keeps normalized memory", async () => {
  let body: Record<string, unknown> | undefined;
  const result = await askClaude(textMessages, "math", "solve", "offline-token", "default", {
    replyContext: context, fetchImpl: async (_path, init) => { body = JSON.parse(String(init?.body)); return Response.json(dataFor(raw)); },
  });
  assert.equal(Object.hasOwn(body!, "stream"), false);
  assert.equal(result.reply?.displayText, "BeforeAfter");
  assert.deepEqual(result.memory, memory);
});

test("a diagram-only canonical answer remains a visible answer after its descriptor leaves displayText", async () => {
  const result = await askClaude(textMessages, "math", "solve", "offline-token", "default", {
    replyContext: context, fetchImpl: async () => Response.json(dataFor(diagram)),
  });
  assert.equal(result.reply?.displayText, "");
  assert.equal(result.reply?.hasVisibleAnswer, true);
  assert.equal(result.reply?.diagrams?.[0].spec?.type, "plot");
});

test("the local reply context applies forbidden-label scrubbing without adding context fields to the request", async () => {
  const withPoint = `<diagram>${JSON.stringify({ ...plot, points: [{ x: 1, y: 2, label: "Point (1, 2)", role: "highlight" }] })}</diagram>`;
  let body: Record<string, unknown> | undefined;
  const result = await askClaude(textMessages, "math", "solve", "offline-token", "default", {
    replyContext: { ...context, forbid: ["(1,2)"] }, diagramForbid: ["(1,2)"],
    fetchImpl: async (_path, init) => { body = JSON.parse(String(init?.body)); return Response.json(dataFor(withPoint)); },
  });
  const spec = result.reply?.diagrams?.[0].spec;
  assert.ok(spec?.type === "plot");
  assert.equal(spec.points?.[0].label, "");
  assert.deepEqual(body?.diagramForbid, ["(1,2)"], "the existing server-only field retains its previous protocol");
  assert.equal(Object.hasOwn(body!, "replyContext"), false);
});

test("onReply without context safely defaults to no evaluation binding", async () => {
  const result = await askClaude(textMessages, "math", "solve", "offline-token", "default", {
    onReply: safeSnapshot, fetchImpl: deliveryFetch("sse").fetchImpl,
  });
  assert.equal(result.reply?.displayText, "BeforeAfter");
  assert.equal(result.reply?.evaluation, undefined);
  assert.equal(result.reply?.title, "Compare lines");
});

test("normal completion leaves a non-streaming checkpoint for empty-answer rejection and unfinished diagrams", async () => {
  for (const text of ["Title: Metadata only", 'Kept<diagram>{"schemaVersion":1']) {
    const snapshots: Array<{ reply: TeachingReplySnapshot; kind: SnapshotDelivery }> = [];
    const result = await askClaude(textMessages, "math", "solve", "offline-token", "default", {
      replyContext: context, onReply: (reply, kind) => snapshots.push({ reply, kind }), fetchImpl: deliveryFetch("sse", text).fetchImpl,
    });
    assert.deepEqual(snapshots.map(item => item.kind), ["initial", "delta", "stop"]);
    assert.equal(snapshots.at(-1)?.reply.displayText, text.startsWith("Title:") ? "" : "Kept");
    assert.equal(snapshots.at(-1)?.reply.diagrams, undefined);
    if (text.startsWith("Title:")) {
      assert.equal(result.reply?.hasVisibleAnswer, false);
      assert.equal(result.reply?.title, "Metadata only");
    } else {
      assert.equal(snapshots[1].reply.displayText, "Kept<diagram>");
      assert.equal(snapshots[1].reply.diagrams?.[0].pending, true);
    }
    for (const item of snapshots) safeSnapshot(item.reply);
  }
  const emptySnapshots: TeachingReplySnapshot[] = [];
  await assert.rejects(askClaude(textMessages, "math", "solve", "offline-token", "default", {
    replyContext: context, onReply: reply => emptySnapshots.push(reply), fetchImpl: async () => Response.json(dataFor("")),
  }), { reason: "empty_ai_response" });
  assert.equal(emptySnapshots.at(-1)?.displayText, "");
  assert.equal(emptySnapshots.at(-1)?.diagrams, undefined);
});

function controlledStream() {
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  let opened!: () => void;
  const ready = new Promise<void>(resolve => { opened = resolve; });
  let cancelled = 0;
  const body = new ReadableStream<Uint8Array>({ start(channel) { controller = channel; opened(); }, cancel() { cancelled++; return new Promise(() => {}); } });
  return { body, ready, send: (wire: string) => controller.enqueue(new TextEncoder().encode(wire)), close: () => controller.close(), cancelled: () => cancelled };
}

test("abort synchronously projects the delivered answer, drops unfinished diagrams, and excludes the undisplayed 40ms tail", async () => {
  const f = controlledStream();
  const abort = new AbortController();
  const snapshots: Array<{ reply: TeachingReplySnapshot; kind: SnapshotDelivery }> = [];
  let delivered!: () => void;
  const received = new Promise<void>(resolve => { delivered = resolve; });
  const pending = askClaude(textMessages, "math", "solve", "offline-token", "default", {
    replyContext: context, signal: abort.signal,
    onReply(reply, kind) { snapshots.push({ reply, kind }); if (kind === "delta") delivered(); },
    fetchImpl: async () => new Response(f.body, { headers: { "Content-Type": "text/event-stream" } }),
  });
  const rejected = assert.rejects(pending, { name: "AbortError" });
  await f.ready;
  f.send(encodeStudyStreamEvent("start", { requestId: "offline-stop" }) + encodeStudyStreamEvent("delta", { text: 'Kept<diagram>{"schemaVersion":1' }));
  await received;
  assert.equal(snapshots.at(-1)?.reply.displayText, "Kept<diagram>");
  // Close the descriptor before adding prose, so accidentally flushing this
  // tail would visibly append "Undisplayed" instead of hiding it in the block.
  f.send(encodeStudyStreamEvent("delta", { text: "}</diagram>Undisplayed" }));
  await sleep(1);
  abort.abort();
  assert.equal(snapshots.at(-1)?.kind, "stop", "checkpoint receives stop projection inside abort(), before promise rejection");
  assert.equal(snapshots.at(-1)?.reply.displayText, "Kept");
  assert.equal(snapshots.at(-1)?.reply.diagrams, undefined);
  await rejected;
  await sleep(45);
  assert.equal(snapshots.filter(item => item.kind === "stop").length, 1);
  assert.equal(f.cancelled(), 1);
  for (const item of snapshots) safeSnapshot(item.reply);
});

test("abort before first delivery retains the previous structured draft and never starts composing", async () => {
  const abort = new AbortController();
  const retained = { displayText: "Previous draft", diagrams: [{ at: 8, spec: plot }] };
  const snapshots: Array<{ reply: TeachingReplySnapshot; kind: SnapshotDelivery }> = [];
  const pending = askClaude(textMessages, "math", "solve", "offline-token", "default", {
    replyContext: { ...context, retained }, signal: abort.signal,
    onReply: (reply, kind) => snapshots.push({ reply, kind }), fetchImpl: async () => new Promise(() => {}),
  });
  const rejected = assert.rejects(pending, { name: "AbortError" });
  abort.abort();
  assert.deepEqual(snapshots.map(item => item.kind), ["initial", "stop"]);
  assert.equal(snapshots.at(-1)?.reply.displayText, "Previous draft");
  assert.equal(snapshots.at(-1)?.reply.diagrams?.[0].at, 8);
  assert.equal(snapshots.at(-1)?.reply.diagrams?.[0].spec?.type, "plot");
  await rejected;
});

for (const failure of ["provider", "incomplete", "malformed"] as const) test(`${failure} stream failure flushes its existing buffer and publishes a safe stop snapshot without evaluation`, async () => {
  const snapshots: Array<{ reply: TeachingReplySnapshot; kind: SnapshotDelivery }> = [];
  let wire = encodeStudyStreamEvent("start", { requestId: "offline-fail" })
    + encodeStudyStreamEvent("delta", { text: `Kept${node}<node-evaluation\"` });
  if (failure === "provider") wire += encodeStudyStreamEvent("error", { code: "ai_provider_error", usageRefunded: true });
  if (failure === "malformed") wire += "event: delta\ndata: {bad-json}\n\n";
  await assert.rejects(askClaude(textMessages, "math", "solve", "offline-token", "default", {
    replyContext: context, onReply: (reply, kind) => snapshots.push({ reply, kind }),
    fetchImpl: async () => new Response(chunks(wire), { headers: { "Content-Type": "text/event-stream" } }),
  }), (error: unknown) => error instanceof StudyApiError
    && error.reason === (failure === "provider" ? "ai_provider_error" : "stream_malformed")
    && error.usageRefunded === (failure === "provider" ? true : undefined));
  assert.deepEqual(snapshots.map(item => item.kind), ["initial", "delta", "stop"]);
  assert.equal(snapshots.at(-1)?.reply.displayText, "Kept");
  for (const item of snapshots) safeSnapshot(item.reply);
});

test("image-stream failure recovers the original canonical status result without appending the live prefix twice", async () => {
  let jobId = "";
  let polls = 0;
  const paths: string[] = [];
  const result = await askClaude(imageMessages, "math", "solve", "offline-token", "default", {
    replyContext: context, onReply: safeSnapshot,
    fetchImpl: async (path, init) => {
      paths.push(String(path));
      if (init?.method === "POST") { jobId = JSON.parse(String(init.body)).jobId; return Response.json({ jobId, status: "queued", transport: "stream" }); }
      if (String(path).includes("study-reply-status")) return Response.json(++polls === 1 ? { jobId, status: "queued", transport: "stream" }
        : { jobId, status: "succeeded", transport: "stream", response: { statusCode: 200, body: JSON.stringify(dataFor(raw)) } });
      return new Response(chunks(encodeStudyStreamEvent("start", { requestId: jobId }) + encodeStudyStreamEvent("delta", { text: "Before" })), { headers: { "Content-Type": "text/event-stream" } });
    },
  });
  assert.equal(result.reply?.displayText, "BeforeAfter");
  assert.equal(result.reply?.diagrams?.[0].at, 6);
  assert.equal(result.reply?.evaluation?.targetMessageId, target);
  assert.equal(paths.filter(path => path.includes("submit")).length, 1);
  assert.equal(paths.filter(path => path.includes("stream")).length, 1);
});

for (const [mode, extra] of [["solve", { phase: "question_extraction" }], ["explain", { timingStructured: true }], ["batch_check", {}]] as const) {
  test(`${mode} ${"phase" in extra ? "discovery" : "timingStructured" in extra ? "structured feedback" : "batch"} keeps its raw response and does not project teaching snapshots`, async () => {
    const text = JSON.stringify({ verdict: raw, questions: [], annotations: [{ comment: "Metadata stays structured" }] });
    const snapshots: TeachingReplySnapshot[] = [];
    const result = await askClaude(textMessages, "math", mode as StudyMode, "offline-token", "default", {
      ...extra, replyContext: context, onReply: snapshot => snapshots.push(snapshot), fetchImpl: async () => Response.json(dataFor(text)),
    });
    assert.equal(result.text, text);
    assert.equal(result.reply, undefined);
    assert.deepEqual(result.memory, memory);
    assert.deepEqual(snapshots, []);
  });
}

for (const status of [401, 403]) test(`projection preserves ${status} authentication behavior and business failure metadata`, async () => {
  let requests = 0;
  let refreshes = 0;
  const snapshots: TeachingReplySnapshot[] = [];
  await assert.rejects(askClaude(textMessages, "math", "solve", "offline-token", "default", {
    replyContext: context, onReply: snapshot => snapshots.push(snapshot),
    getSession: async () => { refreshes++; return { access_token: "refreshed-offline-token" }; },
    fetchImpl: async () => { requests++; return Response.json({ error: "Offline business error", reason: "model_locked", usageRefunded: true }, { status }); },
  }), (error: unknown) => status === 401 ? (error as { status?: number }).status === 401
    : error instanceof StudyApiError && error.status === 403 && error.reason === "model_locked" && error.usageRefunded === true);
  assert.equal(requests, status === 401 ? 2 : 1);
  assert.equal(refreshes, status === 401 ? 1 : 0);
  for (const snapshot of snapshots) safeSnapshot(snapshot);
});

test("ordinary consumers cannot opt back into raw deltas through the removed legacy path", async () => {
  const deltas: string[] = [];
  const result = await askClaude(textMessages, "general", "chat" as StudyMode, "offline-token", "default", {
    onDelta: (delta: string) => deltas.push(delta), fetchImpl: deliveryFetch("json").fetchImpl,
  } as any);
  assert.equal(result.text, raw);
  assert.deepEqual(deltas, []);
  assert.equal(result.reply, undefined);
  assert.deepEqual(result.memory, memory);
});

test("first Explain structured feedback retains its raw streaming preview", async () => {
  const text = JSON.stringify({ verdict: "Check the line.", annotations: [] });
  const deltas: string[] = [];
  const snapshots: TeachingReplySnapshot[] = [];
  const result = await askClaude(textMessages, "math", "explain", "offline-token", "default", {
    timingStructured: true, onStructuredDelta: delta => deltas.push(delta),
    replyContext: context, onReply: snapshot => snapshots.push(snapshot),
    fetchImpl: deliveryFetch("sse", text).fetchImpl,
  });
  assert.equal(result.text, text);
  assert.equal(deltas.join(""), text);
  assert.equal(result.reply, undefined);
  assert.deepEqual(snapshots, []);
});

test("structured delta cannot expose an ordinary teaching reply", async () => {
  const deltas: string[] = [];
  const f = deliveryFetch("json");
  const result = await askClaude(textMessages, "math", "solve", "offline-token", "default", {
    replyContext: context, onStructuredDelta: delta => deltas.push(delta), fetchImpl: f.fetchImpl,
  });
  assert.deepEqual(deltas, []);
  assert.equal(Object.hasOwn(f.calls[0].body!, "stream"), false);
  assert.equal(result.reply?.displayText, "BeforeAfter");
});
