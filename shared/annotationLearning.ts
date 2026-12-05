import type { MarkKind, MarkVerdict } from "./annotationMarks.ts";

export type AnnotationLearningIdentity = {
  session_id: string; student_message_id: string; student_revision: string;
  reply_message_id: string; mark_id: number;
};
export type AnnotationLearningMark = AnnotationLearningIdentity & {
  effect: "stuck" | "progress"; kind: MarkKind; verdict: MarkVerdict;
  state: "active" | "fixed" | "retracted"; resolution_reply_id: string | null;
  subject: string; quote: string; note: string; quote_start: number; quote_end: number;
};
export type AnnotationLearningRow = AnnotationLearningMark & {
  user_id: string; next_review_at: string | null; review_count: number;
  interval: number; easiness: number; repetition: number;
  last_review_at: string | null; last_review_id: string | null;
  created_at: string; updated_at: string;
};
export const annotationIdentityKey = (row: AnnotationLearningIdentity): string => JSON.stringify([
  row.session_id, row.student_message_id, row.student_revision, row.reply_message_id, row.mark_id,
]);
export const annotationAnswerKey = (id: string, revision: string): string => JSON.stringify([id, revision]);
export const boundedIdentity = (value: unknown): value is string =>
  typeof value === "string" && value.length > 0 && value.length <= 200 && value.trim() === value && !/[\u0000-\u001f]/u.test(value);
export function annotationIdentity(value: unknown): value is AnnotationLearningIdentity {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const row = value as Record<string, unknown>;
  return [row.session_id, row.student_message_id, row.student_revision, row.reply_message_id].every(boundedIdentity)
    && typeof row.mark_id === "number" && Number.isInteger(row.mark_id) && row.mark_id >= 1 && row.mark_id <= 4;
}
