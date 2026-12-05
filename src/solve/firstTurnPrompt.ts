import { appNote, BODY_BEFORE_TITLE, HISTORY_SUBJECT_INSTRUCTION, HISTORY_TITLE_INSTRUCTION } from "../../shared/appNote.ts";

/** 学生重做前写下的回忆是学生自己的话，留在正文里。 */
export function redoRecallText(recall: string): string {
  const text = String(recall || "").trim();
  return text ? `\n\n我重做前先回忆了一下：${text}` : "";
}

/**
 * 做题第一轮附加的流程与格式要求。它们不是学生的原话，所以用应用口吻写、包成应用附注，
 * 模型照做但不会当成学生的偏好记进学习记忆。
 */
export function solveFirstTurnNote(
  { focus = "", redo = false, askSubject = false }: { focus?: string; redo?: boolean; askSubject?: boolean } = {},
): string {
  return appNote([
    focus,
    redo ? "这是一次重做：从用户卡住或记错的地方开始提问，已经想起来的部分不用从头重讲。" : "",
    "默认用提问引导；如果用户在上面明确要求直接讲解或完整答案，按用户的要求帮助理解。",
    BODY_BEFORE_TITLE,
    // 只有「其他」的新会话第一轮让老师写出科目；调用方显式传 askSubject，其余情况一律不加。
    askSubject && !redo ? HISTORY_SUBJECT_INSTRUCTION : "",
    HISTORY_TITLE_INSTRUCTION,
  ].filter(Boolean).join("\n"));
}

/**
 * 这个会话的第一条学生消息是不是带了科目指令：只看发出去的消息本身（恢复、重试时同样成立），不依赖内存里的标记。
 * 指令留在第一条学生消息的 apiContent 里，每一轮都会随历史重发，所以只要为真，**每一轮**都要隐藏并解析
 * 「科目：…」行（后续轮次模型再写科目行，学生也不该看到）。写回会话学科是另一回事：见 useSolveSession，
 * 只在会话学科仍是 general 时发生。
 */
export function sessionAsksSubject(messages: readonly { role?: unknown; apiContent?: unknown }[]): boolean {
  const first = messages.find(message => message?.role === "user");
  if (!first) return false;
  const content = first.apiContent;
  const text = typeof content === "string"
    ? content
    : Array.isArray(content)
    ? content.map(block => (block && (block as { type?: unknown }).type === "text" ? String((block as { text?: unknown }).text || "") : "")).join("\n")
    : "";
  return text.includes(HISTORY_SUBJECT_INSTRUCTION);
}
