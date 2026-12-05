import test from "node:test";
import assert from "node:assert/strict";
import { settleTokenUsage } from "../cloudflare/api/ai/deepseek-billing.js";
import { WEB_TOOL_USAGE_KEY } from "../shared/providerTokenBilling.ts";
import { createSearchToolSession } from "../cloudflare/api/search/tools.ts";

const rate = 1 / 24576;
const pricing = { provider: "deepseek", model: "deepseek-v4-flash", maxCompletionTokens: 1000, imageTokenReservePerImage: 0,
  rates: { inputPerToken: rate, cachedInputPerToken: rate, outputPerToken: rate, reasoningPerToken: rate, imagePerToken: rate } };

function settlingClient() {
  const charged: number[] = [];
  const client = {
    async rpc(name: string, args: Record<string, unknown>) {
      if (name === "record_deepseek_provider_usage") { charged.push(Number(args.p_calculated_credits)); return { data: [{ ok: true, status: "provider_completed" }], error: null }; }
      return { data: [{ ok: true, status: "settled", charged_credits: args.p_charged_credits, released_credits: 0, quota_used: 1 }], error: null };
    },
  };
  return { client, charged };
}
const reservation = (reservedCredits: number) => ({ reservationKey: "k", reservedCredits, usage: { quotaLimit: 1000 }, status: "provider_started" });
const tokens = (total: number, calls = 0) => ({ prompt_tokens: total, completion_tokens: 0, ...(calls ? { [WEB_TOOL_USAGE_KEY]: calls } : {}) });

test("每次成功的搜索 / 读页按 0.1 额度计入本轮，与 token 合并后取整", async () => {
  const { client, charged } = settlingClient();
  await settleTokenUsage(client, "u", reservation(10), tokens(24576 * 2), 0, { pricing });
  await settleTokenUsage(client, "u", reservation(10), tokens(24576 * 2, 3), 0, { pricing });
  await settleTokenUsage(client, "u", reservation(10), tokens(24576 * 2 - 3000, 1), 0, { pricing });
  assert.deepEqual(charged, [2, 3, 2]);
});

test("搜索的额度不会把够用的一轮推成超出预扣", async () => {
  const { client, charged } = settlingClient();
  await settleTokenUsage(client, "u", reservation(2), tokens(24576 * 2, 3), 0, { pricing });
  assert.deepEqual(charged, [2]);
});

test("搜索会话只数服务商收费的调用：有返回的搜索和读到的页面", async () => {
  const results = [{ ok: true, results: [{ title: "t", url: "https://www.cambridgeinternational.org/x", site: "cambridgeinternational.org", snippet: "s" }] },
    { ok: false, status: "no_results", reason: "no_reliable_sources" }];
  const service = { search: async () => results.shift() ?? { ok: false, status: "unavailable", reason: "search_failed" } };
  const fetcher = { fetch: async () => ({ ok: true, content: "page" }) };
  const session = createSearchToolSession({ service: service as never, fetcher: fetcher as never, locale: "en", log() {} });
  const call = (name: string, args: Record<string, unknown>) => ({ id: name, name, arguments: JSON.stringify(args) });
  await session.execute(call("web_search", { query: "a", purpose: "fact" }));
  await session.execute(call("web_search", { query: "b", purpose: "fact" }));
  await session.execute(call("web_fetch", { ref: "r1" }));
  assert.equal(session.billableCalls(), 3);
});
