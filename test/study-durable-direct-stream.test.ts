import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createStudyJobHandlers } from "../cloudflare/compat/_lib/study-jobs.ts";
import { createAskClaudeHandler } from "../cloudflare/api/ai/study-answer.js";
import { queueFetch, queueRuntimeEnv } from "../cloudflare/api/jobs/legacy-runtime.ts";
import { createStudyJobStream } from "../shared/studyJobStream.ts";
import { SseParser, type SseEvent } from "../shared/sse.ts";
import { studyJobDatabase } from "./support-study-job-db.ts";

const id = "11111111-1111-4111-8111-111111111111";
const owner = "22222222-2222-4222-8222-222222222222";
const tick = () => new Promise<void>(resolve => setTimeout(resolve, 0));
function gate() {
  let release!: () => void;
  const promise = new Promise<void>(resolve => { release = resolve; });
  return { promise, release };
}
async function until(check: () => unknown) {
  for (let n = 0; n < 100 && !check(); n++) await tick();
  assert.ok(check(), "offline operation must make progress");
}
function watch(body: ReadableStream<Uint8Array>) {
  const reader = body.getReader(), parser = new SseParser(), decoder = new TextDecoder();
  const events: SseEvent[] = [];
  const done = (async () => {
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      events.push(...parser.push(decoder.decode(chunk.value)));
    }
    return events;
  })();
  return { events, done, cancel: () => reader.cancel() };
}
function fixture(enabled: string | null = "1", options: { durableStream?: boolean } = {}) {
  const db = studyJobDatabase();
  let providerCalls = 0, providerCancelled = 0, observerReads = 0;
  const sent: Array<{ message: unknown; options: unknown }> = [];
  const tracked: Promise<void>[] = [];
  const env = queueRuntimeEnv({ ASSETS: { fetch: async () => new Response() }, STUDY_DURABLE_STREAM_ENABLED: enabled ?? undefined });
  const originalFrom = db.client.from.bind(db.client);
  db.client.from = (table: string) => {
    const q = originalFrom(table), select = q.select;
    q.select = (fields: string) => {
      if (fields?.includes("progress_text,progress_revision,progress_search")) observerReads++;
      return select(fields);
    };
    return q;
  };
  let upstream!: ReadableStreamDefaultController<Uint8Array>;
  let providerSignal: AbortSignal | undefined;
  const handlers = createStudyJobHandlers({
    getClient: () => db.client, requireUser: async () => ({ id: owner }), env,
    getProductMode: async () => "subscriptions", assertModeFeature: async () => {}, assertActive: async () => {}, ...options,
    fetchImpl: queueFetch({ ASSETS: { fetch: async () => new Response() },
      STUDY_JOBS: { send: async (message, options) => { sent.push({ message, options }); } } }),
    makeAnswer: (options: any) => createAskClaudeHandler({ ...options,
      env: { DEEPSEEK_API_KEY: "offline" }, loadPromptMemories: async () => null,
      getProductMode: async () => "subscriptions", assertModeFeature: async () => {},
      tokenPricingForModel: () => ({ provider: "deepseek", model: "deepseek-flash",
        rates: { inputPerToken: 1 / 24000, cachedInputPerToken: 1 / 24000, outputPerToken: 1 / 24000, reasoningPerToken: 1 / 24000, imagePerToken: 1 / 24000 },
        imageTokenReservePerImage: 4096, maxCompletionTokens: 384000 }),
      fetchImpl: async (_url: unknown, init: RequestInit) => {
        providerCalls++; providerSignal = init.signal ?? undefined;
        assert.equal(JSON.parse(String(init.body)).stream, true);
        return new Response(new ReadableStream<Uint8Array>({ start(c) { upstream = c; }, cancel() { providerCancelled++; } }),
          { headers: { "Content-Type": "text/event-stream" } });
      },
    } as any),
  } as any);
  const frame = (delta: object, final = false) => {
    upstream.enqueue(new TextEncoder().encode(`data: ${JSON.stringify({ id: "offline-provider", choices: [{ delta, finish_reason: final ? "stop" : null }],
      ...(final ? { usage: { prompt_tokens: 400, completion_tokens: 80 } } : {}) })}\n\n${final ? "data: [DONE]\n\n" : ""}`));
    if (final) upstream.close();
  };
  const submit = (overrides: Record<string, unknown> = {}) => handlers.submit({ httpMethod: "POST", body: JSON.stringify({ jobId: id,
    subject: "math", mode: "solve", durable: true, stream: true, messages: [{ role: "user", content: "Show the steps." }], ...overrides }) });
  const run = (extra: Record<string, unknown> = {}) => handlers.worker({ httpMethod: "POST", headers: { "x-study-worker-secret": "cloudflare-queue-runtime" },
    body: JSON.stringify({ jobId: id, ...extra }) });
  const connect = (after = 0, signal?: AbortSignal, track = true) => handlers.stream({ httpMethod: "GET", signal,
    ...(track ? { trackExecution: (p: Promise<void>) => { tracked.push(p); } } : {}),
    queryStringParameters: { jobId: id, after: String(after) } });
  return { db, env, handlers, submit, run, connect, frame, sent, tracked,
    fail: () => upstream.error(new Error("offline provider failure")),
    ready: () => until(() => upstream), counts: () => ({ providerCalls, providerCancelled, observerReads }), signal: () => providerSignal };
}
const count = (f: ReturnType<typeof fixture>, name: string) => f.db.calls.filter(call => call.name === name).length;

