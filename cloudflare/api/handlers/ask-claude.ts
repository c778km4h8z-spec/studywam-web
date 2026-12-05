import { generationGate } from "../generationRateLimit.ts";
import { localUnlimitedModeEnabled } from "../../../shared/runtimeFlags.ts";
import { withRequestBodyTiming } from "../../../cloudflare/compat/_lib/study-timing.ts";
import { createAskClaudeHandler } from "../ai/study-answer.js";
import { createWorkerSupabaseClient, requireVerifiedUser, requireVerifiedIdentity, CloudflareApiError } from "../supabase.ts";
import { methodNotAllowed } from "../responses.ts";
import type { CloudflareEnv } from "../types.ts";
import type { SupabaseClient, User } from "@supabase/supabase-js";
import { ASK_REQUEST_MAX_BYTES, readBoundedRequestBody, RequestBodyTooLargeError, requestBodyTooLargeResponse } from "../requestBody.ts";

export interface AskClaudeOptions {
  getClient?: (env: CloudflareEnv) => SupabaseClient;
  requireUser?: (request: Request, client: SupabaseClient) => Promise<User>;
  fetchImpl?: typeof fetch;
}

export function createAskClaudeRequestHandler(options: AskClaudeOptions = {}) {
  return async (request: Request, env: CloudflareEnv): Promise<Response> => {
    if (request.method !== "POST") return methodNotAllowed(["POST"]);
    const gate = generationGate(request);
    if (gate.blocked) return gate.blocked;
    const answer = createAskClaudeHandler({
      env,
      getClient: () => (options.getClient || createWorkerSupabaseClient)(env),
      requireUser: gate.wrap(async (_event: unknown, client: SupabaseClient) => {
        try { return await (options.requireUser || (env.STUDY_ADMISSION_RPC === "1" && !localUnlimitedModeEnabled({ UNLIMITED_MODE: env.UNLIMITED_MODE, CONTEXT: env.CONTEXT }) ? requireVerifiedIdentity : requireVerifiedUser))(request, client, env); }
        catch (error) {
          if (error instanceof CloudflareApiError) Object.assign(error, { statusCode: error.status });
          throw error;
        }
      }),
      fetchImpl: options.fetchImpl || fetch,
      // 非流式的工具回合（搜索 / 记忆）要跟着浏览器断开一起取消；后台任务不经过这里。
      requestSignal: request.signal,
    });
    try {
      return await withRequestBodyTiming(request, env.STUDY_TIMING_ENABLED === "1", async body => {
        const result = await answer({ httpMethod: request.method, headers: Object.fromEntries(request.headers), body, signal: request.signal });
        return gate.finish(new Response(result.body, { status: result.statusCode, headers: "headers" in result ? result.headers : undefined }));
      }, req => readBoundedRequestBody(req, ASK_REQUEST_MAX_BYTES));
    } catch (error) {
      if (error instanceof RequestBodyTooLargeError) return requestBodyTooLargeResponse(request);
      throw error;
    }
  };
}
export const handleAskClaudeRequest = createAskClaudeRequestHandler();
