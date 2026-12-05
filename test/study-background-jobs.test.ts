import test from "node:test";
import assert from "node:assert/strict";
import { createStudyJobHandlers, cleanupStudyJobs, STUDY_DURABLE_RESULT_RETENTION_MS } from "../cloudflare/compat/_lib/study-jobs.ts";
import { createAskClaudeHandler } from "../cloudflare/api/ai/study-answer.js";
import { studyJobDatabase } from "./support-study-job-db.ts";

const owner = "22222222-2222-4222-8222-222222222222";
const jobId = "11111111-1111-4111-8111-111111111111";
const nextId = "33333333-3333-4333-8333-333333333333";
const image = { type: "image", source: { type: "base64", media_type: "image/jpeg", data: btoa("offline-photo") } };
const input = (mode = "solve", images = false, thinking = true) => ({ jobId, mode, subject: mode === "chat" ? "general" : "math",
  durable: true, stream: true, thinking, recoveryProtocol: 1,
  messages: [{ role: "user", content: images ? [image, { type: "text", text: "Study this question." }] : "Study this question." }] });
const tick = () => new Promise(resolve => setTimeout(resolve, 0));

function fixture({ pauseProvider = false, cancelBeforeProvider = false, answer = "A complete durable answer." } = {}) {
  const db = studyJobDatabase();
  let userId = owner, providerCalls = 0, queueCalls = 0;
  let releaseProvider!: () => void;
  let providerSignal: AbortSignal | undefined;
  let handlers!: ReturnType<typeof createStudyJobHandlers>;
  handlers = createStudyJobHandlers({
    getClient: () => db.client, requireUser: async () => ({ id: userId }),
    env: { URL: "https://offline.invalid", STUDY_WORKER_SECRET: "mock", STUDY_IMAGE_STREAM_ENABLED: "1", STUDY_TIMING_RUNTIME: "cloudflare" },
    getProductMode: async () => "subscriptions", assertModeFeature: async () => {}, assertActive: async () => {},
    fetchImpl: async () => { queueCalls++; return new Response(null, { status: 202 }); },
    makeAnswer: (options: any) => createAskClaudeHandler({
      ...options, env: { DEEPSEEK_API_KEY: "offline" },
      getProductMode: async () => "subscriptions", assertModeFeature: async () => {}, loadPromptMemories: async () => null,
      onTokenReservation: async (info: any) => {
        await options.onTokenReservation(info);
        if (cancelBeforeProvider) await handlers.cancel({ httpMethod: "POST", body: JSON.stringify({ jobId, mode: "solve" }) });
      },
      tokenPricingForModel: () => ({ provider: "deepseek", model: "deepseek-flash",
        rates: { inputPerToken: 1 / 24000, cachedInputPerToken: 1 / 24000, outputPerToken: 1 / 24000, reasoningPerToken: 1 / 24000, imagePerToken: 1 / 24000 },
        imageTokenReservePerImage: 4096, maxCompletionTokens: 384000 }),
      fetchImpl: async (_url: RequestInfo | URL, init?: RequestInit) => {
        providerCalls++; providerSignal = init?.signal ?? undefined;
        if (pauseProvider) await new Promise<void>(resolve => { releaseProvider = resolve; });
        if (JSON.parse(String(init?.body)).stream) {
          const data = { id: "offline-provider", choices: [{ delta: { content: answer }, finish_reason: "stop" }],
            usage: { prompt_tokens: 100, completion_tokens: 40 } };
          return new Response(`data: ${JSON.stringify(data)}\n\ndata: [DONE]\n\n`, { headers: { "Content-Type": "text/event-stream" } });
        }
        return Response.json({ id: "offline-provider", choices: [{ message: { content: answer }, finish_reason: "stop" }],
          usage: { prompt_tokens: 100, completion_tokens: 40 } });
      },
    } as any),
  } as any);
  const submit = (body = input(), signal?: AbortSignal) => handlers.submit({ httpMethod: "POST", body: JSON.stringify(body), signal });
  const status = async (id = jobId) => JSON.parse((await handlers.status({ httpMethod: "GET", queryStringParameters: { jobId: id } })).body);
  const run = (id = jobId) => handlers.worker({ httpMethod: "POST", headers: { "x-study-worker-secret": "mock" }, body: JSON.stringify({ jobId: id }) });
  const cancel = (id = jobId, mode = "solve") => handlers.cancel({ httpMethod: "POST", body: JSON.stringify({ jobId: id, mode }) });
  return { db, handlers, submit, status, run, cancel,
    counts: () => ({ providerCalls, queueCalls }), providerSignal: () => providerSignal,
    release: () => releaseProvider(), asUser: (value: string) => { userId = value; },
    ready: async () => { for (let n = 0; n < 100 && !releaseProvider; n++) await tick(); assert.ok(releaseProvider); },
  };
}

