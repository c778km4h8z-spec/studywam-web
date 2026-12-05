import { assertAccountActive } from "./_lib/account-access.ts";
import { timingSafeEqual } from "node:crypto";
import {
  resolveProviderTokenPricing,
} from "../../shared/providerTokenBilling.ts";
import {
  QWEN_BATCH_CHECK_MAX_COMPLETION_TOKENS,
  QWEN_BATCH_CHECK_THINKING_BUDGET,
  QWEN_DEFAULT_MODEL,
} from "../../shared/qwen.ts";
import {
  formatBatchCheckResult,
  parseBatchCheckResult,
} from "../../shared/batchCheck.ts";
import {
  BATCH_CHECK_TEXT_ADDENDUM,
  canonicalRequestValue,
  isRecord,
  validateBatchCheckMessages,
} from "./_lib/study-request.js";
import {
  UsageHttpError,
  callDeepSeek,
  callQwen,
  markTokenProviderStarted,
  releaseTokenUsage,
  settleTokenUsage,
  throwTokenOverBudget,
  timed,
} from "./_lib/deepseek-billing.js";
import { DEEPSEEK_V41_FLASH_MODEL } from "../../shared/deepseekModels.ts";
import {
  STUDY_MODE_KEYS,
  ALL_SUBJECT_KEYS,
  getStudySystemPrompt,
} from "./_lib/study-prompts.js";
import {
  getSupabaseAdminClient,
} from "./_lib/supabase.js";
import {
  classifyBatchCheckError,
  logBatchCheckEvent,
} from "./_lib/batch-check-logging.js";
import { isBatchCheckSchemaMissing } from "./_lib/batch-check-errors.js";
import {
  BATCH_CHECK_MAX_OUTPUT_TOKENS,
  BATCH_CHECK_REASONING_EFFORT,
  BATCH_CHECK_RETRY_ON_EMPTY,
} from "../../shared/batchCheckConfig.ts";
import {
  executionAttemptOf,
  executionLostError,
  isExecutionLost,
  updateOwnedJob as updateOwnedJobFenced,
} from "./_lib/job-execution-fencing.ts";

import { accountServerCopy } from "../../shared/copy/serverAccount.ts";
import { jobsServerCopy } from "../../shared/copy/serverJobs.ts";
import { usageServerCopy } from "../../shared/copy/serverUsage.ts";
import { replyLanguageRule } from "../../shared/replyLanguage.ts";
const JSON_HEADERS = {
  "Content-Type": "application/json; charset=utf-8",
  "Cache-Control": "no-store",
};

// Netlify Background Function 的平台窗口约为 15 分钟。给 provider 留出
// 余量，让超时能在平台强杀前走完 record/release、任务落状态和日志。
export const BATCH_CHECK_WORKER_PROVIDER_TIMEOUT_MS = 12 * 60 * 1000;
export const BATCH_CHECK_WORKER_STALE_AFTER_MS = 13 * 60 * 1000;
const BATCH_CHECK_PROVIDER_RETRY_MIN_REMAINING_MS = 5 * 1000;

function json(statusCode, data) {
  return { statusCode, headers: JSON_HEADERS, body: JSON.stringify(data) };
}

function parseBody(event) {
  try {
    const parsed = JSON.parse(event.body || "{}");
    if (!isRecord(parsed)) throw new Error("not an object");
    return parsed;
  } catch {
    throw new UsageHttpError(400, accountServerCopy.requestFormatInvalid, "invalid_json");
  }
}

function workerSecret(env = process.env) {
  return String(env.BATCH_CHECK_WORKER_SECRET || "").trim();
}

function headerValue(headers, name) {
  const target = name.toLowerCase();
  return Object.entries(headers || {}).find(([key]) => key.toLowerCase() === target)?.[1] || "";
}

function validateWorkerRequest(event, expectedSecret) {
  if (!expectedSecret) {
    throw new UsageHttpError(
      500,
      jobsServerCopy.batchConfigIncomplete,
      "worker_secret_missing"
    );
  }
  const suppliedSecret = headerValue(event.headers, "x-studywam-worker-secret");
  const supplied = Buffer.from(suppliedSecret);
  const expected = Buffer.from(expectedSecret);
  if (
    supplied.length !== expected.length ||
    !timingSafeEqual(supplied, expected)
  ) {
    throw new UsageHttpError(401, jobsServerCopy.badBackgroundRequest, "worker_auth_required");
  }
}

function validJobId(value) {
  return typeof value === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
}

