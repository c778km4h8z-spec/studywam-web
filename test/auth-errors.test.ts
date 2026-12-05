import test from "node:test";
import assert from "node:assert/strict";
import { describeAuthError, authFailureReference, isExistingAccountSignup } from "../src/auth/authErrors.ts";
import { authCopy } from "../src/copy/auth.ts";
import { registeredCopies } from "../shared/i18n.ts";

test("auth errors use stable codes in both languages, including local validation", () => {
  const pair = registeredCopies().get("auth")!;
  for (const copy of [pair.zh, pair.en] as (typeof authCopy)[]) {
    for (const [code, expected] of [
      ["password_mismatch", copy.passwordMismatch], ["incomplete_otp", copy.enterSixDigits],
      ["weak_password", copy.weakPassword], ["email_address_invalid", copy.invalidEmail],
      ["email_address_not_authorized", copy.emailNotAuthorized], ["signup_disabled", copy.signupDisabled],
      ["over_email_send_rate_limit", copy.emailRateLimited], ["captcha_failed", copy.captchaFailed],
    ]) {
      const error = describeAuthError({ code, message: "An upstream message that must not be shown" }, copy);
      assert.equal(error.message, expected);
      assert.equal(error.code, code);
    }
    assert.equal(describeAuthError({ code: "weak_password", message: "Password should be at least 12 characters." }, copy).message, copy.passwordMinimum(12));
  }
});

test("signup email failures allow an already received OTP, database errors require support", () => {
  for (const error of [{ code: "over_email_send_rate_limit" }, { message: "Error sending confirmation email" }]) {
    assert.equal(describeAuthError(error).canVerify, true);
  }
  const failure = describeAuthError({ code: "unexpected_failure", status: 500, message: "Database error saving new user" });
  assert.equal(failure.message, authCopy.accountSetupFailed);
  assert.equal(failure.needsSupport, true);
  assert.equal(failure.canVerify, false);
});

test("auth diagnostics contain no raw server message, email, password or arbitrary error code", () => {
  const failure = describeAuthError({ status: 500, code: "secret-email@example.invalid", message: "password=private-value email=secret-email@example.invalid" });
  const reference = authFailureReference(failure, "signup", new Date("2026-09-28T00:00:00Z"));
  assert.equal(reference, "signup / unknown_error / HTTP 500 / 2026-09-28T00:00:00.000Z");
  assert.doesNotMatch(JSON.stringify(failure) + reference, /private-value|secret-email/);
  assert.equal(describeAuthError(new TypeError("Failed to fetch")).message, authCopy.networkFailed);
});

test("已注册邮箱再次注册：identities 为空的占位用户识别为已注册，其他情况不误判", () => {
  assert.equal(isExistingAccountSignup({ user: { identities: [] } }), true);
  assert.equal(isExistingAccountSignup({ user: { identities: [{ id: "email" }] } }), false);
  assert.equal(isExistingAccountSignup({ user: { identities: null } }), false);
  assert.equal(isExistingAccountSignup({ user: null }), false);
  assert.equal(isExistingAccountSignup(undefined), false);
  const failure = describeAuthError({ code: "user_already_exists" });
  assert.equal(failure.code, "user_already_exists");
  assert.equal(failure.needsSupport, false);
  assert.equal(failure.canVerify, false);
});

test("OAuth provider configuration and cancellation errors use safe copy in both languages", () => {
  const pair = registeredCopies().get("auth")!;
  for (const copy of [pair.zh, pair.en] as (typeof authCopy)[]) {
    for (const error of [
      { code: "provider_disabled", message: "Private provider error" },
      { code: "validation_failed", message: "Unsupported provider: google; private@email.invalid" },
      { code: "validation_failed", message: "Unsupported provider: provider is not enabled" },
      { message: "Apple provider is not enabled; private@email.invalid" },
    ]) {
      const failure = describeAuthError(error, copy);
      assert.equal(failure.message, copy.oauthDisabled);
      assert.equal(failure.needsSupport, true);
      assert.doesNotMatch(JSON.stringify(failure), /private/);
    }
    for (const error of [{ code: "access_denied" }, { code: "user_cancelled" }, { message: "User cancelled the login" }]) {
      const failure = describeAuthError(error, copy);
      assert.equal(failure.message, copy.oauthCancelled);
      assert.equal(failure.needsSupport, false);
    }
    assert.equal(describeAuthError({ code: "validation_failed", message: "Email is invalid" }, copy).message, copy.invalidInput);
    assert.equal(describeAuthError({ message: "Unrecognized provider response with private@email.invalid" }, copy).message, copy.serviceFailed);
  }
  const failure = describeAuthError({ code: "provider_disabled", message: "private@email.invalid", status: 400 });
  assert.equal(authFailureReference(failure, "oauth", new Date("2026-09-28T00:00:00Z")), "oauth / provider_disabled / HTTP 400 / 2026-09-28T00:00:00.000Z");
});
