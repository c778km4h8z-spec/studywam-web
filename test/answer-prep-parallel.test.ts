import test from "node:test";
import assert from "node:assert/strict";
import { SseParser } from "../shared/sse.ts";
import { claimedUserId, requireAuthenticatedUser } from "../cloudflare/api/supabase.ts";
import * as workerAI from "../cloudflare/api/ai/study-answer.js";

/**
 * 回答提速（ROADMAP E 线，2026-09-19）：调用模型前互不依赖的读取同时进行。
 * 预取用令牌里声明的 id，只有登录校验确认的 id 一致时才采用。
 */
process.env.DEEPSEEK_API_KEY = "test-deepseek-key";
const ALICE = "11111111-1111-4111-8111-111111111111";
const MALLORY = "22222222-2222-4222-8222-222222222222";
const token = (sub: string) => `h.${Buffer.from(JSON.stringify({ sub })).toString("base64url")}.s`;
const deferred = <T>() => { let resolve!: (value: T) => void; const promise = new Promise<T>((r) => { resolve = r; }); return { promise, resolve }; };
const tick = () => new Promise((resolve) => setImmediate(resolve));

test("令牌声明的 id：只接受 UUID 形式的 sub，其余一律视为没有", () => {
  assert.equal(claimedUserId(token(ALICE)), ALICE);
  assert.equal(claimedUserId(token("not-a-uuid")), null);
  assert.equal(claimedUserId("garbage"), null);
  assert.equal(claimedUserId(""), null);
});

function authClient({ banned = [] as string[], verified = ALICE, authError = false } = {}) {
  const log: string[] = [];
  const auth = deferred<void>();
  const client = {
    auth: { getUser: async () => { log.push("getUser:start"); await auth.promise; log.push("getUser:end");
      return authError ? { data: { user: null }, error: { status: 401, message: "invalid JWT" } } : { data: { user: { id: verified } }, error: null }; } },
    from: () => {
      let userId = "";
      const query: any = {
        select: () => query,
        eq: (column: string, value: string) => { if (column === "user_id") userId = value; return query; },
        maybeSingle: async () => { log.push(`ban:${userId}`); return { data: banned.includes(userId) ? { reason: "测试" } : null, error: null }; },
      };
      return query;
    },
  };
  return { client: client as any, log, releaseAuth: () => auth.resolve() };
}
const request = (sub: string) => new Request("https://studywam.test/api/ask-claude", { headers: { authorization: `Bearer ${token(sub)}` } });

test("登录校验：封禁检查与身份校验同时开始；id 一致时采用提前的结果", async () => {
  const f = authClient();
  const pending = requireAuthenticatedUser(request(ALICE), f.client);
  await tick();
  assert.deepEqual([...f.log].sort(), [`ban:${ALICE}`, "getUser:start"], "身份校验返回前，封禁检查已经发出");
  f.releaseAuth();
  assert.equal((await pending).id, ALICE);
  assert.equal(f.log.filter((entry) => entry.startsWith("ban:")).length, 1, "一致时不再查第二次");
});

test("登录校验：声明的 id 与确认的不一致时，按确认的 id 重新检查封禁；被封禁照常拒绝", async () => {
  const f = authClient({ verified: MALLORY, banned: [MALLORY] });
  const pending = requireAuthenticatedUser(request(ALICE), f.client);
  f.releaseAuth();
  await assert.rejects(pending, { reason: "account_banned" });
  assert.deepEqual(f.log.filter((entry) => entry.startsWith("ban:")), [`ban:${ALICE}`, `ban:${MALLORY}`]);

  const banned = authClient({ banned: [ALICE] });
  const rejected = requireAuthenticatedUser(request(ALICE), banned.client);
  banned.releaseAuth();
  await assert.rejects(rejected, { reason: "account_banned" });

  const forged = authClient({ authError: true, banned: [ALICE] });
  const invalid = requireAuthenticatedUser(request(ALICE), forged.client);
  forged.releaseAuth();
  await assert.rejects(invalid, (error: any) => error.reason !== "account_banned", "身份无效时报身份错误，不泄露封禁结果");
});

