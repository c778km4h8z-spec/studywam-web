import { ANNOTATION_MARKS_ENABLED } from "../annotation/annotationFeature.ts";
import { projectAnnotationLearning } from "../../shared/annotationLearningProjection.ts";
import { annotationAnswerKey } from "../../shared/annotationLearning.ts";
import { isStableMessageId } from "../messageId.ts";
import { validNodeAnnotation } from "../../shared/nodeAnnotation.ts";

export type StuckPoint = {
  text: string;
  source: "ai" | "student";
  confirmed: boolean;
  evidenceMessageId?: string;
  contentRevision?: string;
  cleared?: boolean;
};

export function normalizeStuckPoint(value: unknown): StuckPoint | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const point = value as Record<string, unknown>;
  if (point.cleared === true && (point.source === "ai" || point.source === "student")) {
    return { text: "", source: point.source, confirmed: false, cleared: true };
  }
  const text = typeof point.text === "string" ? point.text.trim() : "";
  if (!text || text.length > 240) return null;
  if (point.source !== "ai" && point.source !== "student") return null;
  return {
    text,
    source: point.source,
    confirmed: point.confirmed === true,
    ...(typeof point.evidenceMessageId === "string" ? { evidenceMessageId: point.evidenceMessageId } : {}),
    ...(typeof point.contentRevision === "string" ? { contentRevision: point.contentRevision } : {}),
  };
}

export function hasReliableAiStuckEvidence(value: unknown): boolean {
  const point = normalizeStuckPoint(value);
  return Boolean(
    point
      && point.source === "ai"
      && isStableMessageId(point.evidenceMessageId)
      && typeof point.contentRevision === "string"
      && point.contentRevision.trim(),
  );
}

export function visibleStuckPoint(value: unknown): StuckPoint | null {
  const point = normalizeStuckPoint(value);
  if (!point || point.cleared) return null;
  if (point.source === "ai" && !hasReliableAiStuckEvidence(point)) return null;
  return point;
}

export function studentStuckPoint(text: string): StuckPoint | null {
  const normalized = text.trim();
  if (!normalized) return null;
  return normalizeStuckPoint({ text: normalized, source: "student", confirmed: true });
}

export function confirmAiStuckPoint(current: unknown, expectedRevision?: string): StuckPoint | null {
  const point = visibleStuckPoint(current);
  if (!point || point.source !== "ai") return null;
  if (expectedRevision !== undefined && point.contentRevision !== expectedRevision) return null;
  return { ...point, confirmed: true };
}

export function editStuckPoint(current: unknown, text: string): StuckPoint | null {
  const next = studentStuckPoint(text);
  if (!next) return null;
  const previous = normalizeStuckPoint(current);
  return previous?.contentRevision
    ? { ...next, contentRevision: previous.contentRevision }
    : next;
}

export function clearStuckPoint(): StuckPoint {
  return { text: "", source: "student", confirmed: false, cleared: true };
}

/**
 * A question edit creates a new content version. A student-authored note is
 * still the student's note, but an AI suggestion grounded in the old question
 * must not silently follow the edited problem.
 */
export function invalidateStuckPointForContentEdit(current: unknown, contentChanged: boolean): StuckPoint | null {
  const point = normalizeStuckPoint(current);
  if (!point || !contentChanged || point.source !== "ai") return point;
  return clearStuckPoint();
}

type ConversationMessage = {
  id?: unknown;
  role?: unknown;
  displayText?: unknown;
  text?: unknown;
  content?: unknown;
  revision?: unknown;
  evaluation?: unknown;
  nodeAnnotation?: unknown;
};

function asMessage(value: unknown): ConversationMessage {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value as ConversationMessage
    : {};
}

function messageId(value: unknown): string {
  const id = asMessage(value).id;
  return typeof id === "string" ? id.trim() : "";
}

function messageText(value: unknown): string {
  const message = asMessage(value);
  const text = message.displayText ?? message.text ?? message.content;
  return typeof text === "string" ? text.trim() : "";
}

/** The revision is immutable for a newly-created message; old records fall back to their id. */
export function messageContentRevision(value: unknown): string {
  const message = asMessage(value);
  const revision = message.revision;
  return typeof revision === "string" && revision.trim()
    ? revision.trim()
    : messageId(value);
}

type StuckEvaluation = {
  targetMessageId: string;
  verdict: "got_it" | "stuck";
  stuckPoint?: string;
  targetRevision?: string;
};

