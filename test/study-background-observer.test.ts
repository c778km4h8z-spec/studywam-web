import test from "node:test";
import assert from "node:assert/strict";
import { createStudyJobHandlers } from "../cloudflare/compat/_lib/study-jobs.ts";
import { createAskClaudeHandler } from "../cloudflare/api/ai/study-answer.js";
import { createStudyJobObserver } from "../cloudflare/compat/_lib/study-job-observer.ts";
import { SseParser, type SseEvent } from "../shared/sse.ts";
import { studyJobDatabase } from "./support-study-job-db.ts";

const id = "11111111-1111-4111-8111-111111111111";
const owner = "22222222-2222-4222-8222-222222222222";
const tick = () => new Promise(resolve => setTimeout(resolve, 0));

function fixture() {
  const db = studyJobDatabase();
  let providerCalls = 0, providerCancelled = 0, queueCalls = 0;
  const visibleDeltas: string[] = [];
  let upstream!: ReadableStreamDefaultController<Uint8Array>;
  let providerSignal: AbortSignal | undefined;
  const handlers = createStudyJobHandlers({
    getClient: () => db.client, requireUser: async () => ({ id: owner }), unlimitedMode: true,
    env: { URL: "https://offline.invalid", STUDY_WORKER_SECRET: "mock", STUDY_TIMING_RUNTIME: "cloudflare", STUDY_IMAGE_STREAM_ENABLED: "1" },
    fetchImpl: async () => { queueCalls++; return new Response(null, { status: 202 }); },
    assertActive: async () => {},
    makeAnswer: (options: any) => createAskClaudeHandler({ ...options, unlimitedMode: true,
      onVisibleDelta: async (text: string) => { visibleDeltas.push(text); await options.onVisibleDelta?.(text); },
      env: { DEEPSEEK_API_KEY: "offline" }, loadPromptMemories: async () => null,
      fetchImpl: async (_url: unknown, init: RequestInit) => {
        providerCalls++; providerSignal = init.signal ?? undefined;
        assert.equal(JSON.parse(String(init.body)).stream, true);
        return new Response(new ReadableStream<Uint8Array>({ start(c) { upstream = c; }, cancel() { providerCancelled++; } }),
          { headers: { "Content-Type": "text/event-stream" } });
      },
    } as any),
  } as any);
  const frame = (delta: object, final = false) => upstream.enqueue(new TextEncoder().encode(
    `data: ${JSON.stringify({ id: "offline-provider", choices: [{ delta, finish_reason: final ? "stop" : null }],
      ...(final ? { usage: { prompt_tokens: 10, completion_tokens: 20 } } : {}) })}\n\n${final ? "data: [DONE]\n\n" : ""}`));
  const submit = () => handlers.submit({ httpMethod: "POST", body: JSON.stringify({ jobId: id, subject: "math", mode: "solve", durable: true,
    stream: true, messages: [{ role: "user", content: "Show the steps." }] }) });
  const run = () => handlers.worker({ httpMethod: "POST", headers: { "x-study-worker-secret": "mock" }, body: JSON.stringify({ jobId: id }) });
  const connect = (after = 0, signal?: AbortSignal) => handlers.stream({ httpMethod: "GET", signal,
    queryStringParameters: { jobId: id, after: String(after) } });
  return { db, handlers, submit, run, connect, frame, finish: () => upstream.close(), fail: (error: Error) => upstream.error(error),
    counts: () => ({ providerCalls, providerCancelled, queueCalls }), signal: () => providerSignal,
    visibleDeltas: () => [...visibleDeltas],
    ready: async () => { for (let n = 0; n < 100 && !upstream; n++) await tick(); assert.ok(upstream); },
  };
}

