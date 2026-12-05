import { DEFAULT_SUBJECT, SUBJECTS, SUBJECT_ORDER } from "../study/subjects.ts";

export type NotebookPracticeMessage = { id?: unknown; role?: unknown; displayText?: unknown; generationStatus?: unknown };
export type NotebookPracticeCandidate = { id: string; text: string; round: number };
export const NOTEBOOK_PRACTICE_STEM_LIMIT = 2000;
export const NOTEBOOK_PRACTICE_SUBJECTS = SUBJECT_ORDER.filter(key => key !== "general" && Object.hasOwn(SUBJECTS, key));

export function isNotebookPracticeSubject(value: unknown): value is string {
  return typeof value === "string" && Object.hasOwn(SUBJECTS, value) && NOTEBOOK_PRACTICE_SUBJECTS.includes(value);
}

export function notebookPracticeDefaultSubject(value: unknown): string {
  return isNotebookPracticeSubject(value) ? value : DEFAULT_SUBJECT;
}

/** Students choose and edit an actual completed AI reply; their request is never the stem. */
export function notebookPracticeCandidates(messages: readonly NotebookPracticeMessage[]): NotebookPracticeCandidate[] {
  const candidates: NotebookPracticeCandidate[] = [];
  let round = 0;
  for (const message of messages) {
    if (message.role !== "assistant") continue;
    round++;
    if (message.generationStatus === "incomplete" || typeof message.id !== "string"
      || typeof message.displayText !== "string" || !message.displayText.trim()) continue;
    candidates.push({ id: message.id, text: message.displayText.trim(), round });
  }
  return candidates;
}

/** Stable per source message so retrying a confirmed save cannot duplicate a question. */
export function notebookPracticeSourceId(sessionId: string, messageId: string): string {
  return `notebook-practice:${JSON.stringify([sessionId, messageId])}`;
}
