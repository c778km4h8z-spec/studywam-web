// compat 适配层（docs/HARNESS_PLAN.md 第 4 批、AGENTS.md「模块边界」D1）。
//
// compat 的答案处理器、模型调用和消息校验只是原生实现加旧协议默认值。这里固定三件事：
// 转出的是同一份实现；调用方没有显式传入时从 process.env 取凭证和配置；适配层不再长出自己的逻辑。
// 全部离线：模型请求由本地替身接住，不读真实凭证。
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import * as compatBilling from "../cloudflare/compat/_lib/deepseek-billing.js";
import * as nativeBilling from "../cloudflare/api/ai/deepseek-billing.js";
import * as compatRequest from "../cloudflare/compat/_lib/study-request.js";
import * as nativeRequest from "../cloudflare/api/ai/study-request.js";
import * as compatAnswer from "../cloudflare/compat/ask-claude.js";
import * as nativeAnswer from "../cloudflare/api/ai/study-answer.js";
import { LOCALE_HEADER } from "../shared/i18n.ts";

/** compat 只在这两个函数上加了 process.env 默认值，其余全部原样转出。 */
const ENV_DEFAULTED = new Set(["callDeepSeek", "callQwen"]);
const usage = { prompt_tokens: 4, completion_tokens: 2 };