test("durable direct stream bypasses observer reads, backs up through delayed Queue, saves canonical result and bills once", async () => {
  const f = fixture();
  assert.equal(JSON.parse((await f.submit()).body).transport, "observer");
  assert.equal(f.db.rows.get(id).request_payload.deliveryMode, "durable_stream");
  assert.deepEqual(f.sent, [{ message: { family: "study_reply", jobId: id }, options: { delaySeconds: 4 } }]);
  const response = await f.connect(), stream = watch(response.body);
  await f.ready();
  assert.equal(JSON.parse((await f.run()).body).status, "ignored", "backup Queue cannot claim the running direct job");
  f.frame({ reasoning_content: "private chain of thought" });
  f.frame({ content: "First step." });
  await until(() => stream.events.some(event => event.event === "delta"));
  assert.equal(f.db.rows.get(id).status, "running");
  assert.equal(f.counts().observerReads, 0);
  f.frame({ content: " Second step." }, true);
  const events = await stream.done; await Promise.all(f.tracked);
  assert.equal(events.at(-1)?.event, "done");
  assert.deepEqual(JSON.parse(events.at(-1)!.data).result, JSON.parse(f.db.rows.get(id).response.body));
  assert.doesNotMatch(JSON.stringify(events), /private chain|reasoning_content/);
  for (const name of ["reserve_provider_token_usage", "begin_study_reply_provider", "mark_deepseek_provider_started", "persist_study_reply_provider_result", "settle_study_reply_token_usage_if_owner"]) assert.equal(count(f, name), 1, name);
  assert.equal(count(f, "claim_study_reply_job"), 2, "one successful stream claim and one losing Queue claim; no worker re-claim");
  assert.equal(count(f, "release_study_reply_token_usage_if_owner"), 0);
  assert.equal(f.counts().providerCalls, 1);
});

test("delayed Queue alone executes an accepted durable stream for a polling-only client, even after switch disable", async () => {
  const f = fixture(); await f.submit(); f.env.STUDY_DURABLE_STREAM_ENABLED = "0";
  const running = f.run(); await f.ready(); f.frame({ content: "Queue backup answer." }, true); await running;
  const status = JSON.parse((await f.handlers.status({ httpMethod: "GET", queryStringParameters: { jobId: id } })).body);
  assert.equal(status.status, "succeeded"); assert.equal(status.transport, "observer");
  assert.match(status.response.body, /Queue backup answer/);
  assert.equal(f.counts().providerCalls, 1); assert.equal(count(f, "settle_study_reply_token_usage_if_owner"), 1);
});

