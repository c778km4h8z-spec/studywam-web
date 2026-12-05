import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createStudyJobHandlers } from "../cloudflare/compat/_lib/study-jobs.ts";
import { createAskClaudeHandler } from "../cloudflare/api/ai/study-answer.js";
import { resetStudyProviderStartRpcForTest, startStudyReplyProviderCombined } from "../cloudflare/api/ai/studyProviderStart.ts";
import { studyJobDatabase } from "./support-study-job-db.ts";

const owner = "11111111-1111-4111-8111-111111111111";
const jobId = "22222222-2222-4222-8222-222222222222";
const input = (id = jobId, image = false, durable = true, teammate = false) => ({ jobId: id,
  mode: teammate ? "chat" : "solve", subject: teammate ? "general" : "math",
  ...(durable ? { durable: true, stream: true, recoveryProtocol: 1 } : {}),
  ...(teammate ? { teammate: { version: 1, id: "teacher" } } : {}),
  messages: [{ role: "user", content: image
    ? [{ type: "image", source: { type: "base64", media_type: "image/jpeg", data: btoa("image") } }, { type: "text", text: "question" }]
    : "question" }],
});

function fixture(combined: "ready" | "missing" | "cancel" | "stale" = "ready", scenario: { allFree?: boolean; alreadyStarted?: boolean } = {}) {
  resetStudyProviderStartRpcForTest();
  const db = studyJobDatabase();
  const originalRpc = db.client.rpc.bind(db.client);
  const originalFrom = db.client.from.bind(db.client);
  let providerCalls = 0, reservationWrites = 0;
  db.client.from = (table: string) => {
    const query = originalFrom(table);
    const update = query.update;
    query.update = (fields: Record<string, unknown>) => {
      if (Object.hasOwn(fields, "reservation_key")) reservationWrites++;
      return update(fields);
    };
    return query;
  };
  db.client.rpc = async (name: string, args: Record<string, any>) => {
    if (name !== "start_study_reply_provider_with_reservation") return originalRpc(name, args);
    db.calls.push({ name, args });
    if (combined === "missing") return { data: null, error: { code: "PGRST202", message: "function missing" }, status: 404 };
    if (combined === "stale") return { data: [], error: null };
    const row = db.rows.get(args.p_job_id);
    if (!row || row.user_id !== args.p_user_id || row.attempt_count !== args.p_execution_attempt
      || row.status !== "running" || row.provider_started_at) return { data: [], error: null };
    Object.assign(row, { reservation_key: args.p_reservation_key, reserved_credits: args.p_reserved_credits,
      request_payload: args.p_request_payload, provider: args.p_provider, provider_model: args.p_provider_model });
    if (combined === "cancel") row.cancel_requested_at = new Date().toISOString();
    else row.provider_started_at = new Date().toISOString();
    return { data: [{ job: structuredClone(row), ledger: combined === "cancel" ? null : { ok: true, status: "provider_started" } }], error: null };
  };
  const handlers = createStudyJobHandlers({
    getClient: () => db.client, requireUser: async () => ({ id: owner }),
    env: { URL: "https://offline.invalid", STUDY_WORKER_SECRET: "test", STUDY_IMAGE_STREAM_ENABLED: "1" },
    getProductMode: async () => scenario.allFree ? "all_free" : "subscriptions", assertModeFeature: async () => {}, assertActive: async () => {},
    fetchImpl: async () => new Response(null, { status: 202 }),
    makeAnswer: (options: any) => createAskClaudeHandler({
      ...options, env: { DEEPSEEK_API_KEY: "offline" },
      getProductMode: async () => scenario.allFree ? "all_free" : "subscriptions", assertModeFeature: async () => {},
      loadPromptMemories: async () => null,
      ...(scenario.alreadyStarted ? { onTokenReservation: async (info: any) => {
        if (info.reservation) info.reservation.status = "provider_started";
        await options.onTokenReservation(info);
      } } : {}),
      tokenPricingForModel: () => ({ provider: "deepseek", model: "deepseek-flash",
        rates: { inputPerToken: 1 / 24000, cachedInputPerToken: 1 / 24000, outputPerToken: 1 / 24000, reasoningPerToken: 1 / 24000, imagePerToken: 1 / 24000 },
        imageTokenReservePerImage: 4096, maxCompletionTokens: 384000 }),
      fetchImpl: async (_url: RequestInfo | URL, init?: RequestInit) => {
        providerCalls++;
        const event = { id: "offline-provider", choices: [{ delta: { content: "answer" }, finish_reason: "stop" }],
          usage: { prompt_tokens: 100, completion_tokens: 40 } };
        return JSON.parse(String(init?.body)).stream
          ? new Response(`data: ${JSON.stringify(event)}\n\ndata: [DONE]\n\n`, { headers: { "Content-Type": "text/event-stream" } })
          : Response.json({ id: "offline-provider", choices: [{ message: { content: "answer" }, finish_reason: "stop" }], usage: event.usage });
      },
    } as any),
  } as any);
  return { db, handlers, providerCalls: () => providerCalls, reservationWrites: () => reservationWrites,
    submit: (id = jobId, image = false, durable = true, teammate = false) => handlers.submit({ httpMethod: "POST", body: JSON.stringify(input(id, image, durable, teammate)) }),
    run: (id = jobId) => handlers.worker({ httpMethod: "POST", headers: { "x-study-worker-secret": "test" }, body: JSON.stringify({ jobId: id }) }),
  };
}

