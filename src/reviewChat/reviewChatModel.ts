import { appNote } from "../../shared/appNote.ts";
import {
  REVIEW_PROBLEM_MAX,
  REVIEW_TEXT_MAX,
  clipReviewText,
  reviewItemFrom,
  reviewMarkFrom,
  type ReviewGrade,
  type ReviewItem,
  type ReviewMark,
} from "../../shared/reviewChat.ts";
import { reviewChatCopy as copy } from "../copy/reviewChat.ts";
import type { ReviewItemView } from "../review/reviewQueue.ts";

/**
 * Review in the conversation (docs/REVIEW_IN_CONVERSATION_PLAN.md, F19 R2), the pure part: the messages the page puts into the
 * teacher conversation, how a rating is written onto them, what the teacher is sent, and the request's review data.
 * No React, no storage. Every page message is an assistant message with a `review` mark (shared/reviewChat.ts).
 */

export type ReviewChatImage = { dataUrl: string; mediaType: string; base64: string };

/** What the page shows for one item, read from the card or the wrong-book entry when the item comes up. */
export type ReviewChatContent =
  | { kind: "card"; front: string; back: string }
  | { kind: "wrong"; problem: string; stuckPoint?: string; images: ReviewChatImage[]; /** Pictures the entry has but this device could not load (not synced yet, or not in the plan). */ missingImages?: number };

export type ReviewChatMessage = {
  id: string;
  revision?: string;
  role: "assistant" | "user";
  displayText: string;
  apiContent: unknown;
  review?: ReviewMark;
  imageDataUrls?: string[];
  imageObjects?: ReviewChatImage[];
};

type MessageLike = { id?: unknown; role?: unknown; review?: unknown; [key: string]: unknown };

/** The review mark on a message, or null (an ordinary message, or a mark that is not valid). */
export function reviewMarkOf(message: unknown): ReviewMark | null {
  const value = message && typeof message === "object" ? message as MessageLike : null;
  if (!value || value.role !== "assistant" || value.review === undefined) return null;
  return reviewMarkFrom(value.review);
}

/** A conversation that the page opened for a review (its first message is a review item). */
export function isReviewConversation(messages: readonly unknown[]): boolean {
  const mark = reviewMarkOf(messages[0]);
  return Boolean(mark && (mark.kind === "card" || mark.kind === "wrong"));
}

/** The message that puts one item into the conversation. Its text is what the learner sees; a card's back is never in it. */
export function itemPageMessage(
  item: Pick<ReviewItemView, "kind" | "id">,
  content: ReviewChatContent,
  position: number,
  total: number,
  id: string,
): ReviewChatMessage {
  const review: ReviewMark = { kind: item.kind, id: item.id, position, total };
  if (content.kind === "card") {
    const displayText = content.front.trim() || copy.unnamed;
    return { id, revision: id, role: "assistant", displayText, apiContent: displayText, review };
  }
  const missing = content.missingImages && content.missingImages > 0 ? copy.imageUnavailable(content.missingImages) : "";
  // Text the learner can read is kept; a picture that could not be loaded is said so on the page (and so to the teacher, who is sent
  // this text) instead of leaving a bare "see the picture" line with no picture.
  const displayText = missing
    ? [content.problem.trim(), missing].filter(Boolean).join("\n")
    : content.problem.trim() || copy.imageQuestion;
  return {
    id, revision: id, role: "assistant", displayText, apiContent: displayText, review,
    ...(content.images.length ? {
      imageDataUrls: content.images.map(image => image.dataUrl),
      imageObjects: content.images.map(image => ({ dataUrl: image.dataUrl, mediaType: image.mediaType, base64: image.base64 })),
    } : {}),
  };
}

/** The visible learner message when the review starts from a teacher option ("Review now"). It is not sent to the model by itself. */
export function learnerLineMessage(text: string, id: string): ReviewChatMessage {
  return { id, revision: id, role: "user", displayText: text, apiContent: text };
}

export function pausePageMessage(rated: number, total: number, id: string): ReviewChatMessage {
  const left = Math.max(0, total - rated);
  const displayText = copy.paused(rated, left);
  return { id, revision: id, role: "assistant", displayText, apiContent: displayText, review: { kind: "pause", position: Math.min(rated, total), total } };
}

export type ReviewChatResult = { kind: "card" | "wrong"; id: string; quality: number; title: string };

