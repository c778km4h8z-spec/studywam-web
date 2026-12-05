import {
  maxImagesPerTurnForPlan,
} from "../../shared/billing.ts";
import {
  PRODUCT_MODES,
  isAllFreeProductMode,
} from "../../shared/productMode.ts";
import {
  resolveProviderTokenPricing,
} from "../../shared/providerTokenBilling.ts";
import { allFreeEntitlementResult } from "./check-usage.js";
import { readProductMode } from "./_lib/product-mode.ts";
import {
  getSupabaseAdminClient,
  requireAuthenticatedUser,
} from "./_lib/supabase.js";
import {
  BATCH_CHECK_TEXT_ADDENDUM,
  canonicalRequestValue,
  isRecord,
  validateBatchCheckMessages,
} from "./_lib/study-request.js";
import {
  UsageHttpError,
  releaseTokenUsage,
  reserveTokenUsage,
  textFromContent,
} from "./_lib/deepseek-billing.js";
import { DEEPSEEK_V41_FLASH_MODEL } from "../../shared/deepseekModels.ts";
import {
  STUDY_MODE_KEYS,
  ALL_SUBJECT_KEYS,
  getStudySystemPrompt,
} from "./_lib/study-prompts.js";
import { randomUUID } from "node:crypto";
import { logBatchCheckEvent } from "./_lib/batch-check-logging.js";
import { localUnlimitedModeEnabled } from "../../shared/runtimeFlags.ts";
import { publicBatchCheckError } from "./_lib/batch-check-errors.js";
import { assertStudyModeFeature } from "./_lib/feature-access.ts";

import { accountServerCopy } from "../../shared/copy/serverAccount.ts";
import { jobsServerCopy } from "../../shared/copy/serverJobs.ts";
import { usageServerCopy } from "../../shared/copy/serverUsage.ts";
import { localeFromHeaders } from "../../shared/i18n.ts";
import { BATCH_CHECK_MAX_OUTPUT_TOKENS } from "../../shared/batchCheckConfig.ts";
const JSON_HEADERS = {
  "Content-Type": "application/json; charset=utf-8",
  "Cache-Control": "no-store",
};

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

function localBatchUsage() {
  return {
    ok: true,
    accessMode: "local_unlimited",
    unlocked: true,
    planKey: "max",
    planLabel: usageServerCopy.localDev,
    quotaLimit: null,
    quotaUsed: 0,
    remaining: null,
    topupBalance: 0,
    limit: null,
    usedCount: 0,
    allowedModels: ["default"],
    features: {
      solve: true,
      wrongBook: true,
      flashcards: true,
      history: true,
      explain: true,
      report: true,
      cloudBackup: true,
    },
    canUploadImages: true,
    maxImagesPerTurn: maxImagesPerTurnForPlan("max"),
    modelUsage: {},
    periodStartedAt: null,
    periodEndsAt: null,
    pendingAdvance: null,
    modelKey: "default",
    modelAllowed: true,
    reason: null,
    productMode: PRODUCT_MODES.subscriptions,
  };
}

function headerValue(headers, name) {
  const target = name.toLowerCase();
  return Object.entries(headers || {}).find(([key]) => key.toLowerCase() === target)?.[1] || "";
}

function normalizedHttpOrigin(value) {
  try {
    const url = new URL(String(value || "").trim());
    if (url.protocol !== "http:" && url.protocol !== "https:") return "";
    return url.origin;
  } catch {
    return "";
  }
}

function isLocalHost(host) {
  return /^(localhost|127(?:\.\d{1,3}){3}|\[::1\])(?::\d+)?$/i.test(String(host || ""));
}

