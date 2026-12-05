import test from "node:test";
import assert from "node:assert/strict";
import { runMaterialRecognitionPage, recoverMaterialRecognition, dispatchMaterialRecognitionPage } from "../cloudflare/api/notebookStudy/recognitionEngine.ts";
import { contentHash } from "../shared/conversationCloud.ts";
import { resolveProviderTokenPricing, estimateProviderReservation } from "../shared/providerTokenBilling.ts";
import { DEEPSEEK_V41_FLASH_MODEL } from "../shared/deepseekModels.ts";
import { MATERIAL_RECOGNITION_PROMPT, MATERIAL_RECOGNITION_LIMITS, publicRecognitionJob, mergeRecognizedMaterialPage, parseMaterialRecognitionResponse } from "../shared/notebookMaterialRecognition.ts";
import { callDeepSeek } from "../cloudflare/api/ai/deepseek-billing.js";
const owner = "11111111-1111-4111-8111-111111111111", materialId = "22222222-2222-4222-8222-222222222222", pageId = "33333333-3333-4333-8333-333333333333", jobId = "44444444-4444-4444-8444-444444444444";
(globalThis as any).FixedLengthStream = class extends TransformStream { constructor(_n: number) { super(); } };

async function fixture() {
  const calls: { name: string; args: any }[] = [], sent: any[] = [], objects = new Map<string, any>(), assets = new Map<string, any>(), extraHeadings: any[] = [];
  const pricing = resolveProviderTokenPricing("deepseek", DEEPSEEK_V41_FLASH_MODEL, {});
  const estimate = estimateProviderReservation({ messages: [{ content: "Transcribe this page." }], system: MATERIAL_RECOGNITION_PROMPT, imageCount: 1, maxTokens: MATERIAL_RECOGNITION_LIMITS.outputTokens, pricing });
  const document = { version: 1, pages: [{ page: 1, text: "", source: "scan", status: "pending" }, { page: 2, text: "", source: "scan", status: "pending" }], outline: [] };
  const bytes = new TextEncoder().encode(JSON.stringify(document)), initialHash = await contentHash(bytes);
  const source = new Uint8Array([255, 216, 255, 217]), sourceHash = await contentHash(source);
  const material: any = { id: materialId, user_id: owner, notebook_id: "book", page_count: 2, pages_key: `${owner}/materials/${materialId}/pages/${initialHash}`, original_key: "original", status: "uploaded" };
  const page: any = { id: pageId, job_id: jobId, user_id: owner, material_id: materialId, page_number: 1, status: "queued", attempt_count: 0, call_generation: 1,
    approved_at: new Date().toISOString(), source_key: `${owner}/materials/${materialId}/scan-1/${sourceHash}`, source_sha256: sourceHash, source_byte_size: source.length,
    billing_status: "none", token_reservation: null, provider_started_at: null, provider_completed_at: null, recognized_text: null, failure_kind: null };
  const job: any = { id: jobId, user_id: owner, material_id: materialId, user_approved_at: page.approved_at, selected_pages: [1], pricing, max_tokens: 16_000, expires_at: new Date(Date.now() + 100_000).toISOString() };
  const put = async (key: string, value: Uint8Array<ArrayBuffer>, contentType: string) => objects.set(key, { bytes: value, size: value.length,
    checksums: { sha256: await crypto.subtle.digest("SHA-256", value) }, customMetadata: { account_id: owner }, httpMetadata: { contentType } });
  await put(material.pages_key, bytes, "application/json"); await put(page.source_key, source, "image/jpeg");
  let writable = true, sourceExists = true, reserveRejected = false, persistFailed = false, authorizeLost = false, overBudget = false, settleUnavailable = false, finalizeLost = false;
  let generated = 0, charged = 0, released = 0, billingSkipped = false, skipAtAuthorize = false, paidAtAuthorize = false;
  const usageRow = (status: string, ok = true) => ({ ok, status, reservation_key: page.reservation_key, reserved_credits: estimate.reservedCredits,
    plan_key: "max", quota_used: charged, quota_limit: 100, topup_balance: 0, charged_credits: charged, used_count: 1, model_usage: {}, reason: overBudget ? "actual_charge_exceeds_reservation" : null });
  const client: any = {
    from(table: string) {
      const filters: Record<string, any> = {};
      const query: any = { select() { return query; }, eq(key: string, value: any) { filters[key] = value; return query; }, is() { return query; }, not() { return query; }, in() { return query; },
        maybeSingle: async () => ({ data: table === "notebook_materials" ? { ...material } : table === "notebook_material_recognition_jobs" ? { ...job } : { ...page }, error: null }),
        then(resolve: any) { return Promise.resolve({ data: table === "notebook_material_recognition_pages" && (page.billing_status === "settled" || page.billing_status === "not_required" && page.billing_skipped) ? [{ page_number: 1, title: page.title }, ...extraHeadings] : [], error: null }).then(resolve); } };
      return query;
    },
    async rpc(name: string, args: any) {
      calls.push({ name, args });
      const ok = (data: any) => ({ data, error: null });
      if (name === "claim_notebook_material_recognition_page") {
        if (!["queued", "provider_completed"].includes(page.status)) return ok(null);
        if (page.status === "provider_completed" && page.last_heartbeat_at && Date.now() - page.last_heartbeat_at < MATERIAL_RECOGNITION_LIMITS.leaseMs) return ok(null);
        page.last_heartbeat_at = Date.now();
        page.status = page.provider_completed_at ? "provider_completed" : "running"; page.attempt_count++; return ok({ ...page });
      }
      if (name === "reserve_notebook_material_recognition_usage") {
        if (reserveRejected) { page.status = "failed"; page.billing_status = "not_required"; return ok({ ok: false, page: { ...page }, reason: "quota_exhausted" }); }
        page.reservation_key = `scan:${page.id}:1`;
        page.billing_skipped = billingSkipped;
        page.token_reservation ||= billingSkipped ? { billingSkipped: true, billingPolicy: { policy: "admin", productMode: "subscriptions" }, reservationKey: page.reservation_key,
          reservedCredits: 0, pricing, estimate, maxTokens: 16_000, usageRow: null }
          : { billingSkipped: false, billingPolicy: { policy: "subscriptions", productMode: "subscriptions" }, reservationKey: page.reservation_key, pricing, estimate, maxTokens: 16_000, usageRow: usageRow("reserved") };
        page.billing_status = billingSkipped ? "not_required" : "reserved";
        return ok({ ok: true, page: { ...page } });
      }
      if (name === "authorize_notebook_material_recognition_provider") {
        if (page.provider_started_at || !writable) return ok(false);
        if (paidAtAuthorize && page.billing_skipped) { page.status = "failed"; page.failure_kind = "billing_policy_changed"; return ok(false); }
        if (skipAtAuthorize && !page.billing_skipped) {
          released++;
          page.billing_skipped = true;
          page.token_reservation = { ...page.token_reservation, billingSkipped: true, reservedCredits: 0, usageRow: null,
            billingPolicy: { policy: "all_free", productMode: "all_free" } };
          page.billing_status = "not_required";
        }
        page.provider_started_at = new Date().toISOString(); if (!page.billing_skipped) page.billing_status = "provider_started";
        if (authorizeLost) return { data: null, error: { message: "lost_authorization_response" } };
        return ok(true);
      }
      if (name === "persist_notebook_material_recognition_result") {
        if (persistFailed) return { data: null, error: { message: "lost_receipt_save_response" } };
        page.provider_completed_at = new Date().toISOString(); page.status = "provider_completed"; page.recognized_text = args.p_text; page.title = args.p_title;
        page.provider_usage = args.p_provider_usage; page.failure_kind = args.p_failure_kind; return ok({ ...page });
      }
      if (name === "record_notebook_material_recognition_usage_if_owner") {
        assert.equal(args.p_job_id, pageId); assert.equal(args.p_execution_attempt, page.attempt_count);
        assert.equal(page.status, "provider_completed");
        assert.ok(page.provider_completed_at, "The provider receipt must be saved before billing"); return ok(usageRow("provider_completed"));
      }
      if (name === "settle_notebook_material_recognition_usage_if_owner") {
        if (settleUnavailable) return { data: null, error: { message: "temporarily_unavailable" } };
        page.billing_status = overBudget ? "over_budget" : "settled";
        charged = overBudget ? 0 : args.p_charged_credits; return ok(usageRow(page.billing_status));
      }
      if (name === "release_notebook_material_recognition_usage_if_owner") {
        assert.equal(page.provider_started_at, null); page.billing_status = "released"; released++; return ok(usageRow("released"));
      }
      if (name === "reserve_notebook_material_recognition_pages_asset") {
        assert.ok(page.billing_status === "settled" || page.billing_status === "not_required" && page.billing_skipped);
        assert.equal(args.p_execution_attempt, page.attempt_count);
        page.last_heartbeat_at = Date.now();
        assets.set(args.p_object_key, { status: "pending", byteSize: args.p_byte_size }); return ok({ ok: true, status: "pending" });
      }
      if (name === "finalize_notebook_material_recognition_pages_asset") {
        if (finalizeLost) return { data: null, error: { message: "finalize_lost" } };
        const old = material.pages_key; material.pages_key = args.p_object_key; material.status = args.p_status;
        return ok({ ok: true, material: { ...material }, obsoleteKey: old });
      }
      if (name === "claim_notebook_material_asset_cleanup") return ok(material.pages_key !== args.p_object_key);
      if (name === "rollback_notebook_material_asset") { assets.set(args.p_object_key, { ...assets.get(args.p_object_key), status: "deleting" }); return ok(true); }
      if (name === "finalize_notebook_material_recognition_page") {
        page.status = page.billing_status === "over_budget" || !page.recognized_text ? "failed" : "succeeded";
        page.recognized_text = null; page.provider_usage = null; return ok({ ...page });
      }
      if (name === "defer_notebook_material_recognition_page") {
        if (page.provider_completed_at && (page.billing_status === "settled" || page.billing_status === "not_required" && page.billing_skipped) && args.p_failure_kind === "recognition_page_changed") {
          page.status = "failed"; page.failure_kind = args.p_failure_kind; page.recognized_text = null; page.provider_usage = null; return ok({ ...page });
        }
        page.status = page.provider_completed_at ? "provider_completed" : page.provider_started_at ? "unknown"
          : !page.token_reservation || page.billing_status === "released" ? "failed" : "queued";
        if (!page.token_reservation) page.billing_status = "not_required";
        if (page.status === "provider_completed") page.last_heartbeat_at = Date.now() - MATERIAL_RECOGNITION_LIMITS.leaseMs - 1;
        return ok({ ...page });
      }
      if (name === "notebook_material_recognition_recovery_due") return ok(page.status === "unknown" ? [] : [{ id: pageId }]);
      if (name === "lease_notebook_material_recognition_dispatch") return ok(["queued", "provider_completed"].includes(page.status) ? { ...page } : null);
      throw Error(`Unexpected RPC ${name}`);
    },
  };
  const bucket: any = { async head(key: string) { return !sourceExists && key === page.source_key ? null : objects.get(key) || null; },
    async get(key: string) { const found = objects.get(key); return found ? { ...found, body: new Blob([found.bytes]).stream() } : null; },
    async put(key: string, stream: ReadableStream, options: any) { await put(key, new Uint8Array(await new Response(stream).arrayBuffer()), options.httpMetadata.contentType); return { key }; },
    async delete(key: string) { objects.delete(key); } };
  const env: any = { NOTEBOOK_STUDY_ENABLED: "true", R2_NOTEBOOK_MATERIALS: bucket, STUDY_JOBS: { async send(message: any) { sent.push(message); } } };
  let provider: (messages: any[], system: string, options: any) => Promise<any> = async (_messages, _system, options) => {
    assert.equal(options.retryOnEmpty, false); assert.equal(options.thinkingEnabled, false); assert.equal(options.maxTokens <= 16_000, true);
    return { content: [{ type: "text", text: JSON.stringify({ text: "A scanned page", title: "Chapter A" }) }], providerUsage: { prompt_tokens: 100, completion_tokens: 40 }, finishReason: "stop", providerRequestId: "offline-provider" };
  };
  const options: any = { generate: async (...args: any[]) => { generated++; return provider(args[0], args[1], args[2]); }, access: async () => ({ writable }), ownedNotebook: async () => {} };
  return { client, env, options, page, material, job, calls, sent, objects, assets, extraHeadings, get generated() { return generated; }, get charged() { return charged; }, get released() { return released; },
    set writable(v: boolean) { writable = v; }, set sourceExists(v: boolean) { sourceExists = v; }, set provider(v: typeof provider) { provider = v; },
    set reserveRejected(v: boolean) { reserveRejected = v; }, set persistFailed(v: boolean) { persistFailed = v; }, set authorizeLost(v: boolean) { authorizeLost = v; }, set overBudget(v: boolean) { overBudget = v; }, set settleUnavailable(v: boolean) { settleUnavailable = v; }, set finalizeLost(v: boolean) { finalizeLost = v; }, set billingSkipped(v: boolean) { billingSkipped = v; }, set skipAtAuthorize(v: boolean) { skipAtAuthorize = v; }, set paidAtAuthorize(v: boolean) { paidAtAuthorize = v; } };
}

