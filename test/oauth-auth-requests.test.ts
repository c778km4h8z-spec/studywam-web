import test from "node:test";
import assert from "node:assert/strict";
import { signInWithOAuthArgs } from "../src/auth/authRequests.ts";
import { authCopy } from "../src/copy/auth.ts";
import { registeredCopies } from "../shared/i18n.ts";

test("Google and Apple OAuth requests use the same redirect and have no CAPTCHA option", () => {
  const redirectTo = "https://studywam.com/study";
  for (const provider of ["google", "apple"] as const) {
    const args = signInWithOAuthArgs(provider, redirectTo);
    assert.deepEqual(args, { provider, options: { redirectTo, skipBrowserRedirect: false } });
    assert.equal("captchaToken" in args.options, false);
  }
});

test("OAuth buttons and email divider have nonempty Chinese and English copy", () => {
  const pair = registeredCopies().get("auth")!;
  for (const copy of [pair.zh, pair.en] as (typeof authCopy)[]) {
    for (const key of ["continueWithGoogle", "continueWithApple", "orUseEmail", "oauthDisabled", "oauthCancelled"] as const) {
      assert.ok(copy[key].trim(), key);
    }
  }
  assert.equal((pair.zh as typeof authCopy).continueWithGoogle, "使用 Google 登录");
  assert.equal((pair.en as typeof authCopy).continueWithGoogle, "Continue with Google");
  assert.equal((pair.zh as typeof authCopy).continueWithApple, "使用 Apple 登录");
  assert.equal((pair.en as typeof authCopy).continueWithApple, "Continue with Apple");
  assert.equal((pair.zh as typeof authCopy).orUseEmail, "或使用邮箱");
  assert.equal((pair.en as typeof authCopy).orUseEmail, "or continue with email");
});
