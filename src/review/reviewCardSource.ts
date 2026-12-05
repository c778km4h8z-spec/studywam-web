import type { StoredHistorySession } from "../history/runtimeTypes.ts";
import type { WrongBookEntry } from "../study/runtimeTypes.ts";
import { messageContentRevision, visibleStuckPoint } from "../study/stuckPoint.ts";
import { historyTypeForSession } from "../history.ts";
import { turnsFromMessages, type TranscriptMode } from "../ui/workingLineModel.ts";

export type ReviewCardSourceResult = {
  status: "available" | "unlinked" | "missing" | "summary";
  session?: StoredHistorySession;
  messageId?: string;
  targetMissing?: boolean;
  targetKind?: "stuck" | "stopped" | "break" | "source";
  entry?: WrongBookEntry;
};

type RecordLike = Record<string, unknown>;

function record(value: unknown): RecordLike {
  return value && typeof value === "object" && !Array.isArray(value) ? value as RecordLike : {};
}

function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function uniqueRecord(values: readonly unknown[], id: string): RecordLike | undefined {
  const matches = values.map(record).filter(value => text(value.id) === id);
  return matches.length === 1 ? matches[0] : undefined;
}

export function reviewCardSourceMode(session: StoredHistorySession): TranscriptMode {
  return historyTypeForSession(session);
}

/** Resolve only explicit record links inside the caller's account-scoped collections. */
export function resolveReviewCardSource(
  value: unknown,
  entries: readonly unknown[],
  sessions: readonly unknown[],
): ReviewCardSourceResult {
  const card = record(value);
  const entryId = text(card.sourceEntryId) || text(card.wrongBookEntryId);
  const entry = entryId ? uniqueRecord(entries, entryId) as WrongBookEntry | undefined : undefined;
  const captured = card.sourceContextCaptured === true;
  const cutoff = Date.parse(text(card.sourceCreatedAt));
  const fixedContext = captured || Number.isFinite(cutoff);
  const existedAtGeneration = (candidate: RecordLike) => !Number.isFinite(cutoff)
    || Number.isFinite(Date.parse(text(candidate.createdAt))) && Date.parse(text(candidate.createdAt)) <= cutoff;
  const sessionId = text(card.historySessionId) || (!captured ? text(entry?.historySessionId) : "");
  let session: StoredHistorySession | undefined;
  if (sessionId) {
    session = uniqueRecord(sessions, sessionId) as StoredHistorySession | undefined;
    if (!session) return { status: "missing", ...(entry ? { entry } : {}) };
    if (!existedAtGeneration(record(session))) return { status: "unlinked", ...(entry ? { entry } : {}) };
  } else if (entry && !captured) {
    const linked = sessions.map(record).filter(candidate => {
      const target = record(candidate.contextTarget);
      return existedAtGeneration(candidate) && (text(candidate.wrongBookEntryId) === entry.id
        || (target.kind === "wrong" && text(target.id) === entry.id));
    }).sort((left, right) => {
      const leftTime = Date.parse(text(left.updatedAt) || text(left.createdAt));
      const rightTime = Date.parse(text(right.updatedAt) || text(right.createdAt));
      return (Number.isFinite(rightTime) ? rightTime : 0) - (Number.isFinite(leftTime) ? leftTime : 0)
        || text(left.id).localeCompare(text(right.id));
    });
    const linkedId = text(linked[0]?.id);
    session = linkedId ? uniqueRecord(sessions, linkedId) as StoredHistorySession | undefined : undefined;
    if (linked.length && !session) return { status: "missing", entry };
  }
  if (!session) return { status: entryId && !entry ? "missing" : "unlinked", ...(entry ? { entry } : {}) };

  const result: ReviewCardSourceResult = { status: "available", session, ...(entry ? { entry } : {}) };
  const messages = Array.isArray(session.messages) ? session.messages : [];
  if (session.summaryOnly === true || !messages.length) return { ...result, status: "summary" };

  const point = visibleStuckPoint(entry?.stuckPoint);
  const explicitMessageId = text(card.sourceMessageId) || text(card.historyMessageId);
  const requestedId = explicitMessageId || (!fixedContext ? text(point?.evidenceMessageId) || text(session.lastStoppedMessageId) : "");
  if (requestedId) {
    const message = uniqueRecord(messages, requestedId);
    const expectedRevision = explicitMessageId ? text(card.sourceMessageRevision) : point?.contentRevision;
    const revisionMatches = !expectedRevision || expectedRevision === messageContentRevision(message);
    if (!message || !revisionMatches || (message.role !== "user" && message.role !== "assistant")) {
      return { ...result, targetMissing: true };
    }
    const targeted: ReviewCardSourceResult = { ...result, messageId: requestedId,
      targetKind: explicitMessageId ? "source" : point?.evidenceMessageId ? "stuck" : "stopped" };
    return reviewCardSourceFocus(targeted) ? targeted : { ...result, targetMissing: true };
  }
  if (fixedContext) return result;

  const stuckIds = new Set(turnsFromMessages(messages, reviewCardSourceMode(session))
    .filter(turn => turn.state === "stuck" && turn.student?.id)
    .map(turn => turn.student!.id));
  const identities = new Map<string, number>();
  messages.forEach(value => {
    const id = text(record(value).id);
    if (id) identities.set(id, (identities.get(id) || 0) + 1);
  });
  // Historical interruption is recorded on the actual message, never inferred from an answer.
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = record(messages[index]);
    const id = text(message.id);
    if (!id || identities.get(id) !== 1 || (message.role !== "user" && message.role !== "assistant")) continue;
    if (message.role === "assistant" && message.generationStatus === "incomplete") return { ...result, messageId: id, targetKind: "break" };
    if (stuckIds.has(id)) return { ...result, messageId: id, targetKind: "stuck" };
  }
  return result;
}

/** The transcript can expand the exact containing turn without using message text as identity. */
export function reviewCardSourceFocus(source: ReviewCardSourceResult): { id: string; role: "user" | "assistant" } | undefined {
  if (source.status !== "available" || !source.session || !source.messageId || source.targetMissing) return undefined;
  const turns = turnsFromMessages(source.session.messages, reviewCardSourceMode(source.session));
  const matches = turns.flatMap<{ id: string; role: "user" | "assistant" }>(turn => {
    if (turn.student?.id === source.messageId) return [{ id: turn.id, role: "user" as const }];
    if (turn.assistant?.id === source.messageId) return [{ id: turn.id, role: "assistant" as const }];
    return [];
  });
  return matches.length === 1 ? matches[0] : undefined;
}
