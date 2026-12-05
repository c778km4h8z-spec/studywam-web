import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { accountLocaleUpdate } from "../src/i18n/accountLocale.ts";

test("账号资料里的语言与界面不同时才写入", () => {
  assert.deepEqual(accountLocaleUpdate({}, "en"), { locale: "en" });
  assert.deepEqual(accountLocaleUpdate({ locale: "zh", learning_stage: "high" }, "en"), { locale: "en" });
  assert.equal(accountLocaleUpdate({ locale: "en" }, "en"), null);
  assert.deepEqual(accountLocaleUpdate(null, "zh"), { locale: "zh" });
});

test("注册时把界面语言写进账号资料，邮件模板按它选语言", () => {
  const source = readFileSync(new URL("../src/auth/AuthScreen.tsx", import.meta.url), "utf8");
  // signUpArgs puts this object under options.data (test/turnstile.test.ts).
  assert.match(source, /signUpArgs\([^;]*\{ \[ACCOUNT_LOCALE_KEY\]: getLocale\(\) \}/);
  const templates = readFileSync(new URL("../docs/SUPABASE_EMAIL_TEMPLATES.md", import.meta.url), "utf8");
  assert.match(templates, /\{\{ if eq \.Data\.locale "en" \}\}/);
  assert.match(templates, /\{\{ \.Token \}\}/);
  assert.match(templates, /\{\{ \.ConfirmationURL \}\}/);
});
