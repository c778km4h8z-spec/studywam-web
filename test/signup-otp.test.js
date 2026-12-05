import test from "node:test";
import assert from "node:assert/strict";
import {
  isSignupOtpComplete,
  normalizeSignupOtp,
  signupOtpResendLabel,
} from "../src/auth/signupOtp.ts";

test("注册验证码只保留前 6 位数字", () => {
  assert.equal(normalizeSignupOtp(" 12a-34 567 "), "123456");
  assert.equal(normalizeSignupOtp(null), "");
});

test("只有完整的 6 位数字可以提交验证", () => {
  assert.equal(isSignupOtpComplete("123456"), true);
  assert.equal(isSignupOtpComplete("12345"), false);
  assert.equal(isSignupOtpComplete("12345a"), false);
});

test("重发按钮显示冷却时间并在结束后恢复", () => {
  assert.equal(signupOtpResendLabel(60), "重新发送（60 秒）");
  assert.equal(signupOtpResendLabel(1), "重新发送（1 秒）");
  assert.equal(signupOtpResendLabel(0), "重新发送验证码");
});