test("A confirmed page saves its receipt, settles native fenced usage, and publishes only that page", async () => {
  const s = await fixture();
  assert.equal((await runMaterialRecognitionPage(s.client, s.env, pageId, s.options)).statusCode, 200);
  assert.equal(s.generated, 1); assert.equal(s.page.status, "succeeded"); assert.equal(s.charged > 0, true);
  assert.equal(s.page.recognized_text, null); assert.equal(s.page.provider_usage, null);
  const saved = JSON.parse(new TextDecoder().decode(s.objects.get(s.material.pages_key).bytes));
  assert.equal(saved.pages[0].text, "A scanned page"); assert.equal(saved.pages[1].status, "pending");
  await runMaterialRecognitionPage(s.client, s.env, pageId, s.options);
  assert.equal(s.generated, 1);
});

test("Transport failure after authorization holds the reservation and never automatically sends again", async () => {
  const s = await fixture(); s.provider = async () => { throw Error("offline_network_failed"); };
  assert.equal((await runMaterialRecognitionPage(s.client, s.env, pageId, s.options)).statusCode, 200);
  assert.equal(s.page.status, "unknown"); assert.equal(s.released, 0); assert.equal(s.charged, 0);
  await runMaterialRecognitionPage(s.client, s.env, pageId, s.options);
  assert.equal(await recoverMaterialRecognition(s.client, s.env), 0); assert.equal(s.generated, 1);
});

