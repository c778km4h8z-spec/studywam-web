import test from "node:test";
import assert from "node:assert/strict";
import {
  MAX_PRACTICE_IMAGES,
  MAX_PRACTICE_QUESTIONS,
  MAX_SOURCE_WRONG_BOOK_ENTRIES,
  PRACTICE_MAX_PROVIDER_CALLS,
  PRACTICE_SUBJECTS,
  normalizeQuestionText,
  parseGeneratedQuestionsPartial,
  parseGeneratedQuestions,
} from "../shared/practiceGeneration.ts";
import { CARD_SUBJECTS } from "../shared/cardGeneration.ts";
import { createPracticeJobHandlers } from "../cloudflare/compat/_lib/practice-jobs.ts";

const id = "22222222-2222-4222-8222-222222222222";
const sourceIds = ["entry-a", "entry-b"];
const question = {
  sourceId: "entry-a",
  focus: "把负号漏在括号外",
  stem: "化简 3-(2x-5) 并求 x=2 时的值。",
  answer: "8-2x；x=2 时为 4。",
  explanation: "先把括号前的负号分配到每一项。",
};
const png = `data:image/png;base64,${"A".repeat(8)}`;
const event = (b) => ({
  httpMethod: "POST",
  headers: { "x-practice-worker-secret": "secret" },
  body: JSON.stringify(b),
});
const job = () => ({
  id,
  user_id: "user-a",
  status: "queued",
  // This fixture isolates duplicate worker dispatch. Keep the requested output
  // at one question so the quality-repair loop does not intentionally make a
  // second provider call to fill missing slots.
  requested_count: 1,
  source_ids: sourceIds,
  request_payload: { messages: [{ role: "user", content: "错题" }] },
});

function fixture(overrides = {}) {
  const { job: jobOverrides = {}, ...handlerOverrides } = overrides;
  const row = { ...job(), ...jobOverrides };
  let claims = 0,
    generations = 0;
  const finishes = [];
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
  const handlers = createPracticeJobHandlers({
    getClient: () => client,
    assertActive: async () => {},
    env: {
      BATCH_CHECK_WORKER_SECRET: "secret",
      DEPLOY_PRIME_URL: "https://study-wam.example.test",
    },
    generate: async () => {
      generations++;
      return {
        content: [{ text: JSON.stringify({ questions: [question], note: "" }) }],
      };
    },
    ...handlerOverrides,
  });
  return {
    handlers,
    finishes,
    get generations() {
      return generations;
    },
  };
}

// 提交阶段用的客户端：没有已存在的同 id 任务，也记录有没有真的落库。
function submitFixture(overrides = {}) {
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
  const handlers = createPracticeJobHandlers({
    getClient: () => client,
    requireUser: async () => ({ id: "user-a" }),
    getMode: async () => "subscriptions",
    env: { BATCH_CHECK_WORKER_SECRET: "secret" },
    ...overrides,
  });
  return {
    handlers,
    get inserts() {
      return inserts;
    },
  };
}

function managementFixture() {
  const secondJobId = "33333333-3333-4333-8333-333333333333";
  const rows = [
    {
      id,
      user_id: "user-a",
      status: "succeeded",
      questions: [
        { generatedId: `${id}:0`, stem: "第一道生成题", answer: "答案一" },
        { generatedId: `${id}:1`, stem: "第二道生成题", answer: "答案二" },
      ],
    },
    {
      id: secondJobId,
      user_id: "user-a",
      status: "succeeded",
      questions: [
        { generatedId: `${secondJobId}:0`, stem: "批量题一", answer: "答案", wrongBookEntryId: "wrong-book-2" },
        { generatedId: `${secondJobId}:1`, stem: "批量题二", answer: "答案", wrongBookEntryId: "wrong-book-3" },
      ],
    },
    { id: "44444444-4444-4444-8444-444444444444", user_id: "user-a", status: "failed", questions: [] },
    { id: "55555555-5555-4555-8555-555555555555", user_id: "user-a", status: "queued", questions: [] },
  ];
  function matches(row, filters) {
    return filters.every((filter) => filter.kind === "eq"
      ? String(row[filter.field]) === String(filter.value)
      : filter.values.map(String).includes(String(row[filter.field])));
  }
  function chain(table) {
    const filters = [];
    let operation = "select";
    let values = null;
    const q = {
      select() { return q; },
      eq(field, value) { filters.push({ kind: "eq", field, value }); return q; },
      in(field, value) { filters.push({ kind: "in", field, values: value }); return q; },
      limit() { return q; },
      update(next) { operation = "update"; values = next; return q; },
      delete() { operation = "delete"; return q; },
      async maybeSingle() {
        const matched = rows.filter((row) => matches(row, filters));
        if (operation === "update") {
          matched.forEach((row) => Object.assign(row, values));
        } else if (operation === "delete") {
          matched.forEach((row) => rows.splice(rows.indexOf(row), 1));
        }
        return { data: operation === "select" ? (matched[0] || null) : (matched[0] || null), error: null };
      },
      then(resolve, reject) {
        const matched = rows.filter((row) => matches(row, filters));
        if (operation === "update") {
          matched.forEach((row) => Object.assign(row, values));
        } else if (operation === "delete") {
          matched.forEach((row) => rows.splice(rows.indexOf(row), 1));
        }
        Promise.resolve({ data: operation === "select" ? matched : null, error: null }).then(resolve, reject);
      },
    };
    if (table !== "practice_generation_jobs") throw new Error(`unexpected table ${table}`);
    return q;
  }
  const handlers = createPracticeJobHandlers({
    getClient: () => ({ from: chain }),
    requireUser: async () => ({ id: "user-a" }),
    env: { BATCH_CHECK_WORKER_SECRET: "secret" },
  });
  return { handlers, rows, secondJobId };
}

