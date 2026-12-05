import test from "node:test";
import assert from "node:assert/strict";
import { createAskClaudeHandler } from "../cloudflare/api/ai/study-answer.js";
import { createStudyJobHandlers } from "../cloudflare/compat/_lib/study-jobs.ts";
import { createNotebookStudyContextLoader } from "../cloudflare/api/notebookStudy/context.ts";
import { queueRuntimeEnv } from "../cloudflare/api/jobs/legacy-runtime.ts";
import type { CloudflareEnv } from "../cloudflare/api/types.ts";
import { resolveProviderTokenPricing } from "../shared/providerTokenBilling.ts";
import { DEEPSEEK_V41_FLASH_MODEL } from "../shared/deepseekModels.ts";
import { studyJobDatabase } from "./support-study-job-db.ts";

const owner = "22222222-2222-4222-8222-222222222222";
const jobId = "11111111-1111-4111-8111-111111111111";
const context = { notebookId: "nb-billing", studyMode: "learn" as const, l1: "Due reviews: 2", l2: "Selected question: x+2=4" };
const price = { ...resolveProviderTokenPricing("deepseek", DEEPSEEK_V41_FLASH_MODEL), maxCompletionTokens: 100 };
const image = { type: "image", source: { type: "base64", media_type: "image/png", data: btoa("offline-image") } };
type ProviderInput = { messages: Array<{ role: string; content: unknown }>; stream?: boolean };
type Reservation = { estimate: { inputTokenEstimate: number; imageTokenEstimate: number } };

function fixture({ admission = false, enabled = true, failSettings = false } = {}) {
  const calls: string[] = [], inputs: ProviderInput[] = [], reservations: Reservation[] = [];
  let writable = true, bookExists = true;
  const env = { DEEPSEEK_API_KEY: "offline-test", STUDY_ADMISSION_RPC: admission ? "1" : "0", NOTEBOOK_STUDY_ENABLED: enabled ? "true" : "false" };
  const loader = createNotebookStudyContextLoader({ env,
    access: async () => ({ writable }), owned: async () => {
      if (!bookExists) throw Object.assign(new Error("notebook deleted"), { statusCode: 404, reason: "notebook_not_found" });
    }, settings: async () => {
      calls.push("settings");
      if (failSettings) throw Object.assign(new Error("settings unavailable"), { statusCode: 503, reason: "feature_storage_unavailable" });
      return { notebookId: context.notebookId, brief: "Trusted server brief", updatedAt: "2026-10-13" };
    }, log() {} });
  const fetchImpl: typeof fetch = async (_url, init) => {
    calls.push("provider");
    const input = JSON.parse(String(init?.body)) as ProviderInput;
    inputs.push(input);
    const usage = { prompt_tokens: 50, completion_tokens: 10 };
    return input.stream
      ? new Response(`data: ${JSON.stringify({ id: "offline-provider", choices: [{ delta: { content: "Try the inverse operation." }, finish_reason: "stop" }], usage })}\n\ndata: [DONE]\n\n`, { headers: { "Content-Type": "text/event-stream" } })
      : Response.json({ id: "offline-provider", choices: [{ message: { content: "Try the inverse operation." }, finish_reason: "stop" }], usage });
  };
  const options = { env, fetchImpl, tokenPricingForModel: () => price, loadNotebookStudyContext: loader,
    getProductMode: async () => "subscriptions" as const,
    assertModeFeature: async () => ({ feature: null, planKey: null, basePlanKey: null, effectivePlanKey: null, pendingAdvanceApplied: false, entitlement: null }),
    loadPromptMemories: async () => ({ text: "Earlier learning memory", contextText: "Earlier learning memory", ids: {}, used: [], tools: null, markUsed() {} }),
  };
  const client = { async rpc(name: string, args: Record<string, unknown>) {
    calls.push(name);
    const base = { ok: true, access_mode: "subscription", plan_key: "max", quota_limit: 600, quota_used: 0,
      remaining: 600, topup_balance: 0, model_usage: {}, model_allowed: true,
      reservation_key: args.p_reservation_key, reserved_credits: args.p_reserved_credits, reason: null };
    if (name === "admit_study_answer") return { data: [{ ...base, admission: "ok", provider_started: false }], error: null };
    if (name === "reserve_provider_token_usage") return { data: [base], error: null };
    if (name === "mark_deepseek_provider_started") return { data: [{ ok: true, status: "provider_started" }], error: null };
    if (name === "record_deepseek_provider_usage") return { data: [{ ok: true, status: "provider_completed" }], error: null };
    if (name === "settle_deepseek_token_usage") return { data: [{ ok: true, status: "settled", charged_credits: 1, released_credits: 0, quota_used: 1, topup_balance: 0 }], error: null };
    throw new Error(`Unexpected RPC ${name}`);
  } };
  const capture = async (info: { reservation: Reservation }) => { reservations.push(info.reservation); };
  const handler = createAskClaudeHandler({ ...options, getClient: () => client, requireUser: async () => ({ id: owner, user_metadata: {} }), onTokenReservation: capture });
  return { calls, inputs, reservations, options, capture, handler,
    downgrade: () => { writable = false; }, disable: () => { env.NOTEBOOK_STUDY_ENABLED = "false"; },
    failSettings: () => { failSettings = true; }, removeBook: () => { bookExists = false; } };
}

