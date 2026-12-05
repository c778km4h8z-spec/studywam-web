import type { SupabaseClient, User } from "@supabase/supabase-js";
import type { CloudflareEnv, CloudflareR2BucketBinding } from "../types.ts";
import { notebookStudyEnabled } from "../../../shared/runtimeFlags.ts";
import { NOTEBOOK_STUDY_LIMITS } from "../../../shared/notebookStudyLimits.ts";
import { contentHash } from "../../../shared/conversationCloud.ts";
import { DEEPSEEK_V41_FLASH_MODEL } from "../../../shared/deepseekModels.ts";
import { resolveProviderTokenPricing, estimateProviderReservation } from "../../../shared/providerTokenBilling.ts";
import { MATERIAL_RECOGNITION_LIMITS, MATERIAL_RECOGNITION_PROMPT, publicRecognitionJob, type RecognitionJob } from "../../../shared/notebookMaterialRecognition.ts";
import { validMaterialId, materialHashPattern, NOTEBOOK_MATERIAL_LIMITS, validateMaterialPages } from "../../../shared/notebookMaterials.ts";
import { notebookRecognitionServerCopy as copy } from "../../../shared/copy/notebookMaterialRecognition.ts";
import { notebookStudyServerCopy as studyCopy } from "../../../shared/copy/notebookStudy.ts";
import { notebookMaterialsServerCopy as materialCopy } from "../../../shared/copy/notebookMaterials.ts";
import { checked, reject, reply, featureErrorResponse } from "../feature-http.ts";
import { createWorkerSupabaseClient, requireVerifiedUser } from "../supabase.ts";
import { loadNotebookStudyAccess, requireOwnedNotebook, type NotebookStudyAccess } from "./settings.ts";
import { boundedMaterialJson, materialObjectConfirmed, materialObjectKey } from "./storage.ts";
import { storeMaterialAsset } from "./materials.ts";
import { selectMaterialStore, type MaterialStore } from "../studyDomain/materials.ts";
import { selectNotebookStudyStore } from "../studyDomain/notebooks.ts";
import { selectRecognitionStore, type RecognitionStore } from "../studyDomain/recognition.ts";
import { studyRecordsStoreMode } from "../backup/storeSelection.ts";

type Row = Record<string, any>;
const PUBLIC_PAGE_COLUMNS = "id,user_id,job_id,material_id,page_number,status,billing_status,charged_credits,failure_kind,source_key";
export type RecognitionHandlerOptions = {
  getClient?: (env: CloudflareEnv) => SupabaseClient;
  requireUser?: (request: Request, client: SupabaseClient, env: CloudflareEnv) => Promise<User>;
  access?: (client: SupabaseClient, userId: string) => Promise<NotebookStudyAccess>;
  ownedNotebook?: (client: SupabaseClient, userId: string, notebookId: string) => Promise<void>;
  dispatch?: (client: SupabaseClient, env: CloudflareEnv, pageId: string) => Promise<boolean>;
  now?: () => Date;
  scanReadDeadlineMs?: number;
};

function rpcResult(value: unknown): Row {
  const result = (Array.isArray(value) ? value[0] : value) as Row | null;
  if (result?.ok === true) return result;
  const reason = String(result?.reason || "unavailable");
  if (reason === "locked") reject(403, "notebook_study_locked", copy.locked);
  if (reason === "missing") reject(404, "recognition_missing", copy.missing);
  if (reason === "billing_policy_changed") reject(409, "recognition_billing_policy_changed", copy.policyChanged);
  if (reason === "expired") reject(409, "recognition_estimate_expired", copy.expired);
  if (reason === "conflict") reject(409, "recognition_conflict", copy.busy);
  if (reason === "approval_required") reject(409, "recognition_approval_required", copy.confirm);
  if (reason === "quota") reject(413, "material_quota", materialCopy.quota);
  if (reason === "invalid") reject(400, "invalid_recognition_request", copy.invalid);
  reject(503, "recognition_unavailable", copy.unavailable);
}