for (const mode of ["solve", "explain", "chat"]) for (const images of [false, true]) for (const thinking of [false, true]) {
  test(`durable ${mode}/${images ? "image" : "text"}/thinking=${thinking}: disconnect cannot own execution; same full receipt replays once`, async () => {
    const f = fixture();
    const controller = new AbortController();
    const submitted = await f.submit(input(mode, images, thinking), controller.signal);
    assert.equal(submitted.statusCode, 202);
    assert.equal(JSON.parse(submitted.body).transport, "observer");
    controller.abort();
    await Promise.all([f.run(), f.run()]);
    for (let n = 0; n < 3; n++) {
      const receipt = await f.status();
      assert.equal(receipt.status, "succeeded");
      assert.equal(JSON.parse(receipt.response.body).content[0].text, "A complete durable answer.");
      await f.submit(input(mode, images, thinking));
    }
    assert.equal(f.counts().providerCalls, 1);
    assert.equal(f.db.calls.filter(call => call.name === "reserve_provider_token_usage").length, 1);
    assert.equal(f.db.calls.filter(call => call.name === "settle_study_reply_token_usage_if_owner").length, 1);
    assert.ok(f.db.rows.get(jobId).parsed_result);
  });
}

test("durable structured question extraction persists and replays the complete original format", async () => {
  const catalog = '<题目列表>{"questions":[{"imageIndexes":[1],"number":1,"label":"1","transcript":"x+1=2","transcriptComplete":true,"hasFigure":false}]}</题目列表>';
  const f = fixture({ answer: catalog });
  await f.submit({ ...input("solve", true), phase: "question_extraction" } as any);
  await f.run();
  assert.equal(JSON.parse((await f.status()).response.body).content[0].text, catalog);
  await f.status(); assert.equal(f.counts().providerCalls, 1);
});

test("immutable durable input rejects reused IDs after full payload removal", async () => {
  const f = fixture(); await f.submit(); await f.run();
  assert.equal(f.db.rows.get(jobId).request_payload, null);
  const changed = await f.submit({ ...input(), messages: [{ role: "user", content: "A different request." }] });
  assert.equal(changed.statusCode, 409); assert.equal(JSON.parse(changed.body).reason, "study_job_request_mismatch");
  assert.equal(f.counts().providerCalls, 1);
});

test("identical durable input from a different turn waits for its own key instead of binding another session's job", async () => {
  const f = fixture(); await f.submit();
  const waiting = JSON.parse((await f.submit({ ...input(), jobId: nextId })).body);
  assert.equal(waiting.jobId, nextId); assert.equal(waiting.status, "waiting_for_previous");
  assert.equal(waiting.activeJobId, jobId); assert.equal(waiting.resumed, undefined);
  assert.equal(f.db.rows.has(nextId), false);
  await f.run(); await f.submit({ ...input(), jobId: nextId });
  assert.ok(f.db.rows.has(nextId)); assert.equal(f.counts().providerCalls, 1);
});

test("cancel before admission and routine cleanup leave a tombstone: a late submit never generates", async () => {
  const f = fixture();
  assert.equal((await f.cancel()).statusCode, 200);
  await cleanupStudyJobs(f.db.client, Date.now() + 8 * 24 * 60 * 60_000);
  assert.ok(f.db.rows.has(jobId));
  const late = JSON.parse((await f.submit()).body);
  assert.equal(late.cancelled, true); assert.equal(late.status, "failed");
  await f.run(); assert.equal(f.counts().providerCalls, 0); assert.equal(f.counts().queueCalls, 0);
});

test("cancel queued task prevents claim and releases same-mode admission for a new turn", async () => {
  const f = fixture(); await f.submit(); await f.cancel(); await f.run();
  assert.equal(f.counts().providerCalls, 0);
  assert.equal((await f.submit({ ...input(), jobId: nextId })).statusCode, 202);
  assert.equal(f.db.rows.get(nextId).status, "queued");
});