const messages = (later: boolean, withImage = false) => [
  ...(later ? [{ role: "user", content: "First attempt" }, { role: "assistant", content: "What operation would undo addition?" }] : []),
  { role: "user", content: withImage ? [image, { type: "text", text: "Subtract two?" }] : "Subtract two?" },
];

for (const stream of [false, true]) for (const admission of [false, true]) {
  test(`${stream ? "SSE" : "JSON"} ${admission ? "atomic" : "legacy"} reserves L1, L2 and trusted brief on initial and later turns`, async () => {
    for (const later of [false, true]) {
      const f = fixture({ admission });
      const response = await f.handler({ httpMethod: "POST", headers: {}, body: JSON.stringify({ subject: "math", mode: "solve",
        messages: messages(later), notebookContext: context, stream }) });
      assert.equal(response.statusCode, 200, await new Response(response.body).text());
      assert.equal(f.inputs.length, 1);
      assert.equal(f.reservations.length, 1);
      const system = f.inputs[0].messages[0].content as string;
      assert.ok(system.indexOf("Earlier learning memory") < system.indexOf("<notebook-study-data>"));
      assert.match(system, /Trusted server brief/);
      assert.match(system, /Due reviews: 2/);
      assert.match(system, /Selected question: x\+2=4/);
      const textChars = messages(later).reduce((sum, message) => sum + String(message.content).length, 0);
      assert.equal(f.reservations[0].estimate.inputTokenEstimate, system.length + textChars);
      assert.equal(f.reservations[0].estimate.imageTokenEstimate, 0);
      const reserve = admission ? "admit_study_answer" : "reserve_provider_token_usage";
      assert.equal(f.calls.filter(call => call === reserve).length, 1);
      assert.ok(f.calls.indexOf("settings") < f.calls.indexOf(reserve));
      assert.equal(f.calls.filter(call => call === "settle_deepseek_token_usage").length, 1);
    }
  });
}

