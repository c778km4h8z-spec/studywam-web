import { QUESTION_DISCOVERY_PROMPT } from "./questionDiscovery.ts";
import { quotedReplyRequest } from "./quotedReply.ts";

/**
 * 应用附注：客户端必须随用户消息一起发给模型的流程与格式要求（历史标题、默认引导方式、
 * 讲题检查的 JSON 协议等）。它们不是学生本人写的话，所以统一包在这对标签里，
 * 系统提示词据此告诉模型：照做，但不要当成学生的偏好记进学习记忆，也不要向学生复述。
 */
export const APP_NOTE_OPEN = "<应用说明>";
export const APP_NOTE_CLOSE = "</应用说明>";

export function appNote(text: string): string {
  const body = String(text || "").trim();
  return body ? `${APP_NOTE_OPEN}\n${body}\n${APP_NOTE_CLOSE}` : "";
}

export const HISTORY_TITLE_INSTRUCTION =
  "回复末尾请另起一行，严格按“标题：内容”格式输出一个不超过 10 个字的历史标题，概括学生想学或想问的内容（题目、话题），不要写这次回答的结果、状态、能不能做或报错（例如：标题：二次函数求根），标题行必须是最后一行，不要添加其他内容。";

/**
 * 老师对话不再让学生选学科：第一轮回复在标题行之前多写一行「科目：…」，客户端用
 * `parseGeneratedSubject`（`shared/generatedSubject.ts`）取出并从正文去掉。
 * 与 HISTORY_TITLE_INSTRUCTION 分开定义；它不进 LEGACY_APP_INSTRUCTIONS（旧消息里没有这句）。
 */
export const HISTORY_SUBJECT_INSTRUCTION =
  "在标题行之前另起一行，严格按“科目：内容”格式输出学生这道题或这个话题所属的学科，只能从“数学 / 化学 / 物理 / 生物 / 其他”里选一个（例如：科目：物理）。只看题目或话题本身，闲聊或看不出学科时写“其他”，科目行不要添加其他内容。";

/** 2026-10-25 之前的标题要求；已经存进历史、会随后续轮次重发的旧消息里还带着这句，仍要补包成应用附注。 */
const PREVIOUS_HISTORY_TITLE_INSTRUCTION =
  "回复末尾请另起一行，严格按“标题：内容”格式输出一个不超过 10 个字的历史标题（例如：标题：二次函数求根），标题行必须是最后一行，不要添加其他内容。";

/**
 * 做题提示词要求「需要节点标记时写在第一行」之后，模型偶尔把第一轮理解成只输出标题行（测评约 2–3%）。
 * 和标题要求一起发，说明正文在前、标题只是附加的最后一行。
 */
export const BODY_BEFORE_TITLE = "先写给用户看的回复正文；历史标题只是附在正文之后的最后一行，不能代替正文。";

/**
 * 旧版客户端用第一人称写进用户消息、且已经存进历史会随后续每一轮重发的固定句子。
 * 服务端把它们补包成应用附注，旧会话和尚未更新的 PWA 也不会再被当成学生的原话。
 */
export const LEGACY_APP_INSTRUCTIONS: readonly string[] = Object.freeze([
  "默认用提问引导我；如果我在上面的内容中明确要求直接讲解或完整答案，请按我的要求帮助理解。",
  "请从我卡住或记错的地方开始提问，已经想起来的部分不用从头重讲。",
  "请在你先前的检查结果基础上回应后续补讲或追问，不要重复完整检查，也不要再输出 JSON。",
  HISTORY_TITLE_INSTRUCTION,
  QUESTION_DISCOVERY_PROMPT,
  PREVIOUS_HISTORY_TITLE_INSTRUCTION,
]);

const TAGGED_SEGMENT = new RegExp(`${APP_NOTE_OPEN}[\\s\\S]*?${APP_NOTE_CLOSE.replace("/", "\\/")}`, "g");

/** 只处理还没被包起来的片段；重复调用结果不变。 */
export function markLegacyAppInstructions(text: string): string {
  if (!text) return text;
  // Old clients restore only readable displayText. Rebuild its reference-data
  // boundary before legacy phrase matching can upgrade a quoted instruction.
  text = quotedReplyRequest(text);
  if (!text || !LEGACY_APP_INSTRUCTIONS.some((item) => text.includes(item))) return text;
  let result = "";
  let cursor = 0;
  const wrap = (segment: string) => LEGACY_APP_INSTRUCTIONS.reduce(
    (value, item) => value.split(item).join(appNote(item === HISTORY_TITLE_INSTRUCTION || item === PREVIOUS_HISTORY_TITLE_INSTRUCTION ? `${BODY_BEFORE_TITLE}\n${item}` : item)),
    segment,
  );
  for (const match of text.matchAll(TAGGED_SEGMENT)) {
    result += wrap(text.slice(cursor, match.index)) + match[0];
    cursor = (match.index || 0) + match[0].length;
  }
  return result + wrap(text.slice(cursor));
}

type Block = { type: string; text?: string; [key: string]: unknown };
type Message = { role: string; content: string | Block[] };

/** 只改用户消息的文字；图片块和助手消息原样保留。 */
export function markLegacyAppInstructionsInMessages<T extends Message>(messages: readonly T[]): T[] {
  return messages.map((message) => {
    if (message.role !== "user") return message;
    if (typeof message.content === "string") {
      const content = markLegacyAppInstructions(message.content);
      return content === message.content ? message : { ...message, content };
    }
    let changed = false;
    const content = message.content.map((block) => {
      if (block.type !== "text" || typeof block.text !== "string") return block;
      const text = markLegacyAppInstructions(block.text);
      if (text === block.text) return block;
      changed = true;
      return { ...block, text };
    });
    return changed ? { ...message, content } : message;
  });
}
