import test from "node:test";
import assert from "node:assert/strict";
import {
  containsSensitivePersonalInfo,
  memoryFingerprint,
  memoryLimitForPlan, MEMORY_UNLIMITED,
  normalizeMemoryContent,
  renderMemoriesForPrompt,
  validateMemoryInput,
} from "../shared/learningMemory.ts";
import { createLearningMemoryHandler } from "../cloudflare/api/handlers/learning-memory.ts";
import {
  createMemoryService,
  learningMemoryEnabled,
  MemoryStoreError,
  type MemoryStore,
} from "../cloudflare/api/memory/service.ts";
import { memoryStore } from "./support-memory-store.ts";

test("记忆规则：套餐上限、规范化指纹、敏感信息拦截", async () => {
  // Free keeps up to 100 (an unknown plan counts as Free); paid plans and developers have no cap (2026-10-17).
  for (const plan of ["free", "unknown"]) assert.equal(memoryLimitForPlan(plan), 100, plan);
  for (const plan of ["plus", "pro", "max", "lifetime"]) assert.equal(memoryLimitForPlan(plan), MEMORY_UNLIMITED, plan);
  assert.equal(memoryLimitForPlan("free", { developer: true }), MEMORY_UNLIMITED);

  assert.equal(normalizeMemoryContent(" 喜欢先看图，再看公式。 "), normalizeMemoryContent("喜欢先看图再看公式"));
  assert.equal(normalizeMemoryContent("ＡＢＣ　def"), "abcdef");
  assert.equal(await memoryFingerprint("喜欢先看图，再看公式。"), await memoryFingerprint("喜欢先看图再看公式"));
  assert.match(await memoryFingerprint("x"), /^[0-9a-f]{64}$/);

  for (const text of ["我的手机是 138 1234 5678", "+86-13812345678", "邮箱 a.b@example.com",
    "身份证 11010519491231002X", "住在人民路 12 号", "3栋2单元501室"]) {
    assert.equal(containsSensitivePersonalInfo(text), true, text);
  }
  for (const text of ["喜欢先看图再看公式", "11 月中旬期中考试", "初二，用人教版物理", "第 2 秒内位移是 3 m"]) {
    assert.equal(containsSensitivePersonalInfo(text), false, text);
  }
});

test("记忆输入校验：空、超长、敏感、类型、学科、引用", () => {
  assert.deepEqual(validateMemoryInput({ content: "  " }), { ok: false, reason: "empty" });
  assert.deepEqual(validateMemoryInput({ content: "。，" }), { ok: false, reason: "empty" });
  assert.deepEqual(validateMemoryInput({ content: "字".repeat(201) }), { ok: false, reason: "too_long" });
  assert.equal(validateMemoryInput({ content: "字".repeat(200) }).ok, true);
  assert.deepEqual(validateMemoryInput({ content: "电话 13812345678" }), { ok: false, reason: "sensitive" });
  assert.deepEqual(validateMemoryInput({ content: "x", kind: "secret" }), { ok: false, reason: "invalid_kind" });
  assert.deepEqual(validateMemoryInput({ content: "x", subject: "history" }), { ok: false, reason: "invalid_subject" });
  assert.deepEqual(validateMemoryInput({ content: "x", evidence: [{ type: "entry" }] }), { ok: false, reason: "invalid_evidence" });
  const ok = validateMemoryInput({ content: " 喜欢   先看图 ", subject: "physics", evidence: [{ type: "entry", id: "e1" }] });
  assert.deepEqual(ok, { ok: true, content: "喜欢 先看图", kind: "other", subject: "physics", evidence: [{ type: "entry", id: "e1" }] });
});

test("记忆开关：总开关或名单", () => {
  assert.equal(learningMemoryEnabled({}, "u1"), false);
  assert.equal(learningMemoryEnabled({ LEARNING_MEMORY_ENABLED: "1" }, "u1"), true);
  assert.equal(learningMemoryEnabled({ LEARNING_MEMORY_ENABLED: "0", LEARNING_MEMORY_ALLOWLIST: "u0, u1\nu2" }, "u1"), true);
  assert.equal(learningMemoryEnabled({ LEARNING_MEMORY_ALLOWLIST: "u0,u2" }, "u1"), false);
});

const USER = { id: "user-1" } as any;
function handler({ limit = 50, env = { LEARNING_MEMORY_ENABLED: "1" } as Record<string, string>, store = memoryStore().store } = {}) {
  const handle = createLearningMemoryHandler({
    getClient: () => ({}) as any,
    requireUser: async () => USER,
    access: async () => ({ limit, planKey: limit ? "plus" : "free", developer: false }),
    service: () => createMemoryService(store),
  });
  return async (body: unknown, method = "POST") => {
    const response = await handle(new Request("https://studywam.test/api/memory", {
      method, ...(method === "POST" ? { body: JSON.stringify(body) } : {}),
    }), env as any);
    return { status: response.status, body: await response.json() as any };
  };
}