test("durable text start replaces reservation write, begin and ledger mark with one RPC", async () => {
  const f = fixture(); await f.submit(); await f.run();
  assert.equal(f.providerCalls(), 1);
  assert.equal(f.reservationWrites(), 0);
  const calls = f.db.calls.map(call => call.name);
  assert.equal(calls.filter(name => name === "start_study_reply_provider_with_reservation").length, 1);
  assert.equal(calls.includes("begin_study_reply_provider"), false);
  assert.equal(calls.includes("mark_deepseek_provider_started"), false);
  assert.equal(f.db.rows.get(jobId).status, "succeeded");
  assert.equal(f.db.rows.get(jobId).reservation_key, f.db.calls.find(call => call.name === "start_study_reply_provider_with_reservation")?.args.p_reservation_key);
});

test("missing combined RPC falls back and stays disabled for the isolate", async () => {
  const f = fixture("missing"); await f.submit(); await f.run();
  assert.equal(f.providerCalls(), 1);
  assert.equal(f.reservationWrites(), 1);
  assert.ok(f.db.calls.some(call => call.name === "begin_study_reply_provider"));
  assert.ok(f.db.calls.some(call => call.name === "mark_deepseek_provider_started"));
  assert.equal(f.db.calls.filter(call => call.name === "start_study_reply_provider_with_reservation").length, 1);
  const second = "33333333-3333-4333-8333-333333333333";
  await f.submit(second); await f.run(second);
  assert.equal(f.db.calls.filter(call => call.name === "start_study_reply_provider_with_reservation").length, 1);
});

test("image path retains old reservation and start callbacks", async () => {
  const f = fixture(); await f.submit(jobId, true); await f.run();
  assert.equal(f.db.calls.some(call => call.name === "start_study_reply_provider_with_reservation"), false);
  assert.ok(f.db.calls.some(call => call.name === "begin_study_reply_provider"));
});

test("non-durable, teammate, no-reservation and already-started paths retain legacy start", async () => {
  for (const kind of ["non-durable", "teammate", "no-reservation", "already-started"] as const) {
    const f = fixture("ready", { allFree: kind === "no-reservation", alreadyStarted: kind === "already-started" });
    await f.submit(jobId, false, kind !== "non-durable", kind === "teammate");
    await f.run();
    assert.equal(f.db.calls.some(call => call.name === "start_study_reply_provider_with_reservation"), false, kind);
    assert.equal(f.providerCalls(), 1, kind);
  }
});

test("stale combined result loses execution without a reservation overwrite or provider call", async () => {
  const f = fixture("stale"); await f.submit(); await f.run();
  assert.equal(f.providerCalls(), 0);
  assert.equal(f.reservationWrites(), 0);
  assert.equal(f.db.rows.get(jobId).reservation_key, undefined);
  assert.equal(f.db.calls.some(call => call.name === "begin_study_reply_provider"), false);
});

