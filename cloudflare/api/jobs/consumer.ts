import { generationTimeoutMs } from "../generationRateLimit.ts";
import { notifyRoomAiFinished, validRoomAiTarget } from "../multiplayer/roomAiNotification.ts";
import { runMemoryReview } from "../memory/reviewJob.ts";
import { resolveProviderTokenPricing } from "../../../shared/providerTokenBilling.ts";
import { readQwenConfig } from "../../../shared/qwen.ts";
import { createStudyJobHandlers } from "../../../cloudflare/compat/_lib/study-jobs.ts";
import { createPracticeJobHandlers } from "../../../cloudflare/compat/_lib/practice-jobs.ts";
import { createCardJobHandlers } from "../../../cloudflare/compat/_lib/card-jobs.ts";
import { createBatchCheckWorkerHandler } from "../../../cloudflare/compat/batch-check-worker-background.js";
import { createAskClaudeHandler } from "../ai/study-answer.js";
import { callDeepSeek, callQwen } from "../ai/deepseek-billing.js";
import { runMaterialRecognitionPage } from "../notebookStudy/recognitionEngine.ts";
import { runTeammateRoundStep } from "../teammates/roundService.ts";
import { runHistoryReindex } from "../history/reindex.ts";
import { invokeBatchCheckFirstPass } from "./batchCheckModel.ts";
import type {
  AsyncJobMessage,
  CloudflareEnv,
  CloudflareQueueBatch,
  CloudflareQueueMessage,
} from "../types.ts";
import {
  QUEUE_RUNTIME_SECRET,
  queueRuntimeEnv,
  workerClient,
} from "./legacy-runtime.ts";

type LegacyResponse = { statusCode?: number; body?: string };
type ConsumerOptions = {
  review?: typeof runMemoryReview;
  notifyRoom?: typeof notifyRoomAiFinished;
  run?: (message: AsyncJobMessage, env: CloudflareEnv) => Promise<LegacyResponse>;
};

const studyHandlers = createStudyJobHandlers as any;
const practiceHandlers = createPracticeJobHandlers as any;
const cardHandlers = createCardJobHandlers as any;
const batchWorkerHandler = createBatchCheckWorkerHandler as any;
const invokeQwen = callQwen as any;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function validMessage(message: unknown): message is AsyncJobMessage {
  if (!message || typeof message !== "object") return false;
  const value = message as Record<string, unknown>;
  if (value.family === "memory_review") {
    return typeof value.ownerId === "string" && UUID.test(value.ownerId) && typeof value.token === "string" && UUID.test(value.token)
      && typeof value.conversationId === "string" && value.conversationId.length > 0 && value.conversationId.length <= 256
      && Object.keys(value).every(key => ["family", "ownerId", "conversationId", "token"].includes(key));
  }
  if (value.family === "notebook_material_recognition") {
    return typeof value.jobId === "string" && UUID.test(value.jobId)
      && Object.keys(value).every((key) => key === "family" || key === "jobId");
  }
  if (value.family === "teammate_round") {
    return typeof value.ownerId === "string" && UUID.test(value.ownerId) && typeof value.roundId === "string" && UUID.test(value.roundId)
      && Object.keys(value).every((key) => ["family", "ownerId", "roundId"].includes(key));
  }
  if (value.family === "history_reindex") {
    return typeof value.userId === "string" && UUID.test(value.userId) && typeof value.conversationId === "string"
      && value.conversationId.length > 0 && value.conversationId.length <= 200
      && typeof value.revision === "number" && Number.isSafeInteger(value.revision) && value.revision >= 0
      && Object.keys(value).every((key) => ["family", "userId", "conversationId", "revision"].includes(key));
  }
  if (value.family === "study_reply" || value.family === "batch_check") {
    return typeof value.jobId === "string" && UUID.test(value.jobId)
      && (value.roomNotification === undefined || value.family === "study_reply" && validRoomAiTarget(value.roomNotification));
  }
  if (value.family === "practice_generation" || value.family === "card_generation") {
    const ids = [value.jobId, value.replacementId].filter(Boolean);
    return ids.length === 1 && typeof ids[0] === "string" && UUID.test(ids[0]);
  }
  return false;
}

function workerEvent(message: Exclude<AsyncJobMessage, { family: "teammate_round" | "memory_review" | "history_reindex" }>) {
  const body = "replacementId" in message && message.replacementId
    ? { replacementId: message.replacementId }
    : { jobId: message.jobId };
  const headerName = message.family === "batch_check"
    ? "x-studywam-worker-secret"
    : message.family === "practice_generation"
      ? "x-practice-worker-secret"
      : message.family === "card_generation"
        ? "x-card-worker-secret"
        : "x-study-worker-secret";
  return {
    httpMethod: "POST",
    headers: { [headerName]: QUEUE_RUNTIME_SECRET },
    body: JSON.stringify(body),
  };
}

