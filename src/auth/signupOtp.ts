import { authCopy } from "../copy/auth.ts";
export const SIGNUP_OTP_LENGTH = 6;
export const SIGNUP_OTP_RESEND_SECONDS = 60;

export function normalizeSignupOtp(value: unknown): string {
  return String(value ?? "")
    .replace(/\D/g, "")
    .slice(0, SIGNUP_OTP_LENGTH);
}

export function isSignupOtpComplete(value: unknown): boolean {
  return new RegExp(`^\\d{${SIGNUP_OTP_LENGTH}}$`).test(String(value ?? ""));
}

export function signupOtpResendLabel(seconds: unknown): string {
  const remaining = Math.max(0, Number(seconds) || 0);
  return remaining > 0 ? authCopy.resendIn(remaining) : authCopy.resend;
}