test("two streams that both read queued race at the atomic claim; loser becomes read-only observer", async () => {
  const f = fixture(); await f.submit();
  const original = f.db.client.rpc.bind(f.db.client), both = gate(); let attempts = 0;
  f.db.client.rpc = async (name: string, args: any) => {
    if (name === "claim_study_reply_job") { attempts++; if (attempts === 2) both.release(); await both.promise; }
    return original(name, args);
  };
  const responses = await Promise.all([f.connect(), f.connect()]);
  const streams = responses.map(response => watch(response.body));
  await f.ready(); f.frame({ content: "Only one answer." }, true);
  const events = await Promise.all(streams.map(stream => stream.done));
  assert.equal(attempts, 2); assert.equal(f.tracked.length, 1);
  assert.ok(events.every(list => list.at(-1)?.event === "done"));
  assert.ok(f.counts().observerReads > 0); assert.equal(f.counts().providerCalls, 1);
  assert.equal(f.db.rows.get(id).attempt_count, 1); assert.equal(count(f, "reserve_provider_token_usage"), 1);
});

test("Queue winning first makes stream an observer without another provider or reservation", async () => {
  const f = fixture(); await f.submit();
  const running = f.run(); await f.ready();
  const stream = watch((await f.connect()).body);
  f.frame({ content: "Queue owns this turn." }, true); await running; await stream.done;
  assert.equal(f.tracked.length, 0); assert.ok(f.counts().observerReads > 0);
  assert.equal(count(f, "claim_study_reply_job"), 1); assert.equal(count(f, "reserve_provider_token_usage"), 1);
});

test("disconnect closes delivery promptly while tracked execution persists and settles; reconnect resumes only suffix", async () => {
  const f = fixture(); await f.submit(); const abort = new AbortController();
  const stream = watch((await f.connect(0, abort.signal)).body);
  await f.ready(); f.frame({ content: "First step." });
  await until(() => stream.events.some(event => event.event === "delta"));
  abort.abort(); await stream.done;
  assert.equal(f.signal()?.aborted, false); assert.equal(f.counts().providerCancelled, 0);
  assert.equal(f.db.rows.get(id).status, "running");
  f.frame({ content: " Second step." }, true); await Promise.all(f.tracked);
  assert.equal(f.db.rows.get(id).status, "succeeded");
  const resumed = await watch((await f.connect("First step.".length)).body).done;
  assert.equal(resumed.filter(e => e.event === "delta").map(e => JSON.parse(e.data).text).join(""), " Second step.");
  assert.equal(resumed.at(-1)?.event, "done"); assert.equal(f.counts().providerCalls, 1);
  assert.equal(count(f, "settle_study_reply_token_usage_if_owner"), 1);
});

test("an already aborted stream signal and reader.cancel do not suppress the claimed durable executor", async () => {
  for (const alreadyAborted of [true, false]) {
    const f = fixture(); await f.submit(); const abort = new AbortController();
    if (alreadyAborted) abort.abort();
    const response = await f.connect(0, abort.signal);
    const reader = (response.body as ReadableStream<Uint8Array>).getReader();
    await reader.cancel(); await f.ready();
    assert.equal(f.signal()?.aborted, false);
    f.frame({ content: "Still saved." }, true); await Promise.all(f.tracked);
    assert.equal(f.db.rows.get(id).status, "succeeded"); assert.equal(f.counts().providerCancelled, 0);
  }
});