async function claimQueuedJob(client, jobId, now) {
  const staleBefore = new Date(
    now().getTime() - BATCH_CHECK_WORKER_STALE_AFTER_MS
  ).toISOString();
  const { data, error } = await client.rpc("claim_batch_check_job", {
    p_job_id: jobId,
    p_stale_before: staleBefore,
  });
  if (error) throw error;
  return Array.isArray(data) ? data[0] || null : data || null;
}

async function updateBatchCheckJobOwned(client, job, fields, now, options = {}) {
  return updateOwnedJobFenced(
    client,
    "batch_check_jobs",
    job.id,
    executionAttemptOf(job),
    fields,
    { ...options, now },
  );
}

function batchExecutionFence(job) {
  return {
    jobId: job.id,
    executionAttempt: executionAttemptOf(job),
    recordRpc: "record_batch_check_provider_usage_if_owner",
    settlementRpc: "settle_batch_check_token_usage_if_owner",
    releaseRpc: "release_batch_check_token_usage_if_owner",
  };
}

function rpcRow(data) {
  return Array.isArray(data) ? data[0] || null : data || null;
}

// Receipt 持久化只重试短暂的数据库/网络抖动。25 秒是总墙钟预算；按
// [400ms, 1200ms] 退避，三次 5 秒 RPC 的最坏耗时约为 16.6 秒，仍有余量。
export const RECEIPT_RETRY_DELAYS_MS = [400, 1200];
export const RECEIPT_RETRY_BUDGET_MS = 25 * 1000;
export const RECEIPT_RPC_TIMEOUT_MS = 8 * 1000;

export function receiptRpcTimeoutMs(
  deadlineAt,
  nowMs = Date.now(),
  maxTimeoutMs = RECEIPT_RPC_TIMEOUT_MS
) {
  const remainingMs = Number(deadlineAt) - Number(nowMs);
  const capMs = Number.isFinite(Number(maxTimeoutMs))
    ? Math.max(0, Math.floor(Number(maxTimeoutMs)))
    : RECEIPT_RPC_TIMEOUT_MS;
  if (remainingMs <= 0 || capMs <= 0) return 0;
  return Math.min(capMs, Math.floor(remainingMs));
}

function receiptTimeoutError(timeoutMs) {
  const error = new Error(jobsServerCopy.batchReceiptTimeout);
  error.name = "TimeoutError";
  error.reason = "batch_check_receipt_timeout";
  error.timeoutMs = timeoutMs;
  return error;
}

async function rpcWithReceiptTimeout(client, name, args, timeoutMs) {
  // Supabase 的 PostgREST builder 支持 abortSignal；Promise.race 是对测试替身
  // 和未来非 PostgREST client 的第二层保护。真实请求会被 signal 中止，避免
  // 只有“本地逻辑超时”而底层网络仍继续占用连接。
  // Keep the deadline alive even when a client has no active socket (for example
  // an offline adapter). AbortSignal.timeout uses an unref'ed timer in Node 22,
  // so the process can otherwise exit while Promise.race is still pending.
  const controller = new AbortController();
  const signal = controller.signal;
  let timeoutId;
  const timeoutPromise = new Promise((_, reject) => {
    timeoutId = setTimeout(() => {
      controller.abort();
      reject(receiptTimeoutError(timeoutMs));
    }, timeoutMs);
  });
  try {
    const request = client.rpc(name, args);
    const requestWithSignal = typeof request?.abortSignal === "function"
      ? request.abortSignal(signal)
      : request;
    const requestPromise = Promise.resolve(requestWithSignal).catch((error) => {
      if (signal.aborted) throw receiptTimeoutError(timeoutMs);
      throw error;
    });
    return await Promise.race([requestPromise, timeoutPromise]);
  } finally {
    clearTimeout(timeoutId);
  }
}

