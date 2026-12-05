import type { NodeWidgetData, ReviewGrant, ReviewSavedData, ReviewWidgetData, WidgetNodeState } from '../../shared/mcpWidgets.ts';
import type { ReviewCardChoice as ReviewChoice, ReviewCardReason } from '../../shared/reviewCard.ts';

export const record = (value: unknown): Record<string, unknown> | null =>
  value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
const text = (value: unknown, limit = 16_000): value is string => typeof value === 'string' && value.length <= limit;
const integer = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;

function readReviewReason(value: unknown): ReviewCardReason | null {
  const reason = record(value);
  if (!reason) return null;
  switch (reason.kind) {
    case 'stuck': return text(reason.text, 1_000) && reason.text.trim() ? { kind: 'stuck', text: reason.text } : null;
    case 'source': return text(reason.title, 1_000) && reason.title.trim() ? { kind: 'source', title: reason.title } : null;
    case 'overdue': return integer(reason.days) && reason.days <= 36_500 ? { kind: 'overdue', days: reason.days } : null;
    case 'scheduled': return integer(reason.interval) && reason.interval <= 36_500 ? { kind: 'scheduled', interval: reason.interval } : null;
    case 'break': return { kind: 'break' };
    case 'new': return { kind: 'new' };
    default: return null;
  }
}

/** Rebuild host data from the display whitelist; arbitrary fields never become UI actions. */
export function readWidgetData(result: unknown): ReviewWidgetData | NodeWidgetData | null {
  const envelope = record(result);
  if (!envelope || envelope.isError === true) return null;
  const input = record(envelope.structuredContent);
  if (!input) return null;
  const locale = input.locale === 'en' ? 'en' : 'zh';
  const notice = text(input.notice) ? input.notice : '';
  if (input.kind === 'review_card') {
    const card = record(input.card);
    const reason = readReviewReason(card?.reason);
    if (!card || !text(card.id, 256) || !card.id || !text(card.front) || !text(card.back)
      || !text(card.subject, 160) || !text(card.chapter, 240) || !text(card.updatedAt, 80)
      || !(card.nextReview === null || text(card.nextReview, 80)) || !integer(card.reviewCount)
      || !reason) return null;
    return {
      kind: 'review_card', locale, notice, gradingEnabled: input.gradingEnabled === true,
      timeZone: text(input.timeZone, 80) ? input.timeZone : 'UTC',
      card: { id: card.id, front: card.front, back: card.back, subject: card.subject, chapter: card.chapter,
        updatedAt: card.updatedAt, nextReview: card.nextReview, reviewCount: card.reviewCount,
        reason },
    };
  }
  if (input.kind === 'solution_nodes' && text(input.conversationId, 256) && Array.isArray(input.nodes) && input.nodes.length <= 50) {
    const nodes: NodeWidgetData['nodes'] = [];
    for (const raw of input.nodes) {
      const node = record(raw);
      if (!node || !text(node.id, 300) || !text(node.label) || !['open', 'got_it', 'stuck', 'break'].includes(String(node.state))) return null;
      nodes.push({ id: node.id, label: node.label, state: node.state as WidgetNodeState });
    }
    return { kind: 'solution_nodes', locale, notice, conversationId: input.conversationId, nodes,
      nextOffset: integer(input.nextOffset) ? input.nextOffset : null };
  }
  return null;
}

export type ReviewAttempt = {
  cardId: string; expectedUpdatedAt: string; operationId: string; choice: ReviewChoice; timeZone: string; source: 'widget_click';
};
export function readReviewGrant(result: unknown, attempt: ReviewAttempt): ReviewGrant | null {
  const envelope = record(result);
  const ready = record(envelope?.structuredContent);
  const grant = record(record(envelope?._meta)?.reviewGrant);
  if (!envelope || envelope.isError === true || ready?.status !== 'review_ready' || !grant
    || !text(grant.token, 512) || !grant.token || grant.cardId !== attempt.cardId
    || grant.expectedUpdatedAt !== attempt.expectedUpdatedAt || grant.operationId !== attempt.operationId
    || grant.timeZone !== attempt.timeZone || ready.cardId !== attempt.cardId
    || ready.operationId !== attempt.operationId || ready.choice !== attempt.choice
    || ready.expectedUpdatedAt !== attempt.expectedUpdatedAt || ready.timeZone !== attempt.timeZone) return null;
  return { token: grant.token, cardId: attempt.cardId, expectedUpdatedAt: attempt.expectedUpdatedAt,
    operationId: attempt.operationId, timeZone: attempt.timeZone };
}

export function readReviewSaved(result: unknown, attempt: ReviewAttempt): ReviewSavedData | null {
  const envelope = record(result);
  const receipt = record(envelope?.structuredContent);
  if (!envelope || envelope.isError === true || receipt?.status !== 'review_saved'
    || receipt.cardId !== attempt.cardId || receipt.operationId !== attempt.operationId || receipt.choice !== attempt.choice
    || !text(receipt.updatedAt, 80) || !text(receipt.nextReview, 80) || !integer(receipt.interval)
    || !integer(receipt.repetition) || !integer(receipt.reviewCount) || typeof receipt.easiness !== 'number'
    || !Number.isFinite(receipt.easiness) || !text(receipt.notice)) return null;
  return { status: 'review_saved', cardId: attempt.cardId, operationId: attempt.operationId, choice: attempt.choice,
    updatedAt: receipt.updatedAt, nextReview: receipt.nextReview, interval: receipt.interval, repetition: receipt.repetition,
    reviewCount: receipt.reviewCount, easiness: receipt.easiness, replayed: receipt.replayed === true, notice: receipt.notice };
}

/** Only these exact server failures permit re-preparing on the next explicit retry. */
export function recoverableReviewGrantFailure(result: unknown): boolean {
  const envelope = record(result);
  if (envelope?.isError !== true || !Array.isArray(envelope.content)) return false;
  const first = record(envelope.content[0]);
  if (first?.type !== 'text' || !text(first.text)) return false;
  try {
    const failure = record(JSON.parse(first.text));
    return failure?.status === 'not_confirmed'
      && (failure.reason === 'review_grant_expired' || failure.reason === 'review_grant_invalid');
  } catch { return false; }
}
