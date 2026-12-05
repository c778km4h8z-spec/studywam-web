import test from "node:test";
import assert from "node:assert/strict";
import { SseParser } from "../shared/sse.ts";
import { collectStudyStream } from "../shared/collectStudyStream.ts";
import {
  createMemoryToolExecutor,
  streamWithMemoryTools,
  MEMORY_TOOL_CALLS_PER_ANSWER,
  type MemoryToolSession,
  type ToolCall,
} from "../cloudflare/api/memory/tools.ts";
import type { MemoryService, ServiceResult } from "../cloudflare/api/memory/service.ts";
import * as workerAI from "../cloudflare/api/ai/study-answer.js";

process.env.DEEPSEEK_API_KEY = "test-deepseek-key";
const USER = "11111111-1111-4111-8111-111111111111";
const LONG_ANSWER = "受力分析先画图：物体受重力、支持力和拉力，水平方向只有拉力，所以加速度等于拉力除以质量，也就是五米每二次方秒。你先试着把受力图画出来，再对照一下。";

// ---- 供应商流的模拟 ----
type Chunk = { text?: string; reasoning?: string; call?: { index: number; id?: string; name?: string; args?: string }; finish?: string; usage?: Record<string, number> };
const sse = (chunks: Chunk[]) => chunks.map((chunk) => {
  const delta: Record<string, unknown> = {};
  if (chunk.text) delta.content = chunk.text;
  if (chunk.reasoning) delta.reasoning_content = chunk.reasoning;
  if (chunk.call) delta.tool_calls = [{ index: chunk.call.index, ...(chunk.call.id ? { id: chunk.call.id, type: "function" } : {}),
    function: { ...(chunk.call.name ? { name: chunk.call.name } : {}), arguments: chunk.call.args || "" } }];
  return `data: ${JSON.stringify({ id: "provider-1", choices: [{ delta, finish_reason: chunk.finish || null }], ...(chunk.usage ? { usage: chunk.usage } : {}) })}\n\n`;
}).join("") + "data: [DONE]\n\n";

const toolCall = (index: number, name: string, args: Record<string, unknown>, id = `call_${name}_${index}`): Chunk[] => {
  const json = JSON.stringify(args);
  return [{ call: { index, id, name, args: json.slice(0, 5) } }, { call: { index, args: json.slice(5) } }];
};

/** 用 study-answer 实际使用的 streamDeepSeek 解析模拟的 SSE，覆盖供应商格式到工具执行的整条链路。 */
function provider(responses: Chunk[][]) {
  const requests: Record<string, any>[] = [];
  const fetchImpl = async (_url: unknown, init?: RequestInit) => {
    requests.push(JSON.parse(String(init?.body)));
    const next = responses[requests.length - 1];
    if (!next) throw new Error("unexpected provider call");
    return new Response(sse(next), { headers: { "Content-Type": "text/event-stream" } });
  };
  return { fetchImpl, requests };
}

// ---- 记忆服务的模拟 ----
function fakeService(options: { reject?: Record<string, string>; failAdd?: boolean } = {}) {
  const log: string[] = [];
  let seq = 0;
  const memory = (id: string, content: string) => ({ id, source: "ai" as const, kind: "preference" as const, subject: null, content,
    evidence: [], createdAt: "2026-09-19T00:00:00.000Z", updatedAt: "2026-09-19T00:00:00.000Z", lastUsedAt: null });
  const service = {
    async add(_user: string, source: string, input: { content: unknown }): Promise<ServiceResult> {
      if (options.failAdd) throw new Error("db down");
      log.push(`add:${source}:${input.content}`);
      const reason = options.reject?.[String(input.content)];
      if (reason) return { ok: false, reason };
      return { ok: true, memory: memory(`new-${++seq}`, String(input.content)) };
    },
    async update(_user: string, id: string, actor: string, content: unknown): Promise<ServiceResult> {
      log.push(`update:${actor}:${id}:${content}`);
      if (options.reject?.[id]) return { ok: false, reason: options.reject[id] };
      return { ok: true, memory: memory(id, String(content)) };
    },
    async remove(_user: string, id: string, actor: string): Promise<ServiceResult> {
      log.push(`remove:${actor}:${id}`);
      if (options.reject?.[id]) return { ok: false, reason: options.reject[id] };
      return { ok: true, memory: memory(id, "") };
    },
  } as unknown as MemoryService;
  return { service, log };
}

function session(options: Parameters<typeof fakeService>[0] = {}) {
  const fake = fakeService(options);
  const tools = createMemoryToolExecutor({ service: fake.service, userId: USER, limit: 50,
    ids: { m1: "ai-1", m2: "user-1" }, contents: { "ai-1": "喜欢先看图", "user-1": "不想用英文术语" } });
  return { tools, log: fake.log };
}

