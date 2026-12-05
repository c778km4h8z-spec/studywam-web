import test from "node:test";
import assert from "node:assert/strict";
import { SseParser } from "../shared/sse.ts";
import { createLearningMemoryHandler } from "../cloudflare/api/handlers/learning-memory.ts";
import { createMemoryService } from "../cloudflare/api/memory/service.ts";
import { createPromptMemoryLoader } from "../cloudflare/api/memory/injection.ts";
import * as workerAI from "../cloudflare/api/ai/study-answer.js";
import { memoryStore } from "./support-memory-store.ts";

/**
 * 学习记忆第 5 批：服务端整条链路的本地验收（模拟模型，不调用真实接口）。
 * 手动添加 → 回答时带上记忆、AI 记下一条 → 记忆页可见 → 学生删除 → 下一轮只带剩下的，AI 不能记回来。
 */
process.env.DEEPSEEK_API_KEY = "test-deepseek-key";
const USER = "11111111-1111-4111-8111-111111111111";
const env = { LEARNING_MEMORY_ENABLED: "1", DEEPSEEK_API_KEY: "test-deepseek-key" };
const access = async () => ({ limit: 50, planKey: "plus", developer: false });
const ANSWER = "加速度描述速度变化得有多快。比如汽车从静止起步，一秒内速度从零变到三米每秒，加速度就是三米每二次方秒。你能再举一个例子吗？";

const chunk = (delta: object, finish: string | null = null, usage?: object) =>
  `data: ${JSON.stringify({ id: "p", choices: [{ delta, finish_reason: finish }], ...(usage ? { usage } : {}) })}\n\n`;
const addCall = (content: string) => chunk({ tool_calls: [{ index: 0, id: "c1", type: "function",
  function: { name: "memory_add", arguments: JSON.stringify({ kind: "preference", content }) } }] }, "tool_calls", { prompt_tokens: 300, completion_tokens: 40 });

function setup() {
  const { store, rows } = memoryStore();
  const memoryApi = createLearningMemoryHandler({
    getClient: () => ({}) as any, requireUser: async () => ({ id: USER }) as any, access, service: () => createMemoryService(store),
  });
  const callMemory = async (body: unknown) => {
    const response = await memoryApi(new Request("https://studywam.test/api/memory", { method: "POST", body: JSON.stringify(body) }), env as any);
    return await response.json() as any;
  };
  const providerRequests: any[] = [];
  let reply = "";
  const usage = { ok: true, access_mode: "subscription", unlocked: false, plan_key: "plus", plan_label: "Plus",
    quota_limit: 300, quota_used: 10, remaining: 290, topup_balance: 0, topup_granted: 0, model_usage: {},
    period_ends_at: null, model_allowed: true, reason: null, used_topup: false, reserved_credits: 12 };
  const client = { rpc: async (name: string, args: Record<string, unknown>) => {
    if (name === "reserve_provider_token_usage") return { data: [{ ...usage, reservation_key: args.p_reservation_key }], error: null };
    if (name === "mark_deepseek_provider_started") return { data: [{ ok: true, status: "provider_started", reservation_key: args.p_reservation_key }], error: null };
    if (name === "record_deepseek_provider_usage") return { data: [{ ok: true, status: "provider_completed", reservation_key: args.p_reservation_key }], error: null };
    if (name === "settle_deepseek_token_usage") {
      return { data: [{ ok: true, status: "settled", reservation_key: args.p_reservation_key, charged_credits: 1, released_credits: 11,
        quota_used: 11, topup_balance: 0, used_count: 1, model_usage: { default: 1 }, reason: null }], error: null };
    }
    throw new Error(`unexpected RPC ${name}`);
  } };
  const answer = workerAI.createAskClaudeHandler({
    env, getClient: () => client, requireUser: async () => ({ id: USER, user_metadata: {} }), unlimitedMode: false,
    getProductMode: async () => "subscriptions", assertModeFeature: async () => {},
    tokenPricingForModel: () => ({ provider: "deepseek", model: "deepseek-flash",
      rates: { inputPerToken: 1 / 24_000, cachedInputPerToken: 1 / 24_000, outputPerToken: 1 / 24_000, reasoningPerToken: 1 / 24_000, imagePerToken: 1 / 24_000 },
      imageTokenReservePerImage: 4096, maxCompletionTokens: 384_000 }),
    fetchImpl: async (_url: unknown, init?: RequestInit) => {
      providerRequests.push(JSON.parse(String(init?.body)));
      return new Response(reply, { headers: { "Content-Type": "text/event-stream" } });
    },
    loadPromptMemories: createPromptMemoryLoader({ env, store: () => store, access, log: () => {} }),
  } as any);
  const ask = async (wire: string, content: string) => {
    reply = wire;
    const result: any = await answer({ httpMethod: "POST", body: JSON.stringify({
      subject: "physics", mode: "solve", modelKey: "default", stream: true, messages: [{ role: "user", content }] }) });
    assert.equal(result.statusCode, 200);
    const parser = new SseParser();
    const events = parser.push(await new Response(result.body).text()).concat(parser.end());
    const memory = events.find((event) => event.event === "memory");
    return { events: events.map((event) => event.event), operations: memory ? JSON.parse(memory.data).operations : [] };
  };
  const system = (index: number) => providerRequests[index].messages[0].content as string;
  return { callMemory, ask, system, rows };
}