function answerHandler({ verified = ALICE, featureLocked = [] as string[] } = {}) {
  const log: string[] = [];
  const auth = deferred<void>();
  const usage = { ok: true, access_mode: "subscription", unlocked: false, plan_key: "pro", plan_label: "Pro",
    quota_limit: 300, quota_used: 10, remaining: 290, topup_balance: 0, topup_granted: 0, model_usage: {},
    period_ends_at: null, model_allowed: true, reason: null, used_topup: false, reserved_credits: 12 };
  const client = { rpc: async (name: string, args: Record<string, unknown>) => {
    log.push(`rpc:${name}`);
    if (name === "reserve_provider_token_usage") return { data: [{ ...usage, reservation_key: args.p_reservation_key }], error: null };
    if (name === "mark_deepseek_provider_started") return { data: [{ ok: true, status: "provider_started", reservation_key: args.p_reservation_key }], error: null };
    if (name === "record_deepseek_provider_usage") return { data: [{ ok: true, status: "provider_completed", reservation_key: args.p_reservation_key }], error: null };
    if (name === "settle_deepseek_token_usage") return { data: [{ ok: true, status: "settled", reservation_key: args.p_reservation_key, charged_credits: 1, released_credits: 11, quota_used: 11, topup_balance: 0, used_count: 1, model_usage: { default: 1 }, reason: null }], error: null };
    if (name === "release_deepseek_token_usage") return { data: [{ ok: true, status: "released", reservation_key: args.p_reservation_key }], error: null };
    throw new Error(name);
  } };
  const marked: string[] = [];
  const answer = workerAI.createAskClaudeHandler({
    env: { DEEPSEEK_API_KEY: "k" }, getClient: () => client, unlimitedMode: false,
    requireUser: async () => { log.push("auth:start"); await auth.promise; log.push("auth:end"); return { id: verified, user_metadata: {} }; },
    getProductMode: async () => { log.push("productMode"); return "subscriptions"; },
    assertModeFeature: async (_client: unknown, userId: string, mode: string) => {
      log.push(`feature:${userId}:${mode}`);
      if (featureLocked.includes(userId)) throw Object.assign(new Error("当前套餐未开放此功能"), { statusCode: 403, reason: "feature_locked" });
    },
    loadPromptMemories: async (input: any) => {
      log.push(`memory:${input.userId}:${input.mode}:${input.phase}`);
      return { text: `## 学生 ${input.userId}`, contextText: "", ids: {}, used: [], tools: null, markUsed: () => { marked.push(input.userId); } };
    },
    tokenPricingForModel: () => ({ provider: "deepseek", model: "deepseek-flash",
      rates: { inputPerToken: 1 / 24_000, cachedInputPerToken: 1 / 24_000, outputPerToken: 1 / 24_000, reasoningPerToken: 1 / 24_000, imagePerToken: 1 / 24_000 },
      imageTokenReservePerImage: 4096, maxCompletionTokens: 384_000 }),
    fetchImpl: async (_url: unknown, init?: RequestInit) => {
      log.push(`provider:${JSON.parse(String(init?.body)).messages[0].content.includes(`## 学生 ${verified}`)}`);
      return new Response(`data: ${JSON.stringify({ id: "p", choices: [{ delta: { content: "好的" }, finish_reason: "stop" }], usage: { prompt_tokens: 3, completion_tokens: 2 } })}\n\ndata: [DONE]\n\n`,
        { headers: { "Content-Type": "text/event-stream" } });
    },
  } as any);
  const call = (claimed: string, body: Record<string, unknown> = {}) => answer({
    httpMethod: "POST", headers: { authorization: `Bearer ${token(claimed)}` },
    body: JSON.stringify({ subject: "math", mode: "solve", modelKey: "default", stream: true, messages: [{ role: "user", content: "题" }], ...body }),
  });
  const drain = async (result: any) => {
    if (result.statusCode !== 200) return [];
    const parser = new SseParser();
    return parser.push(await new Response(result.body).text()).concat(parser.end()).map((event) => event.event);
  };
  return { call, drain, log, marked, releaseAuth: () => auth.resolve() };
}

test("回答入口：登录校验返回之前，产品模式、权限检查、记忆读取都已开始；一致时各只执行一次", async () => {
  const f = answerHandler();
  const pending = f.call(ALICE);
  await tick(); await tick();
  const beforeAuth = [...f.log];
  assert.ok(beforeAuth.includes("productMode"));
  assert.ok(beforeAuth.includes(`feature:${ALICE}:solve`));
  assert.ok(beforeAuth.includes(`memory:${ALICE}:solve:default`));
  assert.ok(!beforeAuth.includes("auth:end"));
  f.releaseAuth();
  const result: any = await pending;
  assert.deepEqual(await f.drain(result), ["start", "delta", "usage", "done"]);
  assert.equal(f.log.filter((entry) => entry.startsWith("feature:")).length, 1);
  assert.equal(f.log.filter((entry) => entry.startsWith("memory:")).length, 1);
  assert.ok(f.log.includes("provider:true"), "采用的记忆拼进了提示词");
  assert.deepEqual(f.marked, [ALICE], "采用后才更新最近使用");
});

test("回答入口：令牌声明的 id 与确认的不一致时，丢弃预取、按确认的 id 重新检查与读取，不写入预取对象", async () => {
  const f = answerHandler({ verified: MALLORY });
  const pending = f.call(ALICE);
  f.releaseAuth();
  const result: any = await pending;
  assert.deepEqual(await f.drain(result), ["start", "delta", "usage", "done"]);
  assert.deepEqual(f.log.filter((entry) => entry.startsWith("feature:")), [`feature:${ALICE}:solve`, `feature:${MALLORY}:solve`]);
  assert.deepEqual(f.log.filter((entry) => entry.startsWith("memory:")), [`memory:${ALICE}:solve:default`, `memory:${MALLORY}:solve:default`]);
  assert.ok(f.log.includes("provider:true"), "提示词里是确认身份的记忆");
  assert.deepEqual(f.marked, [MALLORY], "未采用的预取不写入最近使用");
});

test("回答入口：预取到的权限拒绝照常生效，且发生在预扣额度之前", async () => {
  const f = answerHandler({ featureLocked: [ALICE] });
  const pending = f.call(ALICE);
  f.releaseAuth();
  const result: any = await pending;
  assert.equal(result.statusCode, 403);
  assert.equal(JSON.parse(result.body).reason, "feature_locked");
  assert.ok(!f.log.some((entry) => entry.startsWith("rpc:")), "被拒绝时不预扣额度");
});

test("回答入口：请求参数与预取时不同（识题阶段）时不采用预取的记忆", async () => {
  const f = answerHandler();
  const pending = f.call(ALICE, { phase: "question_extraction" });
  f.releaseAuth();
  await f.drain(await pending);
  assert.deepEqual(f.log.filter((entry) => entry.startsWith("memory:")), [`memory:${ALICE}:solve:question_extraction`]);
});

test("认证后记忆、笔记本、搜索与旧准入同时读取；笔记本失败阻断预扣和模型", async () => {
  const started: string[] = [];
  const gates = Object.fromEntries(["memory", "notebook", "search", "feature"].map(name => [name, deferred<void>()])) as Record<string, ReturnType<typeof deferred<void>>>;
  const hold = async (name: string) => { started.push(name); await gates[name].promise; };
  const handler = workerAI.createAskClaudeHandler({
    env: { DEEPSEEK_API_KEY: "offline" }, getClient: () => ({ rpc: async () => assert.fail("rejected preparation cannot reserve") }),
    requireUser: async () => ({ id: ALICE, user_metadata: {} }),
    getProductMode: async () => "subscriptions", assertModeFeature: async () => { await hold("feature"); },
    loadPromptMemories: async () => { await hold("memory"); return null; },
    loadNotebookStudyContext: async () => { await hold("notebook"); throw Object.assign(new Error("scope unavailable"), { statusCode: 503, reason: "feature_storage_unavailable" }); },
    loadSearchTools: async () => { await hold("search"); return null; },
    fetchImpl: async () => assert.fail("rejected preparation cannot call the provider"),
  } as any);
  const pending = handler({ httpMethod: "POST", headers: {}, body: JSON.stringify({
    subject: "math", mode: "solve", webSearch: true,
    notebookContext: { notebookId: "parallel-book", studyMode: "learn", l1: "Due", l2: "Selected" },
    messages: [{ role: "user", content: "Solve this" }],
  }) });
  await tick(); await tick();
  assert.deepEqual([...started].sort(), ["feature", "memory", "notebook", "search"]);
  for (const gate of Object.values(gates)) gate.resolve();
  const response: any = await pending;
  assert.equal(response.statusCode, 503);
  assert.equal(JSON.parse(response.body).reason, "feature_storage_unavailable");
});

test("原子准入等待全部提示输入，预扣包含记忆、笔记本及工具定义且保持启动顺序", async () => {
  const gates = Object.fromEntries(["memory", "notebook", "search"].map(name => [name, deferred<void>()])) as Record<string, ReturnType<typeof deferred<void>>>;
  const started: string[] = [], events: string[] = [];
  const hold = async (name: string) => { started.push(name); await gates[name].promise; };
  const definitions = [{ type: "function", function: { name: "web_search", description: "Search for study context", parameters: { type: "object", properties: {} } } }];
  let estimate: { inputTokenEstimate: number } | undefined, providerSystem = "";
  const client = { rpc: async (name: string, args: Record<string, any>) => {
    events.push(name);
    if (name === "admit_study_answer") return { data: [{ admission: "ok", ok: true, access_mode: "subscription", plan_key: "pro",
      quota_limit: 300, quota_used: 0, remaining: 300, topup_balance: 0, model_usage: {}, model_allowed: true,
      reservation_key: args.p_reservation_key, reserved_credits: args.p_reserved_credits, provider_started: false }], error: null };
    if (name === "mark_deepseek_provider_started") return { data: [{ ok: true, status: "provider_started" }], error: null };
    if (name === "record_deepseek_provider_usage") return { data: [{ ok: true, status: "provider_completed" }], error: null };
    if (name === "settle_deepseek_token_usage") return { data: [{ ok: true, status: "settled", charged_credits: 1, released_credits: 0, quota_used: 1, topup_balance: 0 }], error: null };
    throw new Error(`unexpected RPC ${name}`);
  } };
  const handler = workerAI.createAskClaudeHandler({
    env: { DEEPSEEK_API_KEY: "offline", STUDY_ADMISSION_RPC: "1" }, getClient: () => client,
    requireUser: async () => ({ id: ALICE, user_metadata: {} }),
    tokenPricingForModel: () => ({ provider: "deepseek", model: "deepseek-flash",
      rates: { inputPerToken: 1 / 24_000, cachedInputPerToken: 1 / 24_000, outputPerToken: 1 / 24_000, reasoningPerToken: 1 / 24_000, imagePerToken: 1 / 24_000 },
      imageTokenReservePerImage: 4096, maxCompletionTokens: 384_000 }),
    loadPromptMemories: async () => { await hold("memory"); return { text: "MEMORY_TOKEN", contextText: "MEMORY_TOKEN", ids: {}, used: [], tools: null, markUsed() {} }; },
    loadNotebookStudyContext: async () => { await hold("notebook"); return { text: "BOOK_TOKEN" }; },
    loadSearchTools: async () => { await hold("search"); return { definitions, execute: async () => ({ forModel: { ok: true } }), billableCalls: () => 0 }; },
    onTokenReservation: async ({ reservation }: any) => { events.push("reservation_callback"); estimate = reservation.estimate; },
    onProviderStarted: async () => { events.push("job_provider_started"); },
    fetchImpl: async (_url: unknown, init?: RequestInit) => {
      events.push("provider"); providerSystem = JSON.parse(String(init?.body)).messages[0].content;
      return new Response(`data: ${JSON.stringify({ id: "offline-provider", choices: [{ delta: { content: "Solved" }, finish_reason: "stop" }], usage: { prompt_tokens: 10, completion_tokens: 2 } })}\n\ndata: [DONE]\n\n`,
        { headers: { "Content-Type": "text/event-stream" } });
    },
  } as any);
  const pending = handler({ httpMethod: "POST", headers: {}, body: JSON.stringify({ subject: "math", mode: "solve", webSearch: true,
    notebookContext: { notebookId: "parallel-book", studyMode: "learn", l1: "Due", l2: "Selected" },
    messages: [{ role: "user", content: "Solve this" }],
  }) });
  await tick(); await tick();
  assert.deepEqual([...started].sort(), ["memory", "notebook", "search"]);
  gates.memory.resolve(); await tick();
  gates.notebook.resolve(); await tick();
  assert.equal(events.includes("admit_study_answer"), false);
  gates.search.resolve();
  const response: any = await pending;
  assert.equal(response.statusCode, 200, response.body);
  assert.match(providerSystem, /MEMORY_TOKEN/);
  assert.match(providerSystem, /BOOK_TOKEN/);
  assert.equal(estimate?.inputTokenEstimate, providerSystem.length + 1 + JSON.stringify(definitions).length + "Solve this".length);
  const ordered = ["admit_study_answer", "reservation_callback", "job_provider_started", "mark_deepseek_provider_started", "provider"];
  let previous = -1;
  for (const step of ordered) { const index = events.indexOf(step); assert.ok(index > previous, `${step}: ${events.join(",")}`); previous = index; }
});
