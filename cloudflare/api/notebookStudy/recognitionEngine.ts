import type { SupabaseClient } from "@supabase/supabase-js";
import type { CloudflareEnv, CloudflareR2BucketBinding } from "../types.ts";
import { checked } from "../feature-http.ts";
import { notebookStudyEnabled } from "../../../shared/runtimeFlags.ts";
import { validMaterialId, validateMaterialPages, NOTEBOOK_MATERIAL_LIMITS, type MaterialPagesDocument } from "../../../shared/notebookMaterials.ts";
import { MATERIAL_RECOGNITION_LIMITS, MATERIAL_RECOGNITION_PROMPT, mergeRecognizedMaterialPage, parseMaterialRecognitionResponse } from "../../../shared/notebookMaterialRecognition.ts";
import { estimateProviderReservation } from "../../../shared/providerTokenBilling.ts";
import { contentHash } from "../../../shared/conversationCloud.ts";
import { estimateNotebookTextTokens, NOTEBOOK_STUDY_LIMITS } from "../../../shared/notebookStudyLimits.ts";
import { callDeepSeek, reservationFromRow, settleTokenUsage, releaseTokenUsage } from "../ai/deepseek-billing.js";
import type { ExecutionFence } from "../../compat/_lib/job-execution-fencing.ts";
import { isExecutionLost, executionLostError } from "../../compat/_lib/job-execution-fencing.ts";
import { loadNotebookStudyAccess, requireOwnedNotebook } from "./settings.ts";
import { materialRpcResult } from "./materials.ts";
import { boundedMaterialJson, confirmedMaterialPut, materialObjectConfirmed, materialObjectKey } from "./storage.ts";
import { recognitionUsesD1, selectRecognitionStore, type RecognitionStore } from "../studyDomain/recognition.ts";
import { createSupabaseMaterialStore, selectMaterialStore, type MaterialStore } from "../studyDomain/materials.ts";
import { selectNotebookStudyStore } from "../studyDomain/notebooks.ts";
import { studyRecordsStoreMode } from "../backup/storeSelection.ts";

type Row = Record<string, any>;
type Result = { statusCode: number; body: string };
export type MaterialRecognitionEngineOptions = {
  generate?: (messages: any[], system: string, options: Record<string, any>) => Promise<Row>;
  settle?: typeof settleTokenUsage;
  release?: typeof releaseTokenUsage;
  access?: typeof loadNotebookStudyAccess;
  ownedNotebook?: typeof requireOwnedNotebook;
  publicationDeadlineMs?: number;
};
const result = (statusCode: number, status: string): Result => ({ statusCode, body: JSON.stringify({ status }) });
const rowResult = (data: unknown): Row | null => (Array.isArray(data) ? data[0] : data) as Row | null;
const pageRow = async (store: RecognitionStore, id: string): Promise<Row | null> => checked(await store.page(id));
const rpcPage = async (store: RecognitionStore, name: string, args: Row): Promise<Row | null> => rowResult(checked(await store.rpc(name, args)));
const errorCode = (error: unknown) => String((error as Row)?.reason || (error as Row)?.message || "recognition_deferred").slice(0, 100);
const failure = (reason: string) => Object.assign(new Error(reason), { reason });
const fenceFor = (page: Row): ExecutionFence => ({ jobId: page.id, executionAttempt: page.attempt_count,
  recordRpc: "record_notebook_material_recognition_usage_if_owner", settlementRpc: "settle_notebook_material_recognition_usage_if_owner", releaseRpc: "release_notebook_material_recognition_usage_if_owner" });

const reservationFor = (cache: Row) => cache.billingSkipped === true
  ? { ...cache, billingSkipped: true, status: "billing_skipped", maxTokens: cache.maxTokens, reservedCredits: 0 }
  : reservationFromRow(cache.usageRow, { estimate: cache.estimate, pricing: cache.pricing, maxTokens: cache.maxTokens, modelKey: "default",
    productMode: cache.billingPolicy?.productMode || "subscriptions", reservationKey: cache.reservationKey });