test("拒绝截断、超量、重复以及对不上所选错题的出题结果", () => {
  assert.throws(() => parseGeneratedQuestions('{"questions":[', 3, sourceIds));
  assert.throws(() =>
    parseGeneratedQuestions(
      JSON.stringify({ questions: [question, question], note: "" }),
      3,
      sourceIds,
    ),
  );
  assert.throws(() =>
    parseGeneratedQuestions(
      JSON.stringify({ questions: [question], note: "" }),
      0,
      sourceIds,
    ),
  );
  // 出的题必须挂回用户真正选中的错题，否则界面上说不清它在练什么。
  assert.throws(() =>
    parseGeneratedQuestions(
      JSON.stringify({
        questions: [{ ...question, sourceId: "entry-z" }],
        note: "",
      }),
      3,
      sourceIds,
    ),
  );
  assert.throws(() =>
    parseGeneratedQuestions(
      JSON.stringify({ questions: [{ ...question, answer: "" }], note: "" }),
      3,
      sourceIds,
    ),
  );
  assert.deepEqual(
    parseGeneratedQuestions('{"questions":[],"note":"条件不足"}', 3, sourceIds),
    { questions: [], note: "条件不足" },
  );
});

test("格式化差异和源题复制都会被服务端去重拦截", () => {
  assert.equal(
    normalizeQuestionText(" \\( 3 - (2x - 5) \\) "),
    normalizeQuestionText("$3-(2x-5)$"),
  );
  const source = { id: "entry-a", problem: "\\(3 - (2x - 5)\\)" };
  assert.throws(() => parseGeneratedQuestions(
    JSON.stringify({ questions: [{ ...question, sourceId: "entry-b", stem: "$3-(2x-5)$" }], note: "" }),
    1,
    ["entry-a", "entry-b"],
    { sourceQuestions: [source] },
  ), /复制了源错题/);
  const nearDuplicates = parseGeneratedQuestionsPartial(
    JSON.stringify({
      questions: [
        { ...question, stem: "求 y = \\frac{x}{2}" },
        { ...question, stem: "求 y=\\dfrac{x}{2}" },
      ],
      note: "",
    }),
    2,
    sourceIds,
  );
  assert.equal(nearDuplicates.questions.length, 1);
  assert.match(nearDuplicates.issues[0].reason, /重复/);
});

test("生成题管理的单题、批量、清理和清空都只改暂存记录", async () => {
  const s = managementFixture();
  const add = await s.handlers.api(event({
    action: "mark_added",
    jobId: id,
    questionKey: `${id}:0`,
    wrongBookEntryId: "wrong-book-1",
  }));
  assert.equal(add.statusCode, 200);
  assert.equal(s.rows[0].questions[0].wrongBookEntryId, "wrong-book-1");
  const replay = await s.handlers.api(event({
    action: "mark_added",
    jobId: id,
    questionKey: `${id}:0`,
    wrongBookEntryId: "wrong-book-1",
  }));
  assert.equal(replay.statusCode, 200);
  assert.equal(s.rows[0].questions[0].wrongBookEntryId, "wrong-book-1");

  const clean = await s.handlers.api(event({ action: "clear_questions", onlyUnlinked: true }));
  assert.equal(clean.statusCode, 200);
  assert.equal(s.rows[0].questions.length, 1);
  assert.equal(s.rows[0].questions[0].wrongBookEntryId, "wrong-book-1");

  const singleDelete = await s.handlers.api(event({
    action: "delete_questions",
    refs: [{ jobId: id, questionKey: `${id}:0` }],
  }));
  assert.equal(singleDelete.statusCode, 200);
  assert.equal(JSON.parse(singleDelete.body).removed, 1);
  assert.equal(s.rows[0].questions.length, 0);

  const batchDelete = await s.handlers.api(event({
    action: "delete_questions",
    refs: [
      { jobId: s.secondJobId, questionKey: `${s.secondJobId}:0` },
      { jobId: s.secondJobId, questionKey: `${s.secondJobId}:1` },
    ],
  }));
  assert.equal(batchDelete.statusCode, 200);
  assert.equal(JSON.parse(batchDelete.body).removed, 2);
  const clearAll = await s.handlers.api(event({ action: "clear_questions", onlyUnlinked: false }));
  assert.equal(clearAll.statusCode, 200);
  assert.equal(s.rows.some((row) => row.status === "queued"), true);
  assert.equal(s.rows.some((row) => row.status === "failed"), false);
  // A wrong-book entry is a separate local/cloud asset and is never addressed
  // by generated-record deletion.
  assert.equal(s.rows[0]?.questions?.length ?? 0, 0);
});