test("flag defaults off, old durable jobs and nonstream clients preserve ordinary immediate Queue admission", async () => {
  for (const [enabled, overrides] of [[null, {}], ["0", {}], ["true", {}], ["1", { stream: false }]] as const) {
    const f = fixture(enabled); await f.submit(overrides);
    assert.equal(f.db.rows.get(id).request_payload.deliveryMode, undefined);
    assert.deepEqual(f.sent[0].options, undefined);
    const running = f.run(); await f.ready();
    const stream = watch((await f.connect()).body);
    f.frame({ content: "Original queue answer." }, true); await running; await stream.done;
    assert.equal(f.tracked.length, 0); assert.equal(f.counts().providerCalls, 1);
  }
});

test("missing lifetime tracker leaves durable job queued for backup; offset subscriptions never claim", async () => {
  for (const [after, track] of [[0, false], [1, true]] as const) {
    const f = fixture(); await f.submit();
    const stream = watch((await f.connect(after, undefined, track)).body);
    await tick(); await stream.cancel(); await stream.done;
    assert.equal(count(f, "claim_study_reply_job"), 0); assert.equal(f.db.rows.get(id).status, "queued");
    assert.equal(f.counts().providerCalls, 0);
  }
});

test("initial thinking precedes request gates; provider-start thinking never waits for preview storage", async () => {
  const f = fixture(); await f.submit();
  const reservation = gate(), begin = gate(), thinkingWrite = gate();
  const originalRpc = f.db.client.rpc.bind(f.db.client); let reservationEntered = false, beginEntered = false, previewEntered = false;
  f.db.client.rpc = async (name: string, args: any) => {
    if (name === "reserve_provider_token_usage") { reservationEntered = true; await reservation.promise; }
    if (name === "begin_study_reply_provider") { beginEntered = true; await begin.promise; }
    return originalRpc(name, args);
  };
  const originalFrom = f.db.client.from.bind(f.db.client);
  f.db.client.from = (table: string) => {
    const q = originalFrom(table), update = q.update;
    q.update = (fields: any) => {
      update(fields);
      if ("thinking_started_at" in fields) {
        const then = q.then;
        q.then = (resolve: any, reject: any) => { previewEntered = true; return thinkingWrite.promise.then(() => then(resolve, reject)); };
      }
      return q;
    };
    return q;
  };
  const stream = watch((await f.connect()).body);
  await until(() => reservationEntered && stream.events.some(e => e.event === "thinking"));
  assert.deepEqual(stream.events.map(e => e.event), ["start", "thinking"]);
  assert.equal(f.counts().providerCalls, 0); reservation.release();
  await until(() => beginEntered); assert.equal(f.counts().providerCalls, 0);
  begin.release(); await f.ready();
  await until(() => stream.events.filter(e => e.event === "thinking").length >= 2 && previewEntered);
  f.frame({ content: "Delivered despite thinking DB gate." }, true);
  await until(() => stream.events.some(e => e.event === "delta"));
  assert.equal(count(f, "persist_study_reply_provider_result"), 0, "execution lifetime includes pending preview persistence");
  thinkingWrite.release(); await stream.done; await Promise.all(f.tracked);
  assert.equal(f.db.rows.get(id).status, "succeeded");
});

test("blocked answer preview writes do not delay direct deltas", async () => {
  const f = fixture(); await f.submit(); const preview = gate(); let blocked = false;
  const originalFrom = f.db.client.from.bind(f.db.client);
  f.db.client.from = (table: string) => {
    const q = originalFrom(table), update = q.update;
    q.update = (fields: any) => {
      update(fields);
      if ("progress_text" in fields) {
        const then = q.then;
        q.then = (resolve: any, reject: any) => { blocked = true; return preview.promise.then(() => then(resolve, reject)); };
      }
      return q;
    };
    return q;
  };
  const stream = watch((await f.connect()).body); await f.ready();
  f.frame({ content: "First " }); await until(() => blocked);
  f.frame({ content: "second." }, true);
  await until(() => stream.events.filter(e => e.event === "delta").map(e => JSON.parse(e.data).text).join("") === "First second.");
  assert.equal(f.counts().observerReads, 0); assert.equal(count(f, "persist_study_reply_provider_result"), 0);
  preview.release(); await stream.done; await Promise.all(f.tracked);
  assert.equal(f.db.rows.get(id).progress_text, "First second.");
});