export async function dispatchMaterialRecognitionPage(client: SupabaseClient, env: CloudflareEnv, pageId: string): Promise<boolean> {
  if (!env.STUDY_JOBS || !validMaterialId(pageId)) return false;
  const store = selectRecognitionStore(env, client, { completion: true });
  if (studyRecordsStoreMode(env) === "readonly" && (await store.page(pageId)).data?.status !== "provider_completed") return false;
  const claimed = await rpcPage(store, "lease_notebook_material_recognition_dispatch", { p_page_id: pageId, p_before: new Date().toISOString() });
  if (!claimed) return false;
  await env.STUDY_JOBS.send({ family: "notebook_material_recognition", jobId: pageId });
  return true;
}

export async function recoverMaterialRecognition(client: SupabaseClient, env: CloudflareEnv, now = new Date()): Promise<number> {
  if (!env.R2_NOTEBOOK_MATERIALS || !env.STUDY_JOBS) return 0;
  const store = selectRecognitionStore(env, client, { completion: true });
  const rows = checked(await store.rpc("notebook_material_recognition_recovery_due", { p_before: now.toISOString(), p_limit: 30 }));
  let dispatched = 0;
  for (const row of rows || []) {
    try { if (await dispatchMaterialRecognitionPage(client, env, row.id)) dispatched++; }
    catch { /* A persisted page remains recoverable; no model is called here. */ }
  }
  return dispatched;
}

export async function readRecognitionMaterialPages(bucket: CloudflareR2BucketBinding, material: Row): Promise<MaterialPagesDocument> {
  if (!material.pages_key) throw failure("source_missing");
  const object = await bucket.get(material.pages_key);
  if (!object || Number(object.size) > NOTEBOOK_MATERIAL_LIMITS.maxPagesPayloadBytes) throw failure("source_missing");
  const request = new Request("https://private.local/material-pages", { method: "PUT", body: object.body, duplex: "half" } as RequestInit);
  return validateMaterialPages(await boundedMaterialJson(request, NOTEBOOK_MATERIAL_LIMITS.maxPagesPayloadBytes), material.page_count);
}

async function cleanupPublicationAsset(store: MaterialStore, bucket: CloudflareR2BucketBinding, page: Row, key: string): Promise<void> {
  const args = { p_user_id: page.user_id, p_material_id: page.material_id, p_object_key: key };
  if (checked(await store.rpc("claim_notebook_material_asset_cleanup", { ...args, p_before: null })) !== true) return;
  await bucket.delete(key);
  checked(await store.rpc("rollback_notebook_material_asset", args));
}