test("后台重复派发不会重复出题，结果交给一次原子结算", async () => {
  const s = fixture();
  await s.handlers.worker(event({ jobId: id }));
  await s.handlers.worker(event({ jobId: id }));
  assert.equal(s.generations, 1);
  assert.equal(s.finishes.length, 1);
  assert.deepEqual(s.finishes[0].p_questions, [{
    ...question,
    difficulty: "similar",
    variationType: "changed_values",
    sourceConcept: question.focus,
    generatedId: `${id}:0`,
  }]);
  assert.equal(s.finishes[0].p_failed, false);
});

test("质量修复只补重复槽位，整个初始 operation 只保存一次", async () => {
  const replacementQuestion = { ...question, stem: "求 2x+1=7 的 x。", answer: "x=3。" };
  let calls = 0;
  const s = fixture({
    job: { requested_count: 2 },
    generate: async () => {
      calls += 1;
      return {
        content: [{ text: JSON.stringify({
          questions: calls === 1
            ? [question, { ...question, stem: ` ${question.stem} ` }]
            : [replacementQuestion],
          note: "",
        }) }],
      };
    },
  });
  await s.handlers.worker(event({ jobId: id }));
  assert.equal(calls, 2);
  assert.equal(calls <= PRACTICE_MAX_PROVIDER_CALLS, true);
  assert.equal(s.finishes.length, 1);
  assert.equal(s.finishes[0].p_failed, false);
  assert.deepEqual(s.finishes[0].p_questions.map((item) => item.stem), [question.stem, replacementQuestion.stem]);
  assert.match(s.finishes[0].p_note, /自动修复/);
});