test("The existing native provider helper serializes one JSON-mode request with no tools or automatic retry", async () => {
  const s = await fixture(), requests: any[] = [];
  s.options.generate = (messages: any[], system: string, options: any) => callDeepSeek(messages, system, { ...options, apiKey: "offline-test-key",
    fetchImpl: async (_url: string, request: any) => {
      requests.push(JSON.parse(request.body));
      return Response.json({ id: "offline", choices: [{ message: { content: '{"text":"Native fixture","title":null}' }, finish_reason: "stop" }], usage: { prompt_tokens: 100, completion_tokens: 40 } });
    } });
  assert.equal((await runMaterialRecognitionPage(s.client, s.env, pageId, s.options)).statusCode, 200);
  assert.equal(s.page.status, "succeeded"); assert.equal(requests.length, 1);
  assert.deepEqual(requests[0].response_format, { type: "json_object" });
  assert.equal(requests[0].tools, undefined); assert.equal(requests[0].thinking.type, "disabled");
  assert.equal(requests[0].messages[1].content[1].type, "image_url");
});

test("Lost authorization response holds the first permission without calling or releasing", async () => {
  const s = await fixture(); s.authorizeLost = true;
  await runMaterialRecognitionPage(s.client, s.env, pageId, s.options);
  assert.equal(s.page.status, "unknown"); assert.equal(s.generated, 0); assert.equal(s.released, 0);
});