async function run(responses: Chunk[][], tools: MemoryToolSession, timeoutMs = 60_000) {
  const { fetchImpl, requests } = provider(responses);
  const deltas: any[] = [];
  const stream = streamWithMemoryTools({
    stream: workerAI.streamDeepSeek as any,
    messages: [{ role: "user", content: "我初二，以后讲题请先画受力图。" }],
    system: "系统提示",
    options: { apiKey: "k", fetchImpl, thinkingEnabled: true, reasoningEffort: "high", maxTokens: 1000, timeoutMs },
    session: tools,
  });
  for await (const delta of stream) deltas.push(delta);
  const text = deltas.map((delta) => delta.text || "").join("");
  return { deltas, text, final: deltas.at(-1), requests };
}

test("没有工具调用：与普通回答一样，只调用一次，带工具定义并把纯文字消息包成分块数组", async () => {
  const { tools, log } = session();
  const result = await run([[{ text: LONG_ANSWER }, { finish: "stop", usage: { prompt_tokens: 100, completion_tokens: 20 } }]], tools);
  assert.equal(result.requests.length, 1);
  assert.equal(result.requests[0].tools.length, 4, "memory_add, memory_update, memory_forget and memory_search");
  assert.deepEqual(result.requests[0].messages[1].content, [{ type: "text", text: "我初二，以后讲题请先画受力图。" }]);
  assert.equal(result.text, LONG_ANSWER);
  assert.equal(result.final.finishReason, "stop");
  assert.equal(result.final.memoryOps, undefined);
  assert.deepEqual(log, []);
});

test("回答完整后调用工具：执行，不续写；只交出生效的操作", async () => {
  const { tools, log } = session();
  const result = await run([[{ text: LONG_ANSWER },
    ...toolCall(0, "memory_add", { kind: "background", content: "初二，用人教版物理", subject: "physics" }),
    ...toolCall(1, "memory_update", { id: "m1", content: "喜欢先画受力图再列公式" }),
    { finish: "tool_calls", usage: { prompt_tokens: 100, completion_tokens: 40 } }]], tools);
  assert.equal(result.requests.length, 1);
  assert.equal(result.final.finishReason, "stop");
  assert.deepEqual(log, ["add:ai:初二，用人教版物理", "update:ai:ai-1:喜欢先画受力图再列公式"]);
  assert.deepEqual(result.final.memoryOps, [
    { op: "add", memoryId: "new-1", content: "初二，用人教版物理" },
    { op: "update", memoryId: "ai-1", content: "喜欢先画受力图再列公式", previousContent: "喜欢先看图" },
  ]);
});

test("先调用工具、回答为空：执行后带着结果续写一次；思考内容回传；用量合并", async () => {
  const { tools } = session();
  const result = await run([
    [{ reasoning: "学生提到年级" }, ...toolCall(0, "memory_add", { kind: "background", content: "初二" }, "call_x"),
      { finish: "tool_calls", usage: { prompt_tokens: 100, completion_tokens: 10 } }],
    [{ text: LONG_ANSWER }, { finish: "stop", usage: { prompt_tokens: 130, completion_tokens: 50 } }],
  ], tools);
  assert.equal(result.requests.length, 2);
  const extra = result.requests[1].messages.slice(2);
  assert.equal(extra[0].role, "assistant");
  assert.equal(extra[0].reasoning_content, "学生提到年级");
  assert.deepEqual(extra[0].tool_calls, [{ id: "call_x", type: "function", function: { name: "memory_add", arguments: JSON.stringify({ kind: "background", content: "初二" }) } }]);
  assert.deepEqual(extra[1], { role: "tool", tool_call_id: "call_x", content: JSON.stringify({ ok: true, op: "add", id: "m3" }) });
  assert.ok(result.requests[1].tools, "续写仍带工具定义");
  assert.equal(result.text, LONG_ANSWER);
  assert.equal(result.final.finishReason, "stop");
  assert.equal(result.final.usage.prompt_tokens, 230);
  assert.equal(result.final.usage.completion_tokens, 60);
  assert.equal(result.final.memoryOps.length, 1);
});

test("只写了开头就调用工具：续写接在后面；续写中再调用只执行、不再续写", async () => {
  const { tools, log } = session();
  const result = await run([
    [{ text: "好的，" }, ...toolCall(0, "memory_add", { kind: "preference", content: "先画受力图" }), { finish: "tool_calls" }],
    [{ text: LONG_ANSWER }, ...toolCall(0, "memory_forget", { id: "m1" }), { finish: "tool_calls" }],
  ], tools);
  assert.equal(result.requests.length, 2);
  assert.equal(result.text, `好的，${LONG_ANSWER}`);
  assert.equal(result.final.finishReason, "stop");
  assert.deepEqual(log, ["add:ai:先画受力图", "remove:ai:ai-1"]);
  assert.deepEqual(result.final.memoryOps.map((op: any) => op.op), ["add", "forget"]);
  assert.equal(result.final.memoryOps[1].content, "喜欢先看图");
});

