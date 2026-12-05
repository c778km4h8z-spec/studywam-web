import test from "node:test";
import assert from "node:assert/strict";
import { askClaude, type StudyMode } from "../src/ai/studyApi.ts";
import { encodeStudyStreamEvent } from "../shared/studyStreamEvents.ts";
import type { TeachingReplyOptions, TeachingReplySnapshot } from "../shared/teachingReply.ts";
import { requestContentFor } from "../src/solve/evaluationMarker.ts";
import { buildHistoryMessageRecords } from "../src/history/historyPersistence.ts";
import { persistedDiagrams, projectDiagramMessage, restoreDiagramMarkers, validStoredDiagrams } from "../shared/diagramMessage.ts";

// M2 exercises the client delivery boundary with synthetic fetch responses only.
// Unprojected result.text remains the compatibility channel for discovery and
// structured feedback. Projected teaching text and reply both stay payload-free;
// teaching hooks consume reply, whose body and cards are tested here.
const deliveries = ["json", "sse", "image-stream", "queue"] as const;
type Delivery = typeof deliveries[number];
type SnapshotKind = "initial" | "delta" | "stop" | undefined;
const student = "Compare x+1.";
const target = "isolation-student-current";
const context: TeachingReplyOptions = { student, expectedTargetMessageId: target, evaluation: true };
const plot = { schemaVersion: 1, type: "plot", title: "Line", alt: "Compare the height.", x: [0, 3],
  fns: [{ expr: "x+1", label: "Given line", role: "given" }] };
const diagram = `<diagram>${JSON.stringify(plot)}</diagram>`;
const evaluation = { schemaVersion: 1, source: "ai", verdict: "stuck", stuckPoint: "NODE_PAYLOAD_ONLY" };
const node = (value: unknown = evaluation) => `<node-evaluation>${JSON.stringify(value)}</node-evaluation>`;
const textMessages = [{ role: "user", content: student }];
const imageMessages = [{ role: "user", content: [
  { type: "image", source: { type: "base64", media_type: "image/png", data: "AQID" } },
  { type: "text", text: student },
] }];
const messagesFor = (delivery: Delivery) => delivery === "image-stream" || delivery === "queue" ? imageMessages : textMessages;
const dataFor = (text: string) => ({ content: [{ type: "text", text }], usage: { remaining: 3 } });
const sleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

function assertIsolated(reply: TeachingReplySnapshot, partial = false) {
  assert.equal(reply.apiContent, reply.displayText);
  for (const field of [reply.displayText, reply.apiContent]) {
    assert.doesNotMatch(field, /node-evaluation|NODE_PAYLOAD_ONLY|"schemaVersion"|"source"|"verdict"|"stuckPoint"|"fns"/i);
    assert.doesNotMatch(field, /<题目原文|Title:|已正确待确认/i);
    assert.doesNotMatch(field, /<\/diagram>/i);
    // A live drawing retains the existing payload-free placeholder. No JSON
    // descriptor or partial descriptor is permitted after it.
    const placeholders = [...field.matchAll(/<diagram>/g)];
    assert.ok(placeholders.length <= 1, "only one payload-free live drawing placeholder is allowed");
    assert.equal(placeholders.length, reply.diagrams?.filter(card => card.pending).length || 0);
    if (placeholders.length) assert.equal(field.slice(placeholders[0].index! + "<diagram>".length), "");
  }
  for (const card of reply.diagrams || []) {
    assert.ok(Number.isSafeInteger(card.at) && card.at >= 0 && card.at <= reply.displayText.length);
    assert.ok(Object.keys(card).every(key => ["at", "spec", "pending", "rejected", "alt", "displayOnly", "failedTitle"].includes(key)));
    if (card.failedTitle !== undefined) {
      assert.equal(card.rejected, true);
      assert.equal(typeof card.failedTitle, "string");
      assert.ok([...card.failedTitle].length <= 20);
    }
    assert.doesNotMatch(JSON.stringify(card), /node-evaluation|NODE_PAYLOAD_ONLY|<\/?diagram>/i);
    if (card.displayOnly) {
      assert.equal(partial, true, "display-only error cards cannot enter the final reply");
      assert.equal(card.rejected, true);
      assert.equal(card.alt, "");
      assert.equal(card.spec, undefined);
      assert.equal(card.pending, undefined);
    } else if (card.pending) {
      assert.equal(card.spec, undefined);
      assert.equal(card.rejected, undefined);
    } else if (card.spec) {
      assert.equal(typeof card.spec, "object", "cards carry a validated descriptor object, never raw JSON text");
      assert.equal(card.spec.schemaVersion, 1);
    }
  }
  if (partial) {
    assert.equal(Object.hasOwn(reply, "evaluation"), false);
    assert.equal(Object.hasOwn(reply, "replyKind"), false);
  } else {
    assert.equal(Object.hasOwn(reply, "hasInlineDiagram"), false, "inline drawing status is ephemeral");
    assert.equal(reply.diagrams?.some(card => card.pending) || false, false);
    assert.doesNotMatch(reply.displayText, /<diagram>/i);
  }
}