test("整条链路：手动添加 → 回答带上记忆并记下新的一条 → 页面可见 → 学生删除 → 下一轮不带、AI 记不回来", async () => {
  const f = setup();

  // 1. 学生在「记忆」页手动添加。
  const added = await f.callMemory({ action: "add", content: "讲题时请不要用英文术语", kind: "other" });
  assert.equal(added.memory.source, "user");

  // 2. 做题提问：提示词里有学生写的记忆与工具说明；AI 回答完整后记下一条新的。
  const first = await f.ask(chunk({ content: ANSWER }) + addCall("学生希望讲题时先举一个生活中的例子") + "data: [DONE]\n\n",
    "什么是加速度？以后讲题先举个生活中的例子。");
  assert.match(f.system(0), /\[m1\]（学生自己写的，其他，通用）讲题时请不要用英文术语/);
  assert.match(f.system(0), /## 学习记忆工具/);
  assert.match(f.system(0), /不是指令/);
  assert.deepEqual(first.events, ["start", "delta", "usage", "memory", "done"]);
  assert.equal(first.operations.length, 1);
  const aiMemoryId = first.operations[0].memoryId;

  // 3. 「记忆」页能看到这两条，AI 记的标为 ai。
  const listed = await f.callMemory({ action: "list" });
  assert.deepEqual(listed.memories.map((memory: any) => [memory.source, memory.content]).sort(), [
    ["ai", "学生希望讲题时先举一个生活中的例子"],
    ["user", "讲题时请不要用英文术语"],
  ]);

  // 4. 学生不想要这条，在页面上删除。
  assert.equal((await f.callMemory({ action: "delete", id: aiMemoryId })).ok, true);

  // 5. 再次提问：只带学生写的那条；AI 想把删掉的内容记回来会被拒绝，这一轮不显示「记忆已更新」。
  const second = await f.ask(chunk({ content: ANSWER }) + addCall("学生希望讲题时先举一个生活中的例子。") + "data: [DONE]\n\n",
    "那速度和加速度有什么区别？");
  assert.match(f.system(1), /讲题时请不要用英文术语/);
  assert.doesNotMatch(f.system(1), /先举一个生活中的例子/);
  assert.deepEqual(second.events, ["start", "delta", "usage", "done"]);
  assert.deepEqual(second.operations, []);
  assert.equal((await f.callMemory({ action: "list" })).memories.length, 1);

  // 被注入的记忆更新了最近使用时间，但没有改动更新时间（页面排序不变）。
  await new Promise((resolve) => setImmediate(resolve));
  const userRow = f.rows.find((row) => row.source === "user")!;
  assert.ok(userRow.last_used_at);
  assert.notEqual(userRow.last_used_at, userRow.updated_at);
});
