import test from "node:test";
import assert from "node:assert/strict";
import { memoryFingerprint, memoryVisibleToCompanion, scopedMemoryFingerprint, validateMemoryInput, type LearningMemory, type MemoryEvidence } from "../shared/learningMemory.ts";
import { createPromptMemoryLoader } from "../cloudflare/api/memory/injection.ts";
import { createLearningMemoryHandler } from "../cloudflare/api/handlers/learning-memory.ts";
import { createMemoryService, type MemoryStore } from "../cloudflare/api/memory/service.ts";
import { memoryStore } from "./support-memory-store.ts";
import * as workerAI from "../cloudflare/api/ai/study-answer.js";

const USER = "11111111-1111-4111-8111-111111111111";
const SESSION = "mates-0123456789abcdef0123456789abcdef";
const quote = "我喜欢先看一个具体例子，再总结规律。";
const linEvidence: MemoryEvidence[] = [{ type: "conversation", id: SESSION, messageId: "msg-user-1", quote, companionId: "mate-0000a001" }];
const qiaoEvidence: MemoryEvidence[] = [{ type: "conversation", id: SESSION, messageId: "msg-user-1", quote, companionId: "mate-0000a002" }];
const teacherEvidence: MemoryEvidence[] = [{ type: "conversation", id: SESSION, messageId: "msg-user-1", quote, companionId: "teacher" }];

test("相处范围指纹隔离同一句原话、保留旧通用指纹并让删除标记限定在 AI 角色范围", async () => {
  assert.equal(await scopedMemoryFingerprint("x", []), await memoryFingerprint("x"));
  assert.equal(await scopedMemoryFingerprint(quote, [...linEvidence, ...qiaoEvidence]),
    await scopedMemoryFingerprint(quote, [...qiaoEvidence, ...linEvidence, ...linEvidence]));
  assert.notEqual(await scopedMemoryFingerprint(quote, linEvidence), await scopedMemoryFingerprint(quote, qiaoEvidence));
  assert.notEqual(await scopedMemoryFingerprint(quote, linEvidence), await scopedMemoryFingerprint(quote, teacherEvidence));

  const fixture = memoryStore();
  const service = createMemoryService(fixture.store);
  const lin = await service.add(USER, "user", { content: quote, evidence: linEvidence }, 50);
  const qiao = await service.add(USER, "user", { content: quote, evidence: qiaoEvidence }, 50);
  assert.equal(lin.ok, true);
  assert.equal(qiao.ok, true, "same words may coexist in a different companion namespace");
  const teacher = await service.add(USER, "user", { content: quote, evidence: teacherEvidence }, 50);
  assert.equal(teacher.ok, true, "the teacher has an independent scope too");
  if (!lin.ok || !qiao.ok || !teacher.ok) return;
  assert.notEqual(fixture.rows[0].fingerprint, fixture.rows[1].fingerprint);
  assert.deepEqual(await service.add(USER, "user", { content: quote, evidence: linEvidence }, 50), { ok: false, reason: "duplicate" });

  const revised = "我想先自己试一试，再听一个具体例子。";
  const edited = await service.update(USER, lin.memory.id, "user", revised);
  assert.equal(edited.ok, true);
  if (!edited.ok) return;
  assert.deepEqual(edited.memory.evidence, linEvidence, "editing content must retain its original peer and quote evidence");
  assert.equal(fixture.rows[0].fingerprint, await scopedMemoryFingerprint(revised, linEvidence));
  const teacherEdit = await service.update(USER, teacher.memory.id, "user", "我会先确认题目要求，再看例子。");
  assert.equal(teacherEdit.ok, true);
  if (!teacherEdit.ok) return;
  assert.deepEqual(teacherEdit.memory.evidence, teacherEvidence, "teacher scope and original quote survive content edits");
  assert.equal(fixture.rows[2].fingerprint, await scopedMemoryFingerprint(teacherEdit.memory.content, teacherEvidence));

  assert.equal((await service.remove(USER, lin.memory.id, "user")).ok, true);
  assert.deepEqual(await service.add(USER, "ai", { content: revised, evidence: linEvidence }, 50), { ok: false, reason: "forgotten" },
    "an AI re-add remains blocked inside the deleted peer namespace");
  assert.deepEqual((await service.list(USER)).map(memory => memory.id).sort(), [qiao.memory.id, teacher.memory.id].sort(), "deleting Lin's scoped memory leaves Qiao and teacher memories intact");

  assert.equal((await service.remove(USER, qiao.memory.id, "user")).ok, true);
  const qiaoReadded = await service.add(USER, "user", { content: quote, evidence: qiaoEvidence }, 50);
  assert.equal(qiaoReadded.ok, true, "Lin's deletion fence does not block Qiao's identical words");
});