test("direct provider failure releases the sole reservation once and never sends done", async () => {
  const f = fixture(); await f.submit(); const stream = watch((await f.connect()).body);
  await f.ready(); f.fail(); const events = await stream.done; await Promise.all(f.tracked);
  assert.equal(events.at(-1)?.event, "error"); assert.equal(f.db.rows.get(id).status, "failed");
  assert.equal(count(f, "reserve_provider_token_usage"), 1); assert.equal(count(f, "release_study_reply_token_usage_if_owner"), 1);
  assert.equal(count(f, "settle_study_reply_token_usage_if_owner"), 0);
  await f.run(); assert.equal(f.counts().providerCalls, 1);
});

test("finalization outage preserves original receipt and settlement and reconnect/status only recover persistence", async () => {
  const f = fixture(); await f.submit(); f.db.failFinalization(true);
  const stream = watch((await f.connect()).body); await f.ready(); f.frame({ content: "Canonical answer." }, true);
  const events = await stream.done; await Promise.all(f.tracked);
  assert.equal(events.at(-1)?.event, "error"); assert.ok(f.db.rows.get(id).parsed_result);
  assert.equal(f.db.rows.get(id).billing_status, "settled");
  f.db.failFinalization(false);
  const status = await f.handlers.status({ httpMethod: "GET", queryStringParameters: { jobId: id } });
  assert.equal(JSON.parse(status.body).status, "succeeded");
  assert.equal((await watch((await f.connect()).body).done).at(-1)?.event, "done");
  assert.equal(f.counts().providerCalls, 1); assert.equal(count(f, "settle_study_reply_token_usage_if_owner"), 1);
});

test("stale provider-started and needs_reconcile claims never reexecute or release an unknown reservation", async () => {
  for (const status of ["running", "needs_reconcile"]) {
    const f = fixture(); await f.submit();
    const row = f.db.rows.get(id);
    Object.assign(row, { status, attempt_count: 1, provider_started_at: "2026-01-01T00:00:00Z", heartbeat_at: "2026-01-01T00:00:00Z",
      reservation_key: "unknown-provider-reservation", reserved_credits: 12 });
    // Model the authoritative SQL outcome for an uncertain started provider.
    // The shared boundary fixture only implements queued claims; SQL fencing
    // and stale transitions are separately exercised by its PGlite tests.
    const rpc = f.db.client.rpc.bind(f.db.client);
    f.db.client.rpc = async (name: string, args: any) => {
      if (name === "claim_study_reply_job") {
        row.status = "needs_reconcile"; row.last_error_code = "provider_result_unknown";
        return { data: [structuredClone(row)], error: null };
      }
      return rpc(name, args);
    };
    const response = await f.run(); assert.equal(JSON.parse(response.body).status, "needs_reconcile");
    const events = await watch((await f.connect()).body).done;
    assert.equal(events.at(-1)?.event, "error"); assert.equal(f.tracked.length, 0);
    assert.equal(f.counts().providerCalls, 0); assert.equal(row.reservation_key, "unknown-provider-reservation");
    assert.equal(row.reserved_credits, 12); assert.equal(count(f, "release_study_reply_token_usage_if_owner"), 0);
  }
});

test("external worker JSON cannot inject a claimed row to execute a running task", async () => {
  const f = fixture(); await f.submit(); const stream = watch((await f.connect()).body); await f.ready();
  const forged = structuredClone(f.db.rows.get(id)); forged.attempt_count = 999;
  assert.equal(JSON.parse((await f.run({ claimedJob: forged })).body).status, "ignored");
  f.frame({ content: "Single owner." }, true); await stream.done;
  assert.equal(f.counts().providerCalls, 1); assert.equal(f.db.rows.get(id).attempt_count, 1);
});

