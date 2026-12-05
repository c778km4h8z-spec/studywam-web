import { validStudyDraftSource } from "../../../shared/studyImageDraft.ts";
import { searchStatusFrom, storedSearchStatus } from "../../../shared/webSearch.ts";
import { studyAccessDecision } from "../../api/ai/studyAdmission.ts";
import { createHash, randomUUID, timingSafeEqual } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { expireUnrecoverableStudyJob } from "./study-job-recovery.ts";
import { assertAccountActive } from "./account-access.ts";
import { getSupabaseAdminClient, requireAuthenticatedUser } from "./supabase.js";
import { createAskClaudeHandler } from "../ask-claude.js";
import { createNotebookStudyContextLoader } from "../../api/notebookStudy/context.ts";
import { notebookStudyContextServerCopy } from "../../../shared/copy/notebookStudyContext.ts";
import { resolveBatchCheckWorkerOrigin, triggerWorker } from "../batch-check-submit.js";
import {
  canonicalRequestValue,
  countImagesInLatestUserMessage,
  normalizeStudyMessages,
} from "./study-request.js";
import { MODEL_CATALOG } from "../../../shared/billing.ts";
import { parseStudyTurnRequest, type StudyTurnFailure } from "../../../shared/studyTurn.ts";
import { resolveProviderTokenPricing } from "../../../shared/providerTokenBilling.ts";
import {
  CHAT_SUBJECT_KEYS,
  STUDY_REQUEST_PHASE_KEYS,
  getStudyQuestionExtractionPrompt,
  getStudySystemPrompt,
} from "./study-prompts.js";
import { normalizeLearningStage } from "../../../shared/learningStage.ts";
import { localUnlimitedModeEnabled } from "../../../shared/runtimeFlags.ts";
import { readProductMode } from "./product-mode.ts";
import { assertStudyModeFeature } from "./feature-access.ts";
import { settleTokenUsage, timed } from "./deepseek-billing.js";
import { withStudyTiming, currentStudyTiming } from "./study-timing.ts";
import { createStudyJobStream } from "../../../shared/studyJobStream.ts";
import { createStudyJobObserver } from "./study-job-observer.ts";
import { memoryOperationsFrom } from "../../../shared/learningMemory.ts";
import { storedHomeworkCheckFrom } from "../../../shared/storedHomeworkCheck.ts";
import { DEEPSEEK_V41_FLASH_MODEL } from "../../../shared/deepseekModels.ts";
import { startStudyReplyProviderCombined } from "../../api/ai/studyProviderStart.ts";
import {
  executionLostError,
  executionAttemptOf,
  isExecutionLost,
  updateOwnedJob as updateOwnedJobFenced,
} from "./job-execution-fencing.ts";

import { jobsServerCopy } from "../../../shared/copy/serverJobs.ts";
import { usageServerCopy } from "../../../shared/copy/serverUsage.ts";
import { LOCALE_HEADER, localeFromHeaders } from "../../../shared/i18n.ts";
export const STUDY_JOB_BUDGET_MS = 12 * 60_000;
export const STUDY_REPLY_WORKER_STALE_AFTER_MS = 13 * 60_000;
export const STUDY_REPLY_RECEIPT_RETRY_DELAYS_MS = [400, 1200];
export const STUDY_REPLY_RECEIPT_RETRY_BUDGET_MS = 25 * 1000;
export const STUDY_REPLY_RECEIPT_RPC_TIMEOUT_MS = 8 * 1000;
// Longer than the executor's own receipt retry budget, so a status poll only
// finalizes a receipt the executor can no longer be finalizing itself.
export const STUDY_REPLY_STATUS_RECOVERY_GRACE_MS = 45 * 1000;
export const STUDY_DURABLE_RESULT_RETENTION_MS = 7 * 24 * 60 * 60_000;

const MAX_JOB_AGE_MS = 15 * 60_000;
const TABLE = "study_reply_jobs";
const STATUS_FIELDS = "id,user_id,status,response,created_at,updated_at,started_at,finished_at,heartbeat_at,last_dispatched_at,attempt_count,dispatch_attempt_count,provider,provider_model,provider_request_id,provider_response_received_at,provider_usage,provider_usage_present,finish_reason,provider_started_at,provider_completed_at,parsed_result,result_persisted_at,billing_operation_id,billing_status,billing_result,billing_finalized_at,reservation_key,reserved_credits,last_error_code,error_reason,error_message,finalization_attempt_count,finalization_last_attempt_at,finalization_error,request_hash,cancel_requested_at,progress_text,progress_revision,thinking_started_at,result_expired_at,delivery_mode:request_payload->>deliveryMode";
const JSON_HEADERS = {
  "Content-Type": "application/json; charset=utf-8",
  "Cache-Control": "no-store",
};
const STUDY_REPLY_MODE_KEYS = Object.freeze(["solve", "explain", "chat"]);
// 图片任务入口的白名单：查找错题不走这里，按模式不合法拒绝（附录 B-1）。
const STUDY_TURN_IMAGE_ENTRY = Object.freeze({
  subjects: CHAT_SUBJECT_KEYS,
  modes: STUDY_REPLY_MODE_KEYS,
  phases: STUDY_REQUEST_PHASE_KEYS,
});

type Event = {
  httpMethod: string;
  body?: string | null;
  headers?: Record<string, string | undefined>;
  queryStringParameters?: Record<string, string | undefined> | null;
  rawQuery?: string;
  signal?: AbortSignal;
  /** In-process executor fields, never accepted from a request JSON body. */
  streamDelta?: (text: string) => void | Promise<void>;
  /** 一段推理开始时通知一次；不携带推理内容。 */
  streamThinking?: () => void | Promise<void>;
  streamTeacherEvent?: import("../../../shared/collectStudyStream.ts").StudyTeacherEventCallback;
  streamSearch?: (data: import("../../../shared/studyStreamEvents.ts").StudyStreamEventData["search"]) => void | Promise<void>;
  trackExecution?: (promise: Promise<void>) => void;
  claimedJob?: AnyRecord;
};

type AnyRecord = Record<string, any>;
type JobClock = () => number;

const json = (statusCode: number, body: unknown) => ({
  statusCode,
  headers: JSON_HEADERS,
  body: JSON.stringify(body),
});

function fail(statusCode: number, reason: string, message: string): never {
  throw Object.assign(new Error(message), { statusCode, reason });
}

function failStudyTurn(failure: StudyTurnFailure): never {
  // 白名单字段沿用 canonicalRequestValue 的原有错误文案：用同样的值再校验一次，它会直接抛出。
  if (failure.field) canonicalRequestValue(failure.field.value, failure.field.allowed, failure.field.name);
  const message = failure.copyKey === "notebookContextInvalid" ? notebookStudyContextServerCopy.invalid
    : failure.copyKey === "notebookContextTooLarge" ? notebookStudyContextServerCopy.tooLarge
      : usageServerCopy[failure.copyKey ?? "badRequest"];
  return fail(failure.status, failure.reason, message);
}

const validId = (id: unknown): id is string =>
  typeof id === "string" && /^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/i.test(id);

function isRecord(value: unknown): value is AnyRecord {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function rpcRow(data: unknown): AnyRecord | null {
  return Array.isArray(data) ? (data[0] || null) : (isRecord(data) ? data : null);
}

function bodyOf(event: Event): AnyRecord {
  try {
    const body = JSON.parse(event.body || "{}");
    if (isRecord(body)) return body;
  } catch {}
  return fail(400, "invalid_request", usageServerCopy.badRequest);
}

function isStudyJobMigrationError(error: AnyRecord): boolean {
  const code = String(error?.code || "");
  const message = String(error?.message || "").toLowerCase();
  return ["42P01", "42703", "42883", "PGRST202", "PGRST204", "PGRST205"].includes(code)
    || message.includes("schema cache")
    || message.includes("study_reply_jobs")
    || message.includes("study_reply_provider")
    || message.includes("study_reply_billing")
    || message.includes("begin_study_reply_provider")
    || message.includes("cancel_study_reply_job")
    || message.includes("finalize_study_reply")
    || message.includes("claim_study_reply");
}

function checked<T extends { error?: any; data?: any }>(result: T): T["data"] {
  if (result.error) {
    if (isStudyJobMigrationError(result.error)) {
      fail(503, "database_migration_required", jobsServerCopy.backgroundAnswerMigration);
    }
    fail(503, "study_job_storage_unavailable", jobsServerCopy.answerRecordUnavailable);
  }
  return result.data;
}

function isoNow(now: JobClock): string {
  return new Date(now()).toISOString();
}

function canonicalInput(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalInput);
  if (!isRecord(value)) return value;
  return Object.fromEntries(Object.keys(value).sort().map(key => [key, canonicalInput(value[key])]));
}

/** Image transport is mutable; authenticated job identity is bound to the original bytes. */
function imageIdentity(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(imageIdentity);
  if (!isRecord(value)) return value;
  const source = value.source;
  if (value.type === "image" && isRecord(source)) {
    let sha256: string | undefined, size: number | undefined;
    if (source.type === "base64" && typeof source.data === "string" && /^[A-Za-z0-9+/]+={0,2}$/.test(source.data)) {
      const bytes = Buffer.from(source.data, "base64");
      sha256 = createHash("sha256").update(bytes).digest("hex"); size = bytes.length;
    } else if (validStudyDraftSource(source)) { sha256 = source.sha256; size = source.size; }
    else if (source.type === "study_attachment" && typeof source.attachmentId === "string" && /^[a-f0-9]{64}$/.test(source.attachmentId)
      && Number.isSafeInteger(source.size) && Number(source.size) > 0) { sha256 = source.attachmentId; size = Number(source.size); }
    if (sha256 && typeof source.media_type === "string") return { ...value,
      source: { type: "study_image_identity", sha256, size, media_type: source.media_type } };
  }
  return Object.fromEntries(Object.entries(value).map(([key, child]) => [key, imageIdentity(child)]));
}
function durableRequestHash(turn: Extract<ReturnType<typeof parseStudyTurnRequest>, { ok: true }>["turn"]): string {
  return createHash("sha256").update(JSON.stringify(canonicalInput({
    subject: turn.subject, mode: turn.mode, modelKey: turn.modelKey, phase: turn.phase,
    messages: imageIdentity(turn.messages), thinking: turn.thinking ?? null, memoryTools: turn.memoryTools ?? null,
    diagramForbid: turn.diagramForbid,
    // Omit absent/default additions so already-accepted pre-feature requests
    // retain their original hash. Enabled search and book data are immutable.
    ...(turn.webSearch === true ? { webSearch: true } : {}),
    ...(turn.socraticTutor === true ? { socraticTutor: true } : {}),
    ...(turn.notebookContext ? { notebookContext: turn.notebookContext } : {}),
    ...(turn.teammate ? { teammate: turn.teammate } : {}),
    ...(turn.teacherProfile ? { teacherProfile: turn.teacherProfile } : {}),
  }))).digest("hex");
}