test("一次回答最多执行 3 次；拒绝与失败的操作不交给前端，也不让回答失败", async () => {
  const { tools, log } = session({ reject: { "我的电话 13800138000": "sensitive", "user-1": "forbidden" } });
  const calls = [
    ...toolCall(0, "memory_add", { kind: "other", content: "我的电话 13800138000" }),
    ...toolCall(1, "memory_forget", { id: "m2" }),
    ...toolCall(2, "memory_update", { id: "m9", content: "不存在" }),
    ...toolCall(3, "memory_add", { kind: "goal", content: "第四次" }),
  ];
  const result = await run([[{ text: LONG_ANSWER }, ...calls, { finish: "tool_calls" }]], tools);
  assert.equal(MEMORY_TOOL_CALLS_PER_ANSWER, 3);
  assert.deepEqual(log, ["add:ai:我的电话 13800138000", "remove:ai:user-1"]);
  assert.equal(result.final.memoryOps, undefined);
  assert.equal(result.final.finishReason, "stop");

  const broken = createMemoryToolExecutor({ service: fakeService({ failAdd: true }).service, userId: USER, limit: 50, ids: {}, contents: {} });
  assert.deepEqual((await broken.execute({ id: "a", name: "memory_add", arguments: "{\"content\":\"x\"}" })).forModel, { ok: false, rejected: "unavailable" });
  assert.deepEqual((await broken.execute({ id: "b", name: "memory_add", arguments: "{not json" })).forModel, { ok: false, rejected: "invalid_arguments" });
  assert.deepEqual((await broken.execute({ id: "c", name: "rm_rf", arguments: "{}" } as ToolCall)).forModel, { ok: false, rejected: "unknown_tool" });
});

test("节点证据等元数据只在可见回答里处理，工具调用不影响；收集器把记忆操作放进结果", async () => {
  const { tools } = session();
  const raw = `${LONG_ANSWER}\n<node-evaluation>{"verdict":"stuck"}</node-evaluation>\n标题：受力分析`;
  const { fetchImpl } = provider([[{ text: raw }, ...toolCall(0, "memory_add", { kind: "goal", content: "期中考试" }), { finish: "tool_calls" }]]);
  const visible: string[] = [];
  const data: any = await collectStudyStream(streamWithMemoryTools({
    stream: workerAI.streamDeepSeek as any, messages: [{ role: "user", content: "题" }], system: "s",
    options: { apiKey: "k", fetchImpl, timeoutMs: 60_000 }, session: tools,
  }), (text) => { visible.push(text); });
  assert.equal(data.content[0].text, raw);
  assert.doesNotMatch(visible.join(""), /node-evaluation|标题/);
  assert.deepEqual(data.memory, [{ op: "add", memoryId: "new-1", content: "期中考试" }]);
});

// ---- 回答入口（直接流式与 JSON 两条路径） ----
function handler(responses: Chunk[][], tools: MemoryToolSession | null) {
  const settled: Record<string, unknown>[] = [];
  let reservations = 0;
  const usage = { ok: true, access_mode: "subscription", unlocked: false, plan_key: "pro", plan_label: "Pro",
    quota_limit: 300, quota_used: 10, remaining: 290, topup_balance: 0, topup_granted: 0, model_usage: {},
    period_ends_at: null, model_allowed: true, reason: null, used_topup: false, reserved_credits: 12 };
  const client = { rpc: async (name: string, args: Record<string, unknown>) => {
    if (name === "reserve_provider_token_usage") { reservations++; return { data: [{ ...usage, reservation_key: args.p_reservation_key }], error: null }; }
    if (name === "mark_deepseek_provider_started") return { data: [{ ok: true, status: "provider_started", reservation_key: args.p_reservation_key }], error: null };
    if (name === "record_deepseek_provider_usage") return { data: [{ ok: true, status: "provider_completed", reservation_key: args.p_reservation_key }], error: null };
    if (name === "settle_deepseek_token_usage") {
      settled.push(args);
      return { data: [{ ok: true, status: "settled", reservation_key: args.p_reservation_key, charged_credits: 1, released_credits: 11,
        quota_used: 11, topup_balance: 0, used_count: 1, model_usage: { default: 1 }, reason: null }], error: null };
    }
    if (name === "release_deepseek_token_usage") return { data: [{ ok: true, status: "released", reservation_key: args.p_reservation_key }], error: null };
    throw new Error(`unexpected RPC ${name}`);
  } };
  const { fetchImpl, requests } = provider(responses);
  const answer = workerAI.createAskClaudeHandler({
    env: { DEEPSEEK_API_KEY: "test-deepseek-key" }, getClient: () => client,
    requireUser: async () => ({ id: USER, user_metadata: {} }), unlimitedMode: false,
    getProductMode: async () => "subscriptions", assertModeFeature: async () => {},
    tokenPricingForModel: () => ({ provider: "deepseek", model: "deepseek-flash",
      rates: { inputPerToken: 1 / 24_000, cachedInputPerToken: 1 / 24_000, outputPerToken: 1 / 24_000, reasoningPerToken: 1 / 24_000, imagePerToken: 1 / 24_000 },
      imageTokenReservePerImage: 4096, maxCompletionTokens: 384_000 }),
    fetchImpl,
    loadPromptMemories: async () => tools ? { text: "## 关于这位学生\n\n## 学习记忆工具", contextText: "## 关于这位学生", ids: {}, used: [], tools } : null,
  } as any);
  const call = (body: Record<string, unknown>) => answer({ httpMethod: "POST", body: JSON.stringify({
    subject: "physics", mode: "solve", modelKey: "default", messages: [{ role: "user", content: "请记住：不要英文术语" }], ...body }) });
  return { call, requests, settled, reservations: () => reservations };
}