test("cancel after reservation but before atomic provider start makes zero provider calls and releases once", async () => {
  const f = fixture({ cancelBeforeProvider: true }); await f.submit(); await f.run();
  const receipt = await f.status(); assert.equal(receipt.cancelled, true); assert.equal(receipt.status, "failed");
  assert.equal(receipt.billingStatus, "not_required");
  assert.equal(f.counts().providerCalls, 0);
  assert.equal(f.db.rows.get(jobId).provider_started_at, undefined);
  assert.equal(f.db.calls.filter(call => call.name === "release_study_reply_token_usage_if_owner").length, 1);
  assert.equal(f.db.calls.filter(call => call.name === "settle_study_reply_token_usage_if_owner").length, 0);
});

test("cancel after provider start suppresses late delivery; Stop loops cannot admit another same-mode executor", async () => {
  const f = fixture({ pauseProvider: true }); await f.submit(); const running = f.run(); await f.ready();
  assert.ok(f.db.rows.get(jobId).provider_started_at);
  await f.cancel(); await f.cancel();
  for (let n = 0; n < 3; n++) {
    const next = JSON.parse((await f.submit({ ...input(), jobId: nextId })).body);
    assert.equal(next.status, "waiting_for_previous");
    assert.equal(next.activeJobId, jobId);
    assert.equal(f.db.rows.has(nextId), false);
  }
  assert.equal((await f.status()).cancelled, true);
  assert.equal((await f.status()).executionStatus, "running");
  assert.equal(f.providerSignal()?.aborted, false);
  f.release(); await running;
  const receipt = await f.status();
  assert.equal(receipt.status, "failed"); assert.equal(receipt.cancelled, true);
  assert.equal(JSON.parse(receipt.response.body).reason, "study_job_cancelled");
  assert.ok(f.db.rows.get(jobId).parsed_result);
  assert.equal(f.db.rows.get(jobId).billing_status, "settled");
  assert.equal(f.db.calls.filter(call => call.name === "settle_study_reply_token_usage_if_owner").length, 1);
  await f.run(); assert.equal(f.counts().providerCalls, 1);
  assert.equal((await f.submit({ ...input(), jobId: nextId })).statusCode, 202);
  assert.ok(f.db.rows.has(nextId));
});

test("foreign account cannot read or cancel original task, or suppress its delivery", async () => {
  const f = fixture(); await f.submit(); f.asUser("44444444-4444-4444-8444-444444444444");
  assert.equal((await f.cancel()).statusCode, 404);
  assert.equal((await f.status()).reason, "study_job_not_found");
  assert.equal(f.db.rows.get(jobId).cancel_requested_at, undefined);
  f.asUser(owner); await f.run(); assert.equal((await f.status()).status, "succeeded");
});

test("full receipt survives lost finalization and polling replays original billing without regeneration", async () => {
  const f = fixture(); await f.submit(); f.db.failFinalization(true); await f.run();
  assert.ok(f.db.rows.get(jobId).parsed_result); assert.equal((await f.status()).status, "running");
  f.db.failFinalization(false);
  assert.equal((await f.status()).status, "succeeded");
  assert.equal(f.counts().providerCalls, 1);
  assert.equal(f.db.calls.filter(call => call.name === "settle_study_reply_token_usage_if_owner").length, 1);
});

test("durable receipt survives 24h and day 7; day 8 keeps an expired identity instead of recharging", async () => {
  const f = fixture(); await f.submit(); await f.run();
  const finished = Date.parse(f.db.rows.get(jobId).result_persisted_at);
  for (const elapsed of [25 * 60 * 60_000, STUDY_DURABLE_RESULT_RETENTION_MS]) {
    await cleanupStudyJobs(f.db.client, finished + elapsed);
    assert.equal((await f.status()).status, "succeeded");
    await f.submit(); await f.run(); assert.equal(f.counts().providerCalls, 1);
  }
  await cleanupStudyJobs(f.db.client, finished + 8 * 24 * 60 * 60_000);
  const expired = await f.status();
  assert.equal(expired.status, "failed"); assert.equal(JSON.parse(expired.response.body).reason, "study_job_result_expired");
  assert.equal(f.db.rows.get(jobId).parsed_result, null);
  await f.submit(); await f.run(); assert.equal(f.counts().providerCalls, 1);
});