function sameDurableRequest(existing: AnyRecord, hash: string | null, turn: Extract<ReturnType<typeof parseStudyTurnRequest>, { ok: true }>["turn"]): boolean {
  if (!hash || !existing.request_hash || existing.request_hash === hash) return true;
  // Already accepted generations keep their stored hash; compare their immutable payload after removing transport details.
  const original = parseStudyTurnRequest(existing.request_payload, STUDY_TURN_IMAGE_ENTRY);
  return original.ok && durableRequestHash(original.turn) === durableRequestHash(turn);
}

function cancelledResponse() {
  return json(409, { reason: "study_job_cancelled", error: jobsServerCopy.answerCancelled });
}

function expiredResponse() {
  return json(410, { reason: "study_job_result_expired", error: jobsServerCopy.backgroundAnswerExpired });
}

function submissionReceipt(job: AnyRecord) {
  return {
    jobId: job.id,
    status: job.cancel_requested_at || job.result_expired_at ? "failed" : job.status,
    executionStatus: job.status,
    transport: job.request_hash ? "observer" : job.request_payload?.deliveryMode || "queue",
    ...(job.cancel_requested_at ? { cancelled: true, response: cancelledResponse() } : {}),
    ...(!job.cancel_requested_at && job.result_expired_at ? { resultExpired: true, response: expiredResponse() } : {}),
  };
}

function optionalExecutionAttempt(job: AnyRecord): number | null {
  const value = Number(job?.executionAttempt ?? job?.attempt_count);
  return Number.isInteger(value) && value >= 0 ? value : null;
}

async function updateStudyJobIfStatus(
  client: any,
  jobId: string,
  expectedStatus: string,
  fields: AnyRecord,
  now: JobClock,
  executionAttempt: number | null = null,
): Promise<AnyRecord | null> {
  let query = client
    .from(TABLE)
    .update({ ...fields, updated_at: isoNow(now) })
    .eq("id", jobId)
    .eq("status", expectedStatus);
  if (Number.isInteger(executionAttempt)) query = query.eq("attempt_count", executionAttempt);
  const result = await query.select("*").maybeSingle();
  if (result.error) throw result.error;
  return result.data || null;
}

async function updateStudyJobOwned(
  client: any,
  job: AnyRecord,
  fields: AnyRecord,
  now: JobClock,
  options: AnyRecord = {},
): Promise<AnyRecord> {
  return updateOwnedJobFenced(
    client,
    TABLE,
    job.id,
    executionAttemptOf(job),
    fields,
    { ...options, now: () => new Date(now()) },
  );
}

function studyExecutionFence(job: AnyRecord) {
  return {
    jobId: job.id,
    executionAttempt: executionAttemptOf(job),
    recordRpc: "record_study_reply_provider_usage_if_owner",
    settlementRpc: "settle_study_reply_token_usage_if_owner",
    releaseRpc: "release_study_reply_token_usage_if_owner",
  };
}

function receiptRpcTimeoutError(timeoutMs: number): Error & { reason?: string; timeoutMs?: number } {
  const error = new Error(jobsServerCopy.imageAnswerReceiptTimeout) as Error & { reason?: string; timeoutMs?: number };
  error.name = "TimeoutError";
  error.reason = "study_reply_receipt_timeout";
  error.timeoutMs = timeoutMs;
  return error;
}

async function rpcWithReceiptTimeout(
  client: any,
  name: string,
  args: AnyRecord,
  timeoutMs: number
): Promise<any> {
  const controller = new AbortController();
  const signal = controller.signal;
  let timeoutId: ReturnType<typeof setTimeout> | undefined;
  const timeoutPromise = new Promise((_, reject) => {
    timeoutId = setTimeout(() => {
      controller.abort();
      reject(receiptRpcTimeoutError(timeoutMs));
    }, timeoutMs);
  });

  try {
    const request = client.rpc(name, args);
    const requestWithSignal = typeof request?.abortSignal === "function"
      ? request.abortSignal(signal)
      : request;
    const requestPromise = Promise.resolve(requestWithSignal).catch((error) => {
      if (signal.aborted) throw receiptRpcTimeoutError(timeoutMs);
      throw error;
    });
    return await Promise.race([requestPromise, timeoutPromise]);
  } finally {
    if (timeoutId) clearTimeout(timeoutId);
  }
}

async function wait(ms: number): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

export async function persistStudyReplyProviderReceipt(
  client: any,
  job: AnyRecord,
  receipt: {
    provider: string;
    providerModel: string | null;
    providerRequestId?: string | null;
    providerUsage?: AnyRecord | null;
    finishReason?: string | null;
    parsedResult: AnyRecord;
  },
  {
    now = () => new Date(),
    wait: waitImpl = wait,
    rpcTimeoutMs = STUDY_REPLY_RECEIPT_RPC_TIMEOUT_MS,
  }: {
    now?: () => Date;
    wait?: (ms: number) => Promise<void>;
    rpcTimeoutMs?: number;
  } = {}
): Promise<AnyRecord> {
  const operationId = String(job.billing_operation_id || job.id);
  const executionAttempt = optionalExecutionAttempt(job);
  const deadlineAt = now().getTime() + STUDY_REPLY_RECEIPT_RETRY_BUDGET_MS;
  let lastError: unknown = null;

  for (let attempt = 0; attempt <= STUDY_REPLY_RECEIPT_RETRY_DELAYS_MS.length; attempt += 1) {
    const remainingMs = deadlineAt - now().getTime();
    const attemptTimeoutMs = Math.min(
      Math.max(0, Number(rpcTimeoutMs) || STUDY_REPLY_RECEIPT_RPC_TIMEOUT_MS),
      Math.max(0, remainingMs)
    );
    if (attemptTimeoutMs <= 0) break;

    try {
      const result = await timed(
        `study_reply_worker_persist_receipt_attempt_${attempt + 1}`,
        () => rpcWithReceiptTimeout(
          client,
          "persist_study_reply_provider_result",
          {
            ...(executionAttempt === null ? {} : { p_execution_attempt: executionAttempt }),
            p_job_id: job.id,
            p_billing_operation_id: operationId,
            p_provider: receipt.provider,
            p_provider_model: receipt.providerModel,
            p_provider_request_id: receipt.providerRequestId || null,
            p_provider_usage: receipt.providerUsage || null,
            p_provider_usage_present: receipt.providerUsage != null,
            p_finish_reason: receipt.finishReason || null,
            p_parsed_result: receipt.parsedResult,
          },
          attemptTimeoutMs
        )
      );
      if (result.error) throw result.error;
      const row = rpcRow(result.data);
      if (!row) {
        if (executionAttempt !== null) throw executionLostError();
        throw new Error("study_reply_provider_receipt_not_persisted");
      }
      return row;
    } catch (error) {
      if (isExecutionLost(error)) throw error;
      lastError = error;
      const delayMs = STUDY_REPLY_RECEIPT_RETRY_DELAYS_MS[attempt];
      const remainingAfterAttempt = deadlineAt - now().getTime();
      if (delayMs === undefined || delayMs >= remainingAfterAttempt) break;
      await waitImpl(delayMs);
    }
  }

  throw lastError || new Error("study_reply_provider_receipt_not_persisted");
}

async function markStudyReplyBillingFinalized(
  client: any,
  job: AnyRecord,
  operationId: string,
  billingStatus: "not_required" | "settled" | "over_budget",
  billingResult: AnyRecord,
): Promise<AnyRecord> {
  const executionAttempt = optionalExecutionAttempt(job);
  const result = await client.rpc("mark_study_reply_billing_finalized", {
    p_job_id: job.id,
    p_billing_operation_id: operationId,
    ...(executionAttempt === null ? {} : { p_execution_attempt: executionAttempt }),
    p_billing_status: billingStatus,
    p_billing_result: billingResult || {},
  });
  if (result.error) throw result.error;
  const row = rpcRow(result.data);
  if (!row) {
    if (executionAttempt !== null) throw executionLostError();
    throw new Error("study_reply_billing_marker_not_persisted");
  }
  return row;
}

export async function finalizeStudyReplyJob(
  client: any,
  jobId: string,
  operationId: string,
  response: AnyRecord | null = null,
  failureResponse: AnyRecord | null = null,
  executionAttempt: number | null = null,
): Promise<AnyRecord | null> {
  const result = await client.rpc("finalize_study_reply_job", {
    p_job_id: jobId,
    p_billing_operation_id: operationId,
    ...(Number.isInteger(executionAttempt) ? { p_execution_attempt: executionAttempt } : {}),
    p_response: response,
    p_failure_response: failureResponse,
  });
  if (result.error) throw result.error;
  const row = rpcRow(result.data);
  if (!row && Number.isInteger(executionAttempt)) throw executionLostError();
  return row;
}

async function finalizeStudyReplyJobWithRetry(
  client: any,
  jobId: string,
  operationId: string,
  response: AnyRecord | null = null,
  failureResponse: AnyRecord | null = null,
  executionAttempt: number | null = null,
): Promise<AnyRecord | null> {
  let lastError: unknown = null;
  // This repeats only the short finalization RPC, never the provider call.
  // The database function locks the job and coalesces the first result.
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      const row = await finalizeStudyReplyJob(
        client,
        jobId,
        operationId,
        response,
        failureResponse,
        executionAttempt,
      );
      if (row) return row;
      lastError = new Error("study_reply_finalization_row_missing");
    } catch (error) {
      if (isExecutionLost(error)) throw error;
      lastError = error;
    }
  }
  throw lastError || new Error("study_reply_finalization_failed");
}

async function recordStudyReplyFinalizationAttempt(
  client: any,
  job: AnyRecord,
  operationId: string,
  error: unknown,
): Promise<void> {
  const result = await client.rpc("record_study_reply_finalization_attempt", {
    p_job_id: job.id,
    p_billing_operation_id: operationId,
    ...(optionalExecutionAttempt(job) === null ? {} : { p_execution_attempt: optionalExecutionAttempt(job) }),
    p_error_code: (error as AnyRecord)?.reason || (error as AnyRecord)?.code || "finalization_failed",
    p_error_message: String((error as AnyRecord)?.message || "finalization failed").slice(0, 500),
  });
  if (result.error) throw result.error;
  if (!rpcRow(result.data) && optionalExecutionAttempt(job) !== null) throw executionLostError();
}

function providerConfigForJob(job: AnyRecord, payload: AnyRecord) {
  const modelKey = canonicalRequestValue(
    payload.modelKey ?? "default",
    ["default"],
    "model_key",
  ) as keyof typeof MODEL_CATALOG;
  const model = MODEL_CATALOG[modelKey];
  const messages = Array.isArray(payload.messages) ? payload.messages : [];
  const imageCount = Number.isInteger(payload.imageCount) && payload.imageCount >= 0
    ? payload.imageCount : countImagesInLatestUserMessage(messages);
  const providerModel = model.provider === "deepseek"
    ? DEEPSEEK_V41_FLASH_MODEL
    : model.apiModel || null;
  return {
    modelKey,
    provider: typeof job.provider === "string" && job.provider ? job.provider : model.provider,
    providerModel: typeof job.provider_model === "string" && job.provider_model
      ? job.provider_model
      : providerModel,
    imageCount,
  };
}

