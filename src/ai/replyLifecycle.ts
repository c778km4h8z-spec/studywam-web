import { aiErrorsCopy } from "../copy/aiErrors.ts";
/** A partial answer is real history, but never a completed learning verdict. */
export function incompleteReply<T>(base: T[], id: string, text: string) {
  return id ? [...base, {
    id, role: "assistant", apiContent: text, displayText: text,
    imageDataUrls: [], generationStatus: "incomplete" as const,
  }] : [...base];
}

/** The save before a question goes out failed: nothing was sent or charged, so retrying sends it again (audit D1). */
export async function requireQuestionSave<T>(save: () => Promise<T>): Promise<T> {
  try {
    return await save();
  } catch (error) {
    if ((error as { reason?: string } | null)?.reason !== "local_reply_save_failed") throw error;
    throw Object.assign(new Error(aiErrorsCopy.byReason.local_question_save_failed), { reason: "local_question_save_failed" });
  }
}

export async function requireReplySave<T>(save: () => Promise<T>): Promise<T> {
  const result = await save();
  if (result === false) throw Object.assign(new Error(aiErrorsCopy.byReason.local_reply_save_failed), { reason: "local_reply_save_failed" });
  return result;
}