test("unmigrated durable admission fails before dispatch/provider and invalid durable field is rejected", async () => {
  const f = fixture(); const from = f.db.client.from;
  f.db.client.from = (table: string) => {
    const query = from(table); const select = query.select;
    query.select = (fields: string) => fields.includes("request_hash")
      ? { eq() { return this; }, maybeSingle: async () => ({ error: { code: "42703", message: "request_hash is missing" } }) }
      : select(fields);
    return query;
  };
  const failed = await f.submit(); assert.equal(failed.statusCode, 503);
  assert.equal(JSON.parse(failed.body).reason, "database_migration_required");
  assert.equal(f.counts().queueCalls, 0); assert.equal(f.counts().providerCalls, 0);
  assert.equal((await f.submit({ ...input(), durable: "yes" } as any)).statusCode, 400);
});

test("failed durable answers expire their private body and preview after seven days while retaining accounting evidence and identity", async () => {
  const f = fixture(); await f.submit();
  const row = f.db.rows.get(jobId);
  const old = new Date(Date.now() - 8 * 24 * 60 * 60_000).toISOString();
  Object.assign(row, { status: "failed", created_at: old, finished_at: old,
    progress_text: "Private partial", progress_revision: 15, parsed_result: { content: [{ type: "text", text: "Private answer" }] },
    response: { statusCode: 502, body: "Private failure details" }, provider_usage: { prompt_tokens: 10, completion_tokens: 12 },
    reservation_key: "unknown-ledger", billing_status: "pending", last_error_code: "provider_result_unknown" });
  await cleanupStudyJobs(f.db.client, Date.parse(row.finished_at) + 8 * 24 * 60 * 60_000);
  assert.equal(row.request_payload, null); assert.equal(row.parsed_result, null); assert.equal(row.progress_text, null);
  assert.equal(JSON.parse(row.response.body).reason, "study_job_result_expired");
  assert.ok(row.request_hash); assert.equal(row.reservation_key, "unknown-ledger"); assert.equal(row.billing_status, "pending");
  assert.deepEqual(row.provider_usage, { prompt_tokens: 10, completion_tokens: 12 });
  assert.equal(row.last_error_code, "provider_result_unknown");
  await f.submit(); await f.run(); assert.equal(f.counts().providerCalls, 0);
});

test("day-eight pending settlement drops all answer/input body but keeps a fenced receipt marker and original image count; recovery settles once and returns 410", async () => {
  const f = fixture(); await f.submit(input("solve", true));
  const row = f.db.rows.get(jobId), before = new Date(Date.now() - 8 * 24 * 60 * 60_000).toISOString();
  Object.assign(row, { status: "needs_reconcile", attempt_count: 1, created_at: before, started_at: before,
    heartbeat_at: before, provider_started_at: before, provider_completed_at: before, result_persisted_at: before,
    parsed_result: { content: [{ type: "text", text: "Private complete answer" }] }, progress_text: "Private partial",
    reservation_key: "original-reservation", reserved_credits: 12, provider_usage: { prompt_tokens: 100, completion_tokens: 40 },
    provider_usage_present: true, billing_status: "pending", finished_at: null, response: null,
    request_payload: { ...row.request_payload, reservationSnapshot: { reservationKey: "original-reservation", reservedCredits: 12 },
      usageSnapshot: { planKey: "pro", quotaUsed: 10 } },
  });
  await cleanupStudyJobs(f.db.client, Date.now());
  assert.ok(row.result_expired_at); assert.deepEqual(row.parsed_result, { content: [], expired: true });
  assert.equal(row.progress_text, null); assert.equal(row.request_payload.imageCount, 1);
  assert.doesNotMatch(JSON.stringify(row.request_payload), /offline-photo|Study this question|base64/);
  assert.equal(row.reservation_key, "original-reservation"); assert.equal(row.billing_status, "pending");
  const receipt = await f.status(); assert.equal(receipt.status, "failed");
  assert.equal(JSON.parse(receipt.response.body).reason, "study_job_result_expired");
  assert.equal(receipt.response.statusCode, 410); assert.equal(receipt.billingStatus, "settled");
  await f.status(); await f.run();
  assert.equal(f.db.calls.filter(call => call.name === "settle_study_reply_token_usage_if_owner").length, 1);
  assert.equal(f.counts().providerCalls, 0);
  await f.cancel(); assert.equal((await f.status()).cancelled, true);
});
