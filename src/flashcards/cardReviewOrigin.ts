import { visibleStuckPoint } from "../study/stuckPoint.ts";

export type CardReviewOrigin = { entryId: string; sourceContextCaptured: true; historySessionId?: string; sourceMessageId?: string; sourceMessageRevision?: string };

/** Capture identifiers at submission, before a later redo can replace the entry's links. */
export function captureCardReviewOrigin(entry: { id: string; historySessionId?: unknown; stuckPoint?: unknown }): CardReviewOrigin {
  const sessionId = typeof entry.historySessionId === "string" ? entry.historySessionId.trim() : "";
  const point = visibleStuckPoint(entry.stuckPoint);
  return { entryId: entry.id, sourceContextCaptured: true,
    ...(sessionId ? { historySessionId: sessionId } : {}),
    ...(sessionId && point?.evidenceMessageId ? { sourceMessageId: point.evidenceMessageId,
      sourceMessageRevision: point.contentRevision || point.evidenceMessageId } : {}),
  };
}

/** source_id is a real generation ingredient, not a claim of per-card attribution. */
export function withCardReviewOrigin<T extends object>(card: T, job: { source_id?: unknown; created_at?: unknown }, enabled: boolean, origin?: CardReviewOrigin): T & { sourceEntryId?: string; sourceCreatedAt?: string; sourceContextCaptured?: boolean; historySessionId?: string; sourceMessageId?: string; sourceMessageRevision?: string } {
  const id = typeof job.source_id === "string" ? job.source_id.trim() : "";
  if (!enabled || !id) return card;
  const created = typeof job.created_at === "string" && Number.isFinite(Date.parse(job.created_at)) ? job.created_at : "";
  const captured = origin?.entryId === id ? origin : undefined;
  return { ...card, sourceEntryId: id, ...(created ? { sourceCreatedAt: created } : {}),
    ...(captured ? { sourceContextCaptured: true,
      ...(captured.historySessionId ? { historySessionId: captured.historySessionId } : {}),
      ...(captured.sourceMessageId ? { sourceMessageId: captured.sourceMessageId } : {}),
      ...(captured.sourceMessageRevision ? { sourceMessageRevision: captured.sourceMessageRevision } : {}),
    } : {}),
  };
}