test("相处证据：只有带同伴范围的用户确认对话原话能保存，原证据结构不被规范化丢弃", () => {
  const checked = validateMemoryInput({ content: quote, evidence: linEvidence });
  assert.deepEqual(checked, { ok: true, content: quote, kind: "other", subject: null, evidence: linEvidence });
  for (const evidence of [
    [{ ...linEvidence[0], companionId: "someone-else" }],
    [{ ...linEvidence[0], type: "entry" }],
    [{ ...linEvidence[0], messageId: undefined }],
    [{ ...linEvidence[0], quote: undefined }],
    [{ ...linEvidence[0], quote: "电话 13812345678" }],
  ]) assert.deepEqual(validateMemoryInput({ content: quote, evidence }), { ok: false, reason: "invalid_evidence" });
  assert.deepEqual(validateMemoryInput({ content: quote, evidence: [{ type: "conversation", id: SESSION, messageId: "msg-user-1", quote }] }),
    { ok: true, content: quote, kind: "other", subject: null, evidence: [{ type: "conversation", id: SESSION, messageId: "msg-user-1", quote }] });
});

test("记忆范围：普通学习只看通用记忆；AI 老师与每位同学只看各自范围", () => {
  const scoped = (companionId: "teacher" | "mate-0000a001" | "mate-0000a002" | "mate-0000a003"): LearningMemory => ({
    id: companionId, source: "user", kind: "other", subject: null, content: quote,
    evidence: [{ type: "conversation", id: SESSION, messageId: "msg-user-1", quote, companionId }],
    createdAt: "2026-10-01T00:00:00.000Z", updatedAt: "2026-10-01T00:00:00.000Z", lastUsedAt: null,
  });
  const generic: LearningMemory = { ...scoped("mate-0000a001"), id: "generic", evidence: [] };
  assert.equal(memoryVisibleToCompanion(generic), true);
  for (const id of ["teacher", "mate-0000a001", "mate-0000a002", "mate-0000a003"] as const) {
    assert.equal(memoryVisibleToCompanion(scoped(id)), false);
    assert.equal(memoryVisibleToCompanion(scoped(id), id), true);
  }
  assert.equal(memoryVisibleToCompanion(scoped("mate-0000a001"), "mate-0000a002"), false);
  assert.equal(memoryVisibleToCompanion(scoped("mate-0000a002"), "mate-0000a003"), false);
  assert.equal(memoryVisibleToCompanion(scoped("teacher"), "mate-0000a001"), false);
  assert.equal(memoryVisibleToCompanion(scoped("mate-0000a001"), "teacher"), false);
});

function memoryRow(id: string, content: string, evidence: any[]) {
  return { id, source: "user" as const, kind: "other" as const, subject: null, content, evidence, status: "active" as const,
    created_at: "2026-10-01T00:00:00.000Z", updated_at: "2026-10-01T00:00:00.000Z", last_used_at: null };
}
function scopedLoader(rows: ReturnType<typeof memoryRow>[]) {
  const store = { listActive: async (userId: string) => userId === USER ? rows : [], touch: async () => {} } as unknown as MemoryStore;
  return createPromptMemoryLoader({ env: { LEARNING_MEMORY_ENABLED: "1" }, store: () => store,
    access: async (_client, userId) => ({ limit: userId === USER ? 50 : 0, planKey: "plus", developer: false }), tools: false });
}

test("实际注入按 AI 角色隔离；老师只得到自己的和通用记忆", async () => {
  const rows = [memoryRow("general", "请先给一个例子", []), memoryRow("lin", quote, linEvidence),
    memoryRow("qiao", "请简短一点", qiaoEvidence), memoryRow("teacher", "先确认题目要我解释什么", teacherEvidence)];
  const load = scopedLoader(rows);
  const base = { client: {} as any, userId: USER, mode: "chat", phase: "default", subject: "math" };
  const ordinary = await load(base);
  assert.match(ordinary?.contextText || "", /请先给一个例子/);
  assert.doesNotMatch(ordinary?.contextText || "", /我喜欢先看一个具体例子|请简短一点/);
  assert.deepEqual(ordinary?.ids, { m1: "general" });
  const lin = await load({ ...base, companionId: "mate-0000a001" });
  assert.match(lin?.contextText || "", /我喜欢先看一个具体例子/);
  assert.doesNotMatch(lin?.contextText || "", /请简短一点/);
  assert.doesNotMatch(lin?.contextText || "", /先确认题目要我解释什么/);
  assert.deepEqual(lin?.ids, { m1: "general", m2: "lin" });
  const teacher = await load({ ...base, companionId: "teacher" });
  assert.doesNotMatch(teacher?.contextText || "", /我喜欢先看一个具体例子|请简短一点/);
  assert.match(teacher?.contextText || "", /先确认题目要我解释什么/);
  assert.match(teacher?.contextText || "", /相处对象：老师/);
  assert.doesNotMatch(teacher?.contextText || "", /学生添加的 AI 队友/);
  assert.deepEqual(teacher?.ids, { m1: "general", m2: "teacher" });
});