test("A saved receipt recovers failed billing after downgrade and flag-off without another provider call", async () => {
  const s = await fixture(); s.settleUnavailable = true;
  assert.equal((await runMaterialRecognitionPage(s.client, s.env, pageId, s.options)).statusCode, 503);
  assert.equal(s.page.status, "provider_completed"); assert.equal(s.generated, 1);
  s.settleUnavailable = false; s.writable = false; s.env.NOTEBOOK_STUDY_ENABLED = "false";
  assert.equal((await runMaterialRecognitionPage(s.client, s.env, pageId, s.options)).statusCode, 200);
  assert.equal(s.page.status, "succeeded"); assert.equal(s.generated, 1); assert.equal(s.charged > 0, true);
});

test("Complete but truncated/invalid receipts settle real usage and fail without publishing text", async () => {
  for (const kind of ["truncated", "invalid"] as const) {
    const s = await fixture(), before = s.material.pages_key;
    s.provider = kind === "truncated" ? async () => { throw Object.assign(Error("truncated"), { reason: "ai_output_truncated", providerUsage: { prompt_tokens: 100, completion_tokens: 100 }, finishReason: "length" }); }
      : async () => ({ content: [{ text: "{unfinished" }], providerUsage: { prompt_tokens: 100, completion_tokens: 100 }, finishReason: "stop" });
    await runMaterialRecognitionPage(s.client, s.env, pageId, s.options);
    assert.equal(s.page.status, "failed", kind); assert.equal(s.charged > 0, true, kind); assert.equal(s.material.pages_key, before);
    assert.equal(s.generated, 1);
  }
});