function deepSeekGenerate(env: CloudflareEnv) {
  return (messages: unknown[], system: string, options: Record<string, unknown> = {}) =>
    callDeepSeek(messages, system, { ...options, timeoutMs: generationTimeoutMs(options.timeoutMs), apiKey: env.DEEPSEEK_API_KEY });
}

async function runJob(message: AsyncJobMessage, env: CloudflareEnv): Promise<LegacyResponse> {
  if (message.family === "memory_review") {
    await runMemoryReview(message, env);
    return { statusCode: 200 };
  }
  if (message.family === "teammate_round") {
    await runTeammateRoundStep(env, message.ownerId, message.roundId);
    return { statusCode: 200 };
  }
  if (message.family === "history_reindex") {
    await runHistoryReindex(env, message, { client: () => workerClient(env) });
    return { statusCode: 200 };
  }
  if (message.family === "notebook_material_recognition") {
    return runMaterialRecognitionPage(workerClient(env), env, message.jobId);
  }
  const event = workerEvent(message);
  const getClient = () => workerClient(env);
  if (message.family === "study_reply") {
    return studyHandlers({
      getClient,
      env: queueRuntimeEnv(env),
      makeAnswer: (options: Record<string, unknown> = {}) => createAskClaudeHandler({ ...options, env } as any),
    }).worker(event);
  }
  if (message.family === "batch_check") {
    const qwen = readQwenConfig(env as unknown as Record<string, unknown>);
    return batchWorkerHandler({
      getClient,
      expectedWorkerSecret: QUEUE_RUNTIME_SECRET,
      tokenPricingForModel: (model: string, provider = "deepseek") =>
        resolveProviderTokenPricing(provider, model, env as unknown as Record<string, string | undefined>),
      callModel: (messages: unknown[], system: string, options: Record<string, unknown>) =>
        String(options.model || "").startsWith("qwen")
          ? invokeQwen(messages, system, {
              ...options,
              apiKey: qwen.apiKey,
              baseUrl: qwen.baseUrl,
              model: String(options.model || qwen.model),
            })
          : invokeBatchCheckFirstPass(
              callDeepSeek as any,
              messages,
              system,
              options,
              env,
            ),
    })(event);
  }
  if (message.family === "practice_generation") {
    return practiceHandlers({
      getClient,
      env: queueRuntimeEnv(env),
      generate: deepSeekGenerate(env),
    }).worker(event);
  }
  return cardHandlers({
    getClient,
    env: queueRuntimeEnv(env),
    generate: deepSeekGenerate(env),
  }).worker(event);
}

function shouldRetry(result: LegacyResponse): boolean {
  if ((result.statusCode || 500) >= 500) return true;
  try {
    const body = JSON.parse(result.body || "{}") as Record<string, unknown>;
    return body.status === "finalization_pending";
  } catch {
    return false;
  }
}

export async function consumeAsyncJobMessage(
  message: CloudflareQueueMessage<AsyncJobMessage>,
  env: CloudflareEnv,
  options: ConsumerOptions = {},
): Promise<void> {
  if (!validMessage(message.body)) {
    message.ack();
    return;
  }
  try {
    if (message.body.family === "memory_review" && !options.run) {
      const result = await (options.review || runMemoryReview)(message.body, env);
      if (result.delaySeconds) {
        // A fresh delayed delivery does not exhaust queue max_retries during idle/budget waits.
        await env.STUDY_JOBS!.send(message.body, { delaySeconds: result.delaySeconds });
        message.ack();
      }
      else message.ack();
      return;
    }
    const result = await (options.run || runJob)(message.body, env);
    // Claiming an already terminal study task returns ignored: inline already read its status, so the delayed backup
    // has no new result to project. A notification lost by the actual executor remains covered by room recovery.
    const ignoredStudyReply = message.body.family === "study_reply"
      && (() => { try { return JSON.parse(result.body || "{}").status === "ignored"; } catch { return false; } })();
    if (message.body.family === "study_reply" && message.body.roomNotification && !ignoredStudyReply) {
      // A lost wake-up is covered by the room's bounded recovery; it must not rerun a finished model call.
      try { await (options.notifyRoom || notifyRoomAiFinished)(env, message.body.jobId, message.body.roomNotification); }
      catch { console.error("[multiplayer] task_notification_failed"); }
    }
    if (shouldRetry(result)) message.retry({ delaySeconds: 30 });
    else message.ack();
  } catch {
    message.retry({ delaySeconds: 30 });
  }
}

export async function consumeAsyncJobBatch(
  batch: CloudflareQueueBatch<AsyncJobMessage>,
  env: CloudflareEnv,
  options: ConsumerOptions = {},
): Promise<void> {
  await Promise.all(batch.messages.map((message) => consumeAsyncJobMessage(message, env, options)));
}
