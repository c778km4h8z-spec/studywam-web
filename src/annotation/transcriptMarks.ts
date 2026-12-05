import { normalizeMessage } from "../ui/workingLineModel.ts";
import { parseLearnerAction, parseMarkedReply, resolutionFits, MARKS_FENCE, type LearnerAction, type MarkedReply, type MarkResolution, type StudentMark } from "../../shared/annotationMarks.ts";

/**
 * 对话里哪条老师回复批改了哪条学生消息：批改的是老师回复前面最近的那条学生消息。
 * 聊天页同一轮里学生在前；做题页学生的回答和批改它的老师回复分在前后两轮——所以在整段对话上算，不在一轮里算。
 */
export type ReplyMarks = {
  replyKey: string;
  studentKey: string;
  studentText: string;
  marks: StudentMark[];
  paragraphs: MarkedReply["paragraphs"];
  /** 正文已经讲到的批改编号（流式中逐段增加）。 */
  revealed: number[];
  /** D1-4：学生订正 / 不同意之后，老师重看的结论（按批改编号）。 */
  resolutions: Record<number, MarkResolution>;
  /** 订正对了的那一处，学生改成的说法。 */
  fixes: Record<number, string>;
};
export type MarksIndex = { byStudent: Map<string, ReplyMarks>; byReply: Map<string, ReplyMarks> };

type MessageLike = { role?: unknown; id?: unknown; text?: unknown; displayText?: unknown; content?: unknown };

export const hasMarksFence = (text: unknown): boolean => typeof text === "string" && text.trimStart().startsWith("```" + MARKS_FENCE);

/** 消息的查找键：有 id 用 id；旧记录没有 id 时用角色 + 原文。 */
export function messageKey(message: MessageLike): string {
  const normalized = normalizeMessage(message);
  return normalized.id ? `id:${normalized.id}` : `text:${normalized.role}:${normalized.text}`;
}

export function buildMarksIndex(messages: unknown): MarksIndex {
  const index: MarksIndex = { byStudent: new Map(), byReply: new Map() };
  if (!Array.isArray(messages)) return index;
  let lastStudent: MessageLike | null = null;
  let lastMarked: ReplyMarks | null = null;
  let action: { action: LearnerAction; target: ReplyMarks } | null = null;
  for (const message of messages as MessageLike[]) {
    if (!message || typeof message !== "object" || (message.role !== "user" && message.role !== "assistant")) continue;
    const raw = normalizeMessage(message);
    if (raw.role === "user") {
      const learner = parseLearnerAction(raw.text);
      // 订正 / 不同意：回应的是最近一次批改里的第 N 处；这条消息本身不画成作业纸。
      if (learner) { action = lastMarked && lastMarked.marks.some(m => m.id === learner.id) ? { action: learner, target: lastMarked } : null; lastStudent = null; continue; }
      action = null; lastMarked = null; lastStudent = raw; continue;
    }
    if (raw.role !== "assistant" || !hasMarksFence(raw.text)) { if (raw.role === "assistant") action = null; continue; }
    if (action) {
      const parsed = parseMarkedReply(String(raw.text), "");
      const verdict = parsed.resolve?.find(r => r.of === action!.action.id);
      if (verdict && !["fixed", "retracted"].includes(action.target.resolutions[verdict.of]) && resolutionFits(action.action.kind, verdict.result)) {
        action.target.resolutions[verdict.of] = verdict.result;
        if (verdict.result === "fixed") action.target.fixes[verdict.of] = action.action.body;
      }
      action = null;
      continue;
    }
    if (!lastStudent) continue;
    const studentText = typeof lastStudent.text === "string" ? lastStudent.text : "";
    const parsed = parseMarkedReply(String(raw.text), studentText);
    if (!parsed.marks.length) continue;
    const known = new Set(parsed.marks.map(mark => mark.id));
    const entry: ReplyMarks = {
      replyKey: messageKey(raw), studentKey: messageKey(lastStudent), studentText,
      marks: parsed.marks, paragraphs: parsed.paragraphs,
      revealed: [...new Set(parsed.paragraphs.map(p => p.ref).filter((ref): ref is number => ref !== null && known.has(ref)))],
      resolutions: {}, fixes: {},
    };
    index.byReply.set(entry.replyKey, entry);
    // 同一条学生消息被后面多条回复批改时，以最近的一条为准。
    index.byStudent.set(entry.studentKey, entry);
    lastMarked = entry;
    lastStudent = null;
  }
  return index;
}
