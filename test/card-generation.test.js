import test from "node:test";
import assert from "node:assert/strict";
import {
  CARD_GENERATED_CARD_LIMIT,
  CARD_SUBJECTS,
  generatedCardKey,
  parseGeneratedCards,
  materializeCards,
} from "../shared/cardGeneration.ts";
import { mergeGeneratedCards } from "../src/flashcards/generatedCardStorage.ts";
import {
  CARD_GENERATION_SYSTEM_PROMPT,
  CARD_REGENERATION_SYSTEM_PROMPT,
  createCardJobHandlers,
} from "../cloudflare/compat/_lib/card-jobs.ts";
const id = "11111111-1111-4111-8111-111111111111";
const card = {
  front: "乘积求导要注意什么？",
  back: "分别求导后交叉相乘再相加。",
};
const event = (b) => ({
  httpMethod: "POST",
  headers: { "x-card-worker-secret": "secret" },
  body: JSON.stringify(b),
});
const job = () => ({
  id,
  user_id: "user-a",
  status: "queued",
  requested_count: 3,
  request_payload: { messages: [{ role: "user", content: "求导" }] },
});
function fixture(overrides = {}) {
  const row = job();
  let claims = 0,
    generations = 0,
    finishes = [];
  const q = {
    update(v) {
      this.values = v;
      return this;
    },
    eq() {
      return this;
    },
    not() {
      return this;
    },
    limit() {
      return this;
    },
    select() {
      return this;
    },
    maybeSingle: async () => ({ data: claims++ ? null : row, error: null }),
  };
  const client = {
    from: () => q,
    rpc: async (name, args) => {
      finishes.push(args);
      return { error: null };
    },
  };
  const handlers = createCardJobHandlers({
    getClient: () => client,
    assertActive: async () => {},
    env: {
      BATCH_CHECK_WORKER_SECRET: "secret",
      DEPLOY_PRIME_URL: "https://study-wam.example.test",
    },
    generate: async () => {
      generations++;
      return {
        content: [{ text: JSON.stringify({ cards: [card], note: "" }) }],
      };
    },
    ...overrides,
  });
  return {
    handlers,
    row,
    finishes,
    get generations() {
      return generations;
    },
  };
}
test("拒绝截断、重复、超量卡片，允许看不清返回空结果", () => {
  assert.throws(() => parseGeneratedCards('{"cards":[', 3));
  assert.throws(() =>
    parseGeneratedCards(JSON.stringify({ cards: [card, card], note: "" }), 3),
  );
  assert.throws(() =>
    parseGeneratedCards(JSON.stringify({ cards: [card], note: "" }), 0),
  );
  assert.deepEqual(
    parseGeneratedCards('{"cards":[],"note":"图中文字看不清"}', 3),
    { cards: [], note: "图中文字看不清" },
  );
});

test("学习卡片提示词保持快速复习边界，并限制生成记录上限", () => {
  assert.match(CARD_GENERATION_SYSTEM_PROMPT, /不是“根据错题出新题”/);
  assert.match(CARD_GENERATION_SYSTEM_PROMPT, /不要要求计算、推导、补步骤/);
  assert.match(CARD_GENERATION_SYSTEM_PROMPT, /脱离题面也能快速记忆/);
  assert.equal(CARD_GENERATED_CARD_LIMIT, 20);
  assert.equal(CARD_SUBJECTS.includes("其他"), true);
  assert.equal(generatedCardKey(id, 0, {}), `${id}:0`);
});