function reservationFromJob(job: AnyRecord, payload: AnyRecord): AnyRecord | null {
  if (!job.reservation_key) return null;
  const snapshot = isRecord(payload.reservationSnapshot) ? payload.reservationSnapshot : {};
  return {
    reservationKey: job.reservation_key,
    reservedCredits: Number(snapshot.reservedCredits ?? job.reserved_credits) || 0,
    usage: isRecord(payload.usageSnapshot) ? payload.usageSnapshot : {},
    status: job.billing_status === "settled" ? "settled" : "provider_completed",
  };
}

function responseData(response: AnyRecord | null): AnyRecord | null {
  if (!response || typeof response.body !== "string") return null;
  try {
    const parsed = JSON.parse(response.body);
    return isRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

/** 任务收据只保存回答内容；学习记忆操作随结果一起保存，断线恢复时前端也能显示提示（§6.2）。 */
function studyReplyParsedResult(data: AnyRecord): AnyRecord {
  const memory = memoryOperationsFrom(data?.memory);
  // Only the search status is kept; sources never reach students (an older result's list reads as "searched").
  const searchStatus = storedSearchStatus(data);
  // The homework check (docs/HOME_TEACHER_PLAN.md H4b) is the one teacher event that is kept: its last state that is not "running"
  // (pending with the batch check job id, the whole list, or failed), in its canonical stored form (shared/storedHomeworkCheck.ts).
  // A queued task has no live channel, and a dropped connection would lose the list or the job id. `running` and a half list are null.
  const homeworkCheck = storedHomeworkCheckFrom(data?.homeworkCheck);
  return { content: Array.isArray(data?.content) ? data.content : [], ...(memory.length ? { memory } : {}),
    ...(searchStatus ? { searchStatus } : {}), ...(homeworkCheck ? { homeworkCheck } : {}) };
}

function buildStudyReplyResponse(parsedResult: AnyRecord, billingResult: AnyRecord = {}): AnyRecord {
  const { homeworkCheck: storedCheck, ...rest } = isRecord(parsedResult) ? parsedResult : ({} as AnyRecord);
  // Read back in the canonical form only (H4b): whatever the receipt holds, the client gets a whole check or none.
  const homeworkCheck = storedHomeworkCheckFrom(storedCheck);
  const body = {
    ...rest,
    ...(homeworkCheck ? { homeworkCheck } : {}),
    ...(isRecord(billingResult) ? billingResult : {}),
  };
  return {
    statusCode: 200,
    headers: JSON_HEADERS,
    body: JSON.stringify(body),
  };
}

function responseForFailure(error: AnyRecord): AnyRecord {
  return {
    statusCode: Number(error.statusCode) || 500,
    headers: JSON_HEADERS,
    body: JSON.stringify({
      error: error.message || jobsServerCopy.imageAnswerUnavailableRetry,
      reason: error.reason || "internal_error",
      usageRefunded: error.usageRefunded === true,
    }),
  };
}

function overBudgetFailureResponse(): AnyRecord {
  return responseForFailure({
    statusCode: 429,
    reason: "actual_usage_exceeds_balance",
    message: usageServerCopy.insufficientBalance,
    usageRefunded: true,
  });
}

function billingResultFromResponse(response: AnyRecord, payload: AnyRecord): AnyRecord {
  const data = responseData(response) || {};
  const result: AnyRecord = {};
  if (data.usage) result.usage = data.usage;
  else if (payload.usageSnapshot) result.usage = payload.usageSnapshot;
  if (data.billing) result.billing = data.billing;
  return result;
}

async function finalizeFreshStudyReply(
  client: any,
  job: AnyRecord,
  payload: AnyRecord,
  response: AnyRecord,
): Promise<AnyRecord> {
  const reservation = reservationFromJob(job, payload);
  const operationId = String(job.billing_operation_id || job.id);
  const billingResult = billingResultFromResponse(response, payload);
  const billingStatus = reservation ? "settled" : "not_required";

  if (job.billing_status === "pending" || !job.billing_status) {
    const marked = await markStudyReplyBillingFinalized(
      client,
      job,
      operationId,
      billingStatus,
      billingResult,
    );
    job.billing_status = marked.billing_status || billingStatus;
    job.billing_result = marked.billing_result || billingResult;
  }

  // Keep the handler's public response shape on the first successful pass.
  // Recovery reconstructs the same JSON from the durable result and billing
  // receipt when the response write was interrupted.
  const finalResponse = job.result_expired_at ? expiredResponse() : response;
  const finalized = await finalizeStudyReplyJobWithRetry(
    client,
    job.id,
    operationId,
    finalResponse,
    null,
    executionAttemptOf(job),
  );
  if (!finalized || finalized.status !== "succeeded") {
    const error = new Error("study reply finalization is pending") as AnyRecord;
    error.reason = "finalization_pending";
    throw error;
  }
  return finalized;
}

async function recoverPersistedStudyReply(
  client: any,
  job: AnyRecord,
  env: Record<string, unknown>,
): Promise<AnyRecord> {
  const payload = isRecord(job.request_payload) ? job.request_payload : {};
  const config = providerConfigForJob(job, payload);
  const reservation = reservationFromJob(job, payload);
  const operationId = String(job.billing_operation_id || job.id);
  let usage = isRecord(payload.usageSnapshot) ? payload.usageSnapshot : null;
  let billing = isRecord(job.billing_result?.billing) ? job.billing_result.billing : null;

  if (job.billing_status === "pending" || !job.billing_status) {
    if (reservation) {
      if (config.provider !== "deepseek" || !config.providerModel) {
        throw new Error("study_reply_token_provider_not_recoverable");
      }
      const pricing = resolveProviderTokenPricing(config.provider, config.providerModel, env);
      const settlement = await timed("study_reply_worker_settle", () =>
        settleTokenUsage(
          client,
          job.user_id,
          reservation,
          isRecord(job.provider_usage) ? job.provider_usage : null,
          config.imageCount,
          { pricing, executionFence: studyExecutionFence(job) },
        )
      );
      reservation.status = settlement.status;
      usage = settlement.usage;
      billing = settlement.billing;
      if (settlement.overBudget) {
        const overBudgetError = Object.assign(
          new Error(usageServerCopy.insufficientBalance),
          {
            statusCode: 429,
            reason: "actual_usage_exceeds_balance",
            usageRefunded: true,
          },
        ) as AnyRecord;
        const billingResult = { ...(usage ? { usage } : {}), ...(billing ? { billing } : {}) };
        await markStudyReplyBillingFinalized(client, job, operationId, "over_budget", billingResult);
        const finalized = await finalizeStudyReplyJobWithRetry(
          client,
          job.id,
          operationId,
          null,
          responseForFailure(overBudgetError),
          executionAttemptOf(job),
        );
        if (!finalized || finalized.status !== "failed") {
          const error = new Error("study reply over-budget finalization is pending") as AnyRecord;
          error.reason = "finalization_pending";
          throw error;
        }
        return finalized;
      }
    }

    const billingResult = {
      ...(usage ? { usage } : {}),
      ...(billing ? { billing } : {}),
    };
    const billingStatus = reservation ? "settled" : "not_required";
    const marked = await markStudyReplyBillingFinalized(
      client,
      job,
      operationId,
      billingStatus,
      billingResult,
    );
    job.billing_status = marked.billing_status || billingStatus;
    job.billing_result = marked.billing_result || billingResult;
  }

  // The billing marker can be durable even when the final failure response
  // was not. Replay the failure shape instead of accidentally trying to turn
  // an over-budget provider result into a successful answer.
  if (job.billing_status === "over_budget") {
    const finalized = await finalizeStudyReplyJobWithRetry(
      client,
      job.id,
      operationId,
      null,
      overBudgetFailureResponse(),
      executionAttemptOf(job),
    );
    if (!finalized || finalized.status !== "failed") {
      const error = new Error("study reply over-budget finalization is pending") as AnyRecord;
      error.reason = "finalization_pending";
      throw error;
    }
    return finalized;
  }

  const finalResponse = job.result_expired_at ? expiredResponse() : buildStudyReplyResponse(
    isRecord(job.parsed_result) ? job.parsed_result : {},
    isRecord(job.billing_result) ? job.billing_result : {},
  );
  const finalized = await finalizeStudyReplyJobWithRetry(
    client,
    job.id,
    operationId,
    finalResponse,
    null,
    executionAttemptOf(job),
  );
  if (!finalized || finalized.status !== "succeeded") {
    const error = new Error("study reply persisted result finalization is pending") as AnyRecord;
    error.reason = "finalization_pending";
    throw error;
  }
  return finalized;
}

function secretFor(env: Record<string, unknown>): string {
  return String(env.STUDY_WORKER_SECRET || env.BATCH_CHECK_WORKER_SECRET || "").trim();
}

function timestampMs(value: unknown): number | null {
  const parsed = Date.parse(String(value || ""));
  return Number.isFinite(parsed) ? parsed : null;
}

function hasDurableResult(job: AnyRecord): boolean {
  return isRecord(job.parsed_result);
}

/**
 * A running executor persists the receipt, then settles billing and finalizes
 * within a second or two. Status polls (clients and teammate-round followers
 * poll every 1s) must not race it into a second settle; they only recover a
 * receipt whose executor has gone quiet, i.e. crashed after persistence.
 */
export function executorMayStillFinalize(job: AnyRecord, nowMs: number): boolean {
  if (job.status !== "running") return false;
  // Billing already finalized: recovery only replays the idempotent finalize.
  if (job.billing_status && job.billing_status !== "pending") return false;
  // The executor reported it gave up on finalization; recovery is ours now.
  if (job.error_reason === "finalization_pending") return false;
  const lastSign = Math.max(timestampMs(job.result_persisted_at) ?? 0, timestampMs(job.heartbeat_at) ?? 0);
  return lastSign > 0 && nowMs - lastSign < STUDY_REPLY_STATUS_RECOVERY_GRACE_MS;
}

function shouldRecoverStudyJob(job: AnyRecord, nowMs: number): boolean {
  if (
    hasDurableResult(job)
    && ["queued", "running", "needs_reconcile"].includes(job.status)
  ) {
    return true;
  }
  if (job.status === "queued") {
    const lastDispatch = timestampMs(job.last_dispatched_at);
    return lastDispatch === null || nowMs - lastDispatch >= 10_000;
  }
  if (job.status === "running") {
    const heartbeat = timestampMs(job.heartbeat_at || job.started_at || job.updated_at);
    return heartbeat !== null && nowMs - heartbeat >= STUDY_REPLY_WORKER_STALE_AFTER_MS;
  }
  return false;
}

async function dispatchRecoverableStudyJob({
  client,
  event,
  job,
  fetchImpl,
  env,
  now,
}: {
  client: any;
  event: Event;
  job: AnyRecord;
  fetchImpl: typeof fetch;
  env: Record<string, string | undefined>;
  now: JobClock;
}): Promise<void> {
  if (job.request_payload?.deliveryMode === "stream") return;
  if (!shouldRecoverStudyJob(job, now())) return;
  if (job.status === "running" && !hasDurableResult(job)) {
    const heartbeat = timestampMs(job.heartbeat_at || job.started_at || job.updated_at);
    if (heartbeat === null || now() - heartbeat < STUDY_REPLY_WORKER_STALE_AFTER_MS) return;
  }

  const lease = await client.rpc("lease_study_reply_dispatch", {
    p_job_id: job.id,
    p_expected_status: job.status,
    p_expected_attempt: optionalExecutionAttempt(job) ?? 0,
    p_min_interval_seconds: 10,
  });
  if (lease.error || !rpcRow(lease.data)) {
    if (lease.error) console.error("[study-job] status_dispatch_lease_failed", { jobId: job.id });
    return;
  }

  try {
    const workerUrl = `${resolveBatchCheckWorkerOrigin(event, env)}/.netlify/functions/study-reply-worker-background`;
    await triggerWorker(fetchImpl, job.id, workerUrl, secretFor(env));
  } catch {
    // The same job remains the source of truth. A later poll can lease it
    // again; an uncertain dispatch is never a reason to create another job.
    console.warn("[study-job] recovery_dispatch_uncertain", { jobId: job.id });
  }
}

export function createStudyJobHandlers({
  getClient = getSupabaseAdminClient,
  requireUser = requireAuthenticatedUser,
  fetchImpl = fetch,
  env = process.env,
  now = Date.now,
  makeAnswer = createAskClaudeHandler,
  loadNotebookStudyContext = createNotebookStudyContextLoader({ env }),
  assertActive = assertAccountActive,
  getProductMode = readProductMode,
  assertModeFeature = assertStudyModeFeature,
  unlimitedMode = localUnlimitedModeEnabled(env),
  resolveImages = async (messages: unknown, _ownerId: string, _client: any): Promise<unknown> => messages,
  // Server-side callers that submit several tasks for one owner in a row (teammate rounds, rooms) pass a short cache.
  accessDecision = studyAccessDecision,
  // A server-side caller with its own switch (teammate rounds: STUDY_TEAMMATE_STREAM_ENABLED) admits its stream tasks.
  durableStream = undefined as boolean | undefined,
} = {}) {
  const durableStreamOn = durableStream ?? env.STUDY_DURABLE_STREAM_ENABLED === "1";
  const useAdmission = env.STUDY_ADMISSION_RPC === "1" && !unlimitedMode;
  const secret = () => secretFor(env);
  const configure = (event: Event) => {
    if (!secret()) fail(503, "study_worker_unconfigured", jobsServerCopy.imageAnswerUnconfigured);
    return resolveBatchCheckWorkerOrigin(event, env);
  };

  async function dispatch(event: Event, job: AnyRecord) {
    if (job.request_payload?.deliveryMode === "stream") return;
    if (job.status !== "queued") return;
    const origin = configure(event);
    // Conditional update is a dispatch lease; simultaneous polls cannot flood workers.
    if (now() - Date.parse(job.last_dispatched_at || "1970-01-01") < 10_000) return;
    const client = getClient();
    let query = client
      .from(TABLE)
      .update({ last_dispatched_at: new Date(now()).toISOString() })
      .eq("id", job.id)
      .eq("status", "queued")
      .eq("attempt_count", optionalExecutionAttempt(job) ?? 0);
    query = job.last_dispatched_at
      ? query.eq("last_dispatched_at", job.last_dispatched_at)
      : query.is("last_dispatched_at", null);
    const lease = checked(await query.select("id").maybeSingle());
    if (!lease) return;
    try {
      const response = await timed("job_dispatch", () => fetchImpl(`${origin}/.netlify/functions/study-reply-worker-background`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-study-worker-secret": secret(),
          ...(job.request_payload?.deliveryMode === "durable_stream" && !job.last_dispatched_at
            ? { "x-study-queue-delay-seconds": "4" } : {}) },
        body: JSON.stringify({ jobId: job.id }),
        signal: AbortSignal.timeout(4000),
      }));
      if (!response.ok) throw new Error("dispatch rejected");
    } catch {
      // A lost acknowledgement is not evidence the worker failed. Poll the same job.
      console.warn("[study-job] dispatch_uncertain", { jobId: job.id });
    }
  }

  const guard = (handler: (event: Event) => Promise<any>) => async (event: Event) => withStudyTiming(
    event, env.STUDY_TIMING_RUNTIME === "cloudflare" ? "cloudflare" : "netlify",
    env.STUDY_TIMING_ENABLED === "1", async () => {
    try {
      return await timed("request", () => handler(event));
    } catch (cause) {
      const error = cause as { statusCode?: number; reason?: string; message?: string };
      return json(error.statusCode || 500, {
        reason: error.reason || "internal_error",
        error: error.statusCode ? error.message : jobsServerCopy.imageAnswerUnavailable,
      });
    }
  });

  const submit = guard(async (event) => {
    if (event.httpMethod !== "POST") return json(405, { error: "Method not allowed" });
    const client = getClient();
    const user = await timed("require_user", () => requireUser(event, client));
    configure(event);
    if (Buffer.byteLength(event.body || "") > 5_500_000) {
      fail(413, "study_image_payload_too_large", jobsServerCopy.tooManyImagesSwitch);
    }
    const body = bodyOf(event);
    if (!validId(body.jobId)) fail(400, "invalid_job_id", jobsServerCopy.badRequestId);
    // 学习回合字段只在 shared/studyTurn.ts 定义和校验（docs/HARNESS_PLAN.md 第 3 批）。
    // 回放沿用同一解析器；可选运输字段用于恢复流式老师工具与确认。
    const parsed = parseStudyTurnRequest(body, STUDY_TURN_IMAGE_ENTRY);
    if (!parsed.ok) failStudyTurn(parsed);
    const { turn } = parsed;
    const requestHash = turn.wantsDurable ? durableRequestHash(turn) : null;
    if (turn.diagramForbidInvalid) console.warn("[study-diagram]", { reason: "invalid_diagram_forbid" });
    const payload = {
      subject: turn.subject,
      mode: turn.mode,
      modelKey: turn.modelKey,
      messages: turn.messages,
      learningStage: normalizeLearningStage(user.user_metadata?.learning_stage),
      // 界面语言随任务保存：后台执行时按提交时的语言追加回答语言要求。
      replyLocale: localeFromHeaders(event.headers),
      ...(turn.phase === "default" ? {} : { phase: turn.phase }),
      // 深度思考开关随任务保存：断线恢复、重试查询都沿用同一设置。旧客户端不传时不写入。
      ...(turn.thinking === undefined ? {} : { thinking: turn.thinking }),
      ...(turn.memoryTools === undefined ? {} : { memoryTools: turn.memoryTools }),
      ...(turn.webSearch === true ? { webSearch: true } : {}),
      ...(turn.socraticTutor === true ? { socraticTutor: true } : {}),
      ...(turn.diagramForbid.length ? { diagramForbid: turn.diagramForbid } : {}),
      ...(turn.notebookContext ? { notebookContext: turn.notebookContext } : {}),
    ...(turn.teammate ? { teammate: turn.teammate } : {}),
      ...(turn.teacherProfile ? { teacherProfile: turn.teacherProfile } : {}),
      // Replay needs these to enable soloTeacher and resume a confirmed tool run;
      // neither transport field changes durableRequestHash.
      ...(turn.wantsStream ? { stream: true } : {}),
      ...(turn.toolConsent ? { toolConsent: turn.toolConsent } : {}),
      // "I'll explain it" (F18 U5) must survive the durable replay too; like toolConsent it is not part of durableRequestHash.
      ...(turn.explainRequested ? { explainRequested: true } : {}),
      // The review fields (F19 R1) are teacher-prompt data and must reach the background replay as well; like toolConsent they are not part of durableRequestHash.
      ...(turn.dueReviewCount === undefined ? {} : { dueReviewCount: turn.dueReviewCount }),
      ...(turn.reviewItem ? { reviewItem: turn.reviewItem } : {}),
      // Stored so the background replay writes the same clock line; deliberately not part of durableRequestHash.
      ...(turn.timeZone ? { timeZone: turn.timeZone } : {}),
    };
    const systemPrompt = payload.phase === "question_extraction"
      ? getStudyQuestionExtractionPrompt(payload.subject)
      : getStudySystemPrompt(payload.teammate ? "general" : payload.subject, payload.mode);
    if (!systemPrompt) {
      fail(400, "invalid_mode", usageServerCopy.badMode);
    }
    const existingOwnedJob = async () => checked(await client
      .from(TABLE)
      .select(turn.wantsDurable ? "*,request_hash,cancel_requested_at,progress_text,progress_revision,thinking_started_at,result_expired_at" : "*")
      .eq("id", body.jobId).eq("user_id", user.id).maybeSingle());
    const reconnectOwnedJob = async (existing: AnyRecord) => {
      // The downgrade-friendly book recovery path has the same immutable-key
      // contract as ordinary durable jobs; it cannot bind a different turn.
      if (!existing.cancel_requested_at && !sameDurableRequest(existing, requestHash, turn)) {
        fail(409, "study_job_request_mismatch", jobsServerCopy.answerRequestReused);
      }
      const recovered = await expireUnrecoverableStudyJob(client, existing, now());
      await dispatch(event, recovered);
      return json(202, submissionReceipt(recovered));
    };
    // Book history remains readable after downgrade, including an Explain
    // generation whose ordinary mode is no longer available on the new plan.
    if (turn.notebookContext) {
      // The optimized entry authenticates identity only; historical recovery
      // still must enforce the account ban before skipping new-mode access.
      if (!unlimitedMode) await timed("account_active", () => assertActive(client, user.id));
      const existing = await existingOwnedJob();
      if (existing) return reconnectOwnedJob(existing);
    }
    // Start the independent owned-job read beside access, but retain access
    // rejection precedence even if the owned read fails first.
    const ownedJobLoad = turn.notebookContext ? Promise.resolve(null) : existingOwnedJob();
    ownedJobLoad.catch(() => {});
    const access = useAdmission ? await accessDecision(client, user.id, payload.mode) : "unavailable";
    if (!unlimitedMode && access === "unavailable") {
      if (useAdmission) await assertActive(client, user.id);
      const productMode = await timed("get_product_mode", () => getProductMode(client));
      await timed("assert_mode_feature", () => assertModeFeature(client, user.id, payload.mode, {
        productMode,
        now: new Date(now()),
      }));
    }

    // A retry reconnects to the original owned task even if a transport-only
    // reference was disabled/expired since submission. Never regenerate it.
    const existing = await ownedJobLoad;
    if (existing) {
      return reconnectOwnedJob(existing);
    }

    // Reconnecting an owned generation must remain possible after downgrade,
    // deletion or rollback. Only a new job needs submission-time book access;
    // its first worker execution also rechecks before reservation/provider.
    if (turn.notebookContext) await loadNotebookStudyContext({
      client, userId: user.id, context: turn.notebookContext, locale: payload.replyLocale,
    });

    payload.messages = normalizeStudyMessages(await resolveImages(payload.messages, user.id, client));
    if (Buffer.byteLength(JSON.stringify(payload)) > 5_500_000) {
      fail(413, "study_image_payload_too_large", jobsServerCopy.tooManyImagesKept);
    }
    const model = MODEL_CATALOG[payload.modelKey as keyof typeof MODEL_CATALOG];
    const imageCount = countImagesInLatestUserMessage(payload.messages);
    const provider = model.provider;
    const providerModel = provider === "deepseek"
      ? DEEPSEEK_V41_FLASH_MODEL
      : model.apiModel || null;
    const deliveryMode = turn.wantsDurable && turn.wantsStream && durableStreamOn
      && env.STUDY_TIMING_RUNTIME === "cloudflare" ? "durable_stream"
      : !turn.wantsDurable && turn.wantsStream && env.STUDY_IMAGE_STREAM_ENABLED === "1"
      && env.STUDY_TIMING_RUNTIME === "cloudflare"
      ? "stream" : "queue";
    const requestPayload = { ...payload, provider, providerModel, ...(deliveryMode !== "queue" ? { deliveryMode } : {}) };

    const insertJob = () => client
      .from(TABLE)
      .insert({
        id: body.jobId,
        user_id: user.id,
        mode: payload.mode,
        provider,
        provider_model: providerModel,
        billing_operation_id: randomUUID(),
        status: "queued",
        request_payload: requestPayload,
        attempt_count: 0,
        dispatch_attempt_count: 0,
        ...(requestHash ? { request_hash: requestHash } : {}),
      })
      .select("*")
      .maybeSingle();
    let insert = await insertJob();
    let job: AnyRecord;
    if (insert.error?.code === "23505") {
      job = checked(await client
        .from(TABLE)
        .select("*")
        .eq("id", body.jobId)
        .eq("user_id", user.id)
        .maybeSingle());
      if (!job) {
        const active = checked(await client.from(TABLE).select("*")
          .eq("user_id", user.id).eq("mode", payload.mode)
          .in("status", ["queued", "running", "needs_reconcile"]).maybeSingle());
        if (active) {
          const recovered = await expireUnrecoverableStudyJob(client, active, now());
          if (!["succeeded", "failed"].includes(recovered.status)) {
            // Installed PWAs can keep an older client until their next update.
            // Only clients advertising recovery support may receive a new ID.
            if (body.recoveryProtocol !== 1) fail(409, "study_job_already_running", jobsServerCopy.previousImageAnswerRunning);
            // Compare normalized input only; worker-added billing snapshots
            // and JSONB key ordering must not prevent reconnecting a retry.
            const previous = recovered.request_payload || {};
            const matches = Object.entries(payload).every(([key, value]) => isDeepStrictEqual(previous[key], value))
              && (previous.webSearch === true) === (payload.webSearch === true)
              && (previous.socraticTutor === true) === (payload.socraticTutor === true)
              && isDeepStrictEqual(previous.diagramForbid ?? [], payload.diagramForbid ?? [])
              && (previous.phase || "default") === (payload.phase || "default");
            await dispatch(event, recovered);
            if (matches && !turn.wantsDurable && !recovered.cancel_requested_at) return json(202, { ...submissionReceipt(recovered), resumed: true });
            return json(202, { jobId: body.jobId, status: "waiting_for_previous", activeJobId: recovered.id });
          }
        }
        // The conflicting row may have finished between the insert and lookup.
        // Retry the same ID; the unique index still serializes simultaneous sends.
        insert = await insertJob();
        if (insert.error?.code === "23505") fail(409, "study_job_already_running", jobsServerCopy.continuingPrevious);
        job = checked(insert);
      }
      if (job && !job.cancel_requested_at && !sameDurableRequest(job, requestHash, turn)) fail(409, "study_job_request_mismatch", jobsServerCopy.answerRequestReused);
    } else {
      job = checked(insert);
    }
    await dispatch(event, job);
    return json(202, submissionReceipt(job));
  });

  const cancel = guard(async (event) => {
    if (event.httpMethod !== "POST") return json(405, { error: "Method not allowed" });
    const client = getClient();
    const user = await timed("require_user", () => requireUser(event, client));
    const intent = bodyOf(event);
    if (!validId(intent.jobId)) fail(400, "invalid_job_id", jobsServerCopy.badRequestId);
    const mode = canonicalRequestValue(intent.mode, STUDY_REPLY_MODE_KEYS, "mode");
    const job = rpcRow(checked(await client.rpc("cancel_study_reply_job", {
      p_job_id: intent.jobId, p_user_id: user.id, p_mode: mode, p_response: cancelledResponse(),
    })));
    if (!job) fail(404, "study_job_not_found", jobsServerCopy.answerRecordNotFound);
    return json(200, {
      ...submissionReceipt(job),
      providerStartedAt: job.provider_started_at || null,
      billingStatus: job.billing_status || "pending",
    });
  });

  const status = guard(async (event) => {
    if (event.httpMethod !== "GET") return json(405, { error: "Method not allowed" });
    const client = getClient();
    const user = await timed("require_user", () => requireUser(event, client));
    const rawQuery = Object.entries(event.headers || {}).find(([key]) => key.toLowerCase() === "x-netlify-query")?.[1] || "";
    const id = event.queryStringParameters?.jobId
      || new URLSearchParams(rawQuery || event.rawQuery || "").get("jobId");
    if (!validId(id)) fail(400, "invalid_job_id", jobsServerCopy.badRequestId);

    const loadedJob = checked(await client
      .from(TABLE)
      .select(STATUS_FIELDS)
      .eq("id", id)
      .eq("user_id", user.id)
      .maybeSingle());
    if (!loadedJob) fail(404, "study_job_not_found", jobsServerCopy.answerRecordNotFound);
    if ("delivery_mode" in loadedJob) loadedJob.request_payload = { deliveryMode: loadedJob.delivery_mode };
    let job: AnyRecord = await expireUnrecoverableStudyJob(client, loadedJob, now());

    if (hasDurableResult(job) && !executorMayStillFinalize(job, now())) {
      try {
        if (!job.billing_status || job.billing_status === "pending") {
          // Only receipt recovery needs the original input and reservation
          // snapshot. Ordinary progress/status polling never downloads images.
          const recoveryJob = checked(await client.from(TABLE).select("*").eq("id", id).eq("user_id", user.id).maybeSingle());
          if (recoveryJob) job = recoveryJob;
        }
        // Status polling is also a recovery trigger. It may settle the same
        // reservation key and replay finalization, both of which are
        // idempotent; this covers a worker crash after receipt persistence.
        const recovered = await recoverPersistedStudyReply(client, job, env);
        if (recovered) job = recovered;
      } catch (error) {
        // Losing the execution fence means another executor (the live stream
        // or the Queue worker) owns or already finished this settle. That is
        // the intended single-settler outcome, not a failure.
        if (!isExecutionLost(error)) console.warn("[study-job] status_finalization_retry_failed", { jobId: job.id });
      }
    }

    const heartbeat = timestampMs(job.heartbeat_at || job.started_at || job.updated_at);
    const stale = heartbeat !== null && now() - heartbeat >= STUDY_REPLY_WORKER_STALE_AFTER_MS;
    if (job.status === "running" && stale && !hasDurableResult(job) && job.provider_started_at) {
      const uncertain = await updateStudyJobIfStatus(client, job.id, "running", {
        status: "needs_reconcile",
        error_reason: "provider_result_unknown",
        error_message: jobsServerCopy.modelStartedUnconfirmed,
        last_error_code: "provider_result_unknown",
        finished_at: null,
      }, now, optionalExecutionAttempt(job));
      if (uncertain) job = uncertain;
    } else if (
      job.status === "running"
      && now() - Date.parse(job.started_at || job.created_at) > MAX_JOB_AGE_MS
      && !hasDurableResult(job)
      && !job.provider_started_at
    ) {
      const expired = await updateStudyJobIfStatus(client, job.id, "running", {
        status: "failed",
        request_payload: null,
        finished_at: isoNow(now),
        response: {
          statusCode: 504,
          body: JSON.stringify({ reason: "study_job_interrupted", error: jobsServerCopy.backgroundAnswerFailed }),
        },
        error_reason: "study_job_interrupted",
        error_message: jobsServerCopy.backgroundAnswerFailed,
        last_error_code: "study_job_interrupted",
      }, now, optionalExecutionAttempt(job));
      if (expired) job = expired;
    }

    await dispatchRecoverableStudyJob({ client, event, job, fetchImpl, env, now });
    const fallbackResponse = job.status === "succeeded" && !job.result_expired_at && hasDurableResult(job)
      ? buildStudyReplyResponse(job.parsed_result, job.billing_result || {})
      : null;
    return json(200, {
      jobId: job.id,
      transport: job.request_hash ? "observer" : job.request_payload?.deliveryMode || "queue",
      status: job.cancel_requested_at || job.result_expired_at ? "failed" : job.status,
      executionStatus: job.status,
      response: job.cancel_requested_at ? cancelledResponse() : job.result_expired_at ? expiredResponse() : job.response || fallbackResponse,
      ...(job.cancel_requested_at ? { cancelled: true } : {}),
      ...(job.result_expired_at ? { resultExpired: true } : {}),
      progressText: job.cancel_requested_at || job.result_expired_at ? "" : job.progress_text || "",
      progressRevision: job.cancel_requested_at || job.result_expired_at ? 0 : Number(job.progress_revision) || 0,
      provider: job.provider || null,
      providerModel: job.provider_model || null,
      providerRequestId: job.provider_request_id || null,
      providerResponseReceivedAt: job.provider_response_received_at || null,
      providerUsagePresent: job.provider_usage_present === true,
      finishReason: job.finish_reason || null,
      providerStartedAt: job.provider_started_at || null,
      providerCompletedAt: job.provider_completed_at || null,
      resultPersistedAt: job.result_persisted_at || null,
      billingStatus: job.billing_status || "pending",
      billingFinalizedAt: job.billing_finalized_at || null,
      lastErrorCode: job.cancel_requested_at ? "study_job_cancelled" : job.last_error_code || null,
      finalizationAttemptCount: Number(job.finalization_attempt_count) || 0,
      finalizationLastAttemptAt: job.finalization_last_attempt_at || null,
      finalizationError: job.finalization_error || null,
    });
  });

  const worker = guard(async (event) => {
    if (event.httpMethod !== "POST") return json(405, { error: "Method not allowed" });
    const supplied = Object.entries(event.headers || {}).find(([key]) =>
      ["x-study-worker-secret", "x-studywam-worker-secret"].includes(key.toLowerCase())
    )?.[1] || "";
    const expected = secret();
    if (!expected || Buffer.byteLength(supplied) !== Buffer.byteLength(expected) || !timingSafeEqual(Buffer.from(supplied), Buffer.from(expected))) {
      fail(403, "forbidden", "Forbidden");
    }
    const { jobId } = bodyOf(event);
    if (!validId(jobId)) fail(400, "invalid_job_id", jobsServerCopy.badRequestId);
    const client = getClient();
    // Dispatch and recovery must not transfer an in-flight direct generation
    // into a second Queue execution. Read only the routing/receipt guard here;
    // the atomic claim below remains the final concurrency authority.
    const routeJob = event.claimedJob ?? checked(await client.from(TABLE).select("id,request_payload,parsed_result,request_hash")
      .eq("id", jobId).maybeSingle());
    if (routeJob && !routeJob.request_hash && !hasDurableResult(routeJob)
      && ((routeJob.request_payload?.deliveryMode === "stream") !== Boolean(event.streamDelta))) {
      return json(202, { status: "transport_mismatch" });
    }
    if (event.claimedJob && event.claimedJob.id !== jobId) fail(400, "invalid_job_id", jobsServerCopy.badRequestId);
    event.signal?.throwIfAborted();
    const claimResult = event.claimedJob ? { data: event.claimedJob, error: null } : await timed("job_claim", () => client.rpc("claim_study_reply_job", {
      p_job_id: jobId,
      p_stale_before: new Date(now() - STUDY_REPLY_WORKER_STALE_AFTER_MS).toISOString(),
    }));
    if (claimResult.error) {
      if (isStudyJobMigrationError(claimResult.error)) {
        fail(503, "database_migration_required", jobsServerCopy.backgroundAnswerMigration);
      }
      throw claimResult.error;
    }
    const job = rpcRow(claimResult.data);
    if (!job) return json(202, { status: "ignored" });
    const executionAttempt = executionAttemptOf(job);
    currentStudyTiming()?.databaseQueueWait(job.created_at, job.started_at, executionAttempt);
    // Keep the claimed epoch in process-local state. It is deliberately not a
    // new database column: every later write carries this value as a predicate.
    job.executionAttempt = executionAttempt;
    if (job.status === "succeeded" || job.status === "failed") {
      return json(202, { status: job.status });
    }
    if (job.status === "needs_reconcile" && !hasDurableResult(job)) {
      return json(202, { status: "needs_reconcile" });
    }

    const payload = isRecord(job.request_payload) ? job.request_payload : {};
    if (hasDurableResult(job)) {
      try {
        const finalized = await recoverPersistedStudyReply(client, job, env);
        return json(202, { ok: true, status: finalized.status });
      } catch (cause) {
        const operationId = String(job.billing_operation_id || job.id);
        try {
          await recordStudyReplyFinalizationAttempt(client, job, operationId, cause);
        } catch (recordError) {
          if (isExecutionLost(recordError)) return json(202, { ok: true, status: "stale_executor" });
        }
        try {
          await updateStudyJobOwned(client, job, {
            status: "running",
            error_reason: "finalization_pending",
            error_message: jobsServerCopy.settlingAnswer,
            last_error_code: (cause as AnyRecord)?.reason || "finalization_pending",
            finalization_error: String((cause as AnyRecord)?.message || "finalization pending").slice(0, 500),
            finished_at: null,
            heartbeat_at: isoNow(now),
          }, now, { expectedStatus: "running" });
        } catch (updateError) {
          if (isExecutionLost(updateError)) return json(202, { ok: true, status: "stale_executor" });
        }
        return json(202, { ok: false, status: "finalization_pending" });
      }
    }

    let providerResponseReceived = false;
    let providerResultAvailable = false;
    let providerResultPersisted = false;
    let visibleProgress = typeof job.progress_text === "string" ? job.progress_text : "";
    let savedProgressLength = visibleProgress.length;
    let searchProgress: import("../../../shared/studyStreamEvents.ts").StudyStreamEventData["search"] | null = null;
    let savedSearchProgress = JSON.stringify(searchProgress);
    let lastProgressWrite = 0;
    let progressRevision = 0;
    let lastAttemptedRevision = 0;
    let progressWrite: Promise<void> | null = null;
    let progressFailure: unknown = null;
    let progressTimer: ReturnType<typeof setTimeout> | null = null;
    const queueProgress = (force = false) => {
      if (progressWrite || progressFailure || job.result_expired_at || progressRevision === lastAttemptedRevision
        || (visibleProgress.length === savedProgressLength && JSON.stringify(searchProgress) === savedSearchProgress)) return;
      const waitMs = 750 - (now() - lastProgressWrite);
      if (!force && waitMs > 0) {
        if (!progressTimer) progressTimer = setTimeout(() => { progressTimer = null; queueProgress(); }, waitMs);
        return;
      }
      if (progressTimer) { clearTimeout(progressTimer); progressTimer = null; }
      const snapshotText = visibleProgress;
      const snapshotSearch = searchProgress;
      const snapshotSearchKey = JSON.stringify(snapshotSearch);
      lastAttemptedRevision = progressRevision;
      lastProgressWrite = now();
      const write = async () => {
        try {
          const saved = await client.from(TABLE).update({
            progress_text: snapshotText, progress_revision: snapshotText.length,
            progress_search: snapshotSearch,
            heartbeat_at: isoNow(now), updated_at: isoNow(now),
          }).eq("id", job.id).eq("attempt_count", executionAttempt).eq("status", "running")
            .is("result_expired_at", null)
            .select("id").maybeSingle();
          if (saved.error) throw saved.error;
          if (!saved.data) {
            const current = checked(await client.from(TABLE).select("id,attempt_count,result_expired_at")
              .eq("id", job.id).eq("attempt_count", executionAttempt).maybeSingle());
            if (current?.result_expired_at) { job.result_expired_at = current.result_expired_at; return; }
            throw executionLostError();
          }
          savedProgressLength = snapshotText.length;
          savedSearchProgress = snapshotSearchKey;
        } catch (error) {
          if (isExecutionLost(error)) progressFailure = error;
          else {
            // Preview storage remains best effort; a lost execution fence does not.
            console.warn("[study-job] progress_write_unavailable", { jobId: job.id });
          }
        }
      };
      progressWrite = write().then(() => { progressWrite = null; queueProgress(); });
    };
    const flushProgress = async () => {
      if (progressTimer) { clearTimeout(progressTimer); progressTimer = null; }
      queueProgress(true);
      while (progressWrite) { await progressWrite; queueProgress(true); }
      await Promise.all(thinkingWrites);
      if (progressFailure) throw progressFailure;
    };
    const progressDelta = async (text: string) => {
      if (progressFailure) throw progressFailure;
      if (job.result_expired_at) return;
      // Only the display prefix is bounded; the full raw answer is persisted
      // independently by onProviderResult below.
      await event.streamDelta?.(text);
      const next = (visibleProgress + text).slice(0, 512_000);
      if (next !== visibleProgress) { visibleProgress = next; progressRevision++; }
      if (now() - lastProgressWrite >= 750) queueProgress();
    };
    const thinkingWrites: Promise<void>[] = [];
    const persistThinking = async () => {
      try { await updateStudyJobOwned(client, job, { thinking_started_at: isoNow(now) }, now, { expectedStatus: "running" }); }
      catch (error) { if (isExecutionLost(error)) throw error; }
    };
    const progressThinking = async () => {
      if (event.streamThinking) {
        await event.streamThinking();
        // Delivery never waits for preview persistence; drain before finalization.
        thinkingWrites.push(persistThinking().catch(error => { progressFailure = error; }));
      } else await persistThinking();
    };
    const progressSearch = async (data: import("../../../shared/studyStreamEvents.ts").StudyStreamEventData["search"]) => {
      if (progressFailure) throw progressFailure;
      if (job.result_expired_at) return;
      await event.streamSearch?.(data);
      const status = searchStatusFrom(data?.status);
      // Each search event is a replacement snapshot. Only the status is stored: no sources, snippets or queries.
      const next = status ? { status } : {};
      if (JSON.stringify(next) !== JSON.stringify(searchProgress)) { searchProgress = next; progressRevision++; }
      queueProgress(true);
    };
    let pendingReservation: { fields: AnyRecord; nextPayload: AnyRecord } | null = null;
    const saveReservation = async (fields: AnyRecord, nextPayload: AnyRecord) => {
      const saved = await updateStudyJobOwned(client, job, fields, now, { expectedStatus: "running" });
      Object.assign(job, saved || fields);
      Object.assign(payload, nextPayload);
    };
    const answer = (makeAnswer as any)({
      loadNotebookStudyContext,
      getClient: () => client,
      requireUser: async () => {
        if (!useAdmission) await assertActive(client, job.user_id);
        return {
          id: job.user_id,
          user_metadata: { learning_stage: normalizeLearningStage(payload.learningStage) },
        };
      },
      timeBudgetMs: STUDY_JOB_BUDGET_MS,
      fetchImpl,
      now,
      executionFence: studyExecutionFence(job),
      // A queued fallback may retain stream:true even when no live transport was
      // available at submit time. Collect its answer inside the worker as JSON.
      onVisibleDelta: job.request_hash ? progressDelta : job.request_payload?.deliveryMode === "stream" ? event.streamDelta : payload.stream === true ? () => {} : null,
      onThinking: job.request_hash ? progressThinking : job.request_payload?.deliveryMode === "stream" ? event.streamThinking : null,
      // Teacher events are live decoration: they never go into progress, and the receipt keeps none of them, with one exception. The
      // homework check's last state that is not "running" is collected from the stream by collectStudyStream and saved by
      // studyReplyParsedResult (H4b), so it survives a queued delivery and a dropped connection.
      onTeacherEvent: event.streamTeacherEvent || null,
      // This turn runs in a reply task's worker (queue or live stream): the one place the homework check may be offered, because its
      // result is saved with the task. Never read from the request.
      replyJobWorker: true,
      onSearch: job.request_hash ? progressSearch : job.request_payload?.deliveryMode === "stream" ? event.streamSearch : null,
      requestSignal: event.signal,
      onTokenReservation: async ({ reservation, usage, provider, providerModel, imageCount }: AnyRecord) => {
        const nextPayload = {
          ...payload,
          provider,
          providerModel,
          usageSnapshot: usage || null,
          reservationSnapshot: reservation
            ? {
                reservedCredits: reservation.reservedCredits,
                reservationKey: reservation.reservationKey,
              }
            : null,
        };
        const fields = {
          reservation_key: reservation?.reservationKey || null,
          reserved_credits: reservation?.reservedCredits || null,
          provider,
          provider_model: providerModel,
          request_payload: nextPayload,
        };
        if (job.request_hash && reservation && reservation.status !== "provider_started"
          && imageCount === 0 && !payload.teammate) {
          pendingReservation = { fields, nextPayload };
          Object.assign(payload, nextPayload);
        } else await saveReservation(fields, nextPayload);
      },
      onProviderStartCombined: async ({ provider, providerModel, tokenReservation }: AnyRecord) => {
        if (!job.request_hash || !pendingReservation || !tokenReservation
          || tokenReservation.status === "provider_started") return false;
        const { fields, nextPayload } = pendingReservation;
        let started: AnyRecord | null;
        try {
          started = await startStudyReplyProviderCombined(
            client, job as { id: string; user_id: string }, executionAttempt,
            nextPayload, tokenReservation, provider, providerModel,
          );
        } catch (error) {
          // Reservation ownership is still needed by the ordinary failure
          // release path when the combined database transaction rolled back.
          if (!isExecutionLost(error)) {
            try { await saveReservation(fields, nextPayload); }
            catch (saveError) { if (isExecutionLost(saveError)) throw saveError; }
          }
          throw error;
        }
        pendingReservation = null;
        if (!started) {
          await saveReservation(fields, nextPayload);
          return false;
        }
        Object.assign(job, started);
        if (started.cancel_requested_at) fail(409, "study_job_cancelled", jobsServerCopy.answerCancelled);
        if (event.streamThinking) await progressThinking();
        return true;
      },
      onProviderStarted: async ({ provider, providerModel }: AnyRecord) => {
        if (pendingReservation) {
          // The combined RPC was not used for this turn: persist the deferred
          // reservation first, exactly as the old path did.
          const { fields, nextPayload } = pendingReservation;
          pendingReservation = null;
          await saveReservation(fields, nextPayload);
        }
        if (job.request_hash) {
          const started = rpcRow(checked(await client.rpc("begin_study_reply_provider", {
            p_job_id: job.id, p_user_id: job.user_id, p_execution_attempt: executionAttempt,
            p_provider: provider, p_provider_model: providerModel,
          })));
          if (!started) throw executionLostError();
          Object.assign(job, started);
          if (started.cancel_requested_at) fail(409, "study_job_cancelled", jobsServerCopy.answerCancelled);
          if (event.streamThinking) await progressThinking();
          return;
        }
        const saved = await updateStudyJobOwned(client, job, {
          provider,
          provider_model: providerModel,
          provider_started_at: isoNow(now),
          heartbeat_at: isoNow(now),
          last_error_code: null,
          error_reason: null,
          error_message: null,
        }, now, { expectedStatus: "running", providerNotStarted: true });
        Object.assign(job, saved || {
          provider,
          provider_model: providerModel,
          provider_started_at: isoNow(now),
          heartbeat_at: isoNow(now),
        });
      },
      onProviderResult: async ({ data, provider, providerModel }: AnyRecord) => {
        providerResponseReceived = true;
        providerResultAvailable = true;
        if (job.request_hash) await flushProgress();
        const parsedResult = studyReplyParsedResult(data);
        const saved = await timed("provider_result_save", () => persistStudyReplyProviderReceipt(client, job, {
          provider,
          providerModel: providerModel || null,
          providerRequestId: data?.providerRequestId || null,
          providerUsage: isRecord(data?.providerUsage) ? data.providerUsage : null,
          finishReason: data?.finishReason || null,
          parsedResult,
        }));
        providerResultPersisted = true;
        Object.assign(job, saved, {
          parsed_result: saved.parsed_result || parsedResult,
          provider_usage: saved.provider_usage || data?.providerUsage || null,
          provider_usage_present: saved.provider_usage_present ?? data?.providerUsage != null,
          provider_request_id: saved.provider_request_id || data?.providerRequestId || null,
          finish_reason: saved.finish_reason || data?.finishReason || null,
        });
      },
    });
    let response: AnyRecord;
    let answerExecutionLost = false;
    try {
      response = await answer({ httpMethod: "POST", headers: { [LOCALE_HEADER.toLowerCase()]: payload.replyLocale === "en" ? "en" : "zh" }, body: JSON.stringify(payload) });
    } catch (cause) {
      if (isExecutionLost(cause)) answerExecutionLost = true;
      response = responseForFailure(cause as AnyRecord);
    }
    // A failed provider can still have a preview write in flight. Drain it
    // before any receipt, settlement or terminal status can race that write.
    try { if (job.request_hash) await flushProgress(); }
    catch (cause) { if (isExecutionLost(cause)) return json(202, { ok: true, status: "stale_executor" }); throw cause; }
    if (answerExecutionLost) return json(202, { ok: true, status: "stale_executor" });

    if (response.executionLost === true || responseData(response)?.reason === "execution_lost") {
      return json(202, { ok: true, status: "stale_executor" });
    }

    const providerReceipt = isRecord(response.providerReceipt) ? response.providerReceipt : null;
    if (providerReceipt) {
      providerResponseReceived = providerResponseReceived
        || providerReceipt.providerResponseReceived === true
        || providerReceipt.providerUsage != null
        || isRecord(providerReceipt.providerResult);
      providerResultAvailable = providerResultAvailable || isRecord(providerReceipt.providerResult);
      if (!providerResultPersisted && isRecord(providerReceipt.providerResult)) {
        try {
          const config = providerConfigForJob(job, payload);
          const providerResult = providerReceipt.providerResult;
          const saved = await persistStudyReplyProviderReceipt(client, job, {
            provider: config.provider,
            providerModel: config.providerModel,
            providerRequestId: providerReceipt.providerRequestId || providerResult.providerRequestId || null,
            providerUsage: isRecord(providerReceipt.providerUsage)
              ? providerReceipt.providerUsage
              : isRecord(providerResult.providerUsage) ? providerResult.providerUsage : null,
            finishReason: providerReceipt.finishReason || providerResult.finishReason || null,
            parsedResult: studyReplyParsedResult(providerResult),
          });
          providerResultPersisted = true;
          Object.assign(job, saved, { parsed_result: saved.parsed_result || studyReplyParsedResult(providerResult) });
        } catch (receiptError) {
          if (isExecutionLost(receiptError)) return json(202, { ok: true, status: "stale_executor" });
          console.warn("[study-job] provider_receipt_retry_failed", { jobId: job.id });
        }
      }
      if (!providerResultAvailable && providerResponseReceived) {
        try {
          const config = providerConfigForJob(job, payload);
          const metadata = {
            provider: config.provider,
            provider_model: config.providerModel,
            provider_request_id: providerReceipt.providerRequestId || null,
            provider_usage: providerReceipt.providerUsage || null,
            provider_usage_present: providerReceipt.providerUsage != null,
            finish_reason: providerReceipt.finishReason || null,
            provider_response_received_at: isoNow(now),
            provider_completed_at: isoNow(now),
          };
          const saved = await updateStudyJobOwned(client, job, metadata, now, {
            expectedStatuses: ["running", "needs_reconcile"],
          });
          Object.assign(job, saved || metadata);
        } catch (metadataError) {
          if (isExecutionLost(metadataError)) return json(202, { ok: true, status: "stale_executor" });
        }
      }
    }

    if (providerResultAvailable && !providerResultPersisted) {
      try {
        await updateStudyJobOwned(client, job, {
          status: "needs_reconcile",
          error_reason: "provider_result_unpersisted",
          error_message: jobsServerCopy.receiptNotSaved,
          last_error_code: "provider_result_unpersisted",
          finished_at: null,
        }, now, { expectedStatus: "running" });
      } catch (cause) {
        if (isExecutionLost(cause)) return json(202, { ok: true, status: "stale_executor" });
      }
      return json(202, { ok: false, status: "finalization_pending" });
    }

    // Test doubles and older internal adapters may not invoke the lifecycle
    // callback. This fallback is deliberately after the provider call but
    // before final job finalization; production always uses the callback above
    // so the receipt precedes settlement.
    if (!providerResultPersisted && response.statusCode === 200) {
      const data = responseData(response);
      try {
        const config = providerConfigForJob(job, payload);
        const homeworkCheck = storedHomeworkCheckFrom(data?.homeworkCheck);
        const saved = await persistStudyReplyProviderReceipt(client, job, {
          provider: config.provider,
          providerModel: config.providerModel,
          providerUsage: isRecord(data?.usage) ? data.usage : null,
          parsedResult: { content: Array.isArray(data?.content) ? data.content : [], ...(homeworkCheck ? { homeworkCheck } : {}) },
        });
        providerResponseReceived = true;
        providerResultAvailable = true;
        providerResultPersisted = true;
        Object.assign(job, saved, { parsed_result: saved.parsed_result || { content: data?.content || [] } });
      } catch (cause) {
        if (isExecutionLost(cause)) return json(202, { ok: true, status: "stale_executor" });
        try {
          await updateStudyJobOwned(client, job, {
            status: "needs_reconcile",
            error_reason: "provider_result_unpersisted",
            error_message: jobsServerCopy.receiptNotSaved,
            last_error_code: "provider_result_unpersisted",
            finalization_error: String((cause as AnyRecord)?.message || "receipt persistence failed").slice(0, 500),
            finished_at: null,
          }, now, { expectedStatus: "running" });
        } catch (cause) {
          if (isExecutionLost(cause)) return json(202, { ok: true, status: "stale_executor" });
        }
        return json(202, { ok: false, status: "finalization_pending" });
      }
    }

    if (providerResultPersisted) {
      try {
        const finalized = await timed("job_finalize", () => response.statusCode === 200
          ? finalizeFreshStudyReply(client, job, payload, response)
          : recoverPersistedStudyReply(client, job, env));
        return json(202, { ok: true, status: finalized.status });
      } catch (cause) {
        if (isExecutionLost(cause)) return json(202, { ok: true, status: "stale_executor" });
        const operationId = String(job.billing_operation_id || job.id);
        try {
          await recordStudyReplyFinalizationAttempt(client, job, operationId, cause);
        } catch (recordError) {
          if (isExecutionLost(recordError)) return json(202, { ok: true, status: "stale_executor" });
        }
        try {
          await updateStudyJobOwned(client, job, {
            status: "running",
            error_reason: "finalization_pending",
            error_message: jobsServerCopy.settlingAnswer,
            last_error_code: (cause as AnyRecord)?.reason || "finalization_pending",
            finalization_error: String((cause as AnyRecord)?.message || "finalization pending").slice(0, 500),
            finished_at: null,
            heartbeat_at: isoNow(now),
          }, now, { expectedStatus: "running" });
        } catch (updateError) {
          if (isExecutionLost(updateError)) return json(202, { ok: true, status: "stale_executor" });
        }
        return json(202, { ok: false, status: "finalization_pending" });
      }
    }

    // No durable provider result exists, so this is the existing ordinary
    // provider-failure path. Retry only this database write; never call the
    // provider again from this worker invocation.
    const failureData = responseData(response) || {};
    const failureReason = failureData.reason || "ai_provider_error";
    const failureMessage = failureData.error || jobsServerCopy.imageAnswerFailed;
    for (let attempt = 0; attempt < 3; attempt += 1) {
      try {
        await updateStudyJobOwned(client, job, {
          status: response.statusCode === 200 ? "succeeded" : "failed",
          response,
          request_payload: null,
          finished_at: isoNow(now),
          error_reason: response.statusCode === 200 ? null : failureReason,
          error_message: response.statusCode === 200 ? null : failureMessage,
          last_error_code: response.statusCode === 200 ? null : failureReason,
          ...(failureReason === "study_job_cancelled" && !job.provider_started_at
            && (failureData.usageRefunded === true || !job.reservation_key) ? {
              billing_status: "not_required",
              billing_result: { usageRefunded: failureData.usageRefunded === true },
              billing_finalized_at: isoNow(now),
            } : {}),
        }, now, { expectedStatus: "running" });
        return json(202, { status: response.statusCode === 200 ? "finished" : "failed" });
      } catch (updateError) {
        if (isExecutionLost(updateError)) return json(202, { ok: true, status: "stale_executor" });
        if (attempt === 2) {
          console.error("[study-job] result_persistence_failed", { jobId });
        }
      }
    }
    return json(202, { status: "result_persistence_failed" });
  });

  const stream = guard(async (event) => {
    if (event.httpMethod !== "GET") return json(405, { error: "Method not allowed" });
    const client = getClient();
    const user = await timed("require_user", () => requireUser(event, client));
    const jobId = event.queryStringParameters?.jobId;
    if (!validId(jobId)) fail(400, "invalid_job_id", jobsServerCopy.badRequestId);
    const job = checked(await client.from(TABLE)
      .select("id,status,response,request_hash,cancel_requested_at,result_expired_at,parsed_result,provider_started_at,delivery_mode:request_payload->>deliveryMode")
      .eq("id", jobId).eq("user_id", user.id).maybeSingle());
    if (!job) fail(404, "study_job_not_found", jobsServerCopy.answerRecordNotFound);
    if ("delivery_mode" in job) job.request_payload = { deliveryMode: job.delivery_mode };
    let claimedJob: AnyRecord | null = null;
    if (job.request_hash) {
      const afterValue = event.queryStringParameters?.after ?? "0";
      const after = Number(afterValue);
      if (!Number.isSafeInteger(after) || after < 0) fail(400, "invalid_observer_offset", usageServerCopy.badRequest);
      if (job.request_payload?.deliveryMode === "durable_stream" && job.status === "queued"
        && !job.provider_started_at && !hasDurableResult(job) && !job.response
        && !job.cancel_requested_at && !job.result_expired_at && after === 0 && event.trackExecution) {
        claimedJob = rpcRow(checked(await timed("job_claim", () => client.rpc("claim_study_reply_job", {
          p_job_id: jobId, p_stale_before: new Date(now() - STUDY_REPLY_WORKER_STALE_AFTER_MS).toISOString(),
        }))));
      }
      if (claimedJob && hasDurableResult(claimedJob)) {
        // A Queue executor may have persisted its receipt between our read and
        // claim. Recover that receipt under the returned epoch, and replay its
        // stored prefix through the observer rather than a fresh direct stream.
        event.trackExecution!(worker({ httpMethod: "POST", headers: { "x-study-worker-secret": secret() },
          body: JSON.stringify({ jobId }), claimedJob }).then(() => {}));
        claimedJob = null;
      }
      if (!claimedJob) return {
        statusCode: 200,
        headers: { "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-cache, no-store", "X-Accel-Buffering": "no" },
        body: createStudyJobObserver({ jobId, signal: event.signal, after,
          load: async () => checked(await client.from(TABLE)
            .select("id,status,response,progress_text,progress_revision,progress_search,thinking_started_at,cancel_requested_at,result_expired_at,last_error_code,error_reason")
            .eq("id", jobId).eq("user_id", user.id).maybeSingle()),
        }),
      };
    }
    // A terminal result or a running task is recovered via the original status
    // endpoint. Opening another stream cannot claim a second execution.
    if (!claimedJob && (job.status !== "queued" || hasDurableResult(job))) fail(409, "study_generation_existing", jobsServerCopy.readOriginalJob);
    if (!claimedJob && job.request_payload?.deliveryMode !== "stream") fail(409, "study_generation_existing", jobsServerCopy.useOriginalJob);
    // The switch controls NEW admission. Already accepted direct tasks retain
    // their identity/transport when it is turned off; never strand or reroute.
    return {
      statusCode: 200,
      headers: { "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-store", "X-Accel-Buffering": "no" },
      body: createStudyJobStream({ jobId, signal: event.signal, track: event.trackExecution,
        detachExecution: Boolean(claimedJob), initialThinking: Boolean(claimedJob),
        run: async (emit, signal, thinking, search, teacherEvent) => {
          await worker({ httpMethod: "POST", headers: { "x-study-worker-secret": secret() }, body: JSON.stringify({ jobId }), streamDelta: emit, streamThinking: thinking, streamSearch: search, streamTeacherEvent: teacherEvent, signal, ...(claimedJob ? { claimedJob } : {}) });
          const saved = checked(await client.from(TABLE).select("status,response,cancel_requested_at").eq("id", jobId).eq("user_id", user.id).maybeSingle());
          if (saved?.cancel_requested_at) fail(409, "study_job_cancelled", jobsServerCopy.answerCancelled);
          if (!saved || !["succeeded", "failed"].includes(saved.status) || !saved.response) {
            fail(409, "study_generation_existing", jobsServerCopy.originalUnconfirmed);
          }
          const data = responseData(saved.response);
          if (!data) fail(503, "study_result_invalid", jobsServerCopy.originalNotDone);
          if (saved.status !== "succeeded" || saved.response.statusCode !== 200) {
            throw Object.assign(new Error(jobsServerCopy.originalIncomplete), { reason: data.reason || "stream_failed", usageRefunded: data.usageRefunded === true });
          }
          return data;
        },
      }),
    };
  });

  return { submit, status, cancel, worker, stream };
}

