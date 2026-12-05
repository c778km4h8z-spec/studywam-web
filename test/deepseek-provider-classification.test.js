import test from "node:test";
import assert from "node:assert/strict";
import { classifyProviderFailure } from "../cloudflare/api/ai/deepseek-billing.js";

// 讲题检查的 Context Planner（P1）应该在请求发出前就避免撞到 provider 的
// 上下文上限；这里测的是那道规划万一失效时，服务端要能把这类失败和网络
// 故障/限流/图片问题分开报告，不能笼统地说成"模型服务暂时不可用"。
test("provider 报错提到上下文/token 超限时，分类为 provider_context_overflow", () => {
  assert.equal(
    classifyProviderFailure(400, "This model's maximum context length is 128000 tokens", false),
    "provider_context_overflow",
  );
  assert.equal(
    classifyProviderFailure(400, "context_length_exceeded", false),
    "provider_context_overflow",
  );
  assert.equal(
    classifyProviderFailure(400, "输入超出了模型的上下文长度限制", false),
    "provider_context_overflow",
  );
});

test("其余分类不受影响：限流、图片问题、通用错误各自归类", () => {
  assert.equal(classifyProviderFailure(429, "rate limit exceeded", false), "ai_rate_limited");
  assert.equal(classifyProviderFailure(400, "image too large", true), "image_recognition_failed");
  assert.equal(classifyProviderFailure(500, "upstream boom", false), "ai_provider_error");
});

test("provider 402 或欠费报错归类为 ai_provider_insufficient_balance", () => {
  assert.equal(classifyProviderFailure(402, "Payment Required", false), "ai_provider_insufficient_balance");
  assert.equal(classifyProviderFailure(403, "Insufficient Balance", false), "ai_provider_insufficient_balance");
  assert.equal(classifyProviderFailure(400, "账户余额不足", false), "ai_provider_insufficient_balance");
});

test("上下文超限的判定优先于带图请求的图片分类（报错明确提到 token 限制时）", () => {
  assert.equal(
    classifyProviderFailure(400, "maximum context length exceeded", true),
    "provider_context_overflow",
  );
});