test("No-current-access, missing source and rejected reservation stop without a provider call or empty recovery loop", async () => {
  for (const kind of ["downgrade", "source", "quota"] as const) {
    const s = await fixture(); if (kind === "downgrade") s.writable = false; if (kind === "source") s.sourceExists = false; if (kind === "quota") s.reserveRejected = true;
    await runMaterialRecognitionPage(s.client, s.env, pageId, s.options);
    assert.equal(s.page.status, "failed", kind); assert.equal(s.generated, 0); assert.equal(s.charged, 0);
  }
});

test("Lost receipt persistence is unknown and over-budget settlement cannot publish", async () => {
  for (const kind of ["receipt", "budget"] as const) {
    const s = await fixture(), before = s.material.pages_key; if (kind === "receipt") s.persistFailed = true; else s.overBudget = true;
    await runMaterialRecognitionPage(s.client, s.env, pageId, s.options);
    assert.equal(s.page.status, kind === "receipt" ? "unknown" : "failed"); assert.equal(s.material.pages_key, before); assert.equal(s.charged, 0); assert.equal(s.generated, 1);
  }
});

test("Later student text remains authoritative and a paid publication conflict terminates without another call", async () => {
  const s = await fixture(), manual = { version: 1, pages: [{ page: 1, text: "Student's corrected text", source: "scan", status: "ready" }, { page: 2, text: "", source: "scan", status: "pending" }], outline: [] };
  const bytes = new TextEncoder().encode(JSON.stringify(manual)), hash = await contentHash(bytes);
  const key = `${owner}/materials/${materialId}/pages/${hash}`;
  s.material.pages_key = key;
  s.objects.set(key, { bytes, size: bytes.length, checksums: { sha256: await crypto.subtle.digest("SHA-256", bytes) }, customMetadata: { account_id: owner }, httpMetadata: { contentType: "application/json" } });
  await runMaterialRecognitionPage(s.client, s.env, pageId, s.options);
  assert.equal(s.page.status, "failed"); assert.equal(s.page.failure_kind, "recognition_page_changed"); assert.equal(s.material.pages_key, key);
  assert.equal(s.charged > 0, true); assert.equal(s.generated, 1);
  const publicJob = publicRecognitionJob(s.job, [s.page]); assert.equal(publicJob.pages[0].retryable, false);
  await runMaterialRecognitionPage(s.client, s.env, pageId, s.options); assert.equal(s.generated, 1);
});

