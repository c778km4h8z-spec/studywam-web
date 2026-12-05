import { sanitizeTeacherToolText } from "../../shared/teacherToolText.ts";
import { extractDiagram } from "../../shared/diagramSpec.ts";
import { lessonText, type LessonMessage } from "../../shared/teammates.ts";
import { homeCopy } from "../copy/home.ts";
import { teammatesCopy } from "../copy/teammates.ts";

/**
 * The teacher row's second line: what the conversation on screen ended with.
 * A reply in progress says so; with no conversation yet the row invites the learner to start one.
 * Only text: a list row has no room for a diagram.
 */
export function teacherPreview(conversation: unknown, busy: boolean, previousSegment?: unknown): string {
  if (busy) return teammatesCopy.replying;
  const current = Array.isArray(conversation) ? conversation as LessonMessage[] : [];
  // 当前段还是空的（刚点「换个话题」，或今天还没聊）：用最近一段老师对话的最后一句，没有就照旧。
  const messages = current.length ? current : Array.isArray(previousSegment) ? previousSegment as LessonMessage[] : [];
  const last = messages.length ? lessonText(messages[messages.length - 1] || {}) : "";
  if (!last) return homeCopy.teacherIdle;
  const text = extractDiagram(sanitizeTeacherToolText(last)).map((part) => (part.kind === "text" ? part.text : " ")).join("")
    .replace(/\$\$[\s\S]*?(?:\$\$|$)|\$[^$]*?(?:\$|$)|\\\([\s\S]*?(?:\\\)|$)|\\\[[\s\S]*?(?:\\\]|$)/g, " ")
    .replace(/[<＜][^>＞]*(?:[>＞]|$)/g, " ")
    .replace(/\\[a-zA-Z]+(?:\{[^}]*\})?/g, " ")
    .replace(/\s+/g, " ").trim().slice(0, 60);
  return text || teammatesCopy.diagramOnly;
}
