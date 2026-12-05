import { paperLibraryCopy as copy } from "../copy/paperLibrary.ts";
import { visibleStuckPoint } from "../study/stuckPoint.ts";
import { truncateRichTextPreview } from "../ui/mathText.ts";
import { displayTerm } from "../i18n/terms.ts";
import { intlLocale } from "../i18n/locale.ts";
import { UNCLASSIFIED_TOPIC } from "../study/subjects.ts";
import { storedProblemText } from "../study/questionLabel.ts";

export type ReviewKind = "wrong" | "card";

/** Each kind keeps its own interaction even though the list is shared. */
export type ReviewAction = "wrong-practice" | "card-recall";

export type ReviewStatus = "active" | "mastered";

export type ReviewItemView = {
  kind: ReviewKind;
  id: string;
  dueAt: string;
  status: ReviewStatus;
  title: string;
  subtitle: string;
  reviewAction: ReviewAction;
  locked: boolean;
  createdAt: string;
  reviewCount?: number;
  notebookName?: string;
};

export type ReviewQueueSnapshot = {
  today: string;
  items: ReviewItemView[];
  dueItems: ReviewItemView[];
  executableDueItems: ReviewItemView[];
  lockedDueItems: ReviewItemView[];
  upcomingItems: ReviewItemView[];
  masteredItems: ReviewItemView[];
  nextDueAt: string | null;
  hasRecords: boolean;
};

export type BuildReviewQueueOptions = {
  wrongEntries?: readonly unknown[];
  flashcards?: readonly unknown[];
  subjectLabels?: Readonly<Record<string, string>>;
  notebookNames?: Readonly<Record<string, string>>;
  canReviewWrongBook?: boolean;
  canReviewCards?: boolean;
  now?: Date | number | string;
  timeZone?: string;
};

type RecordLike = Record<string, unknown>;

function record(value: unknown): RecordLike {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value as RecordLike
    : {};
}

function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function finiteNumber(value: unknown, fallback = 0): number {
  const parsed = typeof value === "number" ? value : Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function nonNegativeInteger(value: unknown, fallback = 0): number {
  return Math.max(0, Math.floor(finiteNumber(value, fallback)));
}

function isValidDayKey(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [year, month, day] = value.split("-").map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year
    && date.getUTCMonth() === month - 1
    && date.getUTCDate() === day;
}

function resolvedTimeZone(timeZone?: string): string {
  if (timeZone) return timeZone;
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  } catch {
    return "UTC";
  }
}

function dateFrom(value: unknown): Date | null {
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? null : value;
  }
  if (typeof value === "number" || typeof value === "string") {
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? null : date;
  }
  return null;
}

/**
 * Return a calendar day in the requested timezone. Date-only values remain
 * date-only: `nextReview: "2026-09-13"` is an existing local calendar value,
 * not midnight UTC that should move backwards for users west of Greenwich.
 */