function imageHandlers(f: ReturnType<typeof fixture>, db: ReturnType<typeof studyJobDatabase>, options: { modeLocked?: boolean; banned?: boolean } = {}) {
  const env = { ...f.options.env, URL: "https://offline.invalid", STUDY_WORKER_SECRET: "offline-secret",
    STUDY_TIMING_RUNTIME: "cloudflare", STUDY_IMAGE_STREAM_ENABLED: "1" };
  return createStudyJobHandlers({ getClient: () => db.client, requireUser: async () => ({ id: owner, user_metadata: {} }), env,
      getProductMode: async () => "subscriptions", assertModeFeature: async () => {
        if (options.modeLocked) throw Object.assign(new Error("Explain is locked on this plan"), { statusCode: 403, reason: "explain_locked" });
      }, assertActive: async () => {
        if (options.banned) throw Object.assign(new Error("Account is banned"), { statusCode: 403, reason: "account_banned" });
      },
      loadNotebookStudyContext: f.options.loadNotebookStudyContext, fetchImpl: async () => new Response(null, { status: 202 }),
      makeAnswer: (options: Record<string, unknown>) => {
        assert.equal(options.loadNotebookStudyContext, f.options.loadNotebookStudyContext, "worker keeps the same loader to recheck permissions");
        const original = options.onTokenReservation as (info: unknown) => Promise<void>;
        return createAskClaudeHandler({ ...options, ...f.options, loadNotebookStudyContext: options.loadNotebookStudyContext as typeof f.options.loadNotebookStudyContext,
          onTokenReservation: async (info: { reservation: Reservation }) => { await f.capture(info); await original(info); } });
      },
    } as any);
}

for (const streamed of [false, true]) test(`${streamed ? "image stream" : "image queue"} rechecks and reserves notebook data on initial and later turns`, async () => {
  for (const later of [false, true]) {
    const f = fixture(), db = studyJobDatabase();
    const handlers = imageHandlers(f, db);
    const submitted = await handlers.submit({ httpMethod: "POST", headers: {}, body: JSON.stringify({ subject: "math", mode: "solve",
      jobId, notebookContext: context, messages: messages(later, true), stream: streamed }) });
    assert.equal(submitted.statusCode, 202, submitted.body);
    assert.deepEqual(db.rows.get(jobId).request_payload.notebookContext, context);
    if (streamed) {
      const response = await handlers.stream({ httpMethod: "GET", headers: {}, queryStringParameters: { jobId } });
      assert.equal(response.statusCode, 200);
      await new Response(response.body).text();
    } else await handlers.worker({ httpMethod: "POST", headers: { "x-study-worker-secret": "offline-secret" }, body: JSON.stringify({ jobId }) });
    assert.equal(db.rows.get(jobId).status, "succeeded");
    assert.equal(f.calls.filter(call => call === "settings").length, 2);
    assert.equal(f.inputs.length, 1);
    const system = f.inputs[0].messages[0].content as string;
    assert.match(system, /Trusted server brief/);
    const textChars = messages(later).reduce((sum, message) => sum + String(message.content).length, 0);
    assert.equal(f.reservations[0].estimate.inputTokenEstimate, system.length + textChars);
    assert.ok(f.reservations[0].estimate.imageTokenEstimate > 0);
    assert.equal(db.calls.filter(call => call.name === "reserve_provider_token_usage").length, 1);
    assert.equal(db.calls.filter(call => call.name === "settle_study_reply_token_usage_if_owner").length, 1);
  }
});

for (const streamed of [false, true]) test(`${streamed ? "image stream" : "image queue"} fails closed when notebook access changes after submission`, async () => {
  for (const changed of ["downgrade", "disable", "failSettings", "removeBook"] as const) {
    const f = fixture(), db = studyJobDatabase(), handlers = imageHandlers(f, db);
    const submitted = await handlers.submit({ httpMethod: "POST", headers: {}, body: JSON.stringify({ subject: "math", mode: "solve",
      jobId, notebookContext: context, messages: messages(false, true), stream: streamed }) });
    assert.equal(submitted.statusCode, 202, submitted.body);
    f[changed]();
    if (streamed) {
      const response = await handlers.stream({ httpMethod: "GET", headers: {}, queryStringParameters: { jobId } });
      await new Response(response.body).text();
    } else await handlers.worker({ httpMethod: "POST", headers: { "x-study-worker-secret": "offline-secret" }, body: JSON.stringify({ jobId }) });
    const row = db.rows.get(jobId);
    assert.equal(row.status, "failed", changed);
    assert.equal(row.response.statusCode, changed === "failSettings" ? 503 : changed === "removeBook" ? 404 : 403);
    assert.equal(f.inputs.length, 0, changed);
    assert.equal(f.reservations.length, 0, changed);
    assert.ok(!db.calls.some(call => call.name === "reserve_provider_token_usage"), changed);
  }
});