export async function persistProviderReceipt(
  client,
  job,
  operationId,
  providerUsage,
  parsedResult,
  {
    now = () => new Date(),
    wait: waitImpl = wait,
    rpcTimeoutMs = RECEIPT_RPC_TIMEOUT_MS,
  } = {}
) {
  const deadlineAt = now().getTime() + RECEIPT_RETRY_BUDGET_MS;
  const rawExecutionAttempt = job?.executionAttempt ?? job?.attempt_count;
  const executionAttempt = rawExecutionAttempt === undefined || rawExecutionAttempt === null || rawExecutionAttempt === ""
    ? null
    : Number(rawExecutionAttempt);
  let lastError = null;

  for (let attempt = 0; attempt <= RECEIPT_RETRY_DELAYS_MS.length; attempt += 1) {
    const attemptTimeoutMs = receiptRpcTimeoutMs(
      deadlineAt,
      now().getTime(),
      rpcTimeoutMs
    );
    if (attemptTimeoutMs <= 0) break;

    try {
      const { data, error } = await timed(
        `batch_check_worker_persist_receipt_attempt_${attempt + 1}`,
        () => rpcWithReceiptTimeout(
          client,
          "persist_batch_check_provider_result",
          {
            ...(Number.isInteger(executionAttempt) && executionAttempt >= 0
              ? { p_execution_attempt: executionAttempt }
              : {}),
            p_job_id: job.id,
            p_billing_operation_id: operationId,
            p_provider_usage: providerUsage || {},
            p_parsed_result: parsedResult || null,
          },
          attemptTimeoutMs
        )
      );
      if (error) throw error;
      const row = rpcRow(data);
      if (!row) {
        if (Number.isInteger(executionAttempt) && executionAttempt >= 0) throw executionLostError();
        throw new Error("batch_check_provider_receipt_not_persisted");
      }
      return row;
    } catch (error) {
      if (isExecutionLost(error)) throw error;
      lastError = error;
      const delayMs = RECEIPT_RETRY_DELAYS_MS[attempt];
      const remainingMs = deadlineAt - now().getTime();
      if (delayMs === undefined || delayMs >= remainingMs) break;
      await waitImpl(delayMs);
    }
  }

  throw lastError || new Error("batch_check_provider_receipt_not_persisted");
}

async function markBillingFinalized(client, job, operationId, billingStatus, billingResult) {
  const executionAttempt = executionAttemptOf(job);
  const { data, error } = await client.rpc("mark_batch_check_billing_finalized", {
    p_job_id: job.id,
    p_billing_operation_id: operationId,
    p_execution_attempt: executionAttempt,
    p_billing_status: billingStatus,
    p_billing_result: billingResult || {},
  });
  if (error) throw error;
  const row = rpcRow(data);
  if (!row) throw executionLostError();
  return row;
}

export async function finalizePersistedBatchCheckJob(client, jobId, operationId, executionAttempt = null) {
  const { data, error } = await client.rpc("finalize_batch_check_job", {
    p_job_id: jobId,
    p_billing_operation_id: operationId,
    ...(Number.isInteger(executionAttempt) ? { p_execution_attempt: executionAttempt } : {}),
  });
  if (error) throw error;
  const row = rpcRow(data);
  if (!row && Number.isInteger(executionAttempt)) throw executionLostError();
  return row;
}

function failureForUser(error) {
  if (isBatchCheckSchemaMissing(error)) {
    return {
      reason: "database_migration_required",
      message: jobsServerCopy.serverUpgrading,
    };
  }
  const { errorType, errorCode } = classifyBatchCheckError(error);
  const internalReasons = new Set([
    "worker_secret_missing",
    "worker_auth_required",
    "qwen_api_key_missing",
    "token_pricing_missing",
    "token_usage_record_failed",
    "token_settlement_failed",
    "needs_reconcile",
    "provider_result_unknown",
    "provider_result_unpersisted",
    "internal_error",
  ]);
  if (error?.statusCode && !internalReasons.has(errorCode || error?.reason)) {
    return {
      reason: errorCode || error.reason || errorType,
      message: error.message,
    };
  }
  return {
    reason: errorCode || errorType || "internal_error",
    message: errorType === "needs_reconcile" || errorCode === "needs_reconcile"
      ? jobsServerCopy.batchRecovering
      : jobsServerCopy.batchUnavailable,
  };
}

export function shouldRetryBatchCheckProviderError(error) {
  const upstreamStatus = Number(error?.upstreamStatus);
  return error?.reason === "ai_rate_limited"
    || (Number.isInteger(upstreamStatus) && upstreamStatus >= 500 && upstreamStatus <= 599);
}

export function batchCheckProviderTimeoutMs(deadlineAt, nowMs = Date.now()) {
  return Math.max(
    0,
    Math.min(BATCH_CHECK_WORKER_PROVIDER_TIMEOUT_MS, Number(deadlineAt) - Number(nowMs))
  );
}