async function expireDurableResultBodies(client: any, nowMs: number) {
  const cutoff = new Date(nowMs - STUDY_DURABLE_RESULT_RETENTION_MS).toISOString();
  const candidates = checked(await client.from(TABLE).select("*").not("request_hash", "is", null)
    .is("result_expired_at", null).lt("created_at", cutoff));
  for (const job of candidates || []) {
    const resultAt = timestampMs(job.result_persisted_at || job.provider_completed_at || job.created_at || job.finished_at);
    if (resultAt === null || nowMs - resultAt <= STUDY_DURABLE_RESULT_RETENTION_MS) continue;
    const terminal = ["succeeded", "failed"].includes(job.status);
    const receiptPending = !terminal && hasDurableResult(job);
    const payload = isRecord(job.request_payload) ? job.request_payload : {};
    const imageCount = Number.isInteger(payload.imageCount) && payload.imageCount >= 0
      ? payload.imageCount : countImagesInLatestUserMessage(Array.isArray(payload.messages) ? payload.messages : []);
    const usage = isRecord(payload.usageSnapshot) ? payload.usageSnapshot : {};
    const safeUsage = Object.fromEntries([
      "accessMode", "planKey", "quotaLimit", "quotaUsed", "remaining", "topupBalance", "maxImagesPerTurn", "canUploadImages", "modelUsage",
    ].filter(key => key in usage).map(key => [key, usage[key]]));
    const recoveryPayload = receiptPending ? {
      modelKey: payload.modelKey || "default", provider: job.provider, providerModel: job.provider_model,
      imageCount, usageSnapshot: safeUsage,
      reservationSnapshot: { reservationKey: job.reservation_key, reservedCredits: job.reserved_credits },
      // Legacy recovery code counts image blocks. These contain no source or
      // input bytes and can never reach a provider: the receipt stub fences it.
      messages: [{ role: "user", content: Array.from({ length: imageCount }, () => ({ type: "image" })) }],
    } : null;
    const expired = await client.from(TABLE).update({
      result_expired_at: new Date(nowMs).toISOString(), request_payload: recoveryPayload,
      parsed_result: receiptPending ? { content: [], expired: true } : null,
      progress_text: null, progress_revision: 0, progress_search: null, response: expiredResponse(),
      ...(terminal ? { status: "failed", error_reason: "study_job_result_expired" } : {}),
      updated_at: new Date(nowMs).toISOString(),
    }).eq("id", job.id).eq("status", job.status).eq("attempt_count", optionalExecutionAttempt(job) ?? 0)
      .is("result_expired_at", null).select("id").maybeSingle();
    checked(expired);
  }
}