for (const streamed of [false, true]) test(`${streamed ? "image stream" : "image queue"} reconnects to a completed owned result after notebook access changes`, async () => {
  for (const changed of ["downgrade", "disable", "failSettings", "removeBook"] as const) {
    const f = fixture(), db = studyJobDatabase(), handlers = imageHandlers(f, db);
    const event = { httpMethod: "POST", headers: {}, body: JSON.stringify({ subject: "math", mode: "solve",
      jobId, notebookContext: context, messages: messages(false, true), stream: streamed }) };
    assert.equal((await handlers.submit(event)).statusCode, 202);
    if (streamed) {
      const response = await handlers.stream({ httpMethod: "GET", headers: {}, queryStringParameters: { jobId } });
      await new Response(response.body).text();
    } else await handlers.worker({ httpMethod: "POST", headers: { "x-study-worker-secret": "offline-secret" }, body: JSON.stringify({ jobId }) });
    const completedResponse = structuredClone(db.rows.get(jobId).response);
    assert.equal(db.rows.get(jobId).status, "succeeded");
    const previousCalls = [...f.calls];
    f[changed]();
    const reconnected = await imageHandlers(f, db).submit(event);
    assert.equal(reconnected.statusCode, 202, reconnected.body);
    assert.equal(JSON.parse(reconnected.body).jobId, jobId);
    assert.equal(JSON.parse(reconnected.body).status, "succeeded");
    assert.deepEqual(db.rows.get(jobId).response, completedResponse);
    assert.deepEqual(f.calls, previousCalls, changed);
    assert.equal(f.inputs.length, 1, changed);
    assert.equal(f.reservations.length, 1, changed);
    assert.equal(db.calls.filter(call => call.name === "reserve_provider_token_usage").length, 1);
  }
});

test("a claimed owned image generation reconnects after rollback without reserving or starting another provider", async () => {
  const f = fixture(), db = studyJobDatabase(), handlers = imageHandlers(f, db);
  const event = { httpMethod: "POST", headers: {}, body: JSON.stringify({ subject: "math", mode: "solve",
    jobId, notebookContext: context, messages: messages(false, true) }) };
  assert.equal((await handlers.submit(event)).statusCode, 202);
  Object.assign(db.rows.get(jobId), { status: "running", attempt_count: 1, started_at: new Date().toISOString(),
    heartbeat_at: new Date().toISOString(), provider_started_at: new Date().toISOString() });
  const previous = [...f.calls];
  f.disable(); f.downgrade(); f.removeBook();
  const reconnected = await imageHandlers(f, db).submit(event);
  assert.equal(reconnected.statusCode, 202, reconnected.body);
  assert.equal(JSON.parse(reconnected.body).status, "running");
  assert.deepEqual(f.calls, previous);
  assert.equal(f.inputs.length, 0);
  assert.equal(f.reservations.length, 0);
  assert.ok(!db.calls.some(call => call.name === "reserve_provider_token_usage"));
});