function assertDurable(reply: TeachingReplySnapshot) {
  const record = buildHistoryMessageRecords([{ id: "isolation-history", role: "assistant", ...reply }])[0];
  assert.doesNotMatch(JSON.stringify(record), /hasInlineDiagram|displayOnly|failedTitle|"pending"|node-evaluation|NODE_PAYLOAD_ONLY/);
  assert.doesNotMatch(record.displayText, /<\/?diagram>/);
  assert.deepEqual(record.diagrams || [], persistedDiagrams(reply.diagrams));
  if (record.diagrams) {
    assert.equal(validStoredDiagrams(record.diagrams, record.displayText, { student }), true,
      "persisted cards pass strict stored-diagram validation");
    const restored = projectDiagramMessage(restoreDiagramMarkers(record.displayText, record.diagrams), { student });
    assert.equal(restored.displayText, record.displayText);
    assert.deepEqual(restored.diagrams, record.diagrams,
      "a restored T4 failure remains one safe card at the same offset");
  }
  return record;
}

function assertProjectedResult(result: Awaited<ReturnType<typeof askClaude>>) {
  assert.ok(result.reply);
  assertIsolated(result.reply);
  assert.equal(result.text, result.reply.displayText, "projected teaching text shares the safe reply body");
  assert.doesNotMatch(result.text, /node-evaluation|NODE_PAYLOAD_ONLY|"schemaVersion"|<\/?diagram>/i);
}

function recording() {
  const received: Array<{ reply: TeachingReplySnapshot; original: TeachingReplySnapshot; kind: SnapshotKind }> = [];
  return {
    received,
    onReply(reply: TeachingReplySnapshot, kind?: SnapshotKind) {
      assertIsolated(reply, true);
      received.push({ reply, original: structuredClone(reply), kind });
    },
    verify() {
      assert.equal(received[0]?.kind, "initial");
      assert.equal(received.at(-1)?.kind, "stop");
      for (const item of received) assert.deepEqual(item.reply, item.original, "later projection must not mutate any delivered snapshot");
    },
  };
}

function byteStream(wire: string) {
  const bytes = new TextEncoder().encode(wire);
  return new ReadableStream<Uint8Array>({ start(controller) {
    // Network byte boundaries are independent of delta and marker boundaries.
    for (let i = 0; i < bytes.length; i += 5) controller.enqueue(bytes.slice(i, i + 5));
    controller.close();
  } });
}

function wireFor(text: string, requestId = "synthetic-isolation", result?: ReturnType<typeof dataFor>) {
  let wire = encodeStudyStreamEvent("start", { requestId });
  for (const character of text) wire += encodeStudyStreamEvent("delta", { text: character });
  return wire + encodeStudyStreamEvent("done", { finishReason: "stop", ...(result ? { result } : {}) });
}

function responseStream(wire: string) {
  return new Response(byteStream(wire), { headers: { "Content-Type": "text/event-stream" } });
}

function transport(delivery: Delivery, canonical: string, live = canonical, stream?: () => Response,
  finalFailure?: { reason: string; usageRefunded: boolean }) {
  let jobId = "";
  let polls = 0;
  const calls: Array<{ path: string; body?: Record<string, unknown> }> = [];
  const fetchImpl: typeof fetch = async (path, init) => {
    const body = typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
    calls.push({ path: String(path), body });
    if (delivery === "json") return Response.json(dataFor(canonical));
    if (delivery === "sse") return stream?.() || responseStream(wireFor(live));
    if (init?.method === "POST") {
      jobId = body.jobId;
      return Response.json({ jobId, status: "queued", transport: delivery === "queue" ? "queue" : "stream" });
    }
    if (String(path).includes("study-reply-status")) {
      polls++;
      if (delivery === "image-stream" && polls === 1) return Response.json({ jobId, status: "queued", transport: "stream" });
      return Response.json({ jobId, status: finalFailure ? "failed" : "succeeded", response: {
        statusCode: finalFailure ? 500 : 200,
        body: JSON.stringify(finalFailure || dataFor(canonical)),
      } });
    }
    assert.equal(String(path), `/api/study-reply-stream?jobId=${jobId}`);
    return stream?.() || responseStream(wireFor(live, jobId, dataFor(canonical)));
  };
  return { fetchImpl, calls, jobId: () => jobId };
}