test("记忆 API：owner隔离，改内容保留原话证据，删除后同伴不再注入", async () => {
  const fixture = memoryStore();
  const service = createMemoryService(fixture.store);
  let actor = USER;
  const handle = createLearningMemoryHandler({ getClient: () => ({} as any), requireUser: async () => ({ id: actor } as any),
    access: async () => ({ limit: 50, planKey: "plus", developer: false }), service: () => service });
  const call = async (body: unknown) => handle(new Request("https://studywam.test/api/memory", { method: "POST", body: JSON.stringify(body) }), { LEARNING_MEMORY_ENABLED: "1" } as any);
  const addedResponse = await call({ action: "add", content: quote, evidence: linEvidence });
  assert.equal(addedResponse.status, 200);
  const added = await addedResponse.json() as any;
  assert.deepEqual(added.memory.evidence, linEvidence);

  actor = "22222222-2222-4222-8222-222222222222";
  assert.equal(((await (await call({ action: "list" })).json()) as any).count, 0);
  assert.equal((await call({ action: "delete", id: added.memory.id })).status, 404);
  actor = USER;
  const editedResponse = await call({ action: "update", id: added.memory.id, content: "我喜欢先自己尝试，再看一个具体例子。" });
  const edited = await editedResponse.json() as any;
  assert.equal(editedResponse.status, 200);
  assert.deepEqual(edited.memory.evidence, linEvidence);

  const load = createPromptMemoryLoader({ env: { LEARNING_MEMORY_ENABLED: "1" }, store: () => fixture.store,
    access: async () => ({ limit: 50, planKey: "plus", developer: false }), tools: false });
  assert.match((await load({ client: {} as any, userId: USER, mode: "chat", phase: "default", subject: "math", companionId: "mate-0000a001" }))?.contextText || "", /自己尝试/);
  assert.doesNotMatch((await load({ client: {} as any, userId: USER, mode: "chat", phase: "default", subject: "math", companionId: "mate-0000a002" }))?.contextText || "", /自己尝试/);
  assert.equal((await call({ action: "delete", id: added.memory.id })).status, 200);
  assert.equal(await service.list(USER).then(memories => memories.length), 0);
});

test("学习回合入口：只把规范化同伴身份交给记忆加载器，且相处记忆读取不触碰last_used_at", async () => {
  process.env.DEEPSEEK_API_KEY = "offline-test-key";
  const seen: any[] = [];
  let touched = 0;
  const handler = workerAI.createAskClaudeHandler({
    env: { DEEPSEEK_API_KEY: "offline-test-key" }, getClient: () => ({}),
    requireUser: async () => ({ id: USER, user_metadata: {} }), unlimitedMode: true,
    getProductMode: async () => "subscriptions", assertModeFeature: async () => {},
    loadPromptMemories: async (input: any) => { seen.push(input); return { text: "memory tool text", contextText: "peer scoped context", ids: {}, used: [],
      markUsed() { touched++; }, tools: null }; },
    loadSearchTools: async () => null,
    fetchImpl: async (_url: unknown, init: RequestInit) => {
      const request = JSON.parse(String(init.body));
      assert.match(request.messages[0].content, /peer scoped context/);
      return Response.json({ choices: [{ message: { content: "One useful step." }, finish_reason: "stop" }], usage: { prompt_tokens: 10, completion_tokens: 4 } });
    },
  } as any);
  const result = await handler({ httpMethod: "POST", body: JSON.stringify({ subject: "math", mode: "chat", modelKey: "default",
    teammate: { version: 1, id: "mate-0000a001" }, messages: [{ role: "user", content: "Let's try an example." }] }) });
  assert.equal(result.statusCode, 200, String(result.body));
  assert.equal(seen.length, 1);
  assert.equal(seen[0].companionId, "mate-0000a001");
  assert.equal(touched, 0);
});