for (const status of ["succeeded", "running"] as const) test(`an owned ${status} notebook Explain generation reconnects after its ordinary mode is locked`, async () => {
  const f = fixture(), db = studyJobDatabase(), handlers = imageHandlers(f, db);
  const event = { httpMethod: "POST", headers: {}, body: JSON.stringify({ subject: "math", mode: "explain",
    jobId, notebookContext: context, messages: messages(false, true) }) };
  assert.equal((await handlers.submit(event)).statusCode, 202);
  if (status === "succeeded") await handlers.worker({ httpMethod: "POST", headers: { "x-study-worker-secret": "offline-secret" }, body: JSON.stringify({ jobId }) });
  else Object.assign(db.rows.get(jobId), { status, attempt_count: 1, started_at: new Date().toISOString(), heartbeat_at: new Date().toISOString() });
  assert.equal(db.rows.get(jobId).status, status);
  const previous = [...f.calls], providerCount = f.inputs.length, reservationCount = f.reservations.length;
  f.downgrade();
  const reconnected = await imageHandlers(f, db, { modeLocked: true }).submit(event);
  assert.equal(reconnected.statusCode, 202, reconnected.body);
  assert.equal(JSON.parse(reconnected.body).status, status);
  assert.deepEqual(f.calls, previous);
  assert.equal(f.inputs.length, providerCount);
  assert.equal(f.reservations.length, reservationCount);
});

for (const status of ["succeeded", "running"] as const) test(`a banned account cannot recover an owned ${status} notebook image generation`, async () => {
  const f = fixture(), db = studyJobDatabase(), handlers = imageHandlers(f, db);
  const event = { httpMethod: "POST", headers: {}, body: JSON.stringify({ subject: "math", mode: "solve",
    jobId, notebookContext: context, messages: messages(false, true) }) };
  assert.equal((await handlers.submit(event)).statusCode, 202);
  if (status === "succeeded") await handlers.worker({ httpMethod: "POST", headers: { "x-study-worker-secret": "offline-secret" }, body: JSON.stringify({ jobId }) });
  else Object.assign(db.rows.get(jobId), { status, attempt_count: 1, started_at: new Date().toISOString(), heartbeat_at: new Date().toISOString() });
  const previous = [...f.calls];
  const previousRpcCalls = [...db.calls];
  let databaseReads = 0;
  const from = db.client.from.bind(db.client);
  db.client.from = (table: string) => { databaseReads++; return from(table); };
  // Admission's requireUser returns authenticated identity only; no ban
  // assertion has happened before the handler's explicit recovery guard.
  f.options.env.STUDY_ADMISSION_RPC = "1";
  const denied = await imageHandlers(f, db, { banned: true }).submit(event);
  assert.equal(denied.statusCode, 403, denied.body);
  assert.equal(JSON.parse(denied.body).reason, "account_banned");
  assert.equal(db.rows.get(jobId).status, status);
  assert.deepEqual(f.calls, previous);
  assert.deepEqual(db.calls, previousRpcCalls);
  assert.equal(databaseReads, 0);
});

test("disabled context and settings failures block reservations and providers; ordinary off-state prompts stay identical", async () => {
  for (const options of [{ enabled: false }, { failSettings: true }]) {
    const f = fixture(options);
    const response = await f.handler({ httpMethod: "POST", headers: {}, body: JSON.stringify({ subject: "math", mode: "solve", messages: messages(false), notebookContext: context }) });
    assert.equal(response.statusCode, options.enabled === false ? 403 : 503);
    assert.equal(f.reservations.length, 0);
    assert.equal(f.inputs.length, 0);
    assert.ok(!f.calls.some(call => call.includes("reserve") || call.includes("admit")));
  }
  const off = fixture({ enabled: false }), on = fixture();
  const event = { httpMethod: "POST", headers: {}, body: JSON.stringify({ subject: "math", mode: "solve", messages: messages(false) }) };
  assert.equal((await off.handler(event)).statusCode, 200);
  assert.equal((await on.handler(event)).statusCode, 200);
  assert.deepEqual(off.inputs, on.inputs);
  assert.ok(!off.calls.includes("settings"));
  assert.equal(queueRuntimeEnv({ NOTEBOOK_STUDY_ENABLED: "true" } as CloudflareEnv).NOTEBOOK_STUDY_ENABLED, "true");
});