const body = `Before${diagram}After`;
const fixtures = [
  { name: "strict marker", raw: `${body}${node()}`, live: body, text: "BeforeAfter", cards: 1, verdict: "stuck" },
  { name: "screenshot extra quote", raw: `${body}<node-evaluation\">${JSON.stringify(evaluation)}</node-evaluation>`, live: body, text: "BeforeAfter", cards: 1 },
  { name: "quotes spaces and missing angle", raw: `${body}< node-evaluation \"' ${JSON.stringify(evaluation)}< / node-evaluation '\" >`, live: body, text: "BeforeAfter", cards: 1 },
  { name: "missing close", raw: `${body}<node-evaluation>${JSON.stringify(evaluation)}`, live: body, text: "BeforeAfter", cards: 1 },
  { name: "truncated reserved opening", raw: `${body}<node-eval`, live: body, text: "BeforeAfter", cards: 1 },
  { name: "truncated JSON and close", raw: `${body}<node-evaluation>{"schemaVersion":1,"stuckPoint":"NODE_PAYLOAD_ONLY}</node-evaluation\"`, live: body, text: "BeforeAfter", cards: 1 },
  { name: "bad JSON", raw: `${body}<node-evaluation>{NODE_PAYLOAD_ONLY:not-json}</node-evaluation>`, live: body, text: "BeforeAfter", cards: 1 },
  { name: "duplicate blocks", raw: `${body}${node()}${node()}`, live: body, text: "BeforeAfter", cards: 1 },
  { name: "nested blocks", raw: `${body}<node-evaluation>${node()}</node-evaluation>`, live: body, text: "BeforeAfter", cards: 1 },
  { name: "broken diagram JSON", raw: "Before<diagram>{bad-json}</diagram>After", live: "Before<diagram>{bad-json}</diagram>After", text: "BeforeAfter", cards: 1 },
  { name: "unfinished diagram", raw: 'Kept<diagram>{"schemaVersion":1,"fns":[', live: 'Kept<diagram>{"schemaVersion":1,"fns":[', text: "Kept", cards: 0 },
  { name: "ordinary comparisons and table", raw: "For $x<2$ and $a < b$.\n| n | condition |\n| 1 | x < 3 |\nLess <", live: "For $x<2$ and $a < b$.\n| n | condition |\n| 1 | x < 3 |\nLess <", text: "For $x<2$ and $a < b$.\n| n | condition |\n| 1 | x < 3 |\nLess <", cards: 0 },
];

for (const delivery of deliveries) for (const fixture of fixtures) {
  test(`M2 ${delivery}: isolates ${fixture.name} in every hook snapshot and final reply`, async () => {
    const f = transport(delivery, fixture.raw, delivery === "image-stream" ? fixture.live : fixture.raw);
    const observed = recording();
    const result = await askClaude(messagesFor(delivery), "math", "solve", "synthetic-isolation-token", "default", {
      replyContext: context, onReply: observed.onReply, fetchImpl: f.fetchImpl,
    });
    observed.verify();
    assert.ok(result.reply);
    assertProjectedResult(result);
    assert.equal(result.reply.displayText, fixture.text);
    assert.equal(result.reply.diagrams?.length || 0, fixture.cards);
    assert.equal(result.reply.evaluation?.verdict, "verdict" in fixture ? fixture.verdict : undefined);
    if (result.reply.evaluation) assert.equal(result.reply.evaluation.targetMessageId, target);
    if (fixture.name === "broken diagram JSON") {
      assert.deepEqual(result.reply.diagrams, [{ at: 6, rejected: true, alt: "" }]);
      assert.deepEqual(assertDurable(result.reply).diagrams, [{ at: 6, rejected: true, alt: "" }]);
    } else if (fixture.cards) {
      assert.equal(result.reply.diagrams?.[0].at, 6);
      assert.equal(result.reply.diagrams?.[0].spec?.type, "plot");
    }
    for (const call of f.calls.filter(call => call.body)) {
      for (const local of ["replyContext", "expectedTargetMessageId", "evaluation", "onReply"]) {
        assert.equal(Object.hasOwn(call.body!, local), false, `${local} cannot enter the unchanged wire protocol`);
      }
    }
  });
}

