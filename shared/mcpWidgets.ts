import type { Locale } from './i18n.ts';
import type { ReviewCardChoice as ReviewChoice, ReviewCardReason } from './reviewCard.ts';

export const MCP_WIDGET_URI = 'ui://studywam/review-v1.html';
export const MCP_WIDGET_MIME = 'text/html;profile=mcp-app';
export type WidgetNodeState = 'open' | 'got_it' | 'stuck' | 'break';
export type ReviewGrant = {
  token: string; operationId: string; cardId: string; expectedUpdatedAt: string; timeZone: string;
};
export type ReviewWidgetData = {
  kind: 'review_card'; locale: Locale; gradingEnabled: boolean; notice: string; timeZone: string;
  card: {
    id: string; front: string; back: string; subject: string; chapter: string;
    updatedAt: string; nextReview: string | null; reviewCount: number; reason: ReviewCardReason;
  };
};
export type NodeWidgetData = {
  kind: 'solution_nodes'; locale: Locale; conversationId: string; notice: string;
  nodes: { id: string; label: string; state: WidgetNodeState }[];
  nextOffset: number | null;
};
export type ReviewSavedData = {
  status: 'review_saved'; cardId: string; operationId: string; choice: ReviewChoice;
  updatedAt: string; nextReview: string; interval: number; repetition: number;
  easiness: number; reviewCount: number; replayed: boolean; notice: string;
};
export type ReviewReadyData = { status: 'review_ready'; expiresAt: string; cardId: string; operationId: string;
  choice: ReviewChoice; expectedUpdatedAt: string; timeZone: string };
export type WidgetToolResult = {
  structuredContent?: ReviewWidgetData | NodeWidgetData | ReviewSavedData | ReviewReadyData;
  content?: { type: string; text?: string }[];
  _meta?: { reviewGrant?: ReviewGrant; [key: string]: unknown };
  isError?: boolean;
};