function cardManagementFixture() {
  const rows = [
    {
      id,
      user_id: "user-a",
      status: "succeeded",
      cards: [
        { front: "核心一", back: "答案一" },
        { front: "核心二", back: "答案二" },
      ],
    },
    {
      id: "22222222-2222-4222-8222-222222222222",
      user_id: "user-a",
      status: "succeeded",
      cards: [{ front: "核心三", back: "答案三" }],
    },
    {
      id: "33333333-3333-4333-8333-333333333333",
      user_id: "user-a",
      status: "failed",
      cards: [],
    },
  ];
  function chain(table) {
    if (table !== "card_generation_jobs") throw new Error(`unexpected table ${table}`);
    const filters = [];
    let operation = "select";
    let values = null;
    const q = {
      select() { return q; },
      eq(field, value) { filters.push({ field, value }); return q; },
      in(field, valuesToMatch) { filters.push({ field, values: valuesToMatch }); return q; },
      update(next) { operation = "update"; values = next; return q; },
      delete() { operation = "delete"; return q; },
      maybeSingle: async () => {
        const matched = rows.filter((row) => filters.every((filter) =>
          filter.values ? filter.values.includes(row[filter.field]) : String(row[filter.field]) === String(filter.value),
        ));
        if (operation === "update") matched.forEach((row) => Object.assign(row, values));
        if (operation === "delete") matched.forEach((row) => rows.splice(rows.indexOf(row), 1));
        return { data: matched[0] || null, error: null };
      },
      then(resolve, reject) {
        const matched = rows.filter((row) => filters.every((filter) =>
          filter.values ? filter.values.includes(row[filter.field]) : String(row[filter.field]) === String(filter.value),
        ));
        if (operation === "update") matched.forEach((row) => Object.assign(row, values));
        if (operation === "delete") matched.forEach((row) => rows.splice(rows.indexOf(row), 1));
        Promise.resolve({ data: operation === "select" ? matched : null, error: null }).then(resolve, reject);
      },
    };
    return q;
  }
  return {
    rows,
    handlers: createCardJobHandlers({
      getClient: () => ({ from: chain }),
      requireUser: async () => ({ id: "user-a" }),
      env: { BATCH_CHECK_WORKER_SECRET: "secret" },
    }),
  };
}

test("学习卡片生成记录支持单条和批量删除，不影响已保存卡片副本", async () => {
  const s = cardManagementFixture();
  const one = await s.handlers.api(event({
    action: "delete_cards",
    refs: [{ jobId: id, cardKey: `${id}:0` }],
  }));
  assert.equal(one.statusCode, 200);
  assert.equal(JSON.parse(one.body).removed, 1);
  assert.equal(s.rows[0].cards.length, 1);

  const batch = await s.handlers.api(event({
    action: "delete_cards",
    refs: [
      { jobId: id, cardKey: `${id}:1` },
      { jobId: "22222222-2222-4222-8222-222222222222", cardKey: "22222222-2222-4222-8222-222222222222:0" },
    ],
  }));
  assert.equal(batch.statusCode, 200);
  assert.equal(JSON.parse(batch.body).removed, 2);
  assert.equal(s.rows.some((row) => row.id === id), false);
  assert.equal(s.rows.some((row) => row.status === "failed"), true);
});
test("同一生成记录重复领取保留已有复习进度，不重复添加", () => {
  const generated = materializeCards({
    id,
    cards: [card],
    subject: "数学",
    chapter: "微积分",
    created_at: "2026-09-08T00:00:00Z",
  });
  const reviewed = [{ ...generated[0], reviewCount: 4 }];
  assert.deepEqual(mergeGeneratedCards(reviewed, generated), reviewed);
});
test("单张或批量领取时保留生成卡片的原始序号", () => {
  const generated = materializeCards({
    id,
    cards: [card, { front: "核心二", back: "答案二" }],
    subject: "数学",
    chapter: "微积分",
    created_at: "2026-09-08T00:00:00Z",
  });
  assert.equal(generated[1].id, `ai-card-${id}-1`);
  assert.equal(generated[1].front, "核心二");
});
test("后台重复派发不会重复生成，结果交给一次原子结算", async () => {
  const s = fixture();
  await s.handlers.worker(event({ jobId: id }));
  await s.handlers.worker(event({ jobId: id }));
  assert.equal(s.generations, 1);
  assert.equal(s.finishes.length, 1);
  assert.deepEqual(s.finishes[0].p_cards, [{ ...card, generatedId: `${id}:0` }]);
  assert.equal(s.finishes[0].p_failed, false);
});