for (const delivery of deliveries) test(`M2 ${delivery}: hiding metadata never loosens schema or current student binding`, async () => {
  const cases = [
    { marker: node({ ...evaluation, targetMessageId: target }), bound: target, verdict: "stuck" },
    { marker: node({ ...evaluation, schemaVersion: "1" }), bound: target },
    { marker: node({ ...evaluation, source: "user" }), bound: target },
    { marker: node({ ...evaluation, verdict: "unknown" }), bound: target },
    { marker: node({ ...evaluation, targetMessageId: "isolation-previous-student" }), bound: target },
    { marker: node({ ...evaluation, targetMessageId: target }), bound: undefined },
  ];
  for (const candidate of cases) {
    const raw = `Kept${candidate.marker}`;
    const observed = recording();
    const f = transport(delivery, raw, delivery === "image-stream" ? "Kept" : raw);
    const result = await askClaude(messagesFor(delivery), "math", "solve", "synthetic-isolation-token", "default", {
      replyContext: { ...context, expectedTargetMessageId: candidate.bound }, onReply: observed.onReply, fetchImpl: f.fetchImpl,
    });
    observed.verify();
    assert.ok(result.reply);
    assertProjectedResult(result);
    assert.equal(result.reply.displayText, "Kept");
    assert.equal(result.reply.evaluation?.verdict, "verdict" in candidate ? candidate.verdict : undefined);
    if (result.reply.evaluation) assert.equal(result.reply.evaluation.targetMessageId, target);
  }
});

for (const delivery of deliveries) for (const [name, mode] of [["chat", "chat"], ["explain follow-up", "explain"]] as const) {
  test(`M2 ${delivery}: ${name} evaluation:false hides even valid metadata without attaching a verdict`, async () => {
    const raw = `${body}${node()}`;
    const observed = recording();
    const result = await askClaude(messagesFor(delivery), "math", mode as StudyMode, "synthetic-isolation-token", "default", {
      replyContext: { ...context, evaluation: false }, onReply: observed.onReply,
      fetchImpl: transport(delivery, raw, delivery === "image-stream" ? body : raw).fetchImpl,
    });
    observed.verify();
    assert.ok(result.reply);
    assertProjectedResult(result);
    assert.equal(result.reply.displayText, "BeforeAfter");
    assert.equal(result.reply.evaluation, undefined);
    assert.equal(result.reply.replyKind, "guidance");
  });
}

test("M2 image-stream: durable canonical text replaces live text and supplies metadata missing from the stream", async () => {
  const raw = `<题目原文 图形="无">${student}</题目原文>\n${body}${node()}\nTitle: Canonical title`;
  const observed = recording();
  const f = transport("image-stream", raw, body);
  const result = await askClaude(imageMessages, "math", "solve", "synthetic-isolation-token", "default", {
    replyContext: context, onReply: observed.onReply, fetchImpl: f.fetchImpl,
  });
  observed.verify();
  assert.ok(result.reply);
  assertProjectedResult(result);
  assert.equal(result.reply.displayText, "BeforeAfter");
  assert.equal(result.reply.title, "Canonical title");
  assert.equal(result.reply.transcript, student);
  assert.equal(result.reply.hasFigure, false);
  assert.equal(result.reply.evaluation?.targetMessageId, target);
  assert.equal(result.reply.diagrams?.length, 1, "canonical completion replaces the stream instead of duplicating its card");
  assert.equal(f.calls.filter(call => call.path.includes("study-reply-status")).length, 1);
});

function controlledStream() {
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  let ready!: () => void;
  const opened = new Promise<void>(resolve => { ready = resolve; });
  const body = new ReadableStream<Uint8Array>({ start(channel) { controller = channel; ready(); }, cancel() {} });
  return { body, opened, send: (wire: string) => controller.enqueue(new TextEncoder().encode(wire)), close: () => controller.close() };
}

for (const delivery of ["sse", "image-stream"] as const) {
  test(`M2 ${delivery}: every delivered character boundary remains isolated, including malformed incoming metadata`, async () => {
    const stream = controlledStream();
    const raw = `Kept<node-evaluation\">${JSON.stringify(evaluation)}</node-evaluation>${diagram}After`;
    const f = transport(delivery, raw, raw, () => new Response(stream.body, { headers: { "Content-Type": "text/event-stream" } }));
    const observed = recording();
    let delivered: (() => void) | undefined;
    const pending = askClaude(messagesFor(delivery), "math", "solve", "synthetic-isolation-token", "default", {
      replyContext: context, fetchImpl: f.fetchImpl,
      onReply(reply, kind) { observed.onReply(reply, kind); if (kind === "delta") delivered?.(); },
    });
    await stream.opened;
    // imageReplyJob has async hashing/submit/status before it opens the stream.
    while (delivery === "image-stream" && !f.calls.some(call => call.path.includes("study-reply-stream"))) await sleep(1);
    stream.send(encodeStudyStreamEvent("start", { requestId: delivery === "sse" ? "synthetic-isolation" : f.jobId() }));
    for (const character of raw) {
      const flushed = new Promise<void>(resolve => { delivered = resolve; });
      stream.send(encodeStudyStreamEvent("delta", { text: character }));
      await flushed; // Exercise the real 40ms UI delivery boundary, not only the SSE parser.
    }
    stream.send(encodeStudyStreamEvent("done", { finishReason: "stop", ...(delivery === "image-stream" ? { result: dataFor(raw) } : {}) }));
    stream.close();
    const result = await pending;
    observed.verify();
    assert.equal(observed.received.filter(item => item.kind === "delta").length, raw.length);
    assert.ok(observed.received.some(item => item.reply.displayText === "Kept<diagram>" && item.reply.diagrams?.[0].pending));
    assert.ok(result.reply);
    assertProjectedResult(result);
    assert.equal(result.reply.displayText, "KeptAfter");
    assert.equal(result.reply.evaluation, undefined);
    if (delivery === "image-stream") {
      // Production image deltas are already stripped. A malformed channel is
      // rejected by the existing consistency check, then recovers THIS job's
      // canonical status result; no second generation or queue submission.
      assert.equal(f.calls.filter(call => call.path.includes("study-reply-status")).length, 2);
      assert.equal(f.calls.filter(call => call.path.includes("submit")).length, 1);
    }
  });
}

