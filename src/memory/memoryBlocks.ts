import type { LearningMemory, MemorySubject } from "../../shared/learningMemory.ts";
import { isTeammateId } from "../../shared/teammateIds.ts";

/** 记忆页的分块（docs/MEMORY_PAGE_REDESIGN_PLAN.md §3.1）：纯函数，不依赖界面。 */
export type MemoryBlock<Key extends string = string> = { key: Key; memories: LearningMemory[]; updatedAt: string };
export type YouBlockKey = "preference" | "profile" | "other";
export type SubjectBlockKey = Exclude<MemorySubject, "general">;

export const YOU_BLOCK_ORDER: readonly YouBlockKey[] = ["preference", "profile", "other"];
export const SUBJECT_BLOCK_ORDER: readonly SubjectBlockKey[] = ["math", "physics", "chemistry", "biology"];

const scopesOf = (memory: LearningMemory) => memory.evidence.flatMap(evidence => evidence.companionId ? [evidence.companionId] : []);
const byNewest = (a: LearningMemory, b: LearningMemory) => b.updatedAt.localeCompare(a.updatedAt);

/** 没有相处范围，或范围里有老师的，是老师的记忆；只属于队友的不进老师区。 */
export const isTeacherMemory = (memory: LearningMemory) => {
  const scopes = scopesOf(memory);
  return !scopes.length || scopes.includes("teacher") || !scopes.some(isTeammateId);
};

/** 只属于某位队友（范围里有他、没有老师）的学习记忆，最近更新在前。 */
export function teammateScopedMemories(memories: readonly LearningMemory[], teammateId: string): LearningMemory[] {
  return memories.filter(memory => !isTeacherMemory(memory) && scopesOf(memory).includes(teammateId as never)).sort(byNewest);
}

/** 所有出现过的、只属于队友的范围 id（按首次出现顺序）。 */
export function scopedTeammateIds(memories: readonly LearningMemory[]): string[] {
  return [...new Set(memories.filter(memory => !isTeacherMemory(memory)).flatMap(scopesOf).filter(isTeammateId))];
}

const youKey = (memory: LearningMemory): YouBlockKey =>
  memory.kind === "preference" ? "preference" : memory.kind === "goal" || memory.kind === "background" ? "profile" : "other";

function toBlocks<Key extends string>(order: readonly Key[], buckets: Map<Key, LearningMemory[]>): MemoryBlock<Key>[] {
  return order.flatMap(key => {
    const list = (buckets.get(key) || []).sort(byNewest);
    return list.length ? [{ key, memories: list, updatedAt: list[0].updatedAt }] : [];
  });
}

/** 每条老师的记忆只进一个块：有具体学科的按学科，通用（null / general）的按类别。空块不返回。 */
export function groupTeacherMemories(memories: readonly LearningMemory[]): { you: MemoryBlock<YouBlockKey>[]; subjects: MemoryBlock<SubjectBlockKey>[] } {
  const you = new Map<YouBlockKey, LearningMemory[]>();
  const subjects = new Map<SubjectBlockKey, LearningMemory[]>();
  const push = <Key,>(map: Map<Key, LearningMemory[]>, key: Key, memory: LearningMemory) => map.set(key, [...(map.get(key) || []), memory]);
  for (const memory of memories) {
    if (!isTeacherMemory(memory)) continue;
    if (memory.subject && memory.subject !== "general") push(subjects, memory.subject, memory);
    else push(you, youKey(memory), memory);
  }
  return { you: toBlocks(YOU_BLOCK_ORDER, you), subjects: toBlocks(SUBJECT_BLOCK_ORDER, subjects) };
}