function stuckEvaluation(value: unknown): StuckEvaluation | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const candidate = value as Record<string, unknown>;
  const targetMessageId = typeof candidate.targetMessageId === "string"
    ? candidate.targetMessageId.trim()
    : "";
  if (candidate.schemaVersion !== 1
    || candidate.source !== "ai"
    || !targetMessageId
    || (candidate.verdict !== "got_it" && candidate.verdict !== "stuck")) {
    return null;
  }
  const stuckPoint = typeof candidate.stuckPoint === "string" ? candidate.stuckPoint.trim() : "";
  // The prompt asks for a short sentence. Treat an overlong model field as
  // absent instead of allowing a provider response to bypass that contract.
  const boundedStuckPoint = stuckPoint.length <= 120 ? stuckPoint : "";
  const targetRevision = typeof candidate.targetRevision === "string"
    ? candidate.targetRevision.trim()
    : "";
  return {
    targetMessageId,
    verdict: candidate.verdict,
    ...(boundedStuckPoint ? { stuckPoint: boundedStuckPoint } : {}),
    ...(targetRevision ? { targetRevision } : {}),
  };
}

/**
 * Turn the latest valid solve evaluation into an optional wrong-book
 * candidate. This is deliberately synchronous: saving the original problem
 * never waits for a second model request and never depends on a background
 * write finishing later.
 */
export function aiStuckPointFromConversation(messages: unknown, annotationsEnabled = ANNOTATION_MARKS_ENABLED): StuckPoint | null {
  if (!Array.isArray(messages)) return null;

  const annotation = annotationsEnabled ? projectAnnotationLearning(messages, "stuck-point") : null;
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const assistant = asMessage(messages[index]);
    if (assistant.role !== "assistant") continue;
    if (annotation) {
      // A protocol attempt is authoritative even when malformed, chained, or fully resolved.
      const rawEvaluation = assistant.evaluation as { targetMessageId?: string; targetRevision?: string } | undefined;
      const evaluatedTarget = rawEvaluation?.targetMessageId ? messages.find(m => messageId(m) === rawEvaluation.targetMessageId) : null;
      // A correction evaluation points back through the projection's verified action identity to the original answer.
      const evaluatedAction = evaluatedTarget
        ? annotation.actionAnswers.get(messageId(evaluatedTarget)) : undefined;
      const actionAnswer = annotation.actionReplies.get(messageId(assistant)) || evaluatedAction;
      const originalTargets = actionAnswer ? messages.filter(message => messageId(message) === actionAnswer.studentMessageId
        && messageContentRevision(message) === actionAnswer.studentRevision) : [];
      const originalTarget = originalTargets.length === 1 ? asMessage(originalTargets[0]) : null;
      const target = index > 0 ? asMessage(messages[index - 1]) : null;
      const targetId = target ? messageId(target) : "";
      const revision = target ? messageContentRevision(target) : "";
      const attempted = target?.role === "user" && annotation.attemptedAnswers.has(annotationAnswerKey(targetId, revision));
      const evaluatedAttempt = evaluatedTarget && annotation.attemptedAnswers.has(annotationAnswerKey(messageId(evaluatedTarget), messageContentRevision(evaluatedTarget)));
      if (originalTarget || attempted || evaluatedAttempt) {
        const actual = originalTarget || (attempted ? target : asMessage(evaluatedTarget));
        const correction = validNodeAnnotation(actual?.nodeAnnotation, actual);
        if (correction) return correction.state === "stuck" && correction.comment.trim()
          ? normalizeStuckPoint({ text: correction.comment, source: "student", confirmed: true,
            evidenceMessageId: messageId(actual), contentRevision: messageContentRevision(actual) }) : null;
        const row = annotation.rows.find(r => r.student_message_id === messageId(actual) && r.state === "active" && r.effect === "stuck");
        return row ? normalizeStuckPoint({ text: Array.from(row.note || row.quote).slice(0, 120).join(""), source: "ai", confirmed: false,
          evidenceMessageId: row.student_message_id, contentRevision: row.student_revision }) : null;
      }
    }
    // Once a newer assistant message carries an evaluation field, it is the
    // authority for this save. A malformed or mismatched result must not make
    // an older suggestion look current again. Messages without the optional
    // field are not an evaluation attempt and may safely be skipped.
    if (!Object.prototype.hasOwnProperty.call(assistant, "evaluation")) continue;
    const evaluation = stuckEvaluation(assistant.evaluation);
    if (!evaluation) return null;

    // The latest evaluation is authoritative for this save. A later got_it or
    // an uncertain stuck result must not resurrect an earlier suggestion.
    const targetIndex = messages.findIndex((message) => messageId(message) === evaluation.targetMessageId);
    const target = targetIndex >= 0 ? asMessage(messages[targetIndex]) : null;
    if (!target || targetIndex <= 0 || target.role !== "user" || !messageText(target)) return null;
    if (!isStableMessageId(evaluation.targetMessageId)) return null;
    const contentRevision = messageContentRevision(target);
    if (!contentRevision) return null;
    if (evaluation.targetRevision && evaluation.targetRevision !== contentRevision) return null;
    const correction = validNodeAnnotation(target.nodeAnnotation, target);
    if (correction) {
      if (correction.state !== "stuck" || !correction.comment.trim()) return null;
      return normalizeStuckPoint({ text: correction.comment, source: "student", confirmed: true,
        evidenceMessageId: evaluation.targetMessageId, contentRevision });
    }

    if (evaluation.verdict !== "stuck" || !evaluation.stuckPoint) return null;
    return normalizeStuckPoint({
      text: evaluation.stuckPoint,
      source: "ai",
      confirmed: false,
      evidenceMessageId: evaluation.targetMessageId,
      contentRevision,
    });
  }
  return null;
}