function bodyFields(body: Row, allowed: readonly string[]): void {
  if (Object.keys(body).some(key => !allowed.includes(key))) reject(400, "invalid_recognition_request", copy.invalid);
}

async function ownedMaterial(source: MaterialStore, client: SupabaseClient, userId: string, materialId: unknown,
  ownedNotebook: NonNullable<RecognitionHandlerOptions["ownedNotebook"]>): Promise<Row> {
  if (!validMaterialId(materialId)) reject(400, "invalid_recognition_request", copy.invalid);
  const row = checked(await source.ownedMaterial(userId, materialId));
  if (!row) reject(404, "recognition_missing", copy.missing);
  if (row.status === "deleting") reject(409, "material_conflict", materialCopy.conflict);
  await ownedNotebook(client, userId, row.notebook_id);
  return row;
}

async function ownedJob(source: RecognitionStore, userId: string, jobId: unknown): Promise<Row> {
  if (!validMaterialId(jobId)) reject(400, "invalid_recognition_request", copy.invalid);
  const job = checked(await source.job(userId, jobId));
  if (!job) reject(404, "recognition_missing", copy.missing);
  return job;
}

async function jobPages(source: RecognitionStore, userId: string, job: Row): Promise<Row[]> {
  return checked(await source.pages(userId, job.id)) || [];
}

async function readPublicJob(source: RecognitionStore, userId: string, job: Row): Promise<RecognitionJob> {
  return publicRecognitionJob(job, await jobPages(source, userId, job));
}

async function pendingScanPages(source: RecognitionStore, bucket: CloudflareR2BucketBinding, userId: string, material: Row, selected: number[]): Promise<string> {
  const key = material.pages_key;
  const hash = typeof key === "string" ? key.split("/").at(-1) : undefined;
  if (!material.original_key || !hash || !materialHashPattern.test(hash)
    || key !== materialObjectKey(userId, material.id, "pages", hash)) reject(409, "recognition_material_not_ready", copy.notReady);
  const asset = checked(await source.readyPagesAsset(userId, material.id, key));
  if (!asset || asset.sha256 !== hash || !Number.isSafeInteger(Number(asset.byte_size)) || Number(asset.byte_size) < 1
    || Number(asset.byte_size) > NOTEBOOK_MATERIAL_LIMITS.maxPagesPayloadBytes) reject(409, "recognition_material_not_ready", copy.notReady);
  if (!await materialObjectConfirmed(bucket, key, { byteSize: Number(asset.byte_size), sha256: hash, userId, contentType: "application/json" })) reject(503, "recognition_storage_unconfirmed", materialCopy.unconfirmed);
  const object = await bucket.get(key);
  if (!object) reject(503, "recognition_storage_unconfirmed", materialCopy.unconfirmed);
  let document;
  try {
    const request = new Request("https://internal.invalid/material-pages", { method: "POST", body: object.body, duplex: "half" } as RequestInit);
    document = validateMaterialPages(await boundedMaterialJson(request, NOTEBOOK_MATERIAL_LIMITS.maxPagesPayloadBytes), material.page_count);
  } catch (error) {
    if ((error as { statusCode?: number }).statusCode) throw error;
    return reject(409, "recognition_material_not_ready", copy.notReady);
  }
  if (selected.some(page => document.pages[page - 1]?.source !== "scan" || document.pages[page - 1]?.status !== "pending")) reject(409, "recognition_page_not_pending", copy.changed);
  return hash;
}