function withEnv<T>(values: Record<string, string | undefined>, run: () => Promise<T>): Promise<T> {
  const previous = Object.fromEntries(Object.keys(values).map(key => [key, process.env[key]]));
  for (const [key, value] of Object.entries(values)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  return run().finally(() => {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
}

function providerDouble(seen: Array<{ url: string; authorization: string | null; body: any }>) {
  return async (url: RequestInfo | URL, init?: RequestInit) => {
    seen.push({ url: String(url), authorization: new Headers(init?.headers).get("authorization"), body: JSON.parse(String(init?.body)) });
    return Response.json({ id: "compat-adapter-provider", choices: [{ message: { content: "Inspect the point." }, finish_reason: "stop" }], usage });
  };
}

test("compat billing and request modules re-export the single native implementation", () => {
  assert.deepEqual(Object.keys(compatBilling).sort(), Object.keys(nativeBilling).sort());
  for (const [name, value] of Object.entries(nativeBilling)) {
    if (ENV_DEFAULTED.has(name)) assert.notEqual((compatBilling as Record<string, unknown>)[name], value, name);
    else assert.equal((compatBilling as Record<string, unknown>)[name], value, name);
  }
  assert.deepEqual(Object.keys(compatRequest).sort(), Object.keys(nativeRequest).sort());
  for (const [name, value] of Object.entries(nativeRequest)) assert.equal((compatRequest as Record<string, unknown>)[name], value, name);
});

test("compat answer module keeps its previous export names, all backed by the single implementation", () => {
  for (const name of ["UsageHttpError", "streamDeepSeek", "extractAssistantText", "createDeepSeekRequest", "createQwenRequest",
    "countImagesInLatestUserMessage", "DEEPSEEK_TIME_BUDGET_MS", "MIN_BUDGET_MS_FOR_RETRY", "PROVIDER_SETTLEMENT_HEADROOM_MS"]) {
    assert.equal((compatAnswer as Record<string, unknown>)[name], (nativeAnswer as Record<string, unknown>)[name], name);
  }
  assert.equal(compatAnswer.callDeepSeek, compatBilling.callDeepSeek);
  assert.equal(compatAnswer.callQwen, compatBilling.callQwen);
});

test("compat callDeepSeek falls back to DEEPSEEK_API_KEY and an explicit key wins", async () => {
  const seen: Array<{ url: string; authorization: string | null; body: any }> = [];
  await withEnv({ DEEPSEEK_API_KEY: "compat-env-key" }, async () => {
    await compatBilling.callDeepSeek([{ role: "user", content: "x+1" }], "system", { fetchImpl: providerDouble(seen) });
    await compatBilling.callDeepSeek([{ role: "user", content: "x+1" }], "system", { fetchImpl: providerDouble(seen), apiKey: "explicit-key" });
  });
  assert.deepEqual(seen.map(call => call.authorization), ["Bearer compat-env-key", "Bearer explicit-key"]);
  await withEnv({ DEEPSEEK_API_KEY: undefined }, async () => {
    await assert.rejects(compatBilling.callDeepSeek([{ role: "user", content: "x+1" }], "system", { fetchImpl: providerDouble(seen) }), /DEEPSEEK_API_KEY/);
  });
});

test("compat callQwen falls back to the Qwen environment and explicit options win", async () => {
  const seen: Array<{ url: string; authorization: string | null; body: any }> = [];
  await withEnv({ QWEN_API_KEY: "qwen-env-key", QWEN_API_BASE_URL: "https://qwen-env.invalid/v1", QWEN_MODEL: "qwen-env-model" }, async () => {
    await compatBilling.callQwen([{ role: "user", content: "x+1" }], "system", { fetchImpl: providerDouble(seen) });
    await compatBilling.callQwen([{ role: "user", content: "x+1" }], "system", {
      fetchImpl: providerDouble(seen), apiKey: "explicit-qwen", baseUrl: "https://qwen-explicit.invalid/v1", model: "qwen-explicit-model",
    });
  });
  assert.deepEqual(seen.map(call => [call.authorization, new URL(call.url).host, call.body.model]), [
    ["Bearer qwen-env-key", "qwen-env.invalid", "qwen-env-model"],
    ["Bearer explicit-qwen", "qwen-explicit.invalid", "qwen-explicit-model"],
  ]);
});

test("compat createAskClaudeHandler defaults its configuration to process.env and otherwise matches the native handler", async () => {
  const user = { id: "22222222-2222-4222-8222-222222222222", user_metadata: { learning_stage: "high" } };
  const event = (locale: string) => ({ httpMethod: "POST", headers: { [LOCALE_HEADER.toLowerCase()]: locale },
    body: JSON.stringify({ subject: "math", mode: "solve", modelKey: "default", thinking: false, messages: [{ role: "user", content: "Compare x+1 at x=1." }] }) });
  const common = { getClient: () => ({}), requireUser: async () => user, unlimitedMode: true, loadPromptMemories: async () => null };

  const compatSeen: Array<{ url: string; authorization: string | null; body: any }> = [];
  const compatResponse = await withEnv({ DEEPSEEK_API_KEY: "compat-env-key", DIAGRAM_ENABLED: "true" }, () =>
    compatAnswer.createAskClaudeHandler({ ...common, fetchImpl: providerDouble(compatSeen) } as any)(event("en")));
  const nativeSeen: Array<{ url: string; authorization: string | null; body: any }> = [];
  const nativeResponse = await nativeAnswer.createAskClaudeHandler({ ...common, fetchImpl: providerDouble(nativeSeen),
    env: { DEEPSEEK_API_KEY: "compat-env-key", DIAGRAM_ENABLED: "true" } } as any)(event("en"));

  assert.equal(compatResponse.statusCode, 200, String(compatResponse.body));
  assert.equal(compatResponse.body, nativeResponse.body);
  assert.equal(compatSeen[0].authorization, "Bearer compat-env-key");
  assert.deepEqual(compatSeen[0].body, nativeSeen[0].body, "same provider request, including diagram instructions from DIAGRAM_ENABLED");

  const explicitSeen: Array<{ url: string; authorization: string | null; body: any }> = [];
  await withEnv({ DEEPSEEK_API_KEY: "compat-env-key" }, () => compatAnswer.createAskClaudeHandler({
    ...common, fetchImpl: providerDouble(explicitSeen), env: { DEEPSEEK_API_KEY: "explicit-env-key" },
  } as any)(event("zh")));
  assert.equal(explicitSeen[0].authorization, "Bearer explicit-env-key", "an explicit env replaces process.env entirely");
});

test("compat adapters stay thin wrappers over cloudflare/api/ai", () => {
  for (const [file, maxLines] of [
    ["cloudflare/compat/ask-claude.js", 40],
    ["cloudflare/compat/_lib/deepseek-billing.js", 40],
    ["cloudflare/compat/_lib/study-request.js", 10],
  ] as const) {
    const source = readFileSync(new URL(`../${file}`, import.meta.url), "utf8");
    assert.ok(source.trimEnd().split("\n").length <= maxLines, `${file} must stay an adapter; put logic in cloudflare/api/ai/`);
    assert.match(source, /api\/ai\//, file);
  }
});
