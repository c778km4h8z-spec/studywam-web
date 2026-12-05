import nodeTest from "node:test";
import assert from "node:assert/strict";

import { createMaxLearningInsightsHandler as nativeFactory } from "../cloudflare/api/handlers/max-learning-insights.ts";
import { legacyFixtureAdapter } from "./worker-contract-adapter.ts";
for (const [runtime, createMaxLearningInsightsHandler] of [["Cloudflare", legacyFixtureAdapter(nativeFactory)]]) {
const test = (name, run) => nodeTest(`${runtime}: ${name}`, run);
const USER = "40000000-0000-4000-8000-000000000001";
const event = (body) => ({ httpMethod: "POST", body: JSON.stringify(body) });
const bodyOf = (response) => JSON.parse(response.body);

function fixture(plan = "max", {
  generateResult,
  existingResult,
  quotaUsed = 0,
  topupBalance = 0,
} = {}) {
  const calls = { provider: 0, rpc: [] };
  const entitlement = {
    plan_key: plan,
    quota_limit: { free: 20, plus: 200, pro: 400, max: 3000 }[plan],
    quota_used: quotaUsed,
    topup_balance: topupBalance,
    period_started_at: "2026-09-01T00:00:00.000Z",
    period_ends_at: "2026-10-01T00:00:00.000Z",
  };
  const client = {
    from(table) {
      const q = {
        select() { return q; }, eq() { return q; }, not() { return q; }, limit() { return q; },
        async maybeSingle() {
          if (table === "usage_entitlements") return { data: entitlement, error: null };
          if (table === "payment_orders") return { data: null, error: null };
          if (table === "max_learning_insight_results") return { data: existingResult ? { result: existingResult } : null, error: null };
          return { data: null, error: null };
        },
      };
      return q;
    },
    rpc(name, args) {
      calls.rpc.push({ name, args });
      if (name === "max_gift_project_entitlement") {
        return { abortSignal: async () => ({ data: entitlement, error: null }) };
      }
      return { data: { ok: true, result: args.p_result }, error: null };
    },
  };
  const generate = async () => {
    calls.provider += 1;
    if (generateResult instanceof Error) throw generateResult;
    return generateResult || {
      content: [{ type: "text", text: JSON.stringify({
        summary: "根据现有记录形成的总结",
        findings: ["同类错误重复出现"],
        recommendations: ["复习对应错题"],
      }) }],
      providerUsage: {
        prompt_tokens: 100,
        completion_tokens: 50,
        completion_tokens_details: { reasoning_tokens: 10 },
      },
    };
  };
  const handler = createMaxLearningInsightsHandler({
    getClient: () => client,
    requireUser: async () => ({ id: USER }),
    getMode: async () => "subscriptions",
    generate,
    now: () => new Date("2026-09-10T00:00:00.000Z"),
  });
  return { handler, calls };
}

test("Free/Plus/Pro 直调四项 Max API 都在 provider 和 billing 前拒绝", async () => {
  for (const plan of ["free", "plus", "pro"]) {
    for (const action of ["weak_knowledge", "long_term_report", "review_plan", "batch_wrong_book"]) {
      const f = fixture(plan);
      const entries = action === "batch_wrong_book"
        ? Array.from({ length: 10 }, (_, i) => ({ id: `e${i}`, problem: `题${i}` }))
        : [{ id: "e", problem: "题" }];
      const response = await f.handler(event({
        action,
        operationId: "40000000-0000-4000-8000-000000000002",
        entries,
      }));
      assert.equal(response.statusCode, 403, `${plan}/${action}`);
      assert.equal(bodyOf(response).reason, "feature_locked");
      assert.equal(f.calls.provider, 0);
      assert.equal(f.calls.rpc.filter(({ name }) => name !== "max_gift_project_entitlement").length, 0);
    }
  }
});

test("Max 剩余额度不足时在 provider 和 billing 前拒绝", async () => {
  const f = fixture("max", { quotaUsed: 2999 });
  const response = await f.handler(event({
    action: "weak_knowledge",
    operationId: "40000000-0000-4000-8000-000000000099",
    entries: [{ id: "e", problem: "题" }],
  }));
  assert.equal(response.statusCode, 403);
  assert.equal(bodyOf(response).reason, "quota_exhausted");
  assert.equal(f.calls.provider, 0);
  assert.equal(f.calls.rpc.length, 0);
});

test("Max 四项功能使用 4/8/4 与批量 6/9/12 固定费用", async () => {
  const cases = [
    ["weak_knowledge", 1, "weak_knowledge", 4],
    ["long_term_report", 1, "long_term_report", 8],
    ["review_plan", 1, "review_plan", 4],
    ["batch_wrong_book", 10, "batch_wrong_book_10", 6],
    ["batch_wrong_book", 20, "batch_wrong_book_20", 9],
    ["batch_wrong_book", 30, "batch_wrong_book_30", 12],
  ];
  for (let i = 0; i < cases.length; i += 1) {
    const [action, count, chargedAction, cost] = cases[i];
    const f = fixture("max");
    const response = await f.handler(event({
      action,
      operationId: `40000000-0000-4000-8000-${String(100 + i).padStart(12, "0")}`,
      entries: Array.from({ length: count }, (_, index) => ({ id: `e${index}`, problem: `题${index}` })),
    }));
    assert.equal(response.statusCode, 200, action);
    assert.equal(f.calls.provider, 1);
    assert.equal(f.calls.rpc.length, 1);
    assert.equal(f.calls.rpc[0].name, "finish_max_learning_insight");
    assert.equal(f.calls.rpc[0].args.p_action, chargedAction);
    assert.equal(f.calls.rpc[0].args.p_cost, cost);
    assert.deepEqual(f.calls.rpc[0].args.p_metadata, {
      feature: action,
      requested_count: action === "batch_wrong_book" ? count : 1,
      input_tokens: 100,
      output_tokens: 50,
      reasoning_tokens: 10,
      charged_points: cost,
    });
  }
});

test("Max provider 失败或结果无法交付时不调用结算", async () => {
  const failed = fixture("max", { generateResult: Object.assign(new Error("truncated"), { reason: "ai_output_truncated" }) });
  const failedResponse = await failed.handler(event({
    action: "weak_knowledge",
    operationId: "40000000-0000-4000-8000-000000000200",
    entries: [{ id: "e", problem: "题" }],
  }));
  assert.equal(failedResponse.statusCode, 500);
  assert.equal(failed.calls.rpc.length, 0);

  const invalid = fixture("max", { generateResult: { content: [{ type: "text", text: "{}" }], providerUsage: {} } });
  const invalidResponse = await invalid.handler(event({
    action: "long_term_report",
    operationId: "40000000-0000-4000-8000-000000000201",
    history: [{ id: "h", problem: "记录" }],
  }));
  assert.equal(invalidResponse.statusCode, 502);
  assert.equal(bodyOf(invalidResponse).reason, "ai_output_invalid");
  assert.equal(invalid.calls.rpc.length, 0);
});

test("同一 operation 已有结果时直接复用，不再调用 provider 或扣费", async () => {
  const saved = { summary: "saved", findings: ["f"], recommendations: ["r"] };
  const f = fixture("max", { existingResult: saved });
  const response = await f.handler(event({
    action: "review_plan",
    operationId: "40000000-0000-4000-8000-000000000300",
    entries: [{ id: "e", problem: "题" }],
  }));
  assert.equal(response.statusCode, 200);
  assert.equal(bodyOf(response).reused, true);
  assert.equal(f.calls.provider, 0);
  assert.equal(f.calls.rpc.length, 0);
});

}