export function localDayKey(value: unknown, timeZone?: string): string {
  const candidate = text(value);
  if (isValidDayKey(candidate)) return candidate;
  const date = dateFrom(value);
  if (!date) return "";
  try {
    const parts = new Intl.DateTimeFormat("en-US", {
      timeZone: resolvedTimeZone(timeZone),
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).formatToParts(date);
    const values = Object.fromEntries(
      parts.filter((part) => part.type !== "literal").map((part) => [part.type, part.value]),
    );
    const dayKey = `${values.year}-${values.month}-${values.day}`;
    return isValidDayKey(dayKey) ? dayKey : "";
  } catch {
    // An invalid explicitly supplied timezone should not make the list crash.
    // UTC is only the final parsing fallback for malformed test/browser state.
    return date.toISOString().slice(0, 10);
  }
}

export function normalizeReviewDueAt(value: unknown, timeZone?: string): string | null {
  const dayKey = localDayKey(value, timeZone);
  return dayKey || null;
}

export function todayReviewDayKey(
  now: Date | number | string = new Date(),
  timeZone?: string,
): string {
  return localDayKey(now, timeZone);
}

function compareStrings(left: string, right: string): number {
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
}

function firstLine(value: unknown, fallback: string): string {
  const line = text(value)
    .split(/\r?\n/)
    .map((part) => part.trim())
    .find(Boolean);
  if (!line) return fallback;
  return truncateRichTextPreview(line, 180);
}

function subjectForWrongEntry(entry: RecordLike, labels: Readonly<Record<string, string>>): string {
  const key = text(entry.subject);
  return displayTerm(labels[key] || key || UNCLASSIFIED_TOPIC);
}

function reviewMeta(
  subject: string,
  source: RecordLike,
  extra = "",
): string {
  const reviewNumber = nonNegativeInteger(source.reviewCount) + 1;
  const interval = nonNegativeInteger(source.interval);
  return [
    subject,
    copy.reviewNumber(reviewNumber),
    copy.interval(interval),
    extra,
  ].filter(Boolean).join(" · ");
}

function wrongItem(
  value: unknown,
  labels: Readonly<Record<string, string>>,
  canReview: boolean,
  notebookNames: Readonly<Record<string, string>>,
  timeZone?: string,
): ReviewItemView | null {
  const entry = record(value);
  const id = text(entry.id);
  const dueAt = normalizeReviewDueAt(entry.nextReview, timeZone);
  if (!id || !dueAt) return null;
  const subject = subjectForWrongEntry(entry, labels);
  const stuck = visibleStuckPoint(entry.stuckPoint)?.text || "";
  return {
    reviewCount: nonNegativeInteger(entry.reviewCount),
    kind: "wrong",
    id,
    dueAt,
    status: entry.status === "mastered" ? "mastered" : "active",
    title: firstLine(entry.title || storedProblemText(entry.problem), copy.unnamedWrong),
    subtitle: copy.subtitle(subject, stuck ? copy.stuck(stuck) : copy.question(firstLine(storedProblemText(entry.problem), ""))),
    reviewAction: "wrong-practice",
    locked: !canReview,
    createdAt: text(entry.createdAt || entry.dateAdded || entry.updatedAt),
    notebookName: notebookNames[text(entry.notebookId)] || copy.unsorted,
  };
}

function cardItem(
  value: unknown,
  canReview: boolean,
  notebookNames: Readonly<Record<string, string>>,
  timeZone?: string,
): ReviewItemView | null {
  const card = record(value);
  const id = text(card.id);
  const dueAt = normalizeReviewDueAt(card.nextReview, timeZone);
  if (!id || !dueAt) return null;
  const subject = displayTerm(text(card.subject) || UNCLASSIFIED_TOPIC);
  const chapter = text(card.chapter);
  return {
    reviewCount: nonNegativeInteger(card.reviewCount),
    kind: "card",
    id,
    dueAt,
    status: card.status === "mastered" ? "mastered" : "active",
    title: firstLine(card.front, copy.unnamedCard),
    subtitle: reviewMeta(subject, card, displayTerm(chapter)),
    reviewAction: "card-recall",
    locked: !canReview,
    createdAt: text(card.createdAt || card.dateAdded || card.updatedAt),
    notebookName: notebookNames[text(card.notebookId)] || copy.unsorted,
  };
}

export function reviewItemKey(item: Pick<ReviewItemView, "kind" | "id">): string {
  return `${item.kind}:${item.id}`;
}

export function compareReviewItems(left: ReviewItemView, right: ReviewItemView): number {
  return compareStrings(left.dueAt, right.dueAt)
    || (left.kind === right.kind ? 0 : left.kind === "wrong" ? -1 : 1)
    || compareStrings(left.id, right.id)
    || compareStrings(left.createdAt, right.createdAt);
}

export function sortReviewItems(items: readonly ReviewItemView[]): ReviewItemView[] {
  return items
    .map((item, index) => ({ item, index }))
    .sort((left, right) => compareReviewItems(left.item, right.item) || left.index - right.index)
    .map(({ item }) => item);
}

function minDueAt(items: readonly ReviewItemView[]): string | null {
  return items.reduce<string | null>((current, item) => (
    current === null || item.dueAt < current ? item.dueAt : current
  ), null);
}

/** Build the S06 view model without changing either underlying store. */
export function buildReviewQueue(options: BuildReviewQueueOptions = {}): ReviewQueueSnapshot {
  const timeZone = resolvedTimeZone(options.timeZone);
  const today = todayReviewDayKey(options.now ?? new Date(), timeZone);
  const labels = options.subjectLabels || {};
  const canReviewWrongBook = options.canReviewWrongBook !== false;
  const canReviewCards = options.canReviewCards !== false;
  const notebookNames = options.notebookNames || {};
  const wrong = (options.wrongEntries || [])
    .map((entry) => wrongItem(entry, labels, canReviewWrongBook, notebookNames, timeZone))
    .filter((item): item is ReviewItemView => Boolean(item));
  const cards = (options.flashcards || [])
    .map((card) => cardItem(card, canReviewCards, notebookNames, timeZone))
    .filter((item): item is ReviewItemView => Boolean(item));
  const items = sortReviewItems([...wrong, ...cards]);
  const dueItems = items.filter((item) => item.status === "active" && item.dueAt <= today);
  const executableDueItems = dueItems.filter((item) => !item.locked);
  const lockedDueItems = dueItems.filter((item) => item.locked);
  const upcomingItems = items.filter((item) => item.status === "active" && item.dueAt > today);
  const masteredItems = items.filter((item) => item.status === "mastered");
  return {
    today,
    items,
    dueItems,
    executableDueItems,
    lockedDueItems,
    upcomingItems,
    masteredItems,
    nextDueAt: minDueAt(upcomingItems),
    hasRecords: (options.wrongEntries?.length || 0) + (options.flashcards?.length || 0) > 0,
  };
}

export function formatReviewDay(value: string | null | undefined): string {
  const dayKey = text(value);
  if (!isValidDayKey(dayKey)) return copy.unknownTime;
  const [year, month, day] = dayKey.split("-").map(Number);
  return new Intl.DateTimeFormat(intlLocale(), { month: "short", day: "numeric", timeZone: "UTC" }).format(Date.UTC(year, month - 1, day));
}