test("foreground observer receives a delta before completion; hiding it leaves the sole Queue provider alive and reconnect resumes suffix", async () => {
  const f = fixture(); const receipt = await f.submit(); assert.equal(JSON.parse(receipt.body).transport, "observer");
  const running = f.run(); await f.ready();
  const observerAbort = new AbortController();
  const response = await f.connect(0, observerAbort.signal); assert.equal(response.statusCode, 200);
  const reader = (response.body as ReadableStream<Uint8Array>).getReader();
  const decoder = new TextDecoder(), parser = new SseParser();
  const events: SseEvent[] = [];
  while (!events.some(event => event.event === "start")) {
    const chunk = await reader.read(); events.push(...parser.push(decoder.decode(chunk.value)));
  }
  f.frame({ reasoning_content: "private reasoning must never be shown" });
  f.frame({ content: "First step." });
  while (!events.some(event => event.event === "delta")) {
    const chunk = await reader.read(); events.push(...parser.push(decoder.decode(chunk.value)));
  }
  assert.equal(events.find(event => event.event === "delta")!.data, JSON.stringify({ text: "First step." }));
  assert.equal(f.db.rows.get(id).status, "running");
  assert.equal(events.some(event => event.event === "done"), false);
  observerAbort.abort(); await reader.cancel();
  assert.equal(f.signal()?.aborted, false); assert.equal(f.counts().providerCancelled, 0);
  f.frame({ content: '\nSecond step.\n<node-evaluation>{"schemaVersion":1,"source":"ai","verdict":"stuck"}</node-evaluation>\n标题：private title' }, true);
  f.finish(); await running;
  const reconnected = await f.connect("First step.".length);
  const finalWire = await new Response(reconnected.body).text();
  const resumed = new SseParser().push(finalWire);
  const suffix = resumed.filter(event => event.event === "delta").map(event => JSON.parse(event.data).text).join("");
  assert.equal(suffix, "\nSecond step.");
  assert.doesNotMatch(suffix, /reasoning|node-evaluation|private title/);
  const done = resumed.find(event => event.event === "done")!;
  assert.match(JSON.parse(done.data).result.content[0].text, /node-evaluation/);
  assert.deepEqual(f.counts(), { providerCalls: 1, providerCancelled: 0, queueCalls: 1 });
});

test("duplicate observers and offset resume are read-only; cancellation markers hide both preview and full answer", async () => {
  const f = fixture(); await f.submit(); const running = f.run(); await f.ready();
  f.frame({ content: "Visible prefix." }, true); f.finish(); await running;
  const responses = await Promise.all([f.connect(), f.connect(8)]);
  const wires = await Promise.all(responses.map(response => new Response(response.body).text()));
  assert.ok(wires.every(wire => wire.includes("event: done")));
  assert.equal(f.counts().providerCalls, 1);
  await f.handlers.cancel({ httpMethod: "POST", body: JSON.stringify({ jobId: id, mode: "solve" }) });
  const suppressed = await new Response((await f.connect()).body).text();
  assert.match(suppressed, /study_job_cancelled/); assert.doesNotMatch(suppressed, /Visible prefix|event: done|event: delta/);
});

test("progress storage outage preserves provider and authoritative final result; final-only observer fallback still completes", async () => {
  const f = fixture(); const original = f.db.client.from;
  f.db.client.from = (table: string) => {
    const query = original(table), update = query.update;
    query.update = (fields: Record<string, unknown>) => {
      if ("progress_text" in fields) {
        const failed: any = { eq: () => failed, select: () => failed, maybeSingle: async () => ({ error: new Error("progress outage") }) };
        return failed;
      }
      return update(fields);
    };
    return query;
  };
  await f.submit(); const running = f.run(); await f.ready();
  f.frame({ content: "Full authoritative answer." }, true); f.finish(); await running;
  const wire = await new Response((await f.connect()).body).text();
  assert.match(wire, /event: done/); assert.match(wire, /Full authoritative answer/);
  assert.equal(f.counts().providerCalls, 1); assert.equal(f.counts().providerCancelled, 0);
});

test("blocked preview write does not stall provider deltas; final drain saves the coalesced tail before receipt", async () => {
  const f = fixture();
  let releaseWrite!: () => void, writeStarted!: () => void;
  const gate = new Promise<void>(resolve => { releaseWrite = resolve; });
  const started = new Promise<void>(resolve => { writeStarted = resolve; });
  const snapshots: string[] = [];
  let inFlight = 0, maximumInFlight = 0;
  const original = f.db.client.from.bind(f.db.client);
  f.db.client.from = (table: string) => {
    const query = original(table);
    const update = query.update;
    query.update = (fields: Record<string, unknown>) => {
      update(fields);
      if (typeof fields.progress_text === "string") {
        snapshots.push(fields.progress_text);
        const then = query.then;
        query.then = (resolve: any, reject: any) => {
          inFlight++; maximumInFlight = Math.max(maximumInFlight, inFlight); writeStarted();
          return (snapshots.length === 1 ? gate : Promise.resolve()).then(() => then(resolve, reject)).finally(() => { inFlight--; });
        };
      }
      return query;
    };
    return query;
  };
  await f.submit(); const running = f.run(); await f.ready();
  f.frame({ content: "First " });
  await started;
  f.frame({ content: "second." }, true); f.finish();
  await tick(); await tick();
  assert.deepEqual(f.visibleDeltas(), ["First", " second."], "provider consumed the next token while the first DB write remained blocked");
  assert.equal(maximumInFlight, 1);
  assert.equal(snapshots.length, 1, "the tail waits behind the in-flight snapshot");
  assert.equal(f.db.calls.some(call => call.name === "persist_study_reply_provider_result"), false);
  releaseWrite(); await running;
  assert.equal(maximumInFlight, 1);
  assert.equal(snapshots.at(-1), "First second.");
  assert.equal(f.db.rows.get(id).progress_text, "First second.");
  assert.equal(f.db.rows.get(id).status, "succeeded");
});

