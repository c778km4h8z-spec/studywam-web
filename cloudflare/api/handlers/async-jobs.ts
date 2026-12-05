import { generationGate, isGeneratingAction, generationTimeoutMs } from "../generationRateLimit.ts";
import { studyAdmissionUser } from "../jobs/study-jobs.ts";
import { withRequestBodyTiming } from "../../../cloudflare/compat/_lib/study-timing.ts";
import { resolveProviderTokenPricing } from "../../../shared/providerTokenBilling.ts";
import { localUnlimitedModeEnabled } from "../../../shared/runtimeFlags.ts";
import { createStudyJobHandlers } from "../../../cloudflare/compat/_lib/study-jobs.ts";
import { createPracticeJobHandlers } from "../../../cloudflare/compat/_lib/practice-jobs.ts";
import { createCardJobHandlers } from "../../../cloudflare/compat/_lib/card-jobs.ts";
import { createBatchCheckSubmitHandler } from "../../../cloudflare/compat/batch-check-submit.js";
import { createBatchCheckStatusHandler } from "../../../cloudflare/compat/batch-check-status.js";
import { createAskClaudeHandler } from "../ai/study-answer.js";
import { callDeepSeek } from "../ai/deepseek-billing.js";
import { resolveStudyImageDrafts } from "../ai/studyImageDrafts.ts";
import { resolveAttachmentReferences } from "../ai/attachment-references.ts";
import type { CloudflareEnv } from "../types.ts";
import {
  QUEUE_RUNTIME_SECRET,
  legacyEventFromRequest,
  queueFetch,
  queueRuntimeEnv,
  queueUnavailable,
  responseFromLegacy,
  workerClient,
  workerUser,
} from "../jobs/legacy-runtime.ts";

import { jobsServerCopy } from "../../../shared/copy/serverJobs.ts";
const pricingEnv = (env: CloudflareEnv) => env as unknown as Record<string, string | undefined>;
const studyHandlers = createStudyJobHandlers as any;
const practiceHandlers = createPracticeJobHandlers as any;
const cardHandlers = createCardJobHandlers as any;
const batchSubmitHandler = createBatchCheckSubmitHandler as any;

export async function handleStudyReplySubmit(request: Request, env: CloudflareEnv): Promise<Response> {
  if (!env.STUDY_JOBS) return queueUnavailable();
  const gate = generationGate(request, true);
  if (gate.blocked) return gate.blocked;
  const runtimeEnv = queueRuntimeEnv(env);
  const handler = studyHandlers({
    getClient: () => workerClient(env),
    requireUser: gate.wrap(studyAdmissionUser(request, env)),
    resolveImages: (messages: unknown, ownerId: string, client: any) => resolveStudyImageDrafts(messages, ownerId, client, env).then(resolved => resolveAttachmentReferences(resolved, ownerId, client, env)),
    fetchImpl: queueFetch(env),
    env: runtimeEnv,
    unlimitedMode: localUnlimitedModeEnabled(env as unknown as Record<string, unknown>),
    makeAnswer: (options: Record<string, unknown> = {}) => createAskClaudeHandler({ ...options, env } as any),
  }).submit;
  return withRequestBodyTiming(request, env.STUDY_TIMING_ENABLED === "1", async body =>
    gate.finish(responseFromLegacy(await handler(await legacyEventFromRequest(request, body)))));
}

export async function handleStudyReplyStatus(request: Request, env: CloudflareEnv): Promise<Response> {
  const runtimeEnv = queueRuntimeEnv(env);
  const handler = studyHandlers({
    getClient: () => workerClient(env),
    requireUser: workerUser(request, env),
    fetchImpl: queueFetch(env),
    env: runtimeEnv,
    unlimitedMode: localUnlimitedModeEnabled(env as unknown as Record<string, unknown>),
    makeAnswer: (options: Record<string, unknown> = {}) => createAskClaudeHandler({ ...options, env } as any),
  }).status;
  return responseFromLegacy(await handler(await legacyEventFromRequest(request)));
}

export async function handleStudyReplyCancel(request: Request, env: CloudflareEnv): Promise<Response> {
  const handler = studyHandlers({
    getClient: () => workerClient(env), requireUser: workerUser(request, env),
    env: queueRuntimeEnv(env),
  }).cancel;
  return responseFromLegacy(await handler(await legacyEventFromRequest(request)));
}

