import test from "node:test";
import assert from "node:assert/strict";
import { groupTeacherMemories, scopedTeammateIds, teammateScopedMemories } from "../src/memory/memoryBlocks.ts";
import type { LearningMemory } from "../shared/learningMemory.ts";

const memory = (id: string, extra: Partial<LearningMemory> = {}): LearningMemory => ({
  id, source: "ai", kind: "preference", subject: null, content: id, evidence: [],
  createdAt: "2026-09-01T00:00:00.000Z", updatedAt: "2026-09-01T00:00:00.000Z", lastUsedAt: null, ...extra,
});
const scoped = (companionId: "teacher" | `mate-${string}`) => [{ type: "conversation" as const, id: "s1", messageId: "m1", quote: "q", companionId }];
const ids = (blocks: { memories: LearningMemory[] }[]) => blocks.flatMap(block => block.memories.map(item => item.id));

test("分块：学科优先于类别，general 和 null 进「你」区，每条只进一个块", () => {
  const all = [
    memory("math-pref", { subject: "math" }), memory("gen-pref", { subject: "general" }), memory("null-goal", { kind: "goal" }),
    memory("bg", { kind: "background" }), memory("mis", { kind: "misconception" }), memory("oth", { kind: "other" }),
    memory("phys-goal", { kind: "goal", subject: "physics" }),
  ];
  const { you, subjects } = groupTeacherMemories(all);
  assert.deepEqual(subjects.map(block => [block.key, ids([block])]), [["math", ["math-pref"]], ["physics", ["phys-goal"]]]);
  const byKey = Object.fromEntries(you.map(block => [block.key, ids([block]).sort()]));
  assert.deepEqual(byKey, { preference: ["gen-pref"], profile: ["bg", "null-goal"], other: ["mis", "oth"] });
  const seen = [...ids(you), ...ids(subjects)];
  assert.equal(seen.length, all.length);
  assert.equal(new Set(seen).size, all.length);
});

test("分块：空块不出现，两个区按固定顺序", () => {
  assert.deepEqual(groupTeacherMemories([]), { you: [], subjects: [] });
  const { you, subjects } = groupTeacherMemories([
    memory("o", { kind: "other" }), memory("b", { subject: "biology" }), memory("g", { kind: "goal" }), memory("p"),
    memory("c", { subject: "chemistry" }), memory("m", { subject: "math" }), memory("ph", { subject: "physics" }),
  ]);
  assert.deepEqual(you.map(block => block.key), ["preference", "profile", "other"]);
  assert.deepEqual(subjects.map(block => block.key), ["math", "physics", "chemistry", "biology"]);
  assert.deepEqual(groupTeacherMemories([memory("only", { kind: "goal" })]).you.map(block => block.key), ["profile"]);
});

test("分块：块内按更新时间倒序，块的更新时间取最新一条", () => {
  const { you } = groupTeacherMemories([
    memory("old", { updatedAt: "2026-09-01T00:00:00.000Z" }),
    memory("new", { updatedAt: "2026-09-20T00:00:00.000Z" }),
    memory("mid", { updatedAt: "2026-09-10T00:00:00.000Z" }),
  ]);
  assert.deepEqual(ids(you), ["new", "mid", "old"]);
  assert.equal(you[0].updatedAt, "2026-09-20T00:00:00.000Z");
});

test("分块：老师范围的照常进老师区，队友范围的不进老师区，只在队友那里取到", () => {
  const all = [
    memory("teacher", { evidence: scoped("teacher") }),
    memory("lin", { evidence: scoped("mate-0000a001"), updatedAt: "2026-09-02T00:00:00.000Z" }),
    memory("lin2", { evidence: scoped("mate-0000a001"), updatedAt: "2026-09-05T00:00:00.000Z" }),
    memory("qiao", { subject: "math", evidence: scoped("mate-0000a002") }),
    memory("plain"),
  ];
  const { you, subjects } = groupTeacherMemories(all);
  assert.deepEqual(ids(you).sort(), ["plain", "teacher"]);
  assert.deepEqual(subjects, []);
  assert.deepEqual(teammateScopedMemories(all, "mate-0000a001").map(item => item.id), ["lin2", "lin"]);
  assert.deepEqual(teammateScopedMemories(all, "mate-0000a002").map(item => item.id), ["qiao"]);
  assert.deepEqual(teammateScopedMemories(all, "teacher"), []);
  assert.deepEqual(scopedTeammateIds(all), ["mate-0000a001", "mate-0000a002"]);
});
