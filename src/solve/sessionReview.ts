import { ANNOTATION_MARKS_ENABLED } from "../annotation/annotationFeature.ts";
import { projectAnnotationLearning, annotationLearningMetrics, learningRevision } from "../../shared/annotationLearningProjection.ts";
import { annotationAnswerKey } from "../../shared/annotationLearning.ts";
import { normalizeMessage, turnsFromMessages, type NodeState } from "../ui/workingLineModel.ts";
import { validNodeEvaluation } from "../ui/nodeEvidence.ts";
import { aiStuckPointFromConversation } from "../study/stuckPoint.ts";
import { solveSessionCopy } from "../copy/solveSession.ts";

/** Derive the receipt from actual answers; submitting a question is not an answer. */
export function sessionReview(messages: unknown, annotationsEnabled = ANNOTATION_MARKS_ENABLED) {
  const annotation = annotationsEnabled ? projectAnnotationLearning(messages, "session-review") : null;
  const source = Array.isArray(messages) ? messages.map(normalizeMessage) : [];
  const answers = turnsFromMessages(messages, "solve").filter((turn) => !turn.opener && turn.student && turn.assistant);
  const steps = answers.map((turn) => {
    const student = turn.student!;
    const positions = source.flatMap((message, index) => message.id && message.id === student.id ? [index] : []);
    let state: NodeState = "open";
    // Duplicate identity is ambiguous. Only subsequent feedback can evaluate this answer.
    if (positions.length === 1) {
      for (const message of source.slice(positions[0] + 1)) {
        if (message.role !== "assistant" || !message.evaluation || typeof message.evaluation !== "object") continue;
        if ((message.evaluation as { targetMessageId?: unknown }).targetMessageId !== student.id) continue;
        state = validNodeEvaluation(message.evaluation, student)?.verdict ?? "open";
      }
    }
    if (annotation?.attemptedAnswers.has(annotationAnswerKey(student.id || "", learningRevision(student)))) state = "open";
    return { id: turn.id, state: turn.nodeAnnotation?.state ?? state, ...(turn.nodeAnnotation ? { corrected: true } : {}) };
  });
  const candidate = aiStuckPointFromConversation(messages, annotationsEnabled);
  const stuckPoint = candidate && source.filter((message) => message.id === candidate.evidenceMessageId).length === 1
    ? candidate : null;
  return {
    steps,
    answeredTurns: steps.length,
    supportedAnswers: steps.filter((step) => step.state === "got_it" && !step.corrected).length,
    stuckAnswers: steps.filter((step) => step.state === "stuck").length,
    stuckPoint,
    ...(annotation ? { annotationLearning: annotationLearningMetrics(annotation.rows) } : {}),
  };
}

/** Optional observed time only; never infer time from createdAt/updatedAt. */
export function activeDurationLabel(milliseconds: unknown): string | null {
  if (typeof milliseconds !== "number" || !Number.isFinite(milliseconds) || milliseconds <= 0) return null;
  if (milliseconds < 60_000) return solveSessionCopy.underMinute;
  const minutes = Math.floor(milliseconds / 60_000);
  return minutes < 60 ? solveSessionCopy.minutes(minutes) : solveSessionCopy.hoursMinutes(Math.floor(minutes / 60), minutes % 60);
}