test("Queue dispatch carries only a persisted page UUID, and no binding touches no new tables", async () => {
  const s = await fixture(); assert.equal(await dispatchMaterialRecognitionPage(s.client, s.env, pageId), true);
  assert.deepEqual(s.sent, [{ family: "notebook_material_recognition", jobId: pageId }]);
  const count = s.calls.length; assert.equal(await recoverMaterialRecognition(s.client, { ASSETS: { fetch: async () => new Response() } }), 0); assert.equal(s.calls.length, count);
});

test("Recognition parsing, billing labels and evolving contents preserve manual edits", () => {
  assert.throws(() => parseMaterialRecognitionResponse('```json\n{"text":"x","title":null}\n```'));
  assert.throws(() => parseMaterialRecognitionResponse('{"text":"x","title":null,"tool":"send"}'));
  const mapped = publicRecognitionJob({ id: jobId, material_id: materialId, selected_pages: [1], estimated_credits: 1, per_page_credits: 1 }, [{ id: pageId, page_number: 1, status: "unknown", billing_status: "provider_started" }]);
  assert.equal(mapped.pages[0].billingStatus, "held"); assert.equal(mapped.pages[0].retryable, false);
  const doc: any = { version: 1, pages: [{ page: 1, text: "", source: "scan", status: "pending" }], outline: [{ title: "Manual", fromPage: 1, toPage: 1 }], outlineSource: "manual" };
  assert.equal(mergeRecognizedMaterialPage(doc, 1, "Text", [{ page: 1, title: "Detected" }]).outline[0].title, "Manual");
  doc.outlineSource = "recognition";
  assert.equal(mergeRecognizedMaterialPage(doc, 1, "Text", [{ page: 1, title: "Detected" }]).outline[0].title, "Detected");
});


test("A late publisher reservation cannot start a PUT after the entire publication deadline", async () => {
  const s = await fixture(), rpc = s.client.rpc.bind(s.client), bucket = s.env.R2_NOTEBOOK_MATERIALS;
  let complete!: (value: any) => void, puts = 0;
  const late = new Promise<any>(resolve => { complete = resolve; });
  const put = bucket.put.bind(bucket); bucket.put = async (...args: any[]) => { puts++; return put(...args); };
  s.client.rpc = async (name: string, args: any) => name === "reserve_notebook_material_recognition_pages_asset" ? late : rpc(name, args);
  const answer = await runMaterialRecognitionPage(s.client, s.env, pageId, { ...s.options, publicationDeadlineMs: 15 });
  assert.equal(answer.statusCode, 503); assert.equal(s.page.status, "provider_completed"); assert.equal(s.generated, 1); assert.equal(puts, 0);
  complete({ data: { ok: true, status: "pending" }, error: null }); await Promise.resolve(); await Promise.resolve();
  assert.equal(puts, 0); assert.ok(s.page.recognized_text, "The paid receipt survives unknown publication");
  s.client.rpc = rpc;
  assert.equal((await runMaterialRecognitionPage(s.client, s.env, pageId, s.options)).statusCode, 200);
  assert.equal(s.generated, 1); assert.equal(s.page.status, "succeeded");
});

