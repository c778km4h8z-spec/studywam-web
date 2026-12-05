import test from "node:test";
import assert from "node:assert/strict";
import { resendSignupArgs, resetPasswordArgs, signInArgs, signUpArgs } from "../src/auth/authRequests.ts";
import { CaptchaSlot, isTurnstileConfigured, turnstileSiteKey, withCaptcha } from "../src/auth/turnstile.ts";
import { describeAuthError } from "../src/auth/authErrors.ts";
import { authCopy } from "../src/copy/auth.ts";

const calls = (token: string | null, configured: boolean) => [
  signInArgs("a@example.invalid", "pw", token, configured),
  signUpArgs("a@example.invalid", "pw", "https://app.invalid", { locale: "zh" }, token, configured).options,
  resetPasswordArgs("https://app.invalid", token, configured),
  resendSignupArgs("a@example.invalid", "https://app.invalid", token, configured).options,
];

test("without a site key nothing changes: no captchaToken on any call", () => {
  assert.equal(turnstileSiteKey({}), ""); assert.equal(turnstileSiteKey(undefined), "");
  assert.equal(isTurnstileConfigured, false, "Tests and local builds run without VITE_TURNSTILE_SITE_KEY");
  assert.deepEqual(signInArgs("a@example.invalid", "pw", "token", false), { email: "a@example.invalid", password: "pw" }, "Sign-in is exactly as before");
  for (const args of calls("token", false)) assert.equal("captchaToken" in args, false);
  assert.deepEqual(signUpArgs("a@example.invalid", "pw", "https://app.invalid", { locale: "zh" }, null, false),
    { email: "a@example.invalid", password: "pw", options: { emailRedirectTo: "https://app.invalid", data: { locale: "zh" } } });
  assert.deepEqual(resendSignupArgs("a@example.invalid", "https://app.invalid", null, false), { type: "signup", email: "a@example.invalid", options: { emailRedirectTo: "https://app.invalid" } });
});

test("with a site key all four protected calls carry the token; verifyOtp and updateUser are not among them", () => {
  assert.equal(turnstileSiteKey({ VITE_TURNSTILE_SITE_KEY: " 1x00000000000000000000AA " }), "1x00000000000000000000AA");
  const [signIn, signUp, reset, resend] = calls("tok-1", true);
  assert.deepEqual(signIn, { email: "a@example.invalid", password: "pw", options: { captchaToken: "tok-1" } });
  assert.deepEqual(signUp, { emailRedirectTo: "https://app.invalid", data: { locale: "zh" }, captchaToken: "tok-1" });
  assert.deepEqual(reset, { redirectTo: "https://app.invalid", captchaToken: "tok-1" });
  assert.deepEqual(resend, { emailRedirectTo: "https://app.invalid", captchaToken: "tok-1" });
  assert.deepEqual(withCaptcha({ x: 1 }, null, true), { x: 1 }, "No token, nothing added");
});

test("a build pointed at production Supabase always has the public site key, even without the build variable", () => {
  assert.equal(turnstileSiteKey({ VITE_SUPABASE_URL: "https://wmsabxokdcmjahqxmbar.supabase.co" }), "0x4AAAAAAFY7qypBut4-LMW9");
  assert.equal(turnstileSiteKey({ VITE_SUPABASE_URL: " https://wmsabxokdcmjahqxmbar.supabase.co/ " }), "0x4AAAAAAFY7qypBut4-LMW9");
  assert.equal(turnstileSiteKey({ VITE_SUPABASE_URL: "https://wmsabxokdcmjahqxmbar.supabase.co", VITE_TURNSTILE_SITE_KEY: "1x00000000000000000000AA" }), "1x00000000000000000000AA", "The build variable wins");
  assert.equal(turnstileSiteKey({ VITE_SUPABASE_URL: "https://other-project.supabase.co" }), "", "Other projects stay unconfigured");
});

test("a token is single-use: taking it clears it until the widget issues a new one", () => {
  const slot = new CaptchaSlot();
  assert.equal(slot.ready, false); assert.equal(slot.take(), null);
  slot.set("tok-1");
  assert.equal(slot.ready, true); assert.equal(slot.take(), "tok-1");
  assert.equal(slot.ready, false); assert.equal(slot.take(), null, "Cleared after a request");
  slot.set("tok-2"); slot.set(null);
  assert.equal(slot.ready, false, "An expired token is dropped");
});

test("a failed security check shows the captcha message, by code or by Supabase's message", () => {
  assert.equal(describeAuthError({ code: "captcha_failed" }).message, authCopy.captchaFailed);
  assert.equal(describeAuthError({ message: "captcha verification process failed" }).message, authCopy.captchaFailed);
  for (const key of ["captchaPending", "captchaExpired", "captchaLoadFailed", "captchaLabel"] as const) assert.ok(authCopy[key].trim(), key);
});
