import { createAppSettingsHandler } from "../../../cloudflare/compat/app-settings.ts";
import { createManualPaymentHandler } from "../../../cloudflare/compat/manual-payment.js";
import { createSupabasePaymentRepository } from "../../../cloudflare/compat/_lib/payment-repository.js";
import type { CloudflareEnv } from "../types.ts";
import { createR2PaymentProofStorage, requirePaymentTokenSecret } from "../storage/payment-proof-storage.ts";
import {
  legacyEventFromRequest,
  responseFromLegacy,
  workerAdmin,
  workerClient,
  workerUser,
} from "../jobs/legacy-runtime.ts";
import { PAYMENT_REQUEST_MAX_BYTES, SMALL_REQUEST_MAX_BYTES, readBoundedRequestBody, RequestBodyTooLargeError, requestBodyTooLargeResponse } from "../requestBody.ts";

const appSettingsHandler = createAppSettingsHandler as any;
const manualPaymentHandler = createManualPaymentHandler as any;

export function createAppSettingsRequestHandler(overrides: Record<string, unknown> = {}) {
  return async (request: Request, env: CloudflareEnv): Promise<Response> => {
    const handler = appSettingsHandler({
      getClient: () => workerClient(env),
      requireAdmin: workerAdmin(request),
      ...overrides,
    });
    try {
      const body = ["GET", "HEAD"].includes(request.method) ? undefined : await readBoundedRequestBody(request, SMALL_REQUEST_MAX_BYTES);
      return responseFromLegacy(await handler(await legacyEventFromRequest(request, body)));
    } catch (error) {
      if (error instanceof RequestBodyTooLargeError) return requestBodyTooLargeResponse(request);
      throw error;
    }
  };
}

export function createManualPaymentRequestHandler(overrides: Record<string, unknown> = {}) {
  return async (request: Request, env: CloudflareEnv): Promise<Response> => {
    const handler = manualPaymentHandler({
      getClient: () => workerClient(env),
      getRepository: (client: any) => createSupabasePaymentRepository(
        client,
        { proofStorage: createR2PaymentProofStorage(env, client) },
      ),
      requireUser: workerUser(request),
      requireAdmin: workerAdmin(request),
      getPaymentAmountCents: () => env.PAYMENT_AMOUNT_CENTS || "",
      // 缺失时在兼容层读取前就抛出 503，不再回退到其他密钥。
      getClaimSecret: () => requirePaymentTokenSecret(env, "billing-admin.getClaimSecret"),
      ...overrides,
    });
    try {
      const body = ["GET", "HEAD"].includes(request.method) ? undefined : await readBoundedRequestBody(request, PAYMENT_REQUEST_MAX_BYTES);
      return responseFromLegacy(await handler(await legacyEventFromRequest(request, body)));
    } catch (error) {
      if (error instanceof RequestBodyTooLargeError) return requestBodyTooLargeResponse(request);
      throw error;
    }
  };
}

export const handleAppSettingsRequest = createAppSettingsRequestHandler();
export const handleManualPaymentRequest = createManualPaymentRequestHandler();
