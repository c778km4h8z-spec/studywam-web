import type { MemoryOperation } from "../../shared/learningMemory.ts";
import { recordMemoryNotice } from "./memoryNotices.ts";

/** 回答完成后，如果这一轮 AI 实际改动了记忆，就在这条回答下方显示「记忆已更新」。 */
export function recordAnswerMemory(messageId: string, operations: MemoryOperation[] | undefined) {
  if (operations?.length) recordMemoryNotice(messageId);
}