async function readScanImage(request: Request, deadlineMs = NOTEBOOK_STUDY_LIMITS.materialUploadDeadlineMs): Promise<Uint8Array<ArrayBuffer>> {
  const declared = request.headers.get("content-length");
  if (declared && !/^\d+$/.test(declared)) reject(400, "invalid_recognition_source", copy.invalid);
  if (declared && Number(declared) > NOTEBOOK_MATERIAL_LIMITS.maxScanImageBytes) reject(413, "material_too_large", materialCopy.tooLarge);
  const reader = request.body?.getReader();
  if (!reader) reject(400, "invalid_recognition_source", copy.invalid);
  const chunks: Uint8Array[] = [];
  let size = 0, timedOut = false;
  const timer = setTimeout(() => { timedOut = true; void reader.cancel().catch(() => {}); }, Math.max(1, Math.min(deadlineMs, NOTEBOOK_STUDY_LIMITS.materialUploadDeadlineMs)));
  try {
    while (true) {
      const result = await reader.read();
      if (result.done) break;
      size += result.value.byteLength;
      if (size > NOTEBOOK_MATERIAL_LIMITS.maxScanImageBytes) {
        void reader.cancel().catch(() => {});
        reject(413, "material_too_large", materialCopy.tooLarge);
      }
      chunks.push(result.value);
    }
  } finally { clearTimeout(timer); reader.releaseLock(); }
  if (timedOut) reject(503, "recognition_source_timed_out", copy.unavailable);
  if (declared && Number(declared) !== size) reject(400, "invalid_recognition_source", copy.invalid);
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  // Canvas-generated JPEGs must have both boundaries; arbitrary content cannot become a scan.
  if (size < 5 || bytes[0] !== 0xff || bytes[1] !== 0xd8 || bytes[2] !== 0xff || bytes[size - 2] !== 0xff || bytes[size - 1] !== 0xd9) reject(400, "invalid_recognition_source", copy.invalid);
  return bytes;
}

async function dispatchPage(client: SupabaseClient, env: CloudflareEnv, pageId: string): Promise<boolean> {
  const engine = await import("./recognitionEngine.ts");
  return engine.dispatchMaterialRecognitionPage(client, env, pageId);
}

