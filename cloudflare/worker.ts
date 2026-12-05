import { withAiGateway } from "./api/ai/aiGateway.ts";
import { handleMcp } from "./api/mcp/server.ts";
import { handleOAuth } from "./api/mcp/oauth.ts";
/** Candidate Worker entry: thin HTTP, Queue, and scheduled dispatch. */
import { handleApiRequest } from "./api/router.ts";
import { isApiPath } from "./api/routes.ts";
import { handleMultiplayerSocket, MULTIPLAYER_SOCKET_PATH } from "./api/multiplayer/roomClient.ts";
import type { CloudflareEnv } from "./api/types.ts";
import { consumeAsyncJobBatch } from "./api/jobs/consumer.ts";
import { STUDY_JOBS_DEAD_LETTER_QUEUE } from "./api/jobs/constants.ts";
import { consumeDeadLetterBatch } from "./api/jobs/dead-letter-consumer.ts";
import type { AsyncJobMessage, CloudflareQueueBatch } from "./api/types.ts";
import { runCloudflareMaintenance } from "./api/jobs/scheduled.ts";
import { handleListenPaymentRequest, handleVmqHeart, handleVmqPush } from "./api/handlers/listen-payment.ts";
import { handleNotionRequest, isNotionApiPath } from "./api/handlers/notion.ts";
import { localizeResponse } from "./api/localize.ts";
import { withStaticSecurityHeaders } from "./api/securityHeaders.ts";

// vmq 监控端上报路径（App 写死 http://host + 该路径；同时兼容 vmqphp 版 /index/index/*）。
const VMQ_PUSH_PATHS = new Set([
  "/appPush",
  "/index/index/appPush",
]);
const VMQ_HEART_PATHS = new Set([
  "/appHeart",
  "/index/index/appHeart",
]);

// /api/listen-payment/* 子路径（建单/轮询/取消）：路由注册表只支持单段路由名，
// 这里在 worker 入口直接按前缀分流，handler 内再解析子路径。
function isListenPaymentApiPath(pathname: string): boolean {
  return pathname === "/api/listen-payment"
    || pathname.startsWith("/api/listen-payment/")
    || pathname === "/.netlify/functions/listen-payment"
    || pathname.startsWith("/.netlify/functions/listen-payment/");
}

export type { CloudflareEnv } from "./api/types.ts";
/** One Durable Object per multiplayer room (wrangler.jsonc durable_objects). */
export { MultiplayerRoom } from "./api/multiplayer/roomObject.ts";

const worker = {
  async fetch(request: Request, env: CloudflareEnv, context?: { waitUntil(promise: Promise<unknown>): void }): Promise<Response> {
    return withAiGateway(env, async () => {
      const { pathname } = new URL(request.url);
      if (pathname === "/mcp") return handleMcp(request, env);
      if (pathname.startsWith("/oauth/") || pathname.startsWith("/.well-known/oauth-")) return handleOAuth(request, env);
      if (VMQ_PUSH_PATHS.has(pathname)) return handleVmqPush(request, env);
      if (VMQ_HEART_PATHS.has(pathname)) return handleVmqHeart(request, env);
      if (isListenPaymentApiPath(pathname)) return localizeResponse(request, await handleListenPaymentRequest(request, env));
      if (isNotionApiPath(pathname)) return localizeResponse(request, await handleNotionRequest(request, env));
      if (pathname === MULTIPLAYER_SOCKET_PATH) return handleMultiplayerSocket(request, env);
      if (isApiPath(pathname)) return handleApiRequest(request, env, context);
      return withStaticSecurityHeaders(await env.ASSETS.fetch(request));
    });
  },
  async queue(batch: CloudflareQueueBatch<AsyncJobMessage>, env: CloudflareEnv): Promise<void> {
    if (batch.queue === STUDY_JOBS_DEAD_LETTER_QUEUE) {
      await consumeDeadLetterBatch(batch, env);
    } else {
      await withAiGateway(env, () => consumeAsyncJobBatch(batch, env));
    }
  },
  async scheduled(_controller: unknown, env: CloudflareEnv): Promise<void> {
    await withAiGateway(env, async () => {
      const summary = await runCloudflareMaintenance(env);
      // 在 Workers 日志里按 [maintenance] 查看每次运行；任何一项失败都单独标出。
      // 付款维护自己捕获子任务失败、记在 taskFailures 里，这里一并视为失败。
      const failed = Object.entries(summary).filter(([, outcome]) => {
        const value = outcome as { ok?: boolean; result?: { taskFailures?: unknown[] } };
        return !value.ok || Boolean(value.result?.taskFailures?.length);
      }).map(([name]) => name);
      if (failed.length) console.error("[maintenance] failed", { failed });
      else console.info("[maintenance] completed", { tasks: Object.keys(summary).length });
    });
  },
};

export default worker;