/** The closing line: how many were reviewed and which still need practice (rated "didn't know" / "needs practice"). */
export function summaryPageMessage(results: readonly ReviewChatResult[], total: number, id: string): ReviewChatMessage {
  const practice = results.filter(result => result.quality === 0).map(result => result.title || copy.unnamed);
  const displayText = !results.length
    ? copy.summaryNone
    : practice.length
      ? copy.summaryPractice(results.length, practice.join(copy.listJoin))
      : copy.summaryAllGood(results.length);
  return { id, revision: id, role: "assistant", displayText, apiContent: displayText, review: { kind: "summary", position: Math.min(results.length, total), total } };
}

/** Writes the learner's rating onto the item's message (a copy for the record; review progress lives in the item itself). */
export function withReviewGrade<T extends MessageLike>(messages: readonly T[], messageId: string, grade: ReviewGrade): T[] {
  return messages.map(message => {
    const mark = message.id === messageId ? reviewMarkOf(message) : null;
    if (!mark || (mark.kind !== "card" && mark.kind !== "wrong")) return message;
    const next = reviewMarkFrom({ ...mark, grade });
    return next ? { ...message, review: next } : message;
  });
}

/** The rating buttons: cards 5 / 3 / 0 like the review page, wrong questions 5 / 0 ("got it" / "needs practice"). */
export const CARD_GRADES: readonly ReviewGrade[] = [5, 3, 0];
export const WRONG_GRADES: readonly ReviewGrade[] = [5, 0];

export function gradeLabel(kind: "card" | "wrong", grade: ReviewGrade): string {
  if (kind === "wrong") return grade === 0 ? copy.practice : copy.gotIt;
  return grade === 5 ? copy.good : grade === 3 ? copy.fuzzy : copy.again;
}

export function asReviewGrade(kind: "card" | "wrong", value: number): ReviewGrade | null {
  const grades = kind === "card" ? CARD_GRADES : WRONG_GRADES;
  return grades.find(grade => grade === value) ?? null;
}

/** The request's reviewItem for the item on screen (shared/reviewChat.ts limits apply; texts are cut there too). */
export function reviewItemForRequest(content: ReviewChatContent, position: number, total: number): ReviewItem | null {
  if (content.kind === "card") {
    return reviewItemFrom({ kind: "card", position, total, front: clipReviewText(content.front, REVIEW_TEXT_MAX), back: clipReviewText(content.back, REVIEW_TEXT_MAX) });
  }
  return reviewItemFrom({
    kind: "wrong", position, total,
    problem: clipReviewText(content.problem, REVIEW_PROBLEM_MAX),
    ...(content.stuckPoint ? { stuckPoint: clipReviewText(content.stuckPoint, REVIEW_TEXT_MAX) } : {}),
    ...(content.images.length ? { imageCount: content.images.length } : {}),
  });
}

/** The learner typed "stop" (in the interface language) while reviewing. */
export function isStopRequest(text: unknown): boolean {
  const value = String(text ?? "").trim().toLowerCase().replace(/[。.!！~～,，\s]+$/u, "");
  return Boolean(value) && copy.stopWords.some(word => word.toLowerCase() === value);
}

const WRONG_ITEM_NOTE = "The page placed this saved wrong question into the conversation for the learner to redo now. It is not a message the learner wrote.";

/**
 * What the teacher is sent for a conversation that holds review messages. Cards, pause lines and summaries are left out: the card
 * on screen reaches the teacher as the request's reviewItem (front and back, the back marked as not to be said), and the rest is
 * page bookkeeping. A wrong question is sent as a learner-side message (with its pictures when they are at hand), so the teacher
 * sees the problem the learner is answering. Every other message is passed through unchanged, in order.
 */
export function reviewRequestBase<T extends MessageLike>(messages: readonly T[]): T[] {
  const out: T[] = [];
  for (const message of messages) {
    const mark = reviewMarkOf(message);
    if (!mark) { out.push(message); continue; }
    if (mark.kind !== "wrong") continue;
    const text = `${appNote(WRONG_ITEM_NOTE)}\n${String(message.displayText ?? "")}`;
    const images = Array.isArray(message.imageObjects) ? (message.imageObjects as ReviewChatImage[]).filter(image => image?.base64 && image.mediaType) : [];
    const apiContent = images.length
      ? [...images.map(image => ({ type: "image", source: { type: "base64", media_type: image.mediaType, data: image.base64 } })), { type: "text", text }]
      : text;
    out.push({ ...message, role: "user", apiContent });
  }
  return out;
}