export function resolveBatchCheckWorkerOrigin(event, env = process.env) {
  // `netlify dev` 会注入一个占位 DEPLOY_PRIME_URL（例如
  // https://main--site-name.netlify.app），同时把 URL / DEPLOY_URL 指向
  // 本地代理。开发环境必须先选本地地址，否则 submit 会误调不存在的远端 worker。
  if (env.CONTEXT === "dev") {
    const localConfiguredUrl = [env.DEPLOY_URL, env.URL]
      .map(normalizedHttpOrigin)
      .find((origin) => {
        try {
          return isLocalHost(new URL(origin).host);
        } catch {
          return false;
        }
      });
    if (localConfiguredUrl) return localConfiguredUrl;

    const localHost = headerValue(event.headers, "host");
    if (isLocalHost(localHost)) {
      return `http://${localHost}`;
    }

    throw new UsageHttpError(
      500,
      jobsServerCopy.batchConfigIncomplete,
      "worker_origin_missing"
    );
  }

  const configuredUrl = [env.DEPLOY_PRIME_URL, env.DEPLOY_URL, env.URL]
    .map(normalizedHttpOrigin)
    .find(Boolean);
  if (configuredUrl) return configuredUrl;

  const host = headerValue(event.headers, "host");
  if (isLocalHost(host)) {
    const forwardedProtocol = headerValue(event.headers, "x-forwarded-proto")
      .split(",")[0]
      .trim()
      .toLowerCase();
    const protocol = forwardedProtocol === "https" ? "https" : "http";
    return `${protocol}://${host}`;
  }

  throw new UsageHttpError(
    500,
    jobsServerCopy.batchConfigIncomplete,
    "worker_origin_missing"
  );
}

function workerSecret(env = process.env) {
  return String(env.BATCH_CHECK_WORKER_SECRET || "").trim();
}

function requireWorkerSecret(secret) {
  if (!secret) {
    throw new UsageHttpError(
      500,
      jobsServerCopy.batchConfigIncomplete,
      "worker_secret_missing"
    );
  }
  return secret;
}

async function insertJob(client, job) {
  const { data, error } = await client
    .from("batch_check_jobs")
    .insert(job)
    .select("id")
    .maybeSingle();
  if (error) throw error;
  if (!data?.id) throw new Error("batch_check_jobs insert returned no id");
  return data;
}

async function markDispatchUncertain(client, jobId, now) {
  const { error: updateError } = await client
    .from("batch_check_jobs")
    .update({
      // 只补充“不确定”标记，不改已经被 worker 领取的 running 状态。
      // 否则 worker 已开始 provider 请求时，submit 的迟到错误回执会把
      // running 覆盖回 queued，给第二个 worker 打开重复调用窗口。
      last_error_code: "dispatch_uncertain",
      error_reason: null,
      error_message: null,
      updated_at: now().toISOString(),
    })
    .eq("id", jobId)
    .eq("status", "queued")
    .eq("attempt_count", 0);
  if (updateError) {
    logBatchCheckEvent("error", "submit_dispatch_uncertain_update_failed", {
      jobId,
      mode: "batch_check",
      error: updateError,
    });
  }
}

export async function triggerWorker(fetchImpl, jobId, workerUrl, secret) {
  const headers = {
    "Content-Type": "application/json",
    "x-studywam-worker-secret": requireWorkerSecret(secret),
  };
  let response;
  try {
    response = await fetchImpl(workerUrl, {
      method: "POST",
      headers,
      body: JSON.stringify({ jobId }),
    });
  } catch (cause) {
    // 没有收到后台函数的 HTTP 响应时不能主动 release：请求可能已经抵达后台，
    // 让 queued reservation 继续由现有的 15 分钟回收安全网处理。
    const error = new UsageHttpError(
      503,
      jobsServerCopy.batchStartFailed,
      "batch_check_enqueue_unreachable"
    );
    error.cause = cause;
    throw error;
  }
  if (!response?.ok) {
    const error = new UsageHttpError(
      502,
      jobsServerCopy.batchStartFailed,
      "batch_check_enqueue_failed"
    );
    error.workerResponseReceived = true;
    error.workerStatus = response?.status || 0;
    throw error;
  }
}