test("shared opt-in durable delivery tracks execution even when its input signal was already aborted", async () => {
  const abort = new AbortController(); abort.abort(); const pending = gate(); let finished = false;
  let tracked!: Promise<void>;
  const stream = createStudyJobStream({ jobId: id, signal: abort.signal, detachExecution: true,
    track: p => { tracked = p; }, run: async (_emit, signal) => {
      assert.equal(signal.aborted, false); await pending.promise; finished = true; return {};
    } });
  assert.equal(await new Response(stream).text(), ""); assert.equal(finished, false);
  pending.release(); await tracked; assert.equal(finished, true);
});

test("status recovery dispatch does not inherit the initial four-second backup delay", async () => {
  const f = fixture(); await f.submit();
  f.db.rows.get(id).last_dispatched_at = "2026-01-01T00:00:00Z";
  await f.handlers.status({ httpMethod: "GET", queryStringParameters: { jobId: id } });
  assert.equal(f.sent.length, 2);
  assert.deepEqual(f.sent[1], { message: { family: "study_reply", jobId: id }, options: undefined });
});

test("receipt persisted between the stream read and claim recovers under that epoch and replays through observer", async () => {
  const f = fixture(); await f.submit();
  const payload = structuredClone(f.db.rows.get(id).request_payload);
  const running = f.run(); await f.ready(); f.frame({ content: "Already generated." }, true); await running;
  const row = f.db.rows.get(id);
  Object.assign(row, { status: "running", request_payload: payload, response: null });
  const from = f.db.client.from.bind(f.db.client);
  f.db.client.from = (table: string) => {
    const q = from(table), select = q.select;
    q.select = (fields: string) => {
      select(fields);
      if (fields?.startsWith("id,status,response,request_hash,")) {
        const then = q.then;
        q.then = (resolve: any, reject: any) => then((result: any) => resolve({ ...result, data: { ...result.data,
          status: "queued", parsed_result: null, response: null, provider_started_at: null } }), reject);
      }
      return q;
    };
    return q;
  };
  const rpc = f.db.client.rpc.bind(f.db.client);
  f.db.client.rpc = async (name: string, args: any) => {
    if (name === "claim_study_reply_job") {
      // SQL permits a fresh epoch for finalizing an existing provider receipt.
      row.attempt_count++;
      return { data: [structuredClone(row)], error: null };
    }
    return rpc(name, args);
  };
  const events = await watch((await f.connect()).body).done; await Promise.all(f.tracked);
  assert.equal(f.tracked.length, 1); assert.ok(f.counts().observerReads > 0);
  assert.equal(events.at(-1)?.event, "done");
  assert.equal(events.filter(event => event.event === "delta").map(event => JSON.parse(event.data).text).join(""), "Already generated.");
  assert.equal(f.counts().providerCalls, 1); assert.equal(count(f, "reserve_provider_token_usage"), 1);
  assert.equal(count(f, "settle_study_reply_token_usage_if_owner"), 1);
});


