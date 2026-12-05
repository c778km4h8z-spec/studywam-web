import test from "node:test";
import assert from "node:assert/strict";
import { createContextSummaryHandler } from "../cloudflare/api/handlers/context-summary.ts";
import { HISTORY_SUMMARY_MAX_OUTPUT_TOKENS, parseHistorySummaryRequest } from "../shared/historySummary.ts";

const env = { DEEPSEEK_API_KEY: "test-key", SUPABASE_URL: "x" } as never;
const post = (body: unknown) => new Request("https://studywam.test/api/context-summary", { method: "POST", headers: { "Content-Type": "application/json", Authorization: "Bearer t" }, body: JSON.stringify(body) });
const body = { mode: "solve", previous: "earlier", messages: [{ role: "user", text: "Q" }, { role: "assistant", text: "A" }] };

function harness({ fail = false, productMode = "subscriptions", reserveMax = null as number | null, overBudget = false, text = "  the summary  " } = {}) {
  const calls: string[] = [];
  const generateArgs: Record<string, unknown>[] = [];
  const handler = createContextSummaryHandler({
    getClient: () => ({}) as never,
    requireUser: async () => ({ id: "u1" }) as never,
    getMode: async () => productMode as never,
    assertFeature: async () => { calls.push("feature"); return {} as never; },
    generate: (async (messages: unknown, system: unknown, options: Record<string, unknown>) => {
      generateArgs.push({ messages, system, ...options });
      if (fail) throw Object.assign(new Error("cut"), { reason: "ai_output_truncated", providerUsage: { prompt_tokens: 9 } });
      return { content: [{ type: "text", text }], providerUsage: { prompt_tokens: 100, completion_tokens: 50 }, finishReason: "stop" };
    }) as never,
    billing: {
      reserve: (async (_c: unknown, _u: unknown, _m: unknown, _p: unknown, args: { maxTokens: number }) => { calls.push(`reserve:${args.maxTokens}`); return { reservationKey: "r", reservedCredits: 1, maxTokens: reserveMax ?? args.maxTokens }; }) as never,
      started: (async () => { calls.push("started"); }) as never,
      settle: (async () => { calls.push("settle"); return overBudget ? { usage: null, overBudget: true, billing: {} } : { usage: { remainingPercent: 90 } }; }) as never,
      release: (async () => { calls.push("release"); return {}; }) as never,
    },
  });
  return { handler, calls, generateArgs };
}

test("对话摘要：便宜模型、关思考、最多 800 token，按实际用量结算", async () => {
  const h = harness();
  const response = await h.handler(post(body), env);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { ok: true, summary: "the summary", usage: { remainingPercent: 90 } });
  assert.deepEqual(h.calls, ["feature", `reserve:${HISTORY_SUMMARY_MAX_OUTPUT_TOKENS}`, "started", "settle"]);
  assert.equal(h.generateArgs[0].thinkingEnabled, false);
  assert.equal(h.generateArgs[0].maxTokens, HISTORY_SUMMARY_MAX_OUTPUT_TOKENS);
  assert.match(String(h.generateArgs[0].system), /newest statement wins/);
  assert.match(String(h.generateArgs[0].system), /explicitly rejected options/);
  assert.match(String(h.generateArgs[0].system), /a request, plan or promise is not completion/);
  assert.match(String((h.generateArgs[0].messages as { content: string }[])[0].content), /"earlierSummary":"earlier"/);
});

test("摘要失败（截断等）整笔退回，不扣额度", async () => {
  const h = harness({ fail: true });
  const response = await h.handler(post(body), env);
  assert.equal(response.status, 500);
  assert.deepEqual(h.calls, ["feature", `reserve:${HISTORY_SUMMARY_MAX_OUTPUT_TOKENS}`, "started", "release"]);
});

test("全站免费模式不预扣；请求不合规直接拒绝、不调用模型", async () => {
  const free = harness({ productMode: "all_free" });
  assert.equal((await free.handler(post(body), env)).status, 200);
  assert.deepEqual(free.calls, ["feature"]);
  const bad = harness();
  for (const invalid of [{ ...body, mode: "explain" }, { ...body, messages: [] }, { ...body, messages: [{ role: "system", text: "x" }] }, { ...body, previous: "x".repeat(5000) }]) {
    assert.equal((await bad.handler(post(invalid), env)).status, 400, JSON.stringify(invalid).slice(0, 60));
  }
  assert.equal(bad.generateArgs.length, 0);
  assert.equal(parseHistorySummaryRequest({ ...body, messages: Array.from({ length: 5 }, () => ({ role: "user", text: "x".repeat(59_000) })) }), null, "Total input is capped");
});

test("预扣后可用 token 为 0：不调用模型，退回预扣，返回 429 quota_exhausted", async () => {
  const h = harness({ reserveMax: 0 });
  const response = await h.handler(post(body), env);
  assert.equal(response.status, 429);
  assert.equal((await response.json() as { reason?: string; code?: string }).reason ?? "quota_exhausted", "quota_exhausted");
  assert.equal(h.generateArgs.length, 0);
  assert.deepEqual(h.calls, ["feature", `reserve:${HISTORY_SUMMARY_MAX_OUTPUT_TOKENS}`, "release"]);
});

test("结算发现实际用量超出余额：返回 429", async () => {
  const h = harness({ overBudget: true });
  const response = await h.handler(post(body), env);
  assert.equal(response.status, 429);
  assert.deepEqual(h.calls, ["feature", `reserve:${HISTORY_SUMMARY_MAX_OUTPUT_TOKENS}`, "started", "settle"]);
});

test("摘要为空：整笔退回、不结算，返回 502", async () => {
  const h = harness({ text: "   " });
  const response = await h.handler(post(body), env);
  assert.equal(response.status, 502);
  assert.deepEqual(h.calls, ["feature", `reserve:${HISTORY_SUMMARY_MAX_OUTPUT_TOKENS}`, "started", "release"]);
  assert.ok(!h.calls.includes("settle"));
});