test("重新生成只替换一张卡片，并沿用快速复习提示词而非难度出题", async () => {
  const replacementId = "44444444-4444-4444-8444-444444444444";
  const replacement = {
    id: replacementId,
    user_id: "user-a",
    status: "queued",
    card_key: `${id}:0`,
    request_payload: { messages: [{ role: "user", content: "核心知识点" }] },
  };
  let claimed = false;
  let generationPrompt = "";
  let generationCount = 0;
  let rpcName = "";
  let rpcArgs;
  const q = {
    update() { return q; },
    eq() { return q; },
    select() { return q; },
    maybeSingle: async () => {
      if (claimed) return { data: null, error: null };
      claimed = true;
      return { data: replacement, error: null };
    },
  };
  const handlers = createCardJobHandlers({
    getClient: () => ({
      from: () => q,
      rpc: async (name, args) => {
        rpcName = name;
        rpcArgs = args;
        return { error: null };
      },
    }),
    assertActive: async () => {},
    env: { BATCH_CHECK_WORKER_SECRET: "secret" },
    generate: async (_messages, prompt) => {
      generationCount += 1;
      generationPrompt = prompt;
      return { content: [{ text: JSON.stringify({ cards: [{ front: "核心概念是什么？", back: "精炼答案。" }], note: "" }) }] };
    },
  });

  await handlers.worker(event({ replacementId }));
  await handlers.worker(event({ replacementId }));

  assert.equal(generationCount, 1);
  assert.equal(rpcName, "finish_card_generation_replacement");
  assert.deepEqual(rpcArgs.p_card, {
    front: "核心概念是什么？",
    back: "精炼答案。",
    generatedId: `${id}:0`,
  });
  // The reply-language rule follows the task prompt (shared/replyLanguage.ts).
  assert.ok(generationPrompt.startsWith(CARD_REGENERATION_SYSTEM_PROMPT));
  assert.match(generationPrompt.slice(CARD_REGENERATION_SYSTEM_PROMPT.length), /^\n\n回复语言：/);
  assert.match(generationPrompt, /不要生成任何新的练习题/);
  assert.doesNotMatch(generationPrompt, /难度分阶/);
});

test("后台执行前重新检查封禁，禁止调用供应商", async () => {
  const s = fixture({
    assertActive: async () => {
      throw Object.assign(new Error("banned"), { reason: "account_banned" });
    },
  });
  await s.handlers.worker(event({ jobId: id }));
  assert.equal(s.generations, 0);
  assert.equal(s.finishes[0].p_failed, true);
});
test("生成失败保存不扣量的失败结果，错误 worker 密钥不能领取任务", async () => {
  const s = fixture({
    generate: async () => {
      throw new Error("timeout");
    },
  });
  await s.handlers.worker(event({ jobId: id }));
  assert.equal(s.finishes[0].p_failed, true);
  const wrong = await fixture().handlers.worker({
    ...event({ jobId: id }),
    headers: {},
  });
  assert.equal(wrong.statusCode, 403);
});
test("免费账号在收费模式下不能提交生成任务", async () => {
  let inserts = 0;
  const q = {
    select() {
      return this;
    },
    eq() {
      return this;
    },
    not() {
      return this;
    },
    limit() {
      return this;
    },
    maybeSingle: async () => ({ data: null, error: null }),
  };
  const client = {
    from: () => ({
      ...q,
      insert() {
        inserts++;
        return q;
      },
    }),
  };
  const h = createCardJobHandlers({
    getClient: () => client,
    requireUser: async () => ({ id: "user-a" }),
    getMode: async () => "subscriptions",
  });
  const response = await h.api(
    event({
      action: "submit",
      id,
      sourceId: "entry",
      problem: "求导",
      chapter: "微积分",
      subject: "数学",
      count: 3,
    }),
  );
  assert.equal(response.statusCode, 403);
  assert.equal(JSON.parse(response.body).reason, "feature_locked");
  assert.equal(inserts, 0);
});