test("native durable handler preserves the flag, provider transport and execution lifetime plumbing", async () => {
  assert.equal(queueRuntimeEnv({ ASSETS: { fetch: async () => new Response() }, STUDY_DURABLE_STREAM_ENABLED: "1" }).STUDY_DURABLE_STREAM_ENABLED, "1");
  assert.equal(queueRuntimeEnv({ ASSETS: { fetch: async () => new Response() } }).STUDY_DURABLE_STREAM_ENABLED, undefined);
  const source = await readFile(new URL("../cloudflare/api/handlers/async-jobs.ts", import.meta.url), "utf8");
  const stream = source.slice(source.indexOf("export async function handleStudyReplyStream("), source.indexOf("export async function handleBatchCheckSubmit("));
  assert.match(stream, /env: queueRuntimeEnv\(env\)/);
  assert.match(stream, /createAskClaudeHandler\(\{ \.\.\.options, env, fetchImpl: fetch \}/);
  assert.match(stream, /signal: request\.signal/);
  assert.match(stream, /trackExecution: context \? \(promise: Promise<void>\) => context\.waitUntil\(promise\) : undefined/);
});

test("a caller with its own switch (teammate rounds) decides stream admission instead of the home-page flag", async () => {
  for (const [enabled, durableStream, expected] of [[null, true, "durable_stream"], ["1", false, undefined], ["1", undefined, "durable_stream"]] as const) {
    const f = fixture(enabled, { durableStream }); await f.submit();
    assert.equal(f.db.rows.get(id).request_payload.deliveryMode, expected);
  }
});

test("a status poll during the live stream's settle cannot settle the same reply a second time", async () => {
  const f = fixture();
  const held = gate();
  let reachedSettle = false;
  const rpc = f.db.client.rpc.bind(f.db.client);
  f.db.client.rpc = async (name: string, args: any) => {
    if (name === "record_study_reply_provider_usage_if_owner" && !reachedSettle) { reachedSettle = true; await held.promise; }
    return rpc(name, args);
  };
  const warnings: unknown[] = [], warn = console.warn;
  console.warn = (...args: unknown[]) => { warnings.push(args); };
  try {
    await f.submit();
    const stream = watch((await f.connect()).body);
    await f.ready();
    f.frame({ content: "Whole answer." }, true);
    await until(() => reachedSettle);
    // Receipt persisted, billing still pending, executor alive: the window of the 09:04 race.
    assert.equal(f.db.rows.get(id).billing_status, "pending");
    assert.ok(f.db.rows.get(id).parsed_result);
    const polled: string[] = [];
    try {
      for (let poll = 0; poll < 3; poll++) {
        polled.push(JSON.parse((await f.handlers.status({ httpMethod: "GET", queryStringParameters: { jobId: id } })).body).status);
      }
    } finally { held.release(); }
    await stream.done; await Promise.allSettled(f.tracked);
    assert.deepEqual(polled, ["running", "running", "running"], "status polls leave the live executor to settle");
  } finally { console.warn = warn; }
  assert.equal(f.db.rows.get(id).status, "succeeded");
  assert.equal(count(f, "record_study_reply_provider_usage_if_owner"), 1, "usage recorded once");
  assert.equal(count(f, "settle_study_reply_token_usage_if_owner"), 1, "settled once");
  assert.equal(warnings.length, 0, JSON.stringify(warnings));
});

test("a status poll still recovers a persisted receipt once its executor has gone quiet", async () => {
  const f = fixture();
  const held = gate();
  let reachedSettle = false;
  const rpc = f.db.client.rpc.bind(f.db.client);
  f.db.client.rpc = async (name: string, args: any) => {
    if (name === "record_study_reply_provider_usage_if_owner" && !reachedSettle) { reachedSettle = true; await held.promise; }
    return rpc(name, args);
  };
  await f.submit();
  const stream = watch((await f.connect()).body);
  await f.ready();
  f.frame({ content: "Whole answer." }, true);
  await until(() => reachedSettle);
  // The executor died after persisting: no heartbeat for longer than the grace.
  const quiet = new Date(Date.now() - 60_000).toISOString();
  Object.assign(f.db.rows.get(id), { result_persisted_at: quiet, heartbeat_at: quiet });
  const status = JSON.parse((await f.handlers.status({ httpMethod: "GET", queryStringParameters: { jobId: id } })).body);
  assert.equal(status.status, "succeeded");
  assert.equal(count(f, "settle_study_reply_token_usage_if_owner"), 1);
  stream.cancel(); held.release(); await Promise.allSettled(f.tracked);
});
