import test from "node:test";
import assert from "node:assert/strict";
import { renderMemoriesForPrompt, searchMemories, type LearningMemory } from "../shared/learningMemory.ts";
import { createMemoryToolExecutor, memoryOverflowNote } from "../cloudflare/api/memory/tools.ts";
import { streamWithStudyTools } from "../cloudflare/api/ai/studyTools.ts";
import type { ProviderStream } from "../cloudflare/api/ai/toolLoop.ts";
import type { MemoryService } from "../cloudflare/api/memory/service.ts";

const memory = (id: string, content: string, updatedAt = "2026-10-01T00:00:00.000Z", source: "user" | "ai" = "ai"): LearningMemory => ({
  id, source, kind: "other", subject: null, content, evidence: [], createdAt: updatedAt, updatedAt, lastUsedAt: null });
const records = [
  memory("a", "期末考试在 1 月 15 日，目标数学 120 分", "2026-10-03T00:00:00.000Z"),
  memory("b", "二次函数配方时常把常数项算错"),
  memory("c", "喜欢先看图再看公式", "2026-10-02T00:00:00.000Z", "user"),
  memory("d", "English essays: wants feedback on structure first"),
];

test("search finds every-term matches first, Chinese without spaces by its two-character pieces, newest first", () => {
  assert.deepEqual(searchMemories(records, "考试 目标").map(m => m.id), ["a"]);
  assert.deepEqual(searchMemories(records, "期末考试时间").map(m => m.id), ["a"], "No spaces: matched by pieces such as 期末 and 考试");
  assert.deepEqual(searchMemories(records, "配方 易错").map(m => m.id), ["b"], "Partial matches still come back");
  assert.deepEqual(searchMemories(records, "essay STRUCTURE").map(m => m.id), ["d"]);
  assert.deepEqual(searchMemories(records, "  "), []);
  assert.deepEqual(searchMemories(records, "物理").map(m => m.id), []);
});

test("only a frequently used set rides in the prompt; the rest is pointed to memory_search", () => {
  const many = Array.from({ length: 80 }, (_, i) => memory(`m${i}`, `第 ${i} 条记录：一些关于学习习惯的较长描述，用来超出预算`));
  const rendered = renderMemoriesForPrompt(many, { overflowNote: memoryOverflowNote(true) });
  assert.ok(rendered.used.length > 0 && rendered.used.length < 80);
  assert.equal(rendered.omitted, 80 - rendered.used.length);
  assert.match(rendered.text, /共 80 条记录/); assert.match(rendered.text, /memory_search/);
  assert.doesNotMatch(renderMemoriesForPrompt(many, { overflowNote: memoryOverflowNote(false) }).text, /memory_search/, "Without the tool, no instruction to use it");
});

test("memory_search returns records with ids the write tools can use; a read-only caller can only search", async () => {
  const removed: string[] = [];
  const service = { remove: async (_u: string, id: string) => { removed.push(id); return { ok: true } as never; } } as unknown as MemoryService;
  const executor = createMemoryToolExecutor({ service, userId: "u", limit: 1_000_000, ids: {}, contents: {}, memories: records });
  const found = await executor.execute({ id: "c1", name: "memory_search", arguments: JSON.stringify({ query: "考试" }) });
  assert.deepEqual(found.recall, { query: "考试", found: 1 });
  const id = (found.forModel.records as { id: string }[])[0].id;
  await executor.execute({ id: "c2", name: "memory_forget", arguments: JSON.stringify({ id }) });
  assert.deepEqual(removed, ["a"], "A searched record can be forgotten by its short id");
  for (let i = 0; i < 3; i++) await executor.execute({ id: `s${i}`, name: "memory_search", arguments: JSON.stringify({ query: "x" }) });
  assert.equal((await executor.execute({ id: "s9", name: "memory_search", arguments: JSON.stringify({ query: "x" }) })).forModel.rejected, "too_many_searches");
  const reader = createMemoryToolExecutor({ service, userId: "u", limit: 1_000_000, ids: {}, contents: {}, memories: records, readOnly: true });
  assert.deepEqual(reader.definitions.map(tool => tool.function.name), ["memory_search"]);
  assert.equal((await reader.execute({ id: "w", name: "memory_add", arguments: JSON.stringify({ content: "x" }) })).forModel.rejected, "read_only");
});

test("the learner sees recalling while a search runs, then what was looked up", async () => {
  let pass = 0;
  const stream: ProviderStream = async function* () {
    pass++;
    if (pass === 1) {
      yield { toolCalls: [{ index: 0, id: "call_1", function: { name: "memory_search", arguments: JSON.stringify({ query: "考试 时间" }) } }] };
      yield { finishReason: "tool_calls" };
      return;
    }
    yield { text: "你的期末考试在 1 月 15 日，我们按这个节奏复习。" };
    yield { finishReason: "stop" };
  };
  const memoryTools = createMemoryToolExecutor({ service: {} as MemoryService, userId: "u", limit: 1_000_000, ids: {}, contents: {}, memories: records });
  const recalls: unknown[] = [];
  let text = "";
  for await (const delta of streamWithStudyTools({ stream, messages: [{ role: "user", content: "我什么时候考试？" }], system: "", options: {},
    memory: memoryTools, search: { definitions: [], execute: async () => ({ forModel: {} }) } })) {
    if (delta.recall) recalls.push(delta.recall);
    if (delta.text) text += delta.text;
  }
  assert.deepEqual(recalls, [{ status: "recalling" }, { status: "done", query: "考试 时间", found: 1 }]);
  assert.match(text, /1 月 15 日/);
});

test("a refined second memory search still ends in an answer: the last pass offers no more lookups", async () => {
  const { streamWithMemoryTools } = await import("../cloudflare/api/memory/tools.ts");
  const offered: string[][] = [];
  const stream: ProviderStream = async function* (_messages, _system, options) {
    offered.push(((options.tools || []) as { function: { name: string } }[]).map(tool => tool.function.name));
    if (offered.length <= 2) {
      yield { toolCalls: [{ index: 0, id: `call_${offered.length}`, function: { name: "memory_search", arguments: JSON.stringify({ query: offered.length === 1 ? "考试" : "期末 日期" }) } }] };
      yield { finishReason: "tool_calls" };
      return;
    }
    yield { text: "期末考试在 1 月 15 日。" };
    yield { finishReason: "stop" };
  };
  const session = createMemoryToolExecutor({ service: {} as MemoryService, userId: "u", limit: 1_000_000, ids: {}, contents: {}, memories: records });
  let text = "", finish: string | null | undefined;
  for await (const delta of streamWithMemoryTools({ stream, messages: [{ role: "user", content: "我什么时候考试？" }], system: "", options: {}, session })) {
    if (delta.text) text += delta.text;
    if (delta.finishReason !== undefined) finish = delta.finishReason;
  }
  assert.match(text, /1 月 15 日/); assert.equal(finish, "stop");
  assert.ok(offered[0].includes("memory_search") && offered[1].includes("memory_search"));
  assert.ok(!offered[2].includes("memory_search") && offered[2].includes("memory_add"), "The final pass keeps the write tools only");
});