/** Saved, billed receipts publish through a service-only, fenced five-minute operation. */
async function publishSavedRecognition(store: RecognitionStore, materialStore: MaterialStore, bucket: CloudflareR2BucketBinding, page: Row, deadlineMs = NOTEBOOK_STUDY_LIMITS.materialUploadDeadlineMs): Promise<string> {
  const duration = Math.max(1, Math.min(deadlineMs, NOTEBOOK_STUDY_LIMITS.materialUploadDeadlineMs));
  const expires = Date.now() + duration;
  const timedOut = failure("material_upload_timed_out");
  let rejectDeadline!: (cause: Error) => void;
  const deadline = new Promise<never>((_resolve, reject) => { rejectDeadline = reject; });
  // Each awaited external operation races this same wall deadline. Its late
  // response cannot resume this function and begin a new PUT after cleanup.
  const timer = setTimeout(() => rejectDeadline(timedOut), duration);
  const within = async <T>(operation: PromiseLike<T>): Promise<T> => {
    if (Date.now() >= expires) throw timedOut;
    return Promise.race([Promise.resolve(operation), deadline]);
  };
  const remaining = () => { const value = expires - Date.now(); if (value <= 0) throw timedOut; return value; };
  try {
    for (let attempt = 0; attempt < 3; attempt++) {
      const material: Row | null = checked(await within(materialStore.ownedMaterial(page.user_id, page.material_id)));
      if (!material || material.status === "deleting") throw failure("missing");
      const document = await within(readRecognitionMaterialPages(bucket, material));
      const headings = checked(await within(store.headings(page.user_id, page.material_id)));
      const merged = mergeRecognizedMaterialPage(document, page.page_number, page.recognized_text, (headings || []).map((row: Row) => ({ page: row.page_number, title: row.title })));
      const bytes = new TextEncoder().encode(JSON.stringify(merged));
      if (bytes.byteLength > NOTEBOOK_MATERIAL_LIMITS.maxPagesPayloadBytes) throw failure("material_quota");
      const sha256 = await within(contentHash(bytes)), key = materialObjectKey(page.user_id, page.material_id, "pages", sha256);
      const expected = material.pages_key.split("/").at(-1);
      const ownership = { p_page_id: page.id, p_execution_attempt: page.attempt_count };
      const reserved = checked(await within(store.rpc("reserve_notebook_material_recognition_pages_asset", {
        ...ownership, p_object_key: key, p_sha256: sha256, p_byte_size: bytes.byteLength, p_expected_pages_sha256: expected,
      })));
      if (reserved?.ok === false && reserved.reason === "conflict") {
        // Different-hash pending assets can survive a crashed publisher. Only
        // its current paid receipt may atomically claim a stale non-pointer;
        // same-hash pending recovery takes the successful reserve branch above.
        const orphan = materialRpcResult(checked(await within(store.rpc("claim_notebook_material_recognition_orphan_pages_asset", ownership))));
        if (typeof orphan.objectKey === "string") {
          await within(bucket.delete(orphan.objectKey));
          checked(await within(materialStore.rpc("rollback_notebook_material_asset", { p_user_id: page.user_id, p_material_id: page.material_id, p_object_key: orphan.objectKey })));
        }
        continue;
      }
      materialRpcResult(reserved);
      const confirmed = reserved.status === "ready" && await within(materialObjectConfirmed(bucket, key, { byteSize: bytes.byteLength, sha256, userId: page.user_id, contentType: "application/json" }));
      if (!confirmed) {
        await within(confirmedMaterialPut(bucket, key, new Blob([bytes]).stream(), { byteSize: bytes.byteLength, sha256, userId: page.user_id, contentType: "application/json", deadlineMs: remaining() }));
      }
      const finalized = checked(await within(store.rpc("finalize_notebook_material_recognition_pages_asset", {
        ...ownership, p_object_key: key, p_status: merged.pages.every(row => row.status === "ready") ? "ready" : "uploaded",
        p_outline: merged.outline, p_text_tokens: merged.pages.reduce((total, row) => total + estimateNotebookTextTokens(row.text), 0), p_expected_pages_sha256: expected,
      })));
      if (finalized?.ok === false && ["missing", "conflict"].includes(finalized.reason)) {
        await within(cleanupPublicationAsset(materialStore, bucket, page, key));
        if (finalized.reason === "conflict") continue;
      }
      const done = materialRpcResult(finalized);
      if (typeof done.obsoleteKey === "string") {
        try { await within(cleanupPublicationAsset(materialStore, bucket, page, done.obsoleteKey)); }
        catch { /* Counted tombstones keep this cleanup recoverable. */ }
      }
      return sha256;
    }
    throw failure("material_conflict");
  } finally { clearTimeout(timer); }
}

