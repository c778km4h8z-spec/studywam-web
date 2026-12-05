import { authCopy } from "../copy/auth.ts";

export type AuthFailure = { message: string; code: string; status: number | null; canVerify: boolean; needsSupport: boolean };

/** Match SDK error codes before legacy messages. Never display/log upstream
 * messages: they can contain an email address or database details. */
export function describeAuthError(error: unknown, copy = authCopy): AuthFailure {
  const source = error && typeof error === "object" ? error as Record<string, unknown> : {};
  const message = typeof source.message === "string" ? source.message : "";
  const codes: Record<string, string> = {
    invalid_credentials: copy.invalidCredentials, email_not_confirmed: copy.unconfirmed,
    user_already_exists: copy.alreadyRegistered, email_exists: copy.alreadyRegistered,
    password_mismatch: copy.passwordMismatch, invalid_otp: copy.otpInvalid,
    incomplete_otp: copy.enterSixDigits, otp_expired: copy.otpExpired,
    email_address_invalid: copy.invalidEmail, validation_failed: copy.invalidInput,
    signup_disabled: copy.signupDisabled, email_provider_disabled: copy.emailDisabled,
    provider_disabled: copy.oauthDisabled, oauth_provider_disabled: copy.oauthDisabled,
    access_denied: copy.oauthCancelled, user_cancelled: copy.oauthCancelled,
    email_address_not_authorized: copy.emailNotAuthorized,
    over_email_send_rate_limit: copy.emailRateLimited, over_request_rate_limit: copy.rateLimited,
    over_sms_send_rate_limit: copy.rateLimited, request_timeout: copy.networkFailed,
    captcha_failed: copy.captchaFailed, same_password: copy.samePassword,
    weak_password: copy.weakPassword,
  };
  let code = typeof source.code === "string" && Object.hasOwn(codes, source.code) ? source.code : "unknown_error";
  if (code === "validation_failed" && /(?:google|apple|oauth|provider).*(?:not enabled|disabled|not configured|unsupported)|(?:not enabled|disabled|not configured|unsupported).*(?:google|apple|oauth|provider)/i.test(message)) {
    code = "provider_disabled";
  }
  if (code === "unknown_error") {
    const legacy: [RegExp, string][] = [
      [/(?:google|apple|oauth|provider).*(?:not enabled|disabled|not configured|unsupported)|(?:not enabled|disabled|not configured|unsupported).*(?:google|apple|oauth|provider)/i, "provider_disabled"],
      [/access_denied|user cancel(?:led|ed)|cancel(?:led|ed) (?:the )?(?:login|sign.?in|authorization)/i, "user_cancelled"],
      [/invalid login credentials/i, "invalid_credentials"], [/email not confirmed/i, "email_not_confirmed"],
      [/user already registered/i, "user_already_exists"], [/password should be at least|weak password/i, "weak_password"],
      [/token has expired|otp.*expired/i, "otp_expired"], [/invalid.*otp|otp.*invalid|token.*invalid/i, "invalid_otp"],
      [/email address .+ is invalid|invalid email|unable to validate email/i, "email_address_invalid"],
      [/email rate limit|over_email_send_rate_limit/i, "over_email_send_rate_limit"],
      [/rate limit|too many requests/i, "over_request_rate_limit"],
      [/captcha/i, "captcha_failed"],
      [/failed to fetch|fetch failed|network/i, "request_timeout"],
      [/database error (?:saving|creating|updating)/i, "account_setup_failed"],
      [/error sending (?:confirmation|recovery)|error.*(?:email|mailer)|smtp/i, "email_send_failed"],
    ];
    code = legacy.find(([pattern]) => pattern.test(message))?.[1] || "unknown_error";
  }
  const status = typeof source.status === "number" && Number.isInteger(source.status) && source.status >= 0 && source.status <= 599 ? source.status : null;
  let text = codes[code] || (code === "account_setup_failed" ? copy.accountSetupFailed : code === "email_send_failed" ? copy.emailSendFailed : copy.serviceFailed);
  if (code === "weak_password") {
    const minimum = /at least (\d+) characters/i.exec(message);
    if (minimum && Number(minimum[1]) >= 6 && Number(minimum[1]) <= 128) text = copy.passwordMinimum(Number(minimum[1]));
  }
  return { message: text, code, status,
    canVerify: ["email_send_failed", "over_email_send_rate_limit", "email_not_confirmed"].includes(code),
    needsSupport: ["unknown_error", "account_setup_failed", "email_send_failed", "email_address_not_authorized", "signup_disabled", "email_provider_disabled", "provider_disabled", "oauth_provider_disabled"].includes(code),
  };
}

export function authFailureReference(failure: AuthFailure, operation: string, now = new Date()): string {
  const safeOperation = ["signin", "signup", "signup-otp", "resend", "forgot", "recovery", "oauth"].includes(operation) ? operation : "auth";
  return `${safeOperation} / ${failure.code} / HTTP ${failure.status ?? "?"} / ${now.toISOString()}`;
}

/** Supabase 开启邮箱验证时，已注册的邮箱再次注册不会报错、也不发邮件，只返回一个
 * identities 为空的占位用户（防止探测邮箱是否存在）。据此提示去登录，而不是停在
 * 一个永远收不到验证码的页面。 */
export function isExistingAccountSignup(data: { user?: { identities?: unknown[] | null } | null } | null | undefined): boolean {
  const identities = data?.user?.identities;
  return Array.isArray(identities) && identities.length === 0;
}