test("a lost execution during an in-flight preview write fences receipt and settlement", async () => {
  const f = fixture();
  let releaseWrite!: () => void, writeStarted!: () => void;
  const gate = new Promise<void>(resolve => { releaseWrite = resolve; });
  const started = new Promise<void>(resolve => { writeStarted = resolve; });
  const original = f.db.client.from.bind(f.db.client);
  f.db.client.from = (table: string) => {
    const query = original(table), update = query.update;
    query.update = (fields: Record<string, unknown>) => {
      update(fields);
      if (typeof fields.progress_text === "string") {
        const then = query.then;
        query.then = (resolve: any, reject: any) => { writeStarted(); return gate.then(() => then(resolve, reject)); };
      }
      return query;
    };
    return query;
  };
  await f.submit(); const running = f.run(); await f.ready();
  f.frame({ content: "Stale prefix" }); await started;
  f.frame({ content: " and tail" }, true); f.finish();
  f.db.rows.get(id).attempt_count++;
  releaseWrite();
  const receipt = await running;
  assert.equal(JSON.parse(receipt.body).status, "stale_executor");
  assert.equal(f.db.calls.some(call => ["persist_study_reply_provider_result", "settle_study_reply_token_usage_if_owner", "finalize_study_reply_job"].includes(call.name)), false);
});

test("provider failure waits for blocked preview write before terminal failure", async () => {
  const f = fixture();
  let releaseWrite!: () => void, writeStarted!: () => void;
  const gate = new Promise<void>(resolve => { releaseWrite = resolve; });
  const started = new Promise<void>(resolve => { writeStarted = resolve; });
  let writes = 0;
  const original = f.db.client.from.bind(f.db.client);
  f.db.client.from = (table: string) => {
    const query = original(table), update = query.update;
    query.update = (fields: Record<string, unknown>) => {
      update(fields);
      if (typeof fields.progress_text === "string") {
        writes++;
        const then = query.then;
        query.then = (resolve: any, reject: any) => { writeStarted(); return gate.then(() => then(resolve, reject)); };
      }
      return query;
    };
    return query;
  };
  await f.submit(); const running = f.run(); await f.ready();
  f.frame({ content: "Visible before failure" }); await started;
  f.fail(new Error("provider stream dropped"));
  await tick(); await tick();
  assert.equal(f.db.rows.get(id).status, "running");
  assert.equal(f.db.calls.some(call => call.name === "finalize_study_reply_job"), false);
  releaseWrite(); await running;
  assert.equal(f.db.rows.get(id).status, "failed");
  assert.equal(f.db.rows.get(id).progress_text, "Visible before failure");
  const terminalWrites = writes;
  await tick();
  assert.equal(writes, terminalWrites, "no delayed preview write runs after terminal failure");
});

test("observer reconnect limit, invalid offset, missing owner and transient read errors never report done", async () => {
  for (const [load, after, code] of [
    [async () => ({ status: "running", progress_text: "" }), 0, "study_observer_reconnect"],
    [async () => ({ status: "running", progress_text: "a" }), 2, "study_observer_offset_invalid"],
    [async () => null, 0, "study_job_not_found"],
    [async () => { throw new Error("read unavailable"); }, 0, "study_observer_unavailable"],
    [async () => ({ status: "succeeded", result_expired_at: new Date().toISOString(), progress_text: "private prefix",
      response: { statusCode: 410, body: JSON.stringify({ reason: "study_job_result_expired" }) } }), 0, "study_job_result_expired"],
  ] as const) {
    const wire = await new Response(createStudyJobObserver({ jobId: id, load, after, maxDurationMs: 0 })).text();
    assert.ok(wire.includes(code)); assert.doesNotMatch(wire, /event: done/);
  }
});