/**
 * Sanitize the optional metadata passed to a wrong-book save. Student notes
 * are accepted without AI evidence; AI candidates must pass the same exact
 * evidence/revision checks as a future asynchronous writer would use.
 */
export function stuckPointForPersistence(value: unknown): StuckPoint | null {
  const point = visibleStuckPoint(value);
  if (!point) return null;
  if (point.source === "student") return point;
  return acceptAiStuckPointCandidate(point, {
    contentRevision: point.contentRevision || "",
    evidenceMessageId: point.evidenceMessageId || "",
    current: null,
  });
}

export function acceptAiStuckPointCandidate(
  candidate: unknown,
  context: {
    contentRevision: string;
    evidenceMessageId: string;
    current: unknown;
    /** Optional identity checks used by an asynchronous caller. */
    entryId?: string;
    ownerId?: string;
    requestId?: string;
    candidateEntryId?: unknown;
    candidateOwnerId?: unknown;
    candidateRequestId?: unknown;
  },
): StuckPoint | null {
  const point = normalizeStuckPoint(candidate);
  const current = normalizeStuckPoint(context.current);
  const contentRevision = String(context.contentRevision || "").trim();
  const evidenceMessageId = String(context.evidenceMessageId || "").trim();
  if (!point || point.source !== "ai" || point.cleared || point.confirmed) return null;
  if (!contentRevision || !isStableMessageId(evidenceMessageId)) return null;
  if (point.contentRevision !== contentRevision || point.evidenceMessageId !== evidenceMessageId) return null;
  if (current?.cleared || current?.confirmed) return null;
  // A newer unconfirmed AI candidate already on the entry wins over a late
  // response. Old records without these links remain readable, but are not
  // treated as a newer version.
  if (current?.source === "ai"
    && ((current.contentRevision && current.contentRevision !== contentRevision)
      || (current.evidenceMessageId && current.evidenceMessageId !== evidenceMessageId))) return null;

  const identityPairs: Array<[string | undefined, unknown]> = [
    [context.entryId, context.candidateEntryId],
    [context.ownerId, context.candidateOwnerId],
    [context.requestId, context.candidateRequestId],
  ];
  if (identityPairs.some(([expected, actual]) => (
    expected !== undefined && String(actual ?? "").trim() !== String(expected).trim()
  ))) return null;
  return point;
}

/**
 * 卡点随错题记录上云（2026-09-16 起，Plus / Pro / Max 的文字同步范围）。
 *
 * 云端是不可信输入，入站一律重新归一化。合并规则只有一条特例：
 * 学生自己写下或确认过的卡点，不被另一台设备上一条**未确认的 AI 建议**覆盖；
 * 其余情况（学生在别的设备编辑、确认、清除）按较新的记录生效。清除以
 * `cleared` 墓碑同步，AI 不能在别的设备上把它补回来。
 */
export function mergeSyncedStuckPoint(local: unknown, incoming: unknown): StuckPoint | null {
  const current = normalizeStuckPoint(local);
  const next = normalizeStuckPoint(incoming);
  if (!next) return current;
  const studentOwned = current && !current.cleared && (current.source === "student" || current.confirmed);
  if (studentOwned && next.source === "ai" && !next.confirmed && !next.cleared) return current;
  return next;
}