test("记忆接口：开关关闭不可用，名单内账号可用", async () => {
  assert.equal((await handler({ env: {} })({ action: "list" })).body.reason, "memory_disabled");
  assert.equal((await handler({ env: { LEARNING_MEMORY_ALLOWLIST: "user-1" } })({ action: "list" })).status, 200);
});

test("记忆接口：新增、列表、修改、删除、撤销、全部清除", async () => {
  const call = handler();
  const added = await call({ action: "add", content: "喜欢先看图", kind: "preference", subject: "physics" });
  assert.equal(added.status, 200);
  assert.equal(added.body.memory.source, "user");
  assert.equal(added.body.memory.subject, "physics");
  assert.equal((await call({ action: "add", content: "喜欢先看图。" })).body.reason, "duplicate");
  const list = await call({ action: "list" });
  assert.deepEqual([list.body.count, list.body.limit, list.body.writable], [1, 50, true]);
  const id = added.body.memory.id;
  assert.equal((await call({ action: "update", id, content: "喜欢先看图再看公式" })).body.memory.content, "喜欢先看图再看公式");
  assert.equal((await call({ action: "undo", id, operation: "update" })).body.memory.content, "喜欢先看图");
  assert.equal((await call({ action: "delete", id })).status, 200);
  assert.equal((await call({ action: "delete", id })).status, 404);
  await call({ action: "add", content: "一" });
  await call({ action: "add", content: "二" });
  assert.equal((await call({ action: "clearAll" })).body.cleared, 2);
  assert.equal((await call({ action: "list" })).body.count, 0);
});

test("记忆接口：校验错误、上限提示、未知操作与非法 id", async () => {
  const call = handler({ limit: 1 });
  assert.equal((await call({ action: "add", content: "手机 13812345678" })).body.reason, "sensitive");
  assert.equal((await call({ action: "add", content: "字".repeat(201) })).body.reason, "too_long");
  await call({ action: "add", content: "一" });
  const full = await call({ action: "add", content: "二" });
  assert.equal(full.status, 409);
  assert.match(full.body.error, /1 条上限/);
  assert.equal((await call({ action: "remove" })).body.reason, "unknown_action");
  assert.equal((await call({ action: "delete", id: "not-a-uuid" })).body.reason, "invalid_memory_id");
  assert.equal((await call({ action: "undo", id: "00000000-0000-4000-8000-000000000001", operation: "wipe" })).body.reason, "invalid_operation");
  assert.equal((await call({ action: "list" }, "GET")).status, 405);
});

test("记忆接口：免费或降级账号只能查看、删除、清除", async () => {
  const shared = memoryStore();
  await handler({ store: shared.store })({ action: "add", content: "旧记忆" });
  const call = handler({ limit: 0, store: shared.store });
  const list = await call({ action: "list" });
  assert.deepEqual([list.body.count, list.body.writable], [1, false]);
  assert.equal((await call({ action: "add", content: "新的" })).body.reason, "memory_plan_required");
  assert.equal((await call({ action: "update", id: list.body.memories[0].id, content: "改" })).body.reason, "memory_plan_required");
  assert.equal((await call({ action: "delete", id: list.body.memories[0].id })).status, 200);
});

test("记忆接口：数据库异常返回 503，不泄露内部错误", async () => {
  const { store } = memoryStore();
  store.listActive = async () => { throw new MemoryStoreError("boom"); };
  const result = await handler({ store })({ action: "list" });
  assert.equal(result.status, 503);
  assert.equal(result.body.reason, "memory_unavailable");
});

test("记忆服务：AI 路径不能修改或删除学生写的记忆，也不能记回已删除内容", async () => {
  const { store } = memoryStore();
  const service = createMemoryService(store);
  const mine = await service.add("u", "user", { content: "不想用英文术语" }, 50);
  assert.equal(mine.ok, true);
  const id = mine.ok ? mine.memory.id : "";
  assert.deepEqual(await service.update("u", id, "ai", "改掉"), { ok: false, reason: "forbidden" });
  assert.deepEqual(await service.remove("u", id, "ai"), { ok: false, reason: "forbidden" });
  const ai = await service.add("u", "ai", { content: "喜欢先看图", kind: "preference" }, 50);
  assert.equal(ai.ok, true);
  await service.remove("u", ai.ok ? ai.memory.id : "", "user");
  assert.deepEqual(await service.add("u", "ai", { content: "喜欢先看图。" }, 50), { ok: false, reason: "forgotten" });
  assert.deepEqual(await service.update("u", id, "user", "邮箱 a@b.cn"), { ok: false, reason: "sensitive" });
});