async function wait(ms) {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

function reservationFromJob(job, payload) {
  if (!job.reservation_key) return null;
  const snapshot = isRecord(payload.reservationSnapshot)
    ? payload.reservationSnapshot
    : {};
  return {
    reservationKey: job.reservation_key,
    reservedCredits: Number(snapshot.reservedCredits) || 0,
    usage: isRecord(payload.usageSnapshot) ? payload.usageSnapshot : {},
    status: "reserved",
  };
}

async function recoverPersistedBatchCheckJob({
  client,
  job,
  payload,
  reservation,
  providerUsage,
  imageCount,
  pricing,
  setStage = () => {},
}) {
  const operationId = String(job.billing_operation_id || job.id);
  let usage = isRecord(payload.usageSnapshot) ? payload.usageSnapshot : null;
  let billing = null;

  // A durable provider receipt means the model has already run. Only finish
  // the existing billing operation; never release it or send the images again.
  if (job.billing_status === "pending") {
    if (reservation) {
      setStage("settle");
      const settlement = await timed("batch_check_worker_settle", () =>
        settleTokenUsage(
          client,
          job.user_id,
          reservation,
          providerUsage,
          imageCount,
          { pricing, executionFence: batchExecutionFence(job) }
        )
      );
      reservation.status = settlement.status;
      usage = settlement.usage;
      billing = settlement.billing;
      if (settlement.overBudget) throwTokenOverBudget(settlement);
    }

    setStage("mark_billing");
    await timed("batch_check_worker_mark_billing", () =>
      markBillingFinalized(
        client,
        job,
        operationId,
        reservation ? "settled" : "not_required",
        {
          ...(usage ? { usage } : {}),
          ...(billing ? { billing } : {}),
        }
      )
    );
  }

  setStage("finalize");
  const finalized = await timed("batch_check_worker_finalize", () =>
    finalizePersistedBatchCheckJob(
      client,
      job.id,
      operationId,
      executionAttemptOf(job)
    )
  );
  if (!finalized || finalized.status !== "succeeded") {
    const error = new Error("batch check persisted result finalization is pending");
    error.reason = "needs_reconcile";
    throw error;
  }
  return { usage, billing };
}

async function settleAfterProviderFailure({
  client,
  job,
  userId,
  reservation,
  providerUsage,
  imageCount,
  pricing,
  providerResponseReceived,
  failureReason,
  logContext,
  logEvent = logBatchCheckEvent,
  setStage = () => {},
}) {
  if (!reservation) return null;

  const undeliverable = ["ai_output_truncated", "empty_ai_response", "ai_output_invalid"].includes(failureReason);
  // An undeliverable result is released by product policy even when the provider
  // reported usage. Other provider-started failures retain their accounting receipt.
  if (!undeliverable && (providerResponseReceived || providerUsage)) {
    try {
      setStage("settle");
      const settlement = await timed("batch_check_worker_settle", () =>
        settleTokenUsage(
          client,
          userId,
          reservation,
          providerUsage,
          imageCount,
          { pricing, executionFence: batchExecutionFence(job) }
        )
      );
      reservation.status = settlement.status;
      if (settlement.overBudget) throwTokenOverBudget(settlement);
      return settlement;
    } catch (settlementError) {
      if (isExecutionLost(settlementError)) throw settlementError;
      // 这里故意不 release。record RPC 可能已经把真实 usage 写入
      // provider_completed，后续由 reconcile_pending_deepseek_usage 恢复结算。
      logEvent("error", "settlement_after_failure_failed", {
        ...logContext,
        stage: "settle",
        error: settlementError,
      });
      return { error: settlementError };
    }
  }

  if (["reserved", "provider_started"].includes(reservation.status)) {
    try {
      setStage("release");
      await releaseTokenUsage(
        client,
        userId,
        reservation,
        "batch_check_provider_error",
        { executionFence: batchExecutionFence(job) }
      );
      reservation.status = "released";
    } catch (releaseError) {
      if (isExecutionLost(releaseError)) throw releaseError;
      logEvent("error", "reservation_release_failed", {
        ...logContext,
        stage: "release",
        error: releaseError,
      });
    }
  }
  return null;
}

export function createBatchCheckWorkerHandler({
  assertActive = assertAccountActive,
  getClient = getSupabaseAdminClient,
  fetchImpl = fetch,
  callModel,
  qwenApiKey,
  qwenBaseUrl,
  qwenModel,
  expectedWorkerSecret = workerSecret(),
  tokenPricingForModel = (model, provider = "deepseek") => resolveProviderTokenPricing(provider, model, process.env),
  providerRetryDelayMs = 750,
  now = () => new Date(),
  logEvent = logBatchCheckEvent,
} = {}) {
  return async (event) => {
    if (event.httpMethod !== "POST") return json(405, { error: "Method not allowed" });

    let job = null;
    let reservation = null;
    let providerUsage = null;
    let providerResponseReceived = false;
    let providerResultPersisted = false;
    let billingFinalized = false;
    let imageCount = 0;
    let pricing = null;
    let client;
    let providerModel = null;
    let provider = null;
    let mode = "batch_check";
    let persistedResultRecovery = false;
    let currentStage = "init";
    let providerRequestId = null;
    let providerUpstreamStatus = null;
    const workerStartedAt = now().getTime();
    const providerDeadlineAt = workerStartedAt + BATCH_CHECK_WORKER_PROVIDER_TIMEOUT_MS;

    try {
      currentStage = "validate";
      validateWorkerRequest(event, expectedWorkerSecret);
      const body = parseBody(event);
      const jobId = body.jobId;
      if (!validJobId(jobId)) {
        throw new UsageHttpError(400, jobsServerCopy.badBatchJob, "invalid_job_id");
      }

      currentStage = "claim";
      client = getClient();
      job = await claimQueuedJob(client, jobId, now);
      if (!job) {
        // 原子 RPC 没有返回任务代表另一个实例已经领取，任务已完成，或
        // provider 已经开始但任务已进入 needs_reconcile。任何一种情况都
        // 不能再次调用模型。
        return json(202, { ok: true, status: "ignored" });
      }
      job.executionAttempt = executionAttemptOf(job);

      persistedResultRecovery = job.parsed_result != null;
      if (persistedResultRecovery) {
        providerResultPersisted = true;
        providerResponseReceived = true;
        providerUsage = isRecord(job.provider_usage) ? job.provider_usage : null;
      }
      if (job.status === "succeeded") {
        return json(202, { ok: true, status: "succeeded" });
      }

      currentStage = "validate";
      // 先建立最小 reservation 状态，再校验持久化 payload。即使 payload 已损坏，
      // 也仍然能在未调用 provider 前把 queued 账本安全 release 掉。
      reservation = job.reservation_key
        ? {
            reservationKey: job.reservation_key,
            reservedCredits: 0,
            usage: {},
            status: "reserved",
          }
        : null;
      const payload = job.request_payload;
      if (!isRecord(payload)) {
        throw new UsageHttpError(502, jobsServerCopy.batchBadContent, "invalid_job_payload");
      }
      const subject = canonicalRequestValue(payload.subject, ALL_SUBJECT_KEYS, "subject");
      mode = canonicalRequestValue(payload.mode, STUDY_MODE_KEYS, "mode");
      if (mode !== "batch_check") {
        throw new UsageHttpError(502, jobsServerCopy.batchBadContent, "invalid_job_payload");
      }
      provider = payload.provider || "deepseek";
      if (!['deepseek', 'qwen'].includes(provider)) {
        throw new UsageHttpError(502, jobsServerCopy.batchBadContent, "invalid_job_payload");
      }
      providerModel = typeof payload.providerModel === "string" && payload.providerModel.trim()
        ? payload.providerModel.trim()
        : provider === "qwen" ? qwenModel || QWEN_DEFAULT_MODEL : DEEPSEEK_V41_FLASH_MODEL;
      try {
        pricing = tokenPricingForModel(providerModel, provider);
      } catch (pricingError) {
        throw new UsageHttpError(500, usageServerCopy.billingConfigIncomplete, "token_pricing_missing");
      }

      const validatedRequest = validateBatchCheckMessages(payload.messages);
      const messages = validatedRequest.messages;
      imageCount = validatedRequest.imageCount;
      const systemBase = getStudySystemPrompt(subject, mode);
      if (!systemBase) {
        throw new UsageHttpError(502, jobsServerCopy.batchBadContent, "invalid_job_payload");
      }
      const system = (imageCount === 0
        ? `${systemBase}${BATCH_CHECK_TEXT_ADDENDUM}`
        : systemBase) + replyLanguageRule(payload.replyLocale);
      const maxTokens = Math.max(
        1,
        Math.min(
          provider === "qwen" ? QWEN_BATCH_CHECK_MAX_COMPLETION_TOKENS : BATCH_CHECK_MAX_OUTPUT_TOKENS,
          Number(payload.maxTokens) || (provider === "qwen" ? QWEN_BATCH_CHECK_MAX_COMPLETION_TOKENS : BATCH_CHECK_MAX_OUTPUT_TOKENS)
        )
      );

      reservation = reservationFromJob(job, payload);
      const billingOperationId = String(job.billing_operation_id || job.id);

      if (persistedResultRecovery) {
        await recoverPersistedBatchCheckJob({
          client,
          job,
          payload,
          reservation,
          providerUsage,
          imageCount,
          pricing,
          setStage: (stage) => {
            currentStage = stage;
          },
        });
        logEvent("info", "recovered_persisted_result", {
          jobId: job.id,
          provider,
          providerModel,
          mode: "batch_check",
          attempt: job.attempt_count,
          elapsedMs: now().getTime() - workerStartedAt,
        });
        return json(202, { ok: true, status: "succeeded" });
      }

      await assertActive(client, job.user_id);
      currentStage = "provider_call";
      // 这是一个保守的 provider 闸门：在任何账务标记或网络请求之前落盘。
      // 如果进程死在后续两步之间，恢复逻辑宁可进入 needs_reconcile，也不能
      // 把“可能已经触达供应商”的任务当成安全任务再次调用。
      await updateBatchCheckJobOwned(client, job, {
        provider_started_at: now().toISOString(),
        heartbeat_at: now().toISOString(),
        last_error_code: null,
      }, now, { expectedStatus: "running", providerNotStarted: true });

      if (reservation) {
        await markTokenProviderStarted(client, job.user_id, reservation);
      }

      const invokeModel = callModel || ((modelMessages, modelSystem, options) => (
        provider === "qwen"
          ? callQwen(modelMessages, modelSystem, {
              ...options,
              apiKey: qwenApiKey,
              baseUrl: qwenBaseUrl,
              enableThinking: true,
              thinkingBudget: Math.min(QWEN_BATCH_CHECK_THINKING_BUDGET, options.maxTokens),
            })
          : callDeepSeek(modelMessages, modelSystem, {
              fetchImpl: options.fetchImpl,
              reasoningEffort: BATCH_CHECK_REASONING_EFFORT,
              maxTokens: options.maxTokens,
              responseFormat: "json_object",
              retryOnEmpty: BATCH_CHECK_RETRY_ON_EMPTY,
              timeoutMs: options.timeoutMs,
            })
      ));
      let data;
      for (let providerAttempt = 1; providerAttempt <= 2; providerAttempt += 1) {
        const attemptTimeoutMs = batchCheckProviderTimeoutMs(
          providerDeadlineAt,
          now().getTime()
        );
        if (attemptTimeoutMs <= 0) {
          throw new UsageHttpError(
            504,
            jobsServerCopy.modelTimeoutResend,
            "ai_provider_timeout"
          );
        }
        try {
          data = await timed(
            `batch_check_worker_provider_call(attempt ${providerAttempt})`,
            () => invokeModel(messages, system, {
              fetchImpl,
              maxTokens,
              model: providerModel,
              enableThinking: true,
              thinkingBudget: Math.min(QWEN_BATCH_CHECK_THINKING_BUDGET, maxTokens),
              responseFormat: "json_object",
              reasoningEffort: BATCH_CHECK_REASONING_EFFORT,
              retryOnEmpty: BATCH_CHECK_RETRY_ON_EMPTY,
              replyLocale: job.request_payload?.replyLocale === "en" ? "en" : "zh",
              // 不再等平台在 15 分钟边界强杀；主动中止后仍有余量写入
              // provider/账务/任务状态。
              // 两次尝试共享同一个 12 分钟总预算。第二次重试不能重新获得
              // 完整 12 分钟，否则可能跨过 Netlify 的 15 分钟强制终止线。
              timeoutMs: attemptTimeoutMs,
            })
          );
          break;
        } catch (providerError) {
          providerRequestId = providerRequestId || providerError?.providerRequestId || null;
          if (providerUpstreamStatus === null && providerError?.upstreamStatus != null && Number.isFinite(Number(providerError.upstreamStatus))) {
            providerUpstreamStatus = Number(providerError.upstreamStatus);
          }
          // 只有供应商明确返回“没完成”的 429/5xx 才重试一次。DNS、TLS、超时
          // 等网络错误无法确认上游是否已经执行，盲目重发可能产生两次真实成本。
          const retryBudgetMs = batchCheckProviderTimeoutMs(
            providerDeadlineAt,
            now().getTime()
          );
          if (
            providerAttempt >= 2
            || !shouldRetryBatchCheckProviderError(providerError)
            || retryBudgetMs <= providerRetryDelayMs + BATCH_CHECK_PROVIDER_RETRY_MIN_REMAINING_MS
          ) {
            throw providerError;
          }
          logEvent("warn", "provider_retry", {
            jobId: job.id,
            provider,
            providerModel,
            mode,
            attempt: providerAttempt,
            elapsedMs: now().getTime() - workerStartedAt,
            stage: currentStage,
            providerRequestId,
            upstreamStatus: providerUpstreamStatus,
            providerResponseReceived,
            providerUsagePresent: Boolean(providerUsage),
            error: providerError,
          });
          if (providerRetryDelayMs > 0) await wait(providerRetryDelayMs);
        }
      }
      providerResponseReceived = true;
      providerUsage = data?.providerUsage || null;
      providerRequestId = data?.providerRequestId || null;
      providerUpstreamStatus = data?.upstreamStatus != null && Number.isFinite(Number(data.upstreamStatus))
        ? Number(data.upstreamStatus)
        : null;

      // The receipt comes before settlement. A worker can now die after the
      // provider returns without losing either the parsed result or its real
      // usage; a later status poll can finish the idempotent finalization.
      currentStage = "parse";
      const batchCheck = parseBatchCheckResult(data.content?.[0]?.text, { imageCount });
      if (batchCheck.parseFailed) {
        const parseError = new UsageHttpError(
          502,
          jobsServerCopy.batchIncompleteList,
          "ai_output_invalid"
        );
        parseError.parseFailureCode = batchCheck.parseFailureCode;
        currentStage = "persist_receipt_on_parse_failure";
        try {
          await timed("batch_check_worker_persist_receipt_on_parse_failure", () =>
            persistProviderReceipt(client, job, billingOperationId, providerUsage, null)
          );
        } catch (receiptError) {
          // 即使保存“解析失败收据”本身失败，也保留解析诊断，避免这一次
          // 失败在日志里只剩一个数据库错误，无法进入 T6 分布统计。
          receiptError.parseFailureCode = batchCheck.parseFailureCode;
          throw receiptError;
        }
        // Receipt 写成功后，真正触发失败的是 parse；只有 receipt 本身抛错时，
        // catch 才保留 persist_receipt_on_parse_failure 阶段。
        currentStage = "parse";
        throw parseError;
      }
      const parsedResult = {
        content: [{ type: "text", text: formatBatchCheckResult(batchCheck, job.request_payload?.replyLocale === "en" ? "en" : "zh") }],
        batchCheck,
      };
      currentStage = "persist_receipt";
      await timed("batch_check_worker_persist_receipt", () =>
        persistProviderReceipt(client, job, billingOperationId, providerUsage, parsedResult)
      );
      providerResultPersisted = true;

      let usage = isRecord(payload.usageSnapshot) ? payload.usageSnapshot : null;
      let billing = null;
      if (reservation) {
        currentStage = "settle";
        const settlement = await timed("batch_check_worker_settle", () =>
          settleTokenUsage(
            client,
            job.user_id,
            reservation,
            providerUsage,
            imageCount,
            { pricing, executionFence: batchExecutionFence(job) }
          )
        );
        reservation.status = settlement.status;
        usage = settlement.usage;
        billing = settlement.billing;
        if (settlement.overBudget) throwTokenOverBudget(settlement);
      }

      currentStage = "mark_billing";
      await timed("batch_check_worker_mark_billing", () =>
        markBillingFinalized(
          client,
          job,
          billingOperationId,
          reservation ? "settled" : "not_required",
          {
            ...(usage ? { usage } : {}),
            ...(billing ? { billing } : {}),
          }
        )
      );
      billingFinalized = true;
      currentStage = "finalize";
      const finalized = await timed("batch_check_worker_finalize", () =>
        finalizePersistedBatchCheckJob(
          client,
          job.id,
          billingOperationId,
          executionAttemptOf(job)
        )
      );
      if (!finalized || finalized.status !== "succeeded") {
        const error = new Error("batch check finalization is pending");
        error.reason = "needs_reconcile";
        throw error;
      }
      logEvent("info", "succeeded", {
        jobId: job.id,
        provider,
        providerModel,
        mode,
        attempt: job.attempt_count,
        elapsedMs: now().getTime() - workerStartedAt,
        stage: currentStage,
        providerRequestId,
        upstreamStatus: providerUpstreamStatus,
        providerResponseReceived,
        providerUsagePresent: Boolean(providerUsage),
      });
      return json(202, { ok: true, status: "succeeded" });
    } catch (error) {
      const failedStage = currentStage;
      if (isExecutionLost(error)) {
        logEvent("info", "stale_executor", {
          jobId: job?.id || null,
          stage: failedStage,
          reason: "execution_lost",
        });
        return json(202, { ok: true, status: "stale_executor" });
      }
      if (job && client) {
        providerUsage = providerUsage || error?.providerUsage || null;
        providerRequestId = providerRequestId || error?.providerRequestId || null;
        if (providerUpstreamStatus === null && error?.upstreamStatus != null && Number.isFinite(Number(error.upstreamStatus))) {
          providerUpstreamStatus = Number(error.upstreamStatus);
        }
        const catchLogContext = (stage = currentStage) => ({
          jobId: job.id,
          provider,
          providerModel,
          mode: "batch_check",
          attempt: job.attempt_count,
          elapsedMs: now().getTime() - workerStartedAt,
          stage,
          providerRequestId,
          upstreamStatus: providerUpstreamStatus,
          providerResponseReceived,
          failureReason: error?.reason,
          providerUsagePresent: Boolean(providerUsage),
          parseFailureCode: error?.parseFailureCode || null,
        });
        currentStage = "settle";
        let settlement;
        try {
          settlement = await settleAfterProviderFailure({
            client,
            job,
            userId: job.user_id,
            reservation,
            providerUsage,
            imageCount,
            pricing,
            providerResponseReceived,
            failureReason: error?.reason,
            logContext: catchLogContext("settle"),
            logEvent,
            setStage: (stage) => {
              currentStage = stage;
            },
          });
        } catch (settlementError) {
          if (isExecutionLost(settlementError)) {
            return json(202, { ok: true, status: "stale_executor" });
          }
          throw settlementError;
        }
        const effectiveError = settlement?.error || error;
        const providerReceiptAvailable = providerResultPersisted || persistedResultRecovery;

        // A persisted answer plus an already observed settlement is recoverable.
        // Do not overwrite it with failed: finalize is idempotent and status
        // polling can repeat it if this last RPC has a transient outage.
        if (providerResultPersisted && (billingFinalized || settlement?.status === "settled")) {
          const operationId = String(job.billing_operation_id || job.id);
          try {
            if (!billingFinalized && settlement?.status === "settled") {
              currentStage = "mark_billing";
              await timed("batch_check_worker_mark_billing", () =>
                markBillingFinalized(client, job, operationId, "settled", {
                  ...(settlement.usage ? { usage: settlement.usage } : {}),
                  ...(settlement.billing ? { billing: settlement.billing } : {}),
                })
              );
            }
            currentStage = "finalize";
            const finalized = await timed("batch_check_worker_finalize", () =>
              finalizePersistedBatchCheckJob(client, job.id, operationId, executionAttemptOf(job))
            );
            if (!finalized) throw executionLostError();
            if (finalized?.status === "succeeded") {
              logEvent("info", "recovered_finalization", catchLogContext(currentStage));
              return json(202, { ok: true, status: "succeeded" });
            }
          } catch (finalizeError) {
            if (isExecutionLost(finalizeError)) {
              return json(202, { ok: true, status: "stale_executor" });
            }
            logEvent("error", "finalization_pending", {
              ...catchLogContext(currentStage),
              error: finalizeError,
            });
          }
          // The row remains running with a durable result. batch-check-status
          // will call finalize_batch_check_job again rather than showing a
          // permanent spinner or reissuing the provider request.
          return json(202, { ok: false, status: "finalization_pending" });
        }

        // The provider receipt is durable, but settlement/finalization is
        // still uncertain. Keep the job recoverable instead of releasing the
        // reservation or replacing the result with a generic failure. The
        // status endpoint will wake another worker for the same job.
        if (
          providerReceiptAvailable
          && effectiveError?.reason !== "actual_usage_exceeds_balance"
        ) {
          try {
            currentStage = "finalize";
            await updateBatchCheckJobOwned(client, job, {
              status: "running",
              last_error_code: "billing_recovery_pending",
              heartbeat_at: now().toISOString(),
              finished_at: null,
            }, now, { expectedStatuses: ["running", "needs_reconcile"] });
          } catch (updateError) {
            if (isExecutionLost(updateError)) {
              return json(202, { ok: true, status: "stale_executor" });
            }
            logEvent("error", "billing_recovery_state_update_failed", {
              ...catchLogContext(currentStage),
              error: updateError,
            });
          }
          logEvent("error", "billing_recovery_pending", {
            ...catchLogContext(currentStage),
            error: effectiveError,
          });
          return json(202, { ok: false, status: "finalization_pending" });
        }

        const failure = failureForUser(effectiveError);
        try {
          currentStage = "failure_state";
          await updateBatchCheckJobOwned(client, job, {
            status: "failed",
            result: null,
            error_reason: failure.reason,
            error_message: failure.message,
            last_error_code: failure.reason,
            heartbeat_at: now().toISOString(),
            finished_at: new Date().toISOString(),
          }, now, { expectedStatus: "running" });
        } catch (updateError) {
          if (isExecutionLost(updateError)) {
            return json(202, { ok: true, status: "stale_executor" });
          }
          logEvent("error", "failed_job_update", {
            ...catchLogContext(currentStage),
            error: updateError,
          });
        }
        logEvent("error", "failed", {
          ...catchLogContext(failedStage),
          error: effectiveError,
          errorCode: failure.reason,
        });
        return json(202, { ok: false, status: "failed" });
      }

      logEvent("error", "request_rejected", {
        error,
        stage: currentStage,
        providerRequestId,
        upstreamStatus: providerUpstreamStatus,
        providerResponseReceived,
        providerUsagePresent: Boolean(providerUsage),
      });
      return json(error.statusCode || 500, {
        error: error.statusCode ? error.message : jobsServerCopy.batchUnavailable,
        reason: error.reason || "internal_error",
      });
    }
  };
}

export const handler = createBatchCheckWorkerHandler();