/** A page UUID is the only queue payload. Authorization permits exactly one provider request. */
export async function runMaterialRecognitionPage(client: SupabaseClient, env: CloudflareEnv, pageId: string, options: MaterialRecognitionEngineOptions = {}): Promise<Result> {
  if (!validMaterialId(pageId) || !env.R2_NOTEBOOK_MATERIALS) return result(200, "unavailable");
  const store = selectRecognitionStore(env, client, { completion: true });
  const d1 = await recognitionUsesD1(env);
  const materialStore = studyRecordsStoreMode(env) === "readonly"
    ? d1 ? selectMaterialStore({ STUDY_RECORDS_STORE: "d1", STUDY_DB: env.STUDY_DB }, client) : createSupabaseMaterialStore(client)
    : selectMaterialStore(env, client);
  const notebookStore = selectNotebookStudyStore(env, client);
  const billingClient = d1 ? ({ rpc: (name: string, args: Row) => store.rpc(name, args) } as unknown as SupabaseClient) : client;
  const claimed = await rpcPage(store, "claim_notebook_material_recognition_page", { p_page_id: pageId });
  if (!claimed) return result(200, "already_claimed");
  let page: Row = claimed;
  const epoch = page.attempt_count, ownership = { p_page_id: page.id, p_execution_attempt: epoch };
  let reservation: any = null;
  try {
    const job: Row | null = checked(await store.job(page.user_id, page.job_id));
    if (!job?.user_approved_at || !page.approved_at) throw failure("notebook_study_locked");
    if (!page.provider_completed_at) {
      if (page.provider_started_at) throw failure("provider_outcome_unknown");
      if (!notebookStudyEnabled(env) || !(await (options.access || loadNotebookStudyAccess)(client, page.user_id)).writable) throw failure("notebook_study_locked");
      if (!env.DEEPSEEK_API_KEY && !options.generate) throw failure("provider_config_missing");
      const material: Row | null = checked(await materialStore.ownedMaterial(page.user_id, page.material_id));
      if (!material || material.status === "deleting") throw failure("missing");
      if (options.ownedNotebook) await options.ownedNotebook(client, page.user_id, material.notebook_id);
      else await requireOwnedNotebook(notebookStore, page.user_id, material.notebook_id);
      if (!page.source_key || !page.source_sha256 || !Number.isSafeInteger(page.source_byte_size) || page.source_byte_size > NOTEBOOK_MATERIAL_LIMITS.maxScanImageBytes) throw failure("source_missing");
      if (!await materialObjectConfirmed(env.R2_NOTEBOOK_MATERIALS, page.source_key, { byteSize: page.source_byte_size, sha256: page.source_sha256, userId: page.user_id, contentType: "image/jpeg" })) throw failure("source_invalid");
      const source = await env.R2_NOTEBOOK_MATERIALS.get(page.source_key);
      if (!source) throw failure("source_missing");
      const bytes = new Uint8Array(await new Response(source.body).arrayBuffer());
      if (bytes.byteLength !== page.source_byte_size || await contentHash(bytes) !== page.source_sha256) throw failure("source_invalid");
      const estimate = estimateProviderReservation({ messages: [{ content: "Transcribe this page." }], system: MATERIAL_RECOGNITION_PROMPT, imageCount: 1, maxTokens: job.max_tokens, pricing: job.pricing });
      const reserved = await rpcPage(store, "reserve_notebook_material_recognition_usage", { ...ownership, p_pricing: job.pricing, p_estimate: estimate, p_max_tokens: job.max_tokens });
      if (!reserved?.ok) {
        if (reserved?.page?.status === "failed") return result(200, "failed");
        throw failure(reserved?.reason || "reservation_failed");
      }
      page = reserved.page;
      const cache = page.token_reservation;
      reservation = reservationFor(cache);
      const authorized = checked(await store.rpc("authorize_notebook_material_recognition_provider", ownership));
      if (authorized !== true) {
        const current = await pageRow(store, page.id);
        if (!current || current.attempt_count !== epoch || ["failed", "canceled", "succeeded"].includes(current.status)) return result(200, "authorization_not_active");
        page = current;
        throw failure("notebook_study_locked");
      }
      page.provider_started_at = new Date().toISOString();
      reservation.status = "provider_started";
      let provider: Row = {}, parsed: { text: string; title: string | null } | null = null, knownFailure: string | null = null;
      try {
        const generate = (options.generate || callDeepSeek) as NonNullable<MaterialRecognitionEngineOptions["generate"]>;
        provider = await generate([{ role: "user", content: [{ type: "text", text: "Transcribe this page." },
          { type: "image", source: { type: "base64", media_type: "image/jpeg", data: btoa(Array.from(bytes, byte => String.fromCharCode(byte)).join("")) } }] }], MATERIAL_RECOGNITION_PROMPT,
          { apiKey: env.DEEPSEEK_API_KEY, thinkingEnabled: false, retryOnEmpty: false, responseFormat: "json_object", timeoutMs: MATERIAL_RECOGNITION_LIMITS.providerTimeoutMs, maxTokens: Math.min(reservation.maxTokens, job.max_tokens) });
        if (provider.finishReason === "length") throw Object.assign(failure("ai_output_truncated"), provider);
        parsed = parseMaterialRecognitionResponse(provider.content?.map((item: Row) => item.text || "").join(""));
      } catch (cause) {
        const error = cause as Row;
        // A parse failure follows a complete receipt. A transport failure with no
        // receipt is unknown and can never receive another automatic request.
        if (Object.keys(provider).length || error.providerUsage || error.finishReason) { provider = { ...provider, ...error }; knownFailure = errorCode(error); }
        else throw cause;
      }
      const saved = await rpcPage(store, "persist_notebook_material_recognition_result", { ...ownership, p_text: parsed?.text || null, p_title: parsed?.title || null,
        p_provider_usage: provider.providerUsage || null, p_finish_reason: provider.finishReason || null, p_provider_request_id: provider.providerRequestId || null, p_failure_kind: knownFailure });
      if (!saved) throw executionLostError();
      page = saved;
    }
    const cache = page.token_reservation;
    if (!cache) throw executionLostError();
    reservation ||= reservationFor(cache);
    if (page.billing_skipped !== true && page.billing_status !== "settled" && page.billing_status !== "over_budget") {
      await (options.settle || settleTokenUsage)(billingClient, page.user_id, reservation, page.provider_usage, 1, { pricing: cache.pricing, executionFence: fenceFor(page) });
      const settled = await pageRow(store, page.id);
      if (!settled || settled.attempt_count !== epoch) throw executionLostError();
      page = settled;
    }
    if (page.billing_status === "over_budget" || !page.recognized_text) {
      if (!await rpcPage(store, "finalize_notebook_material_recognition_page", { ...ownership, p_published_pages_sha256: null })) throw executionLostError();
      return result(200, "failed");
    }
    const published = await publishSavedRecognition(store, materialStore, env.R2_NOTEBOOK_MATERIALS, page, options.publicationDeadlineMs);
    if (!await rpcPage(store, "finalize_notebook_material_recognition_page", { ...ownership, p_published_pages_sha256: published })) throw executionLostError();
    return result(200, "succeeded");
  } catch (cause) {
    if (isExecutionLost(cause)) return result(200, "execution_lost");
    const current = await pageRow(store, page.id);
    if (!current || current.attempt_count !== epoch || ["failed", "canceled", "succeeded"].includes(current.status)) return result(200, "execution_finished");
    if (!current.provider_started_at && current.token_reservation && current.billing_skipped !== true) {
      const cache = current.token_reservation;
      reservation ||= reservationFor(cache);
      if (["source_missing", "source_invalid", "provider_config_missing", "notebook_study_locked", "locked", "missing"].includes(errorCode(cause))) {
        try { await (options.release || releaseTokenUsage)(billingClient, current.user_id, reservation, errorCode(cause), { executionFence: fenceFor(current) }); }
        catch { return result(503, "finalization_pending"); }
      }
    }
    const deferred = await rpcPage(store, "defer_notebook_material_recognition_page", { ...ownership, p_failure_kind: errorCode(cause) });
    return result(deferred?.status === "unknown" || deferred?.status === "failed" ? 200 : 503, deferred?.status || "finalization_pending");
  }
}