const renderMem = (id: string, source: "user" | "ai", content: string, day: number) => ({
  id, source, kind: "preference" as const, subject: null, content, evidence: [],
  updatedAt: `2026-09-${String(day).padStart(2, "0")}T00:00:00.000Z`,
});

test("注入预算：放不下的长记忆跳过，继续放后面更短的；编号 m1 指向实际注入的那条", () => {
  const rendered = renderMemoriesForPrompt([
    renderMem("long", "ai", "一二三四五六七八九十", 10),
    renderMem("short", "ai", "甲乙丙丁", 9),
  ], { budgetChars: 5 });
  assert.deepEqual(rendered.used, ["short"]);
  assert.deepEqual(rendered.ids, { m1: "short" });
  assert.equal(rendered.omitted, 1);
  assert.match(rendered.text, /- \[m1\]（AI 记下的，讲解偏好，通用）甲乙丙丁/);
  assert.doesNotMatch(rendered.text, /一二三/);
});

test("注入预算：优先级顺序保持，学生手写的即使较旧也排在 AI 记的前面", () => {
  const rendered = renderMemoriesForPrompt([
    renderMem("ai-new", "ai", "喜欢先看图", 12),
    renderMem("user-old", "user", "不想用英文术语", 1),
  ], { budgetChars: 100 });
  assert.deepEqual(rendered.used, ["user-old", "ai-new"]);
  assert.deepEqual(rendered.ids, { m1: "user-old", m2: "ai-new" });
  assert.ok(rendered.text.indexOf("[m1]") < rendered.text.indexOf("[m2]"));
});

test("注入预算：长的学生手写条目放不下时跳过，后面的 AI 条目照常放入", () => {
  const rendered = renderMemoriesForPrompt([
    renderMem("user-long", "user", "学生手写的很长一条", 5),
    renderMem("ai-short", "ai", "AI记", 4),
  ], { budgetChars: 3 });
  assert.deepEqual(rendered.used, ["ai-short"]);
  assert.deepEqual(rendered.ids, { m1: "ai-short" });
});

test("注入预算：预算恰好用完时仍然放入，多出 1 字的那条跳过", () => {
  const rendered = renderMemoriesForPrompt([
    renderMem("a", "ai", "甲乙丙", 3),
    renderMem("b", "ai", "丁戊己", 2),
    renderMem("c", "ai", "庚", 1),
  ], { budgetChars: 6 });
  assert.deepEqual(rendered.used, ["a", "b"]);
  assert.deepEqual(rendered.ids, { m1: "a", m2: "b" });
  assert.equal(rendered.omitted, 1);
});

test("注入预算：全部放不下时没有条目，overflowNote 的实际注入数为 0、总数仍是全部条数", () => {
  const calls: [number, number][] = [];
  const rendered = renderMemoriesForPrompt([
    renderMem("a", "ai", "一二三四五六七八九十", 2),
    renderMem("b", "ai", "甲乙丙丁戊", 1),
  ], {
    budgetChars: 3,
    overflowNote: (total, listed) => { calls.push([total, listed]); return `共 ${total} 条，注入 ${listed} 条`; },
  });
  assert.deepEqual(rendered.used, []);
  assert.deepEqual(rendered.ids, {});
  assert.equal(rendered.omitted, 2);
  assert.doesNotMatch(rendered.text, /- \[m/);
  assert.deepEqual(calls, [[2, 0]]);
  assert.match(rendered.text, /共 2 条，注入 0 条/);
});

test("注入预算：长短混排时编号连续，跳过的长条不占编号", () => {
  const rendered = renderMemoriesForPrompt([
    renderMem("L1", "ai", "长长长长长长长", 9),
    renderMem("S1", "ai", "短短", 8),
    renderMem("L2", "ai", "很长很长很长", 7),
    renderMem("S2", "ai", "甲", 6),
    renderMem("S3", "ai", "乙乙", 5),
  ], { budgetChars: 10 });
  assert.deepEqual(rendered.used, ["L1", "S1", "S2"]);
  assert.deepEqual(rendered.ids, { m1: "L1", m2: "S1", m3: "S2" });
  assert.match(rendered.text, /\[m3\]/);
  assert.doesNotMatch(rendered.text, /\[m4\]/);
  assert.equal(rendered.omitted, 2);
});