test("直接流式：先调用工具再续写，只预扣一次、按两次合计结算；memory 事件在 done 之前、只含生效操作", async () => {
  const { tools } = session();
  const h = handler([
    [...toolCall(0, "memory_add", { kind: "other", content: "不要英文术语" }), { finish: "tool_calls", usage: { prompt_tokens: 200, completion_tokens: 20 } }],
    [{ text: LONG_ANSWER }, { finish: "stop", usage: { prompt_tokens: 260, completion_tokens: 80 } }],
  ], tools);
  const result: any = await h.call({ stream: true });
  assert.equal(result.statusCode, 200);
  const parser = new SseParser();
  const events = parser.push(await new Response(result.body).text()).concat(parser.end());
  assert.deepEqual(events.map((event) => event.event), ["start", "delta", "usage", "memory", "done"]);
  assert.deepEqual(JSON.parse(events[3].data), { operations: [{ op: "add", memoryId: "new-1", content: "不要英文术语" }] });
  assert.equal(h.reservations(), 1);
  assert.equal(h.settled.length, 1);
  assert.equal(h.settled[0].p_input_tokens, 460);
  assert.equal(h.settled[0].p_output_tokens, 100);
  assert.match(h.requests[0].messages[0].content, /学习记忆工具/);
});

test("非流式 JSON（排队任务同一路径）：同样执行工具，结果里带 memory；没有工具时行为不变", async () => {
  const { tools } = session();
  const h = handler([[{ text: LONG_ANSWER }, ...toolCall(0, "memory_add", { kind: "goal", content: "月考冲 90 分" }), { finish: "tool_calls", usage: { prompt_tokens: 10, completion_tokens: 5 } }]], tools);
  const result: any = await h.call({});
  assert.equal(result.statusCode, 200);
  const body = JSON.parse(result.body);
  assert.equal(body.content[0].text, LONG_ANSWER);
  assert.deepEqual(body.memory, [{ op: "add", memoryId: "new-1", content: "月考冲 90 分" }]);
  assert.equal(h.requests[0].stream, true);

  const plainJson = handler([[{ text: LONG_ANSWER }, { finish: "stop" }]], null);
  const response: any = await plainJson.call({ stream: true });
  const parser = new SseParser();
  const events = parser.push(await new Response(response.body).text()).concat(parser.end());
  assert.deepEqual(events.map((event) => event.event), ["start", "delta", "usage", "done"]);
  assert.equal(plainJson.requests[0].tools, undefined);
  assert.equal(typeof plainJson.requests[0].messages[1].content, "string", "没有工具时消息格式不变");
});

test("memoryTools: false 只关工具：仍带记忆作参考，不带工具定义与工具说明；非布尔值拒绝", async () => {
  const { tools, log } = session();
  const h = handler([[{ text: LONG_ANSWER }, { finish: "stop" }]], tools);
  const result: any = await h.call({ memoryTools: false, stream: true });
  assert.equal(result.statusCode, 200);
  await new Response(result.body).text();
  assert.equal(h.requests[0].tools, undefined);
  assert.match(h.requests[0].messages[0].content, /关于这位学生/);
  assert.doesNotMatch(h.requests[0].messages[0].content, /学习记忆工具/);
  assert.deepEqual(log, []);
  const invalid: any = await handler([], tools).call({ memoryTools: "yes" });
  assert.equal(invalid.statusCode, 400);
  assert.equal(JSON.parse(invalid.body).reason, "invalid_memory_tools");
});
