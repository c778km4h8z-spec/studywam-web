/**
 * The two review fields of a study turn (docs/REVIEW_IN_CONVERSATION_PLAN.md section 3): how many saved items are due on the
 * learner's device, and the one item the learner is reviewing right now. Pure and dependency-free: the browser builds them, the
 * request parser (shared/studyTurn.ts) validates them, and the teacher's prompt (cloudflare/api/studentPlan/reviewChat.ts) reads them.
 * Both are data for the teacher, never stored by the server and never a way to change a review grade.
 */

export const REVIEW_ITEM_KINDS = Object.freeze(["card", "wrong"] as const);
export type ReviewItemKind = typeof REVIEW_ITEM_KINDS[number];

export const DUE_REVIEW_COUNT_MAX = 999;
export const REVIEW_POSITION_MAX = 999;
/** Longest card front, card back and stuck point, in characters. */
export const REVIEW_TEXT_MAX = 2_000;
/** Longest wrong-question text, in characters. */
export const REVIEW_PROBLEM_MAX = 6_000;
export const REVIEW_IMAGE_COUNT_MAX = 20;

/** The item under review. A card carries `front` / `back`; a wrong question carries `problem` / `stuckPoint` / `imageCount`. */
export type ReviewItem = {
  kind: ReviewItemKind;
  /** 1-based place in today's review. */
  position: number;
  total: number;
  front?: string;
  back?: string;
  problem?: string;
  stuckPoint?: string;
  imageCount?: number;
};

const isObject = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === "object" && !Array.isArray(value);
const intInRange = (value: unknown, min: number, max: number): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= min && value <= max;

/** Cuts to `max` characters (code points, so a surrogate pair is never split). */
export function clipReviewText(value: string, max: number): string {
  if (value.length <= max) return value;
  return Array.from(value).slice(0, max).join("");
}

/** A valid dueReviewCount: an integer from 0 to 999. Anything else is not valid (the request parser rejects it). */
export const validDueReviewCount = (value: unknown): value is number => intInRange(value, 0, DUE_REVIEW_COUNT_MAX);

/** An optional text field: undefined and an empty string are absent, another type is invalid, long text is cut. */
function optionalText(value: unknown, max: number): { ok: true; text?: string } | { ok: false } {
  if (value === undefined) return { ok: true };
  if (typeof value !== "string") return { ok: false };
  const text = clipReviewText(value.trim(), max);
  return text ? { ok: true, text } : { ok: true };
}

/**
 * Reads a reviewItem from untrusted data. Null when the shape or a type is wrong (kind, position, total, a text that is not a
 * string, imageCount that is not a count). Long texts are cut to their limit, empty texts are dropped, and fields that do not
 * belong to the kind are ignored.
 */
export function reviewItemFrom(value: unknown): ReviewItem | null {
  if (!isObject(value)) return null;
  const { kind, position, total } = value;
  if (kind !== "card" && kind !== "wrong") return null;
  if (!intInRange(position, 1, REVIEW_POSITION_MAX) || !intInRange(total, 1, REVIEW_POSITION_MAX)) return null;
  if (kind === "card") {
    const front = optionalText(value.front, REVIEW_TEXT_MAX);
    const back = optionalText(value.back, REVIEW_TEXT_MAX);
    if (!front.ok || !back.ok) return null;
    return { kind, position, total, ...(front.text ? { front: front.text } : {}), ...(back.text ? { back: back.text } : {}) };
  }
  const problem = optionalText(value.problem, REVIEW_PROBLEM_MAX);
  const stuckPoint = optionalText(value.stuckPoint, REVIEW_TEXT_MAX);
  if (!problem.ok || !stuckPoint.ok) return null;
  let imageCount: number | undefined;
  if (value.imageCount !== undefined) {
    if (typeof value.imageCount !== "number" || !Number.isSafeInteger(value.imageCount) || value.imageCount < 0) return null;
    imageCount = Math.min(value.imageCount, REVIEW_IMAGE_COUNT_MAX);
  }
  return {
    kind, position, total,
    ...(problem.text ? { problem: problem.text } : {}),
    ...(stuckPoint.text ? { stuckPoint: stuckPoint.text } : {}),
    ...(imageCount ? { imageCount } : {}),
  };
}

/**
 * The review mark on a conversation message (F19 R2, plan D-9). The page, not the teacher, writes these messages: one per review
 * item it puts into the conversation, a pause line and a closing summary. They are assistant messages; the mark says what each one
 * is. `grade` is the quality the learner tapped (cards 5 / 3 / 0, wrong questions 5 / 0), copied for the record only: review
 * progress itself stays in the wrong book and the cards.
 */
export const REVIEW_MARK_KINDS = Object.freeze(["card", "wrong", "pause", "summary"] as const);
export type ReviewMarkKind = typeof REVIEW_MARK_KINDS[number];
export const REVIEW_GRADES = Object.freeze([0, 3, 5] as const);
export type ReviewGrade = typeof REVIEW_GRADES[number];
/** Longest stored item id, in characters. */
export const REVIEW_MARK_ID_MAX = 200;

export type ReviewMark = {
  kind: ReviewMarkKind;
  /** The card or wrong-book entry id. Only on card / wrong. */
  id?: string;
  /** card / wrong: 1-based place in the round. pause / summary: how many items were rated so far. */
  position: number;
  total: number;
  grade?: ReviewGrade;
};

const markId = (value: unknown): value is string =>
  typeof value === "string" && value.length > 0 && value.length <= REVIEW_MARK_ID_MAX && /^[A-Za-z0-9][A-Za-z0-9._:-]*$/.test(value);

/**
 * Reads a review mark from untrusted data in its one canonical form, or null. Callers that must refuse a non-canonical mark (the
 * cloud whitelist) compare the result with the input.
 */
export function reviewMarkFrom(value: unknown): ReviewMark | null {
  if (!isObject(value)) return null;
  const { kind, id, position, total, grade } = value;
  if (!REVIEW_MARK_KINDS.includes(kind as ReviewMarkKind)) return null;
  if (!intInRange(total, 1, REVIEW_POSITION_MAX)) return null;
  const item = kind === "card" || kind === "wrong";
  if (item ? !intInRange(position, 1, total as number) : !intInRange(position, 0, total as number)) return null;
  if (item ? !markId(id) : id !== undefined) return null;
  if (grade !== undefined) {
    if (!item || !REVIEW_GRADES.includes(grade as ReviewGrade)) return null;
    if (kind === "wrong" && grade === 3) return null;
  }
  return {
    kind: kind as ReviewMarkKind,
    ...(item ? { id: id as string } : {}),
    position: position as number,
    total: total as number,
    ...(grade !== undefined ? { grade: grade as ReviewGrade } : {}),
  };
}