test("质量修复达到上限时安全部分交付，不无限调用供应商或重复结算", async () => {
  const second = { ...question, stem: "解方程 2x+3=9。", answer: "x=3。" };
  let calls = 0;
  const s = fixture({
    job: { requested_count: 3 },
    generate: async () => {
      calls += 1;
      const questions = calls === 1
        ? [question, { ...question, stem: ` ${question.stem} ` }]
        : calls === 2
          ? [second]
          : [{ ...second, stem: ` ${second.stem} ` }];
      return { content: [{ text: JSON.stringify({ questions, note: "" }) }] };
    },
  });
  await s.handlers.worker(event({ jobId: id }));
  assert.equal(calls, PRACTICE_MAX_PROVIDER_CALLS);
  assert.equal(s.finishes.length, 1);
  assert.equal(s.finishes[0].p_failed, false);
  assert.equal(s.finishes[0].p_questions.length, 2);
  assert.match(s.finishes[0].p_note, /成功生成2道/);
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

test("出题失败保存不扣量的失败结果，错误 worker 密钥不能领取任务", async () => {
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

test("免费账号在收费模式下不能提交出题任务", async () => {
  const s = submitFixture();
  const response = await s.handlers.api(
    event({
      action: "submit",
      id,
      subject: "数学",
      count: 3,
      sources: [
        { id: "entry-a", problem: "化简", chapter: "整式", category: "粗心", images: [] },
      ],
    }),
  );
  assert.equal(response.statusCode, 403);
  assert.equal(JSON.parse(response.body).reason, "feature_locked");
  assert.equal(s.inserts, 0);
});

function pendingPracticeSubmitFixture({ planKey = "pro", quotaLimit = 13, quotaUsed = 0 } = {}) {
  let inserts = 0;
  let insertedPayload = null;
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
    order_id: "pending-practice-order",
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
      insert(values) { inserted = true; insertedPayload = values; inserts += 1; return q; },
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
  const handlers = createPracticeJobHandlers({
    getClient: () => client,
    requireUser: async () => ({ id: "user-a" }),
    getMode: async () => "subscriptions",
    env: {
      BATCH_CHECK_WORKER_SECRET: "secret",
      DEPLOY_PRIME_URL: "https://study-wam.example.test",
    },
    fetchImpl: async () => ({ ok: true }),
  });
  return {
    handlers,
    get inserts() { return inserts; },
    get insertedPayload() { return insertedPayload; },
  };
}

test("pending Pro 用户的 practice generation 使用 effective feature，而不是原始 free plan", async () => {
  const s = pendingPracticeSubmitFixture({ planKey: "pro" });
  const response = await s.handlers.api(event({
    action: "submit",
    id,
    subject: "数学",
    count: 3,
    sources: [{ id: "entry-a", problem: "化简", chapter: "整式", category: "粗心", images: [] }],
  }));

  assert.equal(response.statusCode, 202, response.body);
  assert.equal(s.inserts, 1);
});

test("6 道源错题和 6 道输出被作为一次请求提交，不产生乘法数量", async () => {
  const s = pendingPracticeSubmitFixture({ planKey: "pro" });
  const sources = Array.from({ length: 6 }, (_, index) => ({
    id: `entry-${index + 1}`,
    problem: `题目 ${index + 1}`,
    chapter: "整式",
    category: "符号",
    images: [],
  }));
  const response = await s.handlers.api(event({
    action: "submit",
    id,
    subject: "数学",
    count: 6,
    difficultyStrategy: "progressive",
    sources,
  }));
  assert.equal(response.statusCode, 202, response.body);
  assert.equal(s.inserts, 1);
  assert.equal(s.insertedPayload.requested_count, 6);
  assert.equal(s.insertedPayload.source_ids.length, 6);
  const prompt = s.insertedPayload.request_payload.messages[0].content[0].text;
  assert.match(prompt, /一次 batch 综合分析全部源错题/);
  assert.match(prompt, /"本次总输出数量":6/);
  assert.equal(prompt.includes("每道错题分别生成"), false);
});

test("pending Max 用户 practice generation 额度不足时返回预支额度原因", async () => {
  const s = pendingPracticeSubmitFixture({ planKey: "max", quotaLimit: 3, quotaUsed: 3 });
  const response = await s.handlers.api(event({
    action: "submit",
    id,
    subject: "数学",
    count: 1,
    sources: [{ id: "entry-a", problem: "化简", chapter: "整式", category: "粗心", images: [] }],
  }));

  assert.equal(response.statusCode, 403);
  assert.equal(JSON.parse(response.body).reason, "advance_pending_exhausted");
  assert.equal(s.inserts, 0);
});

test("所选错题数量与图片总数都有上限，超了不落库", async () => {
  const s = submitFixture({ getMode: async () => "all_free" });
  const source = (n) => ({
    id: `entry-${n}`,
    problem: "题",
    chapter: "章",
    category: "原因",
    images: [],
  });
  const tooMany = await s.handlers.api(
    event({
      action: "submit",
      id,
      subject: "数学",
      count: 3,
      sources: Array.from({ length: 9 }, (_, i) => source(i)),
    }),
  );
  assert.equal(tooMany.statusCode, 400);

  const tooManyImages = await s.handlers.api(
    event({
      action: "submit",
      id,
      subject: "数学",
      count: 3,
      sources: [
        { ...source(1), images: Array(MAX_PRACTICE_IMAGES).fill(png) },
        { ...source(2), images: [png] },
      ],
    }),
  );
  assert.equal(tooManyImages.statusCode, 400);
  assert.match(JSON.parse(tooManyImages.body).error, /图片/);
  assert.equal(s.inserts, 0);
});

test("既没有文字也没有图片的错题不能用来出题", async () => {
  const s = submitFixture({ getMode: async () => "all_free" });
  const response = await s.handlers.api(
    event({
      action: "submit",
      id,
      subject: "数学",
      count: 2,
      sources: [{ id: "entry-a", problem: "   ", chapter: "章", category: "", images: [] }],
    }),
  );
  assert.equal(response.statusCode, 400);
  assert.equal(s.inserts, 0);
});

test("「其他」在出题和卡片两条流水线上都被接受", () => {
  // 「其他」是一门正式学科，错题本里会有它的错题；服务端漏掉它时
  // 用户选完只会拿到一句 400，前端看不出是白名单的问题。
  assert.ok(PRACTICE_SUBJECTS.includes("其他"));
  assert.ok(CARD_SUBJECTS.includes("其他"));
  for (const subject of ["数学", "物理", "化学", "生物"]) {
    assert.ok(PRACTICE_SUBJECTS.includes(subject));
    assert.ok(CARD_SUBJECTS.includes(subject));
  }
});