test("A stalled prior ready-object HEAD cannot start a late publisher PUT", async () => {
  const s = await fixture(), rpc = s.client.rpc.bind(s.client), bucket = s.env.R2_NOTEBOOK_MATERIALS;
  let complete!: (value: any) => void, puts = 0;
  const late = new Promise<any>(resolve => { complete = resolve; });
  const head = bucket.head.bind(bucket), put = bucket.put.bind(bucket);
  bucket.head = async (key: string) => key.includes("/pages/") && key !== s.material.pages_key ? late : head(key);
  bucket.put = async (...args: any[]) => { puts++; return put(...args); };
  s.client.rpc = async (name: string, args: any) => { const value = await rpc(name, args); if (name === "reserve_notebook_material_recognition_pages_asset") value.data.status = "ready"; return value; };
  assert.equal((await runMaterialRecognitionPage(s.client, s.env, pageId, { ...s.options, publicationDeadlineMs: 15 })).statusCode, 503);
  complete(null); await Promise.resolve(); await Promise.resolve(); assert.equal(puts, 0); assert.equal(s.generated, 1);
});

test("Public unbilled-none terminal rows stay conservatively nonretryable until service confirms no authorization", () => {
  const mapped = publicRecognitionJob({ id: jobId, material_id: materialId, selected_pages: [1], estimated_credits: 1, per_page_credits: 1 },
    [{ id: pageId, page_number: 1, status: "failed", billing_status: "none", failure_kind: "unknown_legacy_state" }]);
  assert.equal(mapped.pages[0].billingStatus, "not_required"); assert.equal(mapped.pages[0].retryable, false);
});


test("Server-confirmed Developer or actual Max site-free receipts publish without touching native billing", async () => {
  for (const policy of ["admin", "all_free"] as const) {
    const s = await fixture(); s.billingSkipped = true;
    const reserve = s.client.rpc.bind(s.client);
    s.client.rpc = async (name: string, args: any) => { const answer = await reserve(name, args); if (name === "reserve_notebook_material_recognition_usage") {
      s.page.token_reservation.billingPolicy = { policy, productMode: policy === "all_free" ? "all_free" : "subscriptions" };
      answer.data.page = { ...s.page };
    } return answer; };
    assert.equal((await runMaterialRecognitionPage(s.client, s.env, pageId, s.options)).statusCode, 200);
    assert.equal(s.generated, 1); assert.equal(s.charged, 0); assert.equal(s.released, 0); assert.equal(s.page.status, "succeeded");
    assert.equal(s.calls.some(call => /(?:record|settle|release)_notebook_material_recognition_usage_if_owner/.test(call.name)), false);
    const pages = JSON.parse(new TextDecoder().decode(s.objects.get(s.material.pages_key).bytes));
    assert.equal(pages.pages[0].text, "A scanned page"); assert.equal(pages.outline[0].title, "Chapter A");
  }
});

test("Skipping allowance does not permit a second provider call when the first outcome is unknown", async () => {
  const s = await fixture(); s.billingSkipped = true; s.provider = async () => { throw Error("unknown_transport"); };
  assert.equal((await runMaterialRecognitionPage(s.client, s.env, pageId, s.options)).statusCode, 200);
  assert.equal(s.page.status, "unknown"); assert.equal(s.charged, 0); assert.equal(s.generated, 1);
  await runMaterialRecognitionPage(s.client, s.env, pageId, s.options); await recoverMaterialRecognition(s.client, s.env);
  assert.equal(s.generated, 1); assert.equal(s.released, 0);
});

test("A positive-price job becoming site-free before authorization uses the returned skipped receipt authority", async () => {
  const s = await fixture(); s.skipAtAuthorize = true;
  assert.equal((await runMaterialRecognitionPage(s.client, s.env, pageId, s.options)).statusCode, 200);
  assert.equal(s.generated, 1); assert.equal(s.charged, 0); assert.equal(s.page.billing_skipped, true); assert.equal(s.released, 1);
  assert.equal(s.calls.some(call => /(?:record|settle)_notebook_material_recognition_usage_if_owner/.test(call.name)), false);
});

test("A zero-price job becoming paid before authorization fails for a new estimate without a provider request", async () => {
  const s = await fixture(); s.billingSkipped = true; s.paidAtAuthorize = true;
  await runMaterialRecognitionPage(s.client, s.env, pageId, s.options);
  assert.equal(s.generated, 0); assert.equal(s.charged, 0); assert.equal(s.page.status, "failed"); assert.equal(s.page.failure_kind, "billing_policy_changed");
});

