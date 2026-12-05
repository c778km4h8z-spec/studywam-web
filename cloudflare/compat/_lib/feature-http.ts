import { accountServerCopy } from "../../../shared/copy/serverAccount.ts";
export type FeatureEvent = {
  httpMethod: string;
  body?: string | null;
  headers?: Record<string, string | undefined>;
};
export const reply = (statusCode: number, data: unknown) => ({
  statusCode,
  headers: {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
  },
  body: JSON.stringify(data),
});
export function reject(
  statusCode: number,
  reason: string,
  message: string,
): never {
  throw Object.assign(new Error(message), { statusCode, reason });
}
export function parseBody(event: FeatureEvent) {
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
    // 给用户的话必须笼统，但真实原因要留在函数日志里——否则线上出问题时
    // 只剩一句“服务暂不可用”，连是哪张表、哪一列出错都查不出来。
    console.error("feature_storage_error", {
      code: error.code,
      message: error.message,
      details: error.details,
      hint: error.hint,
    });
    reject(
      503,
      "feature_storage_unavailable",
      accountServerCopy.storageUpgrade,
    );
  }
  return data;
}
export function guarded(
  run: (event: FeatureEvent) => Promise<ReturnType<typeof reply>>,
) {
  return async (event: FeatureEvent) => {
    if (event.httpMethod !== "POST")
      return reply(405, { error: "Method not allowed" });
    try {
      return await run(event);
    } catch (cause) {
      const e = cause as {
        statusCode?: number;
        reason?: string;
        message?: string;
      };
      return reply(e.statusCode || 500, {
        error: e.statusCode ? e.message : accountServerCopy.serviceUnavailable,
        reason: e.reason || "internal_error",
      });
    }
  };
}
