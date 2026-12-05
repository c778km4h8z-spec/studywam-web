import { explainCheckFrom, type ExplainCheckEvent } from "../../shared/teacherTools.ts";
import { validateAnnotationCandidates, type ExplainAnnotation } from "../explain/annotationModel.ts";

/**
 * The teacher's explanation check, kept on the learner's message it belongs to (docs/TEACHER_UNIFY_PLAN.md U6).
 * The stored value is exactly the `explainCheck` event (verdict, correct, missed, next, score, annotations, takeaway, sourceText);
 * nothing else is added. Pure logic: attaching it, reading it back, and placing its notes on the text that is shown.
 */

type MessageLike = { id?: unknown; role?: unknown; [key: string]: unknown };

/** What the page draws for one message: the summary line and the notes that really sit in the shown text. */
export type ExplainCheckView = {
  text: string;
  annotations: ExplainAnnotation[];
  score?: { earned: number; total: number };
  verdict: string;
  takeaway: string;
};

/**
 * The check for the learner's LAST message, which is what the server read. Returns a new list; the other messages are untouched.
 * Nothing changes when there is no learner message or the event does not read as a check.
 */
export function withExplainCheck<T extends MessageLike>(messages: readonly T[], event: unknown): T[] {
  const list = [...messages];
  const check = explainCheckFrom(event);
  if (!check) return list;
  for (let index = list.length - 1; index >= 0; index -= 1) {
    if (list[index].role !== "user") continue;
    list[index] = { ...list[index], explainCheck: check };
    break;
  }
  return list;
}

/** The same attach for one message by id (a state update that arrives while the reply is still streaming). */
export function withExplainCheckOnMessage<T extends MessageLike>(messages: readonly T[], messageId: unknown, event: unknown): T[] {
  const check = explainCheckFrom(event);
  if (!check || typeof messageId !== "string" || !messageId) return [...messages];
  return messages.map(message => message.role === "user" && message.id === messageId ? { ...message, explainCheck: check } : message);
}

/** Id of the learner's last message, or "" when there is none. */
export function lastLearnerMessageId(messages: readonly MessageLike[]): string {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (message.role === "user") return typeof message.id === "string" ? message.id : "";
  }
  return "";
}

/** A stored or restored value, re-read with the same rules as the live event. Null for anything that is not a check. */
export function storedExplainCheck(value: unknown): ExplainCheckEvent | null {
  return value && typeof value === "object" && !Array.isArray(value) ? explainCheckFrom(value) : null;
}

/**
 * Where the notes sit in the text the learner sees. The server measured them on `sourceText`, the start of the message it read;
 * the shown text can carry a prefix (a question label), so the offsets are moved to where `sourceText` starts in it. Every note is then
 * checked again against the shown text with the explain page's rules (`validateAnnotationCandidates`); one that does not land on its
 * quote is dropped, never drawn on the wrong words.
 */
export function explainCheckView(message: MessageLike & { text?: unknown; displayText?: unknown }): ExplainCheckView | null {
  const check = storedExplainCheck(message.explainCheck);
  if (!check) return null;
  const text = typeof message.text === "string" ? message.text : typeof message.displayText === "string" ? message.displayText : "";
  if (!text.trim()) return null;
  const shift = Math.max(0, text.indexOf(check.sourceText));
  // The identity fields only make the note ids unique per message; the model never chooses them. A fixed message id keeps old and
  // recovered messages (whose ids are not the usual kind) from being rejected by the explain page's identity rule.
  const id = typeof message.id === "string" && message.id ? message.id : "unsaved";
  const annotations = validateAnnotationCandidates(
    check.annotations.map(item => ({ ...item, start: item.start + shift, end: item.end + shift })),
    { sourceText: text, sessionId: "conversation", explanationMessageId: "msg-0-explain-check", revisionId: id },
  ).annotations.sort((a, b) => a.start - b.start || a.end - b.end);
  if (!annotations.length && !check.score && !check.verdict) return null;
  return { text, annotations, ...(check.score ? { score: check.score } : {}), verdict: check.verdict, takeaway: check.takeaway ?? "" };
}