for (const delivery of ["sse", "image-stream"] as const) for (const failure of ["provider", "incomplete", "malformed"] as const) {
  test(`M2 ${delivery}: ${failure} failure and retry retain only structured partial replies`, async () => {
    const observed = recording();
    const raw = `Kept${node()}<node-evaluation\">{NODE_PAYLOAD_ONLY`;
    const reason = failure === "provider" ? "ai_provider_error" : "stream_malformed";
    const f = transport(delivery, raw, raw, () => {
      let wire = encodeStudyStreamEvent("start", { requestId: delivery === "sse" ? "synthetic-isolation" : f.jobId() })
        + encodeStudyStreamEvent("delta", { text: raw });
      if (failure === "provider") wire += encodeStudyStreamEvent("error", { code: reason, usageRefunded: true });
      if (failure === "malformed") wire += "event: delta\ndata: {invalid-json}\n\n";
      return responseStream(wire);
    }, { reason, usageRefunded: failure === "provider" });
    await assert.rejects(askClaude(messagesFor(delivery), "math", "solve", "synthetic-isolation-token", "default", {
      replyContext: context, onReply: observed.onReply, fetchImpl: f.fetchImpl,
    }), (error: unknown) => (error as { reason?: string }).reason === reason);
    observed.verify();
    assert.equal(observed.received.at(-1)?.reply.displayText, "Kept");
    const retained = observed.received.at(-1)!.reply;
    const retried = recording();
    const result = await askClaude(messagesFor(delivery), "math", "solve", "synthetic-isolation-token", "default", {
      replyContext: { ...context, retained }, onReply: retried.onReply,
      fetchImpl: transport(delivery, `Fresh${node()}`, delivery === "image-stream" ? "Fresh" : `Fresh${node()}`).fetchImpl,
    });
    retried.verify();
    assert.equal(retried.received[0].reply.displayText, "Kept");
    assert.equal(retried.received.find(item => item.kind === "delta")?.reply.displayText, "Fresh");
    assert.ok(result.reply);
    assertProjectedResult(result);
    assert.equal(result.reply.displayText, "Fresh");
    assert.equal(result.reply.evaluation?.targetMessageId, target);
  });
}

for (const delivery of ["sse", "image-stream"] as const) test(`M2 ${delivery}: abort publishes a synchronous payload-free checkpoint and drops pending drawings`, async () => {
  const stream = controlledStream();
  const f = transport(delivery, "unused", "unused", () => new Response(stream.body, { headers: { "Content-Type": "text/event-stream" } }));
  const observed = recording();
  const abort = new AbortController();
  let delivered!: () => void;
  const flushed = new Promise<void>(resolve => { delivered = resolve; });
  const pending = askClaude(messagesFor(delivery), "math", "solve", "synthetic-isolation-token", "default", {
    replyContext: context, signal: abort.signal, fetchImpl: f.fetchImpl,
    onReply(reply, kind) { observed.onReply(reply, kind); if (kind === "delta") delivered(); },
  });
  const rejected = assert.rejects(pending, { name: "AbortError" });
  await stream.opened;
  while (delivery === "image-stream" && !f.calls.some(call => call.path.includes("study-reply-stream"))) await sleep(1);
  stream.send(encodeStudyStreamEvent("start", { requestId: delivery === "sse" ? "synthetic-isolation" : f.jobId() })
    + encodeStudyStreamEvent("delta", { text: `Kept${node()}<diagram>{"schemaVersion":1` }));
  await flushed;
  assert.equal(observed.received.at(-1)?.reply.displayText, "Kept<diagram>");
  stream.send(encodeStudyStreamEvent("delta", { text: "}</diagram>Undisplayed" }));
  await sleep(1);
  abort.abort();
  assert.equal(observed.received.at(-1)?.kind, "stop");
  assert.equal(observed.received.at(-1)?.reply.displayText, "Kept");
  assert.equal(observed.received.at(-1)?.reply.diagrams, undefined);
  await rejected;
  observed.verify();
});

