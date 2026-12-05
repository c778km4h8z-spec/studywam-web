import { CloudflareApiError } from "./supabase.ts";
import { jsonResponse } from "./responses.ts";
import { accountServerCopy } from "../../shared/copy/serverAccount.ts";
export function reject(
  statusCode: number,
  reason: string,
  message: string,
): never {
  throw Object.assign(new Error(message), { statusCode, reason });
}
export async function parseBody(request: Request) {
  const event = { body: await request.text() };
  if ((event.body?.length || 0) > 5_500_000)
    reject(413, "payload_too_large", accountServerCopy.payloadTooLarge);
  try {
    const b = JSON.parse(event.body || "{}");
    if (b && typeof b === "object" && !Array.isArray(b)) return b;
  } catch {}
  return reject(400, "invalid_request", accountServerCopy.requestFormatInvalid);
}
export const validUuid = (v: unknown): v is string =>
  typeof v === "string" &&
  /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(v);
export function checked<T>({ data, error }: { data: T; error: any }): T {
  if (error) {
    const messages: Record<string, string> = {
      gift_plan_adjustment_pending: accountServerCopy.giftPlanLocked,
      account_banned: accountServerCopy.banned,
      admin_protected: accountServerCopy.cannotBanAdmin,
      paid_required: accountServerCopy.cardsPaidRequired,
      quota_exhausted: accountServerCopy.quotaTooLow,
      job_busy: accountServerCopy.cardJobRunning,
      account_not_found: accountServerCopy.accountNotFound,
    };
    const reason = String(error.message || "");
    const feedbackLimit = /^feedback_limit:(\d+)$/.exec(reason);
    if (feedbackLimit) {
      const seconds = Math.max(1, Number(feedbackLimit[1]));
      const hours = Math.floor(seconds / 3600);
      const minutes = Math.ceil((seconds % 3600) / 60);
      reject(
        429,
        "feedback_limit",
        accountServerCopy.feedbackLimit(hours, minutes),
      );
    }
    if (messages[reason])
      reject(reason === "feedback_limit" ? 429 : 403, reason, messages[reason]);
    reject(
      503,
      "feature_storage_unavailable",
      accountServerCopy.storageUpgrade,
    );
  }
  return data;
}

export function featureErrorResponse(cause: unknown): Response {
  const e = cause as { statusCode?: number; reason?: string; message?: string };
  const status = cause instanceof CloudflareApiError ? cause.status : e.statusCode || 500;
  return jsonResponse({
    error: status !== 500 ? e.message : accountServerCopy.serviceUnavailable,
    reason: e.reason || "internal_error",
  }, status, { "Content-Type": "application/json; charset=utf-8" });
}
export const reply = (status: number, body: unknown) => jsonResponse(body, status, {
  "Content-Type": "application/json; charset=utf-8",
});