test("cancelled combined boundary does not start ledger or provider", async () => {
  const f = fixture("cancel"); await f.submit(); await f.run();
  assert.equal(f.providerCalls(), 0);
  assert.equal(f.db.rows.get(jobId).provider_started_at, undefined);
  assert.equal(f.db.calls.some(call => call.name === "mark_deepseek_provider_started"), false);
});

test("combined helper refuses stale execution and retains billing diagnostics", async () => {
  resetStudyProviderStartRpcForTest();
  const job = { id: jobId, user_id: owner };
  const reservation = { reservationKey: "key", reservedCredits: 5, status: "reserved" };
  const args = [job, 1, {}, reservation, "deepseek", "deepseek-flash"] as const;
  await assert.rejects(startStudyReplyProviderCombined({ rpc: async () => ({ data: [], error: null }) }, ...args),
    (error: any) => error.reason === "execution_lost");
  await assert.rejects(startStudyReplyProviderCombined({ rpc: async () => ({ data: null,
    error: { code: "P0001", message: "study_provider_ledger_rejected", details: JSON.stringify({ ok: false, status: "released", reason: "reservation_not_active" }) } }) }, ...args),
    (error: any) => error.reason === "usage_service_error" && error.billingRpc === "mark_deepseek_provider_started"
      && error.ledgerStatus === "released" && error.ledgerReason === "reservation_not_active");
  await assert.rejects(startStudyReplyProviderCombined({ rpc: async () => ({ data: null,
    error: { code: "42883", message: "function public.mark_deepseek_provider_started does not exist" } }) }, ...args),
    (error: any) => error.reason === "database_migration_required" && error.billingRpc === "start_study_reply_provider_with_reservation");
  const calls: string[] = [];
  await startStudyReplyProviderCombined({ rpc: async (name) => { calls.push(name); return { data: [{ job, ledger: { ok: true, status: "provider_started" } }] }; } }, ...args);
  assert.equal(calls.length, 1);
  assert.equal(reservation.status, "provider_started");
});

test("thrown missing-function variants cache fallback while transport errors retain billing reason", async () => {
  const job = { id: jobId, user_id: owner };
  const reservation = { reservationKey: "key", reservedCredits: 5, status: "reserved" };
  const args = [job, 1, {}, reservation, "deepseek", "deepseek-flash"] as const;
  for (const missing of [
    { code: "42883", message: "function public.start_study_reply_provider_with_reservation does not exist" },
    { status: 404, message: "not found" },
  ]) {
    resetStudyProviderStartRpcForTest();
    let calls = 0;
    const client = { rpc: async () => { calls++; throw missing; } };
    assert.equal(await startStudyReplyProviderCombined(client, ...args), null);
    assert.equal(await startStudyReplyProviderCombined(client, ...args), null);
    assert.equal(calls, 1);
  }
  resetStudyProviderStartRpcForTest();
  await assert.rejects(startStudyReplyProviderCombined({ rpc: async () => { throw new Error("transport unavailable"); } }, ...args),
    (error: any) => error.reason === "usage_service_error" && error.billingRpc === "start_study_reply_provider_with_reservation");
});

test("provider-start migration is additive and service-role scoped", () => {
  const sql = readFileSync(new URL("../supabase_study_reply_provider_start.sql", import.meta.url), "utf8");
  assert.match(sql, /create or replace function public\.start_study_reply_provider_with_reservation/);
  assert.match(sql, /security definer\s+set search_path = ''/);
  assert.match(sql, /revoke all on function public\.start_study_reply_provider_with_reservation[\s\S]+from public, anon, authenticated/);
  assert.match(sql, /grant execute on function public\.start_study_reply_provider_with_reservation[\s\S]+to service_role/);
  const outsideFunction = sql.replace(/--[^\n]*/g, "").replace(/as \$\$[\s\S]*?\$\$;/i, "as $$body$$;");
  assert.doesNotMatch(outsideFunction, /\b(?:alter|insert|update|delete|drop|create (?!or replace function)|truncate|commit|begin transaction)\b/i);
  const reserve = sql.indexOf("update public.study_reply_jobs");
  const begin = sql.indexOf("public.begin_study_reply_provider(", reserve);
  const ledger = sql.indexOf("public.mark_deepseek_provider_started(", begin);
  assert.ok(reserve >= 0 && begin > reserve && ledger > begin);
});