test("Actual subscriptions lifetime still uses original fenced billing, while Free stays locked even under site-free", async () => {
  const lifetime = await fixture();
  assert.equal((await runMaterialRecognitionPage(lifetime.client, lifetime.env, pageId, lifetime.options)).statusCode, 200);
  assert.equal(lifetime.charged > 0, true); assert.equal(lifetime.generated, 1);
  const free = await fixture(); free.billingSkipped = true; free.writable = false;
  await runMaterialRecognitionPage(free.client, free.env, pageId, free.options);
  assert.equal(free.generated, 0); assert.equal(free.charged, 0);
});


test("A paid receipt can atomically reclaim a different-hash crashed publisher while retaining its counted tombstone", async () => {
  const s = await fixture(), rpc = s.client.rpc.bind(s.client), old = `${owner}/materials/${materialId}/pages/${"b".repeat(64)}`;
  s.assets.set(old, { status: "pending", byteSize: 42 }); s.objects.set(old, { bytes: new Uint8Array([1]), size: 1 });
  let claimed = false;
  s.client.rpc = async (name: string, args: any) => {
    if (name === "reserve_notebook_material_recognition_pages_asset" && s.assets.get(old)?.status === "pending") return { data: { ok: false, reason: "conflict" }, error: null };
    if (name === "claim_notebook_material_recognition_orphan_pages_asset") {
      assert.deepEqual(args, { p_page_id: pageId, p_execution_attempt: s.page.attempt_count });
      assert.equal(s.page.billing_status, "settled"); assert.ok(s.page.provider_completed_at); assert.notEqual(s.material.pages_key, old);
      claimed = true; s.assets.set(old, { ...s.assets.get(old), status: "deleting" }); return { data: { ok: true, objectKey: old }, error: null };
    }
    return rpc(name, args);
  };
  assert.equal((await runMaterialRecognitionPage(s.client, s.env, pageId, s.options)).statusCode, 200);
  assert.equal(claimed, true); assert.equal(s.generated, 1); assert.equal(s.page.status, "succeeded"); assert.equal(s.objects.has(old), false);
  assert.deepEqual(s.assets.get(old), { status: "deleting", byteSize: 42 });
});

test("Recovering the same verified pending hash never claims it as an orphan", async () => {
  const s = await fixture();
  assert.equal((await runMaterialRecognitionPage(s.client, s.env, pageId, s.options)).statusCode, 200);
  assert.equal(s.calls.some(call => call.name === "claim_notebook_material_recognition_orphan_pages_asset"), false);
});


test("A slow receipt publication stays leased beyond thirty seconds when another settled title changes the next document hash", async () => {
  const s = await fixture(), bucket = s.env.R2_NOTEBOOK_MATERIALS, put = bucket.put.bind(bucket), realNow = Date.now;
  let release!: () => void, entered!: () => void;
  const suspended = new Promise<void>(resolve => { release = resolve; }), ready = new Promise<void>(resolve => { entered = resolve; });
  bucket.put = async (...args: any[]) => { entered(); await suspended; return put(...args); };
  const running = runMaterialRecognitionPage(s.client, s.env, pageId, s.options);
  await ready;
  const firstEpoch = s.page.attempt_count;
  try {
    const at = realNow(); Date.now = () => at + 31_000;
    s.extraHeadings.push({ page_number: 2, title: "Another settled chapter" });
    const duplicate = await runMaterialRecognitionPage(s.client, s.env, pageId, s.options);
    assert.equal(JSON.parse(duplicate.body).status, "already_claimed"); assert.equal(s.page.attempt_count, firstEpoch);
    assert.equal(s.calls.filter(call => call.name === "reserve_notebook_material_recognition_pages_asset").length, 1);
    assert.equal(s.generated, 1); assert.equal([...s.assets.values()].some(asset => asset.status === "pending"), true);
  } finally { Date.now = realNow; release(); }
  assert.equal((await running).statusCode, 200); assert.equal(s.page.status, "succeeded"); assert.equal(s.generated, 1);
});