/** Expire orphaned tasks and remove temporary images even if the user never polls again. */
export async function cleanupStudyJobs(
  client = getSupabaseAdminClient(),
  now: JobClock | number = Date.now,
) {
  const nowMs = typeof now === "function" ? now() : now;
  const cutoff = new Date(nowMs - MAX_JOB_AGE_MS).toISOString();
  const response = {
    statusCode: 504,
    body: JSON.stringify({ reason: "study_job_interrupted", error: jobsServerCopy.backgroundAnswerFailed }),
  };
  checked(await client
    .from(TABLE)
    .update({
      status: "failed",
      request_payload: null,
      response,
      error_reason: "study_job_interrupted",
      error_message: jobsServerCopy.backgroundAnswerFailed,
      last_error_code: "study_job_interrupted",
      finished_at: new Date(nowMs).toISOString(),
    })
    .eq("status", "queued")
    .is("parsed_result", null)
    .lt("created_at", cutoff));
  checked(await client
    .from(TABLE)
    .update({
      status: "failed",
      request_payload: null,
      response,
      error_reason: "study_job_interrupted",
      error_message: jobsServerCopy.backgroundAnswerFailed,
      last_error_code: "study_job_interrupted",
      finished_at: new Date(nowMs).toISOString(),
    })
    .eq("status", "running")
    .is("provider_started_at", null)
    .is("parsed_result", null)
    .lt("heartbeat_at", cutoff)
    .lt("started_at", cutoff));
  checked(await client
    .from(TABLE)
    .update({
      status: "needs_reconcile",
      error_reason: "provider_result_unknown",
      error_message: jobsServerCopy.modelStartedUnconfirmed,
      last_error_code: "provider_result_unknown",
      finished_at: null,
    })
    .eq("status", "running")
    .not("provider_started_at", "is", null)
    .is("parsed_result", null)
    .lt("heartbeat_at", cutoff)
    .lt("started_at", cutoff));
  const orphaned = checked(await client.from(TABLE).select("*")
    .eq("status", "needs_reconcile").is("parsed_result", null));
  for (const job of orphaned || []) await expireUnrecoverableStudyJob(client, job, nowMs);
  // Keep immutable identities after expiry. Pending billing retains only its
  // safe recovery metadata and a receipt marker, never the answer/input body.
  await expireDurableResultBodies(client, nowMs);
  // Keep cancellation tombstones but remove private answer content after the
  // normal temporary-job window. Ledger/identity metadata remain authoritative.
  checked(await client.from(TABLE).update({
    request_payload: null, parsed_result: null, response: null, progress_text: null, progress_revision: 0, progress_search: null,
  }).in("status", ["succeeded", "failed"]).not("cancel_requested_at", "is", null)
    .lt("finished_at", new Date(nowMs - 24 * 60 * 60_000).toISOString()));
  checked(await client
    .from(TABLE)
    .delete()
    .eq("status", "succeeded")
    .is("request_hash", null).is("cancel_requested_at", null)
    .lt("finished_at", new Date(nowMs - 24 * 60 * 60_000).toISOString()));
  // Keep failed jobs with unresolved reservations as accounting evidence.
  for (const resolved of [false, true]) {
    let query = client.from(TABLE).delete().eq("status", "failed")
      .is("request_hash", null).is("cancel_requested_at", null)
      .lt("finished_at", new Date(nowMs - 24 * 60 * 60_000).toISOString());
    query = resolved ? query.in("billing_status", ["settled", "not_required", "over_budget"])
      : query.is("reservation_key", null);
    checked(await query);
  }
}