function pendingCardSubmitFixture({ planKey = "pro", quotaLimit = 13, quotaUsed = 0 } = {}) {
  let inserts = 0;
  const usage = {
    user_id: "user-a",
    plan_key: "free",
    unlocked: false,
    quota_limit: quotaLimit,
    quota_used: quotaUsed,
    topup_balance: 0,
    period_ends_at: null,
  };
  const pending = {
    order_id: "pending-card-order",
    status: "pending_review",
    payment_kind: "new",
    advance_tier: "new",
    expires_at: "2099-01-01T00:00:00.000Z",
    plan_key: planKey,
  };
  const jobRow = {
    id,
    status: "queued",
    requested_count: 3,
    created_at: new Date().toISOString(),
    last_dispatched_at: null,
  };
  function chain(table) {
    let updated = false;
    let inserted = false;
    const q = {
      update() { updated = true; return q; },
      insert() { inserted = true; inserts += 1; return q; },
      eq() { return q; },
      not() { return q; },
      limit() { return q; },
      is() { return q; },
      in() { return q; },
      lt() { return q; },
      select() { return q; },
      async maybeSingle() {
        if (table === "usage_entitlements") return { data: usage, error: null };
        if (table === "payment_orders") return { data: pending, error: null };
        if (inserted) return { data: jobRow, error: null };
        if (updated) return { data: { id }, error: null };
        return { data: null, error: null };
      },
    };
    return q;
  }
  const client = { from: (table) => chain(table) };
  const handlers = createCardJobHandlers({
    getClient: () => client,
    requireUser: async () => ({ id: "user-a" }),
    getMode: async () => "subscriptions",
    env: {
      BATCH_CHECK_WORKER_SECRET: "secret",
      DEPLOY_PRIME_URL: "https://study-wam.example.test",
    },
    fetchImpl: async () => ({ ok: true }),
  });
  return { handlers, get inserts() { return inserts; } };
}

test("pending Pro 用户的卡片生成提交使用 effective feature，而不是原始 free plan", async () => {
  const s = pendingCardSubmitFixture({ planKey: "pro" });
  const response = await s.handlers.api(event({
    action: "submit",
    id,
    sourceId: "entry",
    problem: "求导",
    chapter: "微积分",
    subject: "数学",
    count: 3,
  }));

  assert.equal(response.statusCode, 202, response.body);
  assert.equal(s.inserts, 1);
});

test("pending Max 用户卡片生成仍按真实剩余额度拒绝，不把权限错误伪装成套餐锁定", async () => {
  const s = pendingCardSubmitFixture({ planKey: "max", quotaLimit: 3, quotaUsed: 3 });
  const response = await s.handlers.api(event({
    action: "submit",
    id,
    sourceId: "entry",
    problem: "求导",
    chapter: "微积分",
    subject: "数学",
    count: 1,
  }));

  assert.equal(response.statusCode, 403);
  assert.equal(JSON.parse(response.body).reason, "advance_pending_exhausted");
  assert.equal(s.inserts, 0);
});

test("AI 卡片的复习日按本地日历：东八区早上 7 点生成的卡当天到期，不是前一天", async () => {
  const { materializeCards } = await import("../shared/cardGeneration.ts");
  const previous = process.env.TZ;
  process.env.TZ = "Asia/Shanghai";
  try {
    const [card] = materializeCards({ id: "j", cards: [{ front: "f", back: "b" }], subject: "math", chapter: "", created_at: "2026-10-16T23:30:00.000Z" });
    assert.equal(card.nextReview, "2026-10-17");
    assert.equal(card.dateAdded, "2026-10-17");
  } finally {
    if (previous === undefined) delete process.env.TZ; else process.env.TZ = previous;
  }
});