export function createBatchCheckSubmitHandler({
  getClient = getSupabaseAdminClient,
  requireUser = requireAuthenticatedUser,
  unlimitedMode = localUnlimitedModeEnabled(process.env),
  getProductMode = readProductMode,
  fetchImpl = fetch,
  workerUrl,
  workerSecret: configuredWorkerSecret = workerSecret(),
  deploymentEnv = process.env,
  deepseekApiKey = process.env.DEEPSEEK_API_KEY,
  tokenPricingForModel = (model) => resolveProviderTokenPricing("deepseek", model, process.env),
  now = () => new Date(),
  assertModeFeature = assertStudyModeFeature,
  resolveImages = async (messages, _ownerId, _client) => messages,
} = {}) {
  return async (event) => {
    if (event.httpMethod !== "POST") return json(405, { error: "Method not allowed" });

    let reservation = null;
    let client;
    let userId = "";
    let insertedJob = null;
    try {
      requireWorkerSecret(configuredWorkerSecret);
      if (!deepseekApiKey) {
        throw new UsageHttpError(503, jobsServerCopy.batchServiceUnavailable, "batch_check_provider_unavailable");
      }
      const resolvedWorkerUrl = workerUrl || `${resolveBatchCheckWorkerOrigin(
        event,
        deploymentEnv
      )}/.netlify/functions/batch-check-worker-background`;
      client = getClient();
      const user = await requireUser(event, client);
      userId = user.id;
      const body = parseBody(event);
      const subject = canonicalRequestValue(body.subject, ALL_SUBJECT_KEYS, "subject");
      const mode = canonicalRequestValue(body.mode, STUDY_MODE_KEYS, "mode");
      if (mode !== "batch_check") {
        throw new UsageHttpError(400, usageServerCopy.badMode, "invalid_mode");
      }

      const { messages, imageCount } = validateBatchCheckMessages(await resolveImages(body.messages, user.id, client));
      const latestUserText = textFromContent(
        [...messages].reverse().find((message) => message?.role === "user")?.content
      );
      if (imageCount === 0 && !latestUserText) {
        throw new UsageHttpError(
          400,
          jobsServerCopy.batchNeedsInput,
          "batch_check_input_required"
        );
      }

      const system = getStudySystemPrompt(subject, mode);
      if (!system) throw new UsageHttpError(400, usageServerCopy.badMode, "invalid_mode");
      const resolvedSystem = imageCount === 0
        ? `${system}${BATCH_CHECK_TEXT_ADDENDUM}`
        : system;
      const provider = "deepseek";
      const providerModel = DEEPSEEK_V41_FLASH_MODEL;
      let pricing;
      try {
        pricing = tokenPricingForModel(providerModel);
      } catch (pricingError) {
        throw new UsageHttpError(500, usageServerCopy.billingConfigIncomplete, "token_pricing_missing");
      }
      const productMode = unlimitedMode
        ? PRODUCT_MODES.subscriptions
        : await getProductMode(client);
      const allFreeMode = isAllFreeProductMode(productMode);
      if (!unlimitedMode) {
        // batch_check 是独立的核心 AI capability，必须在创建 token reservation
        // 之前检查；wrongBook 只负责错题本持久化等长期能力。
        await assertModeFeature(client, user.id, mode, {
          productMode,
          now: now(),
        });
      }
      const tokenBillingEnabled = !unlimitedMode && !allFreeMode;

      let usage = unlimitedMode
        ? localBatchUsage()
        : allFreeMode
          ? allFreeEntitlementResult("default")
          : null;
      let maxTokens = Math.min(BATCH_CHECK_MAX_OUTPUT_TOKENS, pricing.maxCompletionTokens || BATCH_CHECK_MAX_OUTPUT_TOKENS);

      // 收费模式才创建 token reservation。内测全免费和本地无限模式必须
      // 保持与同步 ask-claude 完全一致：后台任务不能偷偷扣用户额度。
      if (tokenBillingEnabled) {
        reservation = await reserveTokenUsage(
          client,
          user.id,
          "default",
          productMode,
          {
            messages,
            system: resolvedSystem,
            imageCount,
            maxTokens,
            pricing,
          }
        );
        usage = reservation.usage;
        maxTokens = reservation.maxTokens;
        if (maxTokens < 1) {
          throw new UsageHttpError(
            429,
            usageServerCopy.notEnoughForInput,
            "quota_exhausted"
          );
        }
      }

      const maxImagesPerTurn = usage?.maxImagesPerTurn ?? maxImagesPerTurnForPlan("max");
      if (!usage?.canUploadImages || imageCount > maxImagesPerTurn) {
        const error = !usage?.canUploadImages
          ? new UsageHttpError(403, usageServerCopy.imagesNotInPlan, "images_locked")
          : new UsageHttpError(
              400,
              usageServerCopy.tooManyImages(maxImagesPerTurn),
              "image_limit_exceeded"
            );
        if (reservation) {
          await releaseTokenUsage(client, user.id, reservation, error.reason);
          reservation.status = "released";
        }
        throw error;
      }

      const requestPayload = {
        subject,
        mode,
        // 界面语言随任务保存：后台检查时按提交时的语言写说明文字与结果汇总。
        replyLocale: localeFromHeaders(event.headers),
        provider,
        providerModel,
        messages,
        maxTokens,
        usageSnapshot: usage,
        reservationSnapshot: reservation
          ? {
              reservedCredits: reservation.reservedCredits,
              reservationKey: reservation.reservationKey,
            }
          : null,
      };
      insertedJob = await insertJob(client, {
        user_id: user.id,
        reservation_key: reservation?.reservationKey || null,
        // Separate from the ledger reservation key: this identifies one job's
        // result/finalization operation and prevents repeated completion
        // handling from becoming a second user-visible charge.
        billing_operation_id: randomUUID(),
        status: "queued",
        request_payload: requestPayload,
        created_at: now().toISOString(),
        updated_at: now().toISOString(),
        dispatch_attempt_count: 1,
        last_dispatched_at: now().toISOString(),
      });

      try {
        await triggerWorker(
          fetchImpl,
          insertedJob.id,
          resolvedWorkerUrl,
          configuredWorkerSecret
        );
      } catch (triggerError) {
        // 无论是网络错误还是非 2xx，都无法证明 worker 没有收到请求。
        // 返回同一个 jobId，让 status 端按 lease_batch_check_dispatch 安全
        // 重派发；同一 jobId 的原子 claim 会挡住重复 provider 调用。
        await markDispatchUncertain(client, insertedJob.id, now);
        logBatchCheckEvent("warn", "submit_dispatch_uncertain", {
          jobId: insertedJob.id,
          provider,
          providerModel,
          mode,
          error: triggerError,
        });
        return json(202, { jobId: insertedJob.id, status: "dispatch_uncertain" });
      }

      logBatchCheckEvent("info", "queued", {
        jobId: insertedJob.id,
        provider,
        providerModel,
        mode,
      });
      return json(200, { jobId: insertedJob.id, status: "queued" });
    } catch (error) {
      if (reservation && !insertedJob && reservation.status === "reserved") {
        try {
          await releaseTokenUsage(
            client,
            userId,
            reservation,
            error.reason || "batch_check_submit_failed"
          );
        } catch (releaseError) {
          logBatchCheckEvent("error", "submit_reservation_release_failed", {
            provider: "deepseek",
            mode: "batch_check",
            error: releaseError,
          });
        }
      }
      logBatchCheckEvent("error", "submit_failed", {
        provider: "deepseek",
        mode: "batch_check",
        error,
      });
      const publicError = publicBatchCheckError(
        error,
        jobsServerCopy.batchUnavailable
      );
      return json(publicError.statusCode, {
        error: publicError.message,
        reason: publicError.reason,
      });
    }
  };
}

export const handler = createBatchCheckSubmitHandler();