export function createNotebookMaterialRecognitionHandler(options: RecognitionHandlerOptions = {}) {
  return async (request: Request, env: CloudflareEnv): Promise<Response> => {
    try {
      if (!notebookStudyEnabled(env)) reject(403, "notebook_study_disabled", studyCopy.disabled);
      const bucket = env.R2_NOTEBOOK_MATERIALS;
      if (!bucket || !env.STUDY_JOBS) reject(503, "recognition_unconfigured", copy.unavailable);
      if (request.method !== "POST" && request.method !== "PUT") reject(405, "method_not_allowed", studyCopy.unknownAction);
      const client = (options.getClient || createWorkerSupabaseClient)(env);
      const user = await (options.requireUser || requireVerifiedUser)(request, client, env);
      const materialStore = selectMaterialStore(env, client);
      const store = selectRecognitionStore(env, client);
      const notebookStore = selectNotebookStudyStore(env, client);
      const ownedNotebook = options.ownedNotebook || ((_: SupabaseClient, userId: string, notebookId: string) => requireOwnedNotebook(notebookStore, userId, notebookId));
      const dispatcher = options.dispatch || dispatchPage;
      const dispatch = async (client: SupabaseClient, env: CloudflareEnv, pageId: string) => {
        try { return await dispatcher(client, env, pageId); }
        catch { return reject(503, "recognition_dispatch_unconfirmed", copy.unavailable); }
      };
      const now = options.now || (() => new Date());
      const writable = async () => {
        if (studyRecordsStoreMode(env) === "readonly") reject(503, "study_records_readonly", copy.unavailable);
        if (!(await (options.access || loadNotebookStudyAccess)(client, user.id)).writable) reject(403, "notebook_study_locked", copy.locked);
      };
      if (request.method === "PUT") {
        await writable();
        const url = new URL(request.url);
        const pageNumber = Number(url.searchParams.get("page"));
        if (!Number.isSafeInteger(pageNumber) || pageNumber < 1 || pageNumber > NOTEBOOK_MATERIAL_LIMITS.maxPdfPages
          || (request.headers.get("content-type") || "").split(";", 1)[0].trim() !== "image/jpeg") reject(400, "invalid_recognition_source", copy.invalid);
        const sha256 = request.headers.get("x-content-sha256");
        if (!sha256 || !materialHashPattern.test(sha256)) reject(400, "invalid_recognition_source", copy.invalid);
        const job = await ownedJob(store, user.id, url.searchParams.get("jobId"));
        const material = await ownedMaterial(materialStore, client, user.id, job.material_id, ownedNotebook);
        if (!job.user_approved_at) reject(409, Date.parse(job.expires_at) <= now().getTime() ? "recognition_estimate_expired" : "recognition_approval_required", Date.parse(job.expires_at) <= now().getTime() ? copy.expired : copy.confirm);
        const page = (await jobPages(store, user.id, job)).find(item => item.page_number === pageNumber);
        if (!page) reject(400, "invalid_recognition_source", copy.invalid);
        if (page.status !== "pending_upload") reject(409, "recognition_page_already_started", copy.busy);
        const bytes = await readScanImage(request, options.scanReadDeadlineMs);
        if (await contentHash(bytes) !== sha256) reject(400, "recognition_source_hash_mismatch", materialCopy.hashMismatch);
        const part = `scan-${pageNumber}`;
        await storeMaterialAsset(materialStore, bucket, user.id, material, part, new Blob([bytes]).stream(), bytes.byteLength, sha256, "image/jpeg");
        rpcResult(checked(await store.rpc("attach_notebook_material_recognition_source", {
          p_user_id: user.id, p_job_id: job.id, p_page_number: pageNumber,
          p_source_key: materialObjectKey(user.id, material.id, part, sha256), p_sha256: sha256, p_byte_size: bytes.byteLength,
        })));
        await dispatch(client, env, page.id);
        return reply(200, { ok: true, job: await readPublicJob(store, user.id, job) });
      }
      const body = await boundedMaterialJson(request, 8192) as Row;
      if (!body || typeof body !== "object" || Array.isArray(body)) reject(400, "invalid_recognition_request", copy.invalid);
      if (body.action === "status") {
        bodyFields(body, ["action", "materialId"]);
        const material = await ownedMaterial(materialStore, client, user.id, body.materialId, ownedNotebook);
        const jobs = checked(await store.jobs(user.id, material.id)) || [];
        // Active pages are unique within a material, so all old unknown/pending groups fit the PDF page bound.
        const activePages: Row[] = checked(await store.activeJobIds(user.id, material.id)) || [];
        const activeIds = [...new Set(activePages.map(page => page.job_id))];
        const activeJobs: Row[] = activeIds.length ? (await Promise.all(activeIds.map(id => store.job(user.id, id)))).map(answer => checked(answer)).filter(Boolean) : [];
        const allJobs: Row[] = [...new Map([...jobs, ...activeJobs].map(job => [job.id, job])).values()];
        const chunks: Row[][] = [];
        const batchSize = Math.max(1, Math.floor(1000 / MATERIAL_RECOGNITION_LIMITS.maxPagesPerJob));
        for (let offset = 0; offset < allJobs.length; offset += batchSize) chunks.push(allJobs.slice(offset, offset + batchSize));
        const pages = (await Promise.all(chunks.map(async chunk => checked(await store.pagesForJobs(user.id, material.id,
          chunk.map(job => job.id))) || []))).flat() as Row[];
        return reply(200, { ok: true, jobs: allJobs.map(job => publicRecognitionJob(job, pages.filter(page => page.job_id === job.id))) });
      }
      if (!["estimate", "start", "resume"].includes(body.action)) reject(400, "unknown_action", studyCopy.unknownAction);
      await writable();
      if (body.action === "estimate") {
        bodyFields(body, ["action", "materialId", "pages"]);
        const material = await ownedMaterial(materialStore, client, user.id, body.materialId, ownedNotebook);
        if (!["pdf", "image"].includes(material.kind) || !Array.isArray(body.pages) || body.pages.length < 1 || body.pages.length > MATERIAL_RECOGNITION_LIMITS.maxPagesPerJob
          || new Set(body.pages).size !== body.pages.length || body.pages.some((page: unknown) => !Number.isSafeInteger(page) || Number(page) < 1 || Number(page) > material.page_count)) reject(400, "invalid_recognition_request", copy.invalid);
        const selected = [...body.pages].sort((a: number, b: number) => a - b) as number[];
        const expected = await pendingScanPages(store, bucket, user.id, material, selected);
        let pricing, estimate;
        try {
          pricing = resolveProviderTokenPricing("deepseek", DEEPSEEK_V41_FLASH_MODEL, env as unknown as Record<string, unknown>);
          estimate = estimateProviderReservation({ messages: [{ content: "Transcribe this page." }], system: MATERIAL_RECOGNITION_PROMPT,
            imageCount: 1, maxTokens: MATERIAL_RECOGNITION_LIMITS.outputTokens, pricing });
        } catch { return reject(503, "recognition_pricing_unavailable", copy.unavailable); }
        const policy = rpcResult(checked(await store.rpc("notebook_material_recognition_billing_policy", { p_user_id: user.id })));
        if (typeof policy.billingSkipped !== "boolean" || !["subscriptions", "all_free"].includes(policy.productMode)) reject(503, "recognition_pricing_unavailable", copy.unavailable);
        const perPageCredits = policy.billingSkipped ? 0 : estimate.reservedCredits;
        const approvalToken = Array.from(crypto.getRandomValues(new Uint8Array(32)), byte => byte.toString(16).padStart(2, "0")).join("");
        const expiresAt = new Date(now().getTime() + MATERIAL_RECOGNITION_LIMITS.approvalExpiresMs).toISOString();
        const result = rpcResult(checked(await store.rpc("create_notebook_material_recognition_estimate", {
          p_user_id: user.id, p_job_id: crypto.randomUUID(), p_material_id: material.id, p_pages: selected,
          p_expected_pages_sha256: expected, p_approval_hash: await contentHash(approvalToken), p_estimated_credits: selected.length * perPageCredits,
          p_per_page_credits: perPageCredits, p_pricing: pricing, p_max_tokens: MATERIAL_RECOGNITION_LIMITS.outputTokens, p_expires_at: expiresAt,
        })));
        return reply(200, { ok: true, job: await readPublicJob(store, user.id, result.job), approvalToken, expiresAt });
      }
      bodyFields(body, body.action === "start" ? ["action", "jobId", "approvalToken", "consent"] : ["action", "jobId"]);
      const job = await ownedJob(store, user.id, body.jobId);
      await ownedMaterial(materialStore, client, user.id, job.material_id, ownedNotebook);
      if (!job.user_approved_at && Date.parse(job.expires_at) <= now().getTime()) reject(409, "recognition_estimate_expired", copy.expired);
      if (body.action === "start") {
        if (body.consent !== true || typeof body.approvalToken !== "string" || !materialHashPattern.test(body.approvalToken)) reject(400, "recognition_explicit_consent_required", copy.confirm);
        const approved = rpcResult(checked(await store.rpc("approve_notebook_material_recognition", {
          p_user_id: user.id, p_job_id: job.id, p_approval_hash: await contentHash(body.approvalToken), p_consent: true,
        })));
        const pages = await jobPages(store, user.id, approved.job);
        for (const page of pages) if (["queued", "provider_completed"].includes(page.status)) await dispatch(client, env, page.id);
        return reply(200, { ok: true, job: publicRecognitionJob(approved.job, pages) });
      }
      if (!job.user_approved_at) reject(409, "recognition_approval_required", copy.confirm);
      // Stale running leases are recovered by cron; this request only dispatches its own existing work.
      const pages = await jobPages(store, user.id, job);
      for (const page of pages) if (["queued", "provider_completed"].includes(page.status)) await dispatch(client, env, page.id);
      return reply(200, { ok: true, job: publicRecognitionJob(job, pages) });
    } catch (error) { return featureErrorResponse(error); }
  };
}
export const handleNotebookMaterialRecognitionRequest = createNotebookMaterialRecognitionHandler();
