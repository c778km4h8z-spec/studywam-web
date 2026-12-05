import { markEffect, parseLearnerAction, parseMarkedReply, resolutionFits, splitMarkedReply, type LearnerAction } from "./annotationMarks.ts";
import { annotationAnswerKey, boundedIdentity, type AnnotationLearningMark } from "./annotationLearning.ts";
import { isStableMessageId } from "./messageIdentity.ts";

export type LearningMessage = {
  id?: unknown; role?: unknown; text?: unknown; displayText?: unknown; content?: unknown;
  revision?: unknown; evaluation?: unknown; generationStatus?: unknown; streaming?: unknown;
  interrupted?: unknown; speaker?: unknown; authored?: unknown;
};
export const learningMessage = (value: unknown): LearningMessage => value && typeof value === "object" && !Array.isArray(value) ? value as LearningMessage : {};
export const learningText = (message: LearningMessage): string => {
  const text = message.displayText ?? message.text ?? message.content;
  return typeof text === "string" ? text : "";
};
export const learningRevision = (message: LearningMessage): string => typeof message.revision === "string" && message.revision.trim() ? message.revision : String(message.id || "");
const attempt = (text: string) => /^\s*```study-marks(?:\s|$)/.test(text);
const complete = (m: LearningMessage) => m.generationStatus === undefined && m.streaming !== true && m.interrupted !== true;

/** Display parsing tolerates partial bad entries; persistent conclusions fail closed on an ambiguous resolve list. */
function reliableResolutionFence(text: string): boolean {
  try {
    const raw = JSON.parse(splitMarkedReply(text).fence || "null") as { resolve?: unknown } | null;
    if (!raw || !Array.isArray(raw.resolve) || raw.resolve.length > 4) return false;
    const seen = new Set<number>();
    return raw.resolve.every(value => {
      if (!value || typeof value !== "object" || Array.isArray(value)) return false;
      const entry = value as { of?: unknown; result?: unknown };
      if (typeof entry.of !== "number" || !Number.isInteger(entry.of) || entry.of < 1 || entry.of > 4
        || seen.has(entry.of) || !["fixed", "retracted", "stands"].includes(String(entry.result))) return false;
      seen.add(entry.of); return true;
    });
  } catch { return false; }
}

/** Pure facts only. No clock, storage, fallback text identities, or model calls. */
export function projectAnnotationLearning(messages: unknown, sessionId: string, subject = "general") {
  const rows: AnnotationLearningMark[] = [];
  const attemptedAnswers = new Set<string>();
  const actionReplies = new Map<string, { studentMessageId: string; studentRevision: string }>();
  const actionAnswers = new Map<string, { studentMessageId: string; studentRevision: string }>();
  const source = Array.isArray(messages) ? messages.map(learningMessage) : [];
  const counts = new Map<unknown, number>();
  source.forEach(m => counts.set(m.id, (counts.get(m.id) || 0) + 1));
  const reliable = (m: LearningMessage) => boundedIdentity(m.id) && (isStableMessageId(m.id) || /^msg-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(String(m.id))) && counts.get(m.id) === 1;
  let student: LearningMessage | null = null;
  let lastMarks: AnnotationLearningMark[] | null = null;
  let action: { learner: LearnerAction; targets: AnnotationLearningMark[]; message: LearningMessage } | null = null;
  for (const message of source) {
    if (message.role === "user") {
      const learner = parseLearnerAction(learningText(message));
      action = learner && (learner.kind !== "fix" || Boolean(learner.body)) && reliable(message) && complete(message) && message.authored !== false && lastMarks
        ? { learner, targets: lastMarks, message } : null;
      const original = action?.targets.find(row => row.mark_id === action!.learner.id);
      if (original) actionAnswers.set(String(message.id), { studentMessageId: original.student_message_id, studentRevision: original.student_revision });
      student = learner ? null : message;
      if (!learner) lastMarks = null;
      continue;
    }
    if (message.role !== "assistant") continue;
    // Only the teacher can contribute learning evidence in a multi-speaker log.
    if (message.speaker !== undefined && message.speaker !== "teacher") { action = null; continue; }
    if (action && reliable(message) && complete(message)) {
      const original = action.targets.find(row => row.mark_id === action!.learner.id);
      if (original) actionReplies.set(String(message.id), { studentMessageId: original.student_message_id, studentRevision: original.student_revision });
    }
    const text = learningText(message);
    if (!attempt(text)) { action = null; student = null; continue; }
    if (student && reliable(student) && boundedIdentity(learningRevision(student))) {
      // Even malformed or interrupted protocol attempts suppress this answer's legacy evaluation.
      attemptedAnswers.add(annotationAnswerKey(String(student.id), learningRevision(student)));
    }
    const target = student;
    student = null;
    if (!reliable(message) || !complete(message) || !splitMarkedReply(text).fenceClosed) { action = null; lastMarks = null; continue; }
    if (action) {
      const parsed = parseMarkedReply(text, learningText(action.message));
      if (reliableResolutionFence(text) && !parsed.malformed && !parsed.rejected.length) for (const resolution of parsed.resolve || []) {
        const row = action.targets.find(row => row.mark_id === resolution.of);
        if (!row || row.state !== "active" || (resolution.result === "fixed" && row.effect !== "stuck") || resolution.of !== action.learner.id || !resolutionFits(action.learner.kind, resolution.result) || resolution.result === "stands") continue;
        row.state = resolution.result;
        row.resolution_reply_id = String(message.id);
      }
      action = null;
      continue;
    }
    if (!target || !reliable(target) || !complete(target) || target.authored === false || !boundedIdentity(sessionId) || !boundedIdentity(learningRevision(target))) { lastMarks = null; continue; }
    const evaluation = message.evaluation as { targetMessageId?: unknown; targetRevision?: unknown } | undefined;
    if (learningRevision(target) !== target.id && !evaluation?.targetRevision) { lastMarks = null; continue; }
    if (evaluation && (evaluation.targetMessageId !== target.id || (evaluation.targetRevision !== undefined && evaluation.targetRevision !== learningRevision(target)))) { lastMarks = null; continue; }
    const parsed = parseMarkedReply(text, learningText(target));
    // A rejected entry makes the learning evidence ambiguous; display remains independently tolerant.
    if (parsed.malformed || parsed.rejected.length || parsed.marks.some(mark => mark.id > 4)) { lastMarks = null; continue; }
    lastMarks = [];
    for (const mark of parsed.marks) {
      const effect = markEffect(mark);
      if (effect === "none") continue;
      const row: AnnotationLearningMark = {
        session_id: sessionId, student_message_id: String(target.id), student_revision: learningRevision(target), reply_message_id: String(message.id), mark_id: mark.id,
        effect, kind: mark.kind, verdict: mark.verdict, state: "active", resolution_reply_id: null,
        subject, quote: mark.quote, quote_start: mark.start, quote_end: mark.end, note: Array.from(parsed.paragraphs.filter(p => p.ref === mark.id).map(p => p.text).join("\n\n")).slice(0, 240).join(""),
      };
      rows.push(row); lastMarks.push(row);
    }
  }
  return { rows, attemptedAnswers, actionReplies, actionAnswers };
}

export function annotationLearningMetrics(rows: readonly AnnotationLearningMark[]) {
  return {
    stuckMarks: rows.filter(r => r.effect === "stuck" && r.state === "active").length,
    progressMarks: rows.filter(r => r.effect === "progress" && r.state !== "retracted").length,
    fixedMarks: rows.filter(r => r.effect === "stuck" && r.state === "fixed").length,
    retractedMarks: rows.filter(r => r.state === "retracted").length,
  };
}