export async function handleStudyReplyStream(request: Request, env: CloudflareEnv, context?: { waitUntil(promise: Promise<unknown>): void }): Promise<Response> {
  const handler = studyHandlers({
    getClient: () => workerClient(env), requireUser: studyAdmissionUser(request, env),
    fetchImpl: queueFetch(env), env: queueRuntimeEnv(env),
    // Dispatch fetch is a Queue binding adapter. Provider fetch is real HTTP.
    makeAnswer: (options: Record<string, unknown> = {}) => createAskClaudeHandler({ ...options, env, fetchImpl: fetch } as any),
  }).stream;
  return responseFromLegacy(await handler({ ...await legacyEventFromRequest(request), signal: request.signal,
    trackExecution: context ? (promise: Promise<void>) => context.waitUntil(promise) : undefined }));
}

export async function handleBatchCheckSubmit(request: Request, env: CloudflareEnv): Promise<Response> {
  if (!env.STUDY_JOBS) return queueUnavailable();
  const gate = generationGate(request, true);
  if (gate.blocked) return gate.blocked;
  const handler = batchSubmitHandler({
    getClient: () => workerClient(env),
    requireUser: gate.wrap(workerUser(request, env)),
    unlimitedMode: localUnlimitedModeEnabled(env as unknown as Record<string, unknown>),
    fetchImpl: queueFetch(env),
    workerUrl: "https://cloudflare-queue.invalid/batch-check-worker-background",
    workerSecret: QUEUE_RUNTIME_SECRET,
    deploymentEnv: queueRuntimeEnv(env),
    resolveImages: (messages: unknown, ownerId: string, client: any) => resolveStudyImageDrafts(messages, ownerId, client, env),
    deepseekApiKey: env.DEEPSEEK_API_KEY,
    tokenPricingForModel: (model: string) => resolveProviderTokenPricing("deepseek", model, pricingEnv(env)),
  });
  return gate.finish(responseFromLegacy(await handler(await legacyEventFromRequest(request))));
}

export async function handleBatchCheckStatus(request: Request, env: CloudflareEnv): Promise<Response> {
  const handler = createBatchCheckStatusHandler({
    getClient: () => workerClient(env),
    requireUser: workerUser(request, env),
    fetchImpl: queueFetch(env),
    deploymentEnv: queueRuntimeEnv(env),
    workerSecret: QUEUE_RUNTIME_SECRET,
  });
  return responseFromLegacy(await handler(await legacyEventFromRequest(request)));
}

function deepSeekGenerate(env: CloudflareEnv) {
  return (messages: unknown[], system: string, options: Record<string, unknown> = {}) =>
    callDeepSeek(messages, system, {
      ...options,
      timeoutMs: generationTimeoutMs(options.timeoutMs),
      apiKey: env.DEEPSEEK_API_KEY,
    });
}

export async function handlePracticeGeneration(request: Request, env: CloudflareEnv): Promise<Response> {
  if (!env.STUDY_JOBS) return queueUnavailable();
  const gate = generationGate(request, await isGeneratingAction(request, ["submit", "replace"]));
  if (gate.blocked) return gate.blocked;
  const handler = practiceHandlers({
    getClient: () => workerClient(env),
    requireUser: gate.wrap(workerUser(request, env)),
    fetchImpl: queueFetch(env),
    env: queueRuntimeEnv(env),
    generate: deepSeekGenerate(env),
  }).api;
  return gate.finish(responseFromLegacy(await handler(await legacyEventFromRequest(request))));
}

export async function handleCardGeneration(request: Request, env: CloudflareEnv): Promise<Response> {
  if (!env.STUDY_JOBS) return queueUnavailable();
  const gate = generationGate(request, await isGeneratingAction(request, ["submit", "regenerate"]));
  if (gate.blocked) return gate.blocked;
  const handler = cardHandlers({
    getClient: () => workerClient(env),
    requireUser: gate.wrap(workerUser(request, env)),
    fetchImpl: queueFetch(env),
    env: queueRuntimeEnv(env),
    generate: deepSeekGenerate(env),
  }).api;
  return gate.finish(responseFromLegacy(await handler(await legacyEventFromRequest(request))));
}

export function handleQueueOnlyEndpoint(): Response {
  return new Response(JSON.stringify({
    reason: "queue_consumer_only",
    error: jobsServerCopy.queueOnly,
  }), {
    status: 404,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
    },
  });
}