for (const delivery of deliveries) test(`M2 ${delivery}: restored structured history reconstitutes model context without cleaning student text`, async () => {
  const raw = `${body}${node()}`;
  const result = await askClaude(messagesFor(delivery), "math", "solve", "synthetic-isolation-token", "default", {
    replyContext: context, onReply: recording().onReply,
    fetchImpl: transport(delivery, raw, delivery === "image-stream" ? body : raw).fetchImpl,
  });
  assert.ok(result.reply);
  assertProjectedResult(result);
  const literalStudent = '<node-evaluation\">{"source":"student-literal"} and $x<2$';
  const studentMessage = { role: "user", apiContent: literalStudent };
  assert.equal(requestContentFor(studentMessage), literalStudent);
  const modelHistory = requestContentFor({ role: "assistant", ...structuredClone(result.reply) }) as string;
  assert.ok(modelHistory.startsWith("<node-evaluation>"), "only validated stored evidence is intentionally restored for the model");
  assert.doesNotMatch(modelHistory, /targetMessageId|isolation-student-current|node-evaluation\"/);
  assert.equal(modelHistory.match(/<node-evaluation>/g)?.length, 1);
  assert.equal(modelHistory.match(/<diagram>/g)?.length, 1);
  assert.ok(modelHistory.endsWith("After"));
  const followupMessages = [...messagesFor(delivery), { role: "assistant", content: modelHistory }, { role: "user", content: literalStudent }];
  const f = transport(delivery, "Follow-up");
  const observed = recording();
  const followup = await askClaude(followupMessages, "math", "solve", "synthetic-isolation-token", "default", {
    replyContext: context, onReply: observed.onReply, fetchImpl: f.fetchImpl,
  });
  observed.verify();
  assert.ok(followup.reply);
  assertProjectedResult(followup);
  assert.equal(followup.reply.displayText, "Follow-up");
  assert.deepEqual(f.calls.find(call => call.body)?.body?.messages, followupMessages, "model context semantics and user literals survive the API boundary unchanged");
});

const conversationContext: TeachingReplyOptions = {
  ...context, evaluation: false, conversationDiagramCompatibility: true,
};

for (const delivery of deliveries) for (const [name, mode] of [["chat", "chat"], ["explain follow-up", "explain"]] as const) {
  test(`M2 ${delivery}: ${name} compatibility keeps all graph fixtures isolated while removing text metadata`, async () => {
    for (const fixture of fixtures) {
      const canonical = `<题目原文 图形="无">Hidden transcript</题目原文>\nTitle: Hidden title\n${fixture.raw}`;
      const f = transport(delivery, canonical, delivery === "image-stream" ? fixture.live : canonical);
      const observed = recording();
      const result = await askClaude(messagesFor(delivery), "math", mode as StudyMode, "synthetic-isolation-token", "default", {
        replyContext: conversationContext, onReply: observed.onReply, fetchImpl: f.fetchImpl,
      });
      observed.verify();
      assert.ok(result.reply, fixture.name);
      assertProjectedResult(result);
      assert.equal(result.reply.displayText, fixture.text, fixture.name);
      assert.equal(result.reply.diagrams?.length || 0, fixture.cards, fixture.name);
      assert.equal(result.reply.evaluation, undefined, "chat/explain never attaches node evidence");
      assert.equal(result.reply.replyKind, "guidance");
      assert.equal(result.reply.title, "", "the legacy title parser only extracts a trailing title line");
      assert.equal(result.reply.transcript, "Hidden transcript");
      assertDurable(result.reply);
      assertDurable(observed.received.at(-1)!.reply);
      for (const call of f.calls.filter(call => call.body)) {
        assert.equal(Object.hasOwn(call.body!, "conversationDiagramCompatibility"), false,
          "conversation compatibility belongs only to the client projection");
      }
    }
  });
}

const conversationGraphCases = [
  { name: "pure valid graph", raw: diagram, text: "", cards: 1, transientFailure: false, pending: false },
  { name: "closed invalid graph", raw: "Before<diagram>{bad-json}</diagram>After", text: "BeforeAfter", cards: 1, transientFailure: true, pending: false },
  { name: "pure invalid graph", raw: "<diagram>{bad-json}</diagram>", text: "", cards: 1, transientFailure: true, pending: false },
  { name: "unfinished pure graph", raw: '<diagram>{"schemaVersion":1,"fns":[', text: "", cards: 0, transientFailure: false, pending: true },
  { name: "invalid graph with usable alt", raw: '<diagram>{"schemaVersion":1,"type":"unsupported","alt":"Visible fallback"}</diagram>', text: "", cards: 1, transientFailure: false, pending: false },
  { name: "multiple valid graphs", raw: `Before${diagram}${diagram}After`, text: "BeforeAfter", cards: 2, transientFailure: false, pending: false },
];

for (const delivery of deliveries) for (const [name, mode] of [["chat", "chat"], ["explain follow-up", "explain"]] as const) {
  for (const fixture of conversationGraphCases) test(`M2 ${delivery}: ${name} compatibility preserves ${fixture.name} as graph state only`, async () => {
    const canonical = `${fixture.raw}${node({ ...evaluation, targetMessageId: "wrong-student" })}`;
    const observed = recording();
    const f = transport(delivery, canonical, delivery === "image-stream" ? fixture.raw : canonical);
    const result = await askClaude(messagesFor(delivery), "math", mode as StudyMode, "synthetic-isolation-token", "default", {
      replyContext: conversationContext, onReply: observed.onReply, fetchImpl: f.fetchImpl,
    });
    observed.verify();
    assert.ok(result.reply);
    assertProjectedResult(result);
    assert.equal(result.reply.displayText, fixture.text);
    assert.equal(result.reply.diagrams?.length || 0, fixture.cards);
    assert.equal(result.reply.evaluation, undefined);
    const live = observed.received.filter(item => item.kind === "delta");
    if (delivery !== "queue") {
      assert.ok(live.length > 0);
      assert.equal(live.at(-1)?.reply.hasInlineDiagram, true,
        "even pure graphs communicate delivery/composing state without putting their descriptor in text");
      if (fixture.transientFailure) {
        assert.ok(live.some(item => item.reply.diagrams?.some(card => card.rejected && card.alt === "")),
          "the closed failed graph is visible during delivery");
        for (const item of live) assertDurable(item.reply);
      }
      if (fixture.pending) {
        assert.equal(live.at(-1)?.reply.displayText, "<diagram>");
        assert.equal(live.at(-1)?.reply.diagrams?.[0].pending, true);
      }
    } else {
      assert.equal(live.length, 0, "queued canonical delivery has no live drawing state");
    }
    const record = assertDurable(result.reply);
    assertDurable(observed.received.at(-1)!.reply);
    assert.equal(record.diagrams?.length || 0, fixture.cards);
    if (fixture.transientFailure) {
      const at = fixture.text === "" ? 0 : 6;
      assert.deepEqual(result.reply.diagrams, [{ at, rejected: true, alt: "" }]);
      assert.deepEqual(record.diagrams, [{ at, rejected: true, alt: "" }]);
    }
    assert.equal(Object.hasOwn(result.reply, "hasInlineDiagram"), false);
    assert.equal(result.reply.diagrams?.some(card => card.displayOnly) || false, false);
  });
}

for (const delivery of deliveries) for (const [name, mode] of [["chat", "chat"], ["explain follow-up", "explain"]] as const) {
  test(`M2 ${delivery}: ${name} compatibility ignores every node schema and binding rather than promoting tolerant data`, async () => {
    for (const value of [
      evaluation,
      { ...evaluation, schemaVersion: "1" },
      { ...evaluation, source: "user" },
      { ...evaluation, verdict: "unknown" },
      { ...evaluation, targetMessageId: target },
      { ...evaluation, targetMessageId: "wrong-student" },
    ]) {
      const canonical = `Kept${node(value)}`;
      const observed = recording();
      const result = await askClaude(messagesFor(delivery), "math", mode as StudyMode, "synthetic-isolation-token", "default", {
        replyContext: conversationContext, onReply: observed.onReply,
        fetchImpl: transport(delivery, canonical, delivery === "image-stream" ? "Kept" : canonical).fetchImpl,
      });
      observed.verify();
      assert.ok(result.reply);
      assertProjectedResult(result);
      assert.equal(result.reply.displayText, "Kept");
      assert.equal(result.reply.evaluation, undefined);
      assert.equal(result.reply.replyKind, "guidance");
      assertDurable(result.reply);
    }
  });
}

for (const delivery of deliveries) test(`M2 ${delivery}: conversation compatibility cannot change evaluation-enabled solve behavior`, async () => {
  const observed = recording();
  const raw = `Kept<diagram>{bad-json}</diagram>${node()}`;
  const result = await askClaude(messagesFor(delivery), "math", "solve", "synthetic-isolation-token", "default", {
    replyContext: { ...context, conversationDiagramCompatibility: true }, onReply: observed.onReply,
    fetchImpl: transport(delivery, raw, delivery === "image-stream" ? "Kept<diagram>{bad-json}</diagram>" : raw).fetchImpl,
  });
  observed.verify();
  assert.ok(result.reply);
  assertProjectedResult(result);
  assert.equal(result.reply.displayText, "Kept");
  assert.deepEqual(result.reply.diagrams, [{ at: 4, rejected: true, alt: "" }]);
  assert.equal(result.reply.evaluation?.targetMessageId, target);
  for (const item of observed.received) {
    assert.equal(Object.hasOwn(item.reply, "hasInlineDiagram"), false);
    assert.equal(item.reply.diagrams?.some(card => card.displayOnly) || false, false);
  }
  const withoutFlag = recording();
  const baseline = await askClaude(messagesFor(delivery), "math", "solve", "synthetic-isolation-token", "default", {
    replyContext: context, onReply: withoutFlag.onReply,
    fetchImpl: transport(delivery, raw, delivery === "image-stream" ? "Kept<diagram>{bad-json}</diagram>" : raw).fetchImpl,
  });
  withoutFlag.verify();
  assert.deepEqual(result.reply, baseline.reply, "compatibility flag cannot alter evaluation-enabled final projection");
  assert.deepEqual(observed.received.map(item => ({ kind: item.kind, reply: item.reply })),
    withoutFlag.received.map(item => ({ kind: item.kind, reply: item.reply })),
    "compatibility flag cannot alter evaluation-enabled live or stop snapshots");
});

for (const delivery of ["sse", "image-stream"] as const) test(`M2 ${delivery}: compatible abort and retry persist closed failures and drop pending drawings`, async () => {
  const stream = controlledStream();
  const f = transport(delivery, "unused", "unused", () => new Response(stream.body, { headers: { "Content-Type": "text/event-stream" } }));
  const observed = recording();
  const abort = new AbortController();
  let delivered!: () => void;
  const flushed = new Promise<void>(resolve => { delivered = resolve; });
  const pending = askClaude(messagesFor(delivery), "math", "explain", "synthetic-isolation-token", "default", {
    replyContext: conversationContext, signal: abort.signal, fetchImpl: f.fetchImpl,
    onReply(reply, kind) { observed.onReply(reply, kind); if (kind === "delta") delivered(); },
  });
  const rejected = assert.rejects(pending, { name: "AbortError" });
  await stream.opened;
  while (delivery === "image-stream" && !f.calls.some(call => call.path.includes("study-reply-stream"))) await sleep(1);
  stream.send(encodeStudyStreamEvent("start", { requestId: delivery === "sse" ? "synthetic-isolation" : f.jobId() })
    + encodeStudyStreamEvent("delta", { text: `${node()}<diagram>{bad-json}</diagram><diagram>{"schemaVersion":1` }));
  await flushed;
  const live = observed.received.at(-1)!.reply;
  assert.equal(live.displayText, "<diagram>");
  assert.equal(live.hasInlineDiagram, true);
  assert.deepEqual(live.diagrams?.filter(card => !card.pending), [{ at: 0, rejected: true, alt: "" }]);
  assert.equal(live.diagrams?.filter(card => card.pending).length, 1);
  assertDurable(live);
  abort.abort();
  const stop = observed.received.at(-1)!;
  assert.equal(stop.kind, "stop", "abort still publishes the safe checkpoint synchronously");
  assert.equal(stop.reply.displayText, "");
  assert.equal(stop.reply.diagrams?.some(card => card.pending) || false, false);
  assert.deepEqual(stop.reply.diagrams, [{ at: 0, rejected: true, alt: "" }]);
  assert.equal(stop.reply.hasInlineDiagram, true);
  assertDurable(stop.reply);
  await rejected;
  observed.verify();

  const retry = recording();
  const result = await askClaude(messagesFor(delivery), "math", "explain", "synthetic-isolation-token", "default", {
    replyContext: { ...conversationContext, retained: stop.reply }, onReply: retry.onReply,
    fetchImpl: transport(delivery, `${diagram}${node()}`, delivery === "image-stream" ? diagram : `${diagram}${node()}`).fetchImpl,
  });
  retry.verify();
  assert.equal(retry.received[0].reply.hasInlineDiagram, true);
  assert.deepEqual(retry.received[0].reply.diagrams, [{ at: 0, rejected: true, alt: "" }],
    "the existing failed graph stays visible until the first new delta");
  assert.equal(retry.received.find(item => item.kind === "delta")?.reply.diagrams?.some(card => card.displayOnly) || false, false);
  assert.ok(result.reply);
  assertProjectedResult(result);
  assert.equal(result.reply.displayText, "");
  assert.equal(result.reply.diagrams?.length, 1);
  assert.equal(result.reply.evaluation, undefined);
  assert.equal(assertDurable(result.reply).diagrams?.length, 1);
});
