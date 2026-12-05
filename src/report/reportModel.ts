import { paperUiCopy } from "../copy/paperUi.ts";
import { reportCopy } from "../copy/report.ts";
import { CATEGORIES, OTHER_TERM, UNFILLED_REASON } from "../study/subjects.ts";
// 存储值（错因）；显示时经 displayTerm。
export const REPORT_CATEGORY_LABELS = Object.freeze([...CATEGORIES, UNFILLED_REASON]);

type RecordLike = Record<string, unknown>;

export type LearningReportEvidenceKind = "due" | "repeat" | "recent" | "classification" | "history";
export type LearningReportAction = "review" | "wrong-book" | "history" | "card" | "redo";
export type LearningReportTargetKind = "wrong" | "history" | "card";

export interface LearningReportEvidence {
  readonly id: string;
  readonly kind: LearningReportEvidenceKind;
  readonly entityId: string;
  readonly targetKind: LearningReportTargetKind;
  readonly recordDate: string;
  readonly available: boolean;
  readonly label: string;
  readonly detail: string;
  readonly action: LearningReportAction;
}

export interface LearningReportNextStep {
  readonly id: string;
  readonly entityId: string;
  readonly targetKind: LearningReportTargetKind;
  readonly available: boolean;
  readonly label: string;
  readonly detail: string;
  readonly action: LearningReportAction;
}

export interface LearningReportDistribution {
  readonly label: string;
  readonly count: number;
  readonly percent: number;
}

export interface LearningReport {
  readonly period: {
    readonly start: string;
    readonly end: string;
    readonly label: string;
  };
  readonly summary: string;
  readonly evidence: readonly LearningReportEvidence[];
  readonly nextSteps: readonly LearningReportNextStep[];
  readonly change: {
    readonly label: string;
    readonly detail: string;
  };
  readonly distribution: readonly LearningReportDistribution[];
  readonly counts: {
    readonly entries: number;
    readonly activeEntries: number;
    readonly dueEntries: number;
    readonly recentEntries: number;
    readonly historySessions: number;
    readonly cards: number;
    readonly recentCards: number;
    readonly unknownDateCards: number;
  };
}

function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : String(value || "").trim();
}

function isDateOnly(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [year, month, day] = value.split("-").map(Number);
  const date = new Date(year, month - 1, day);
  return !Number.isNaN(date.getTime())
    && date.getFullYear() === year
    && date.getMonth() === month - 1
    && date.getDate() === day;
}

function localDateOnly(value: unknown): string {
  const raw = text(value);
  if (isDateOnly(raw)) return raw;
  const date = new Date(raw);
  if (Number.isNaN(date.getTime())) return "";
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function todayLocal(now: Date | string | number): string {
  const raw = typeof now === "string" ? now.trim() : "";
  if (isDateOnly(raw)) return raw;
  const date = now instanceof Date ? new Date(now.getTime()) : new Date(now);
  if (Number.isNaN(date.getTime())) return localDateOnly(new Date());
  return localDateOnly(date);
}

function shiftDays(dateOnly: string, days: number): string {
  const date = new Date(`${dateOnly}T00:00:00`);
  date.setDate(date.getDate() + days);
  return localDateOnly(date);
}

function inRange(value: unknown, start: string, end: string): boolean {
  const date = localDateOnly(value);
  return Boolean(date && date >= start && date <= end);
}

function number(value: unknown): number {
  const result = Number(value);
  return Number.isFinite(result) ? result : 0;
}

function isRecord(value: unknown): value is RecordLike {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function categoryFor(entry: RecordLike): string {
  const category = text(entry.category);
  if (category === OTHER_TERM) {
    const detail = text(entry.categoryDetail);
    if (detail) return detail;
  }
  return category || UNFILLED_REASON;
}

function percent(count: number, total: number): number {
  return total > 0 ? Math.round((count / total) * 100) : 0;
}

function actionLabel(action: LearningReportAction): string {
  return reportCopy.actions[action] || reportCopy.actions["wrong-book"];
}

export interface BuildLearningReportOptions {
  readonly entries?: readonly unknown[];
  readonly historySessions?: readonly unknown[];
  readonly flashcards?: readonly unknown[];
  readonly subjectKeys?: readonly string[];
  readonly subjectLabels?: readonly string[];
  readonly now?: Date | string | number;
}

function displayEntryLabel(entry: RecordLike): string {
  return text(entry.title) || text(entry.problem) || reportCopy.untitledEntry;
}

function displayHistoryLabel(session: RecordLike): string {
  return text(session.title) || text(session.problem) || reportCopy.untitledHistory;
}

function recordDateForEntry(entry: RecordLike): string {
  return localDateOnly(entry.dateAdded || entry.createdAt || entry.updatedAt);
}

function recordDateForHistory(session: RecordLike): string {
  return localDateOnly(session.createdAt || session.updatedAt);
}

function recordDateForCard(card: RecordLike): string {
  return localDateOnly(card.createdAt || card.updatedAt);
}

function stuckPointForEntry(entry: RecordLike): string {
  const value = entry.stuckPoint;
  if (typeof value === "string") return text(value);
  if (isRecord(value)) return text(value.text || value.note || value.detail);
  return text(entry.studentExplanation || entry.lastStudentExplanation);
}

function subjectInScope(
  value: unknown,
  subjectKeys: ReadonlySet<string>,
  subjectLabels: ReadonlySet<string>,
): boolean {
  if (subjectKeys.size === 0) return true;
  const subject = text(value);
  return Boolean(subject && (subjectKeys.has(subject) || subjectLabels.has(subject)));
}

/**
 * Build the non-AI report from facts already stored in the current account.
 *
 * This deliberately has no trend calculation: the app does not persist an
 * event series that can support a before/after comparison. A rolling window is
 * still shown with real local dates, while the change section says when a
 * comparison is not supportable.
 */
export function buildLearningReport({
  entries = [],
  historySessions = [],
  flashcards = [],
  subjectKeys = [],
  subjectLabels = [],
  now = new Date(),
}: BuildLearningReportOptions = {}): LearningReport {
  const end = todayLocal(now);
  const start = shiftDays(end, -29);
  const scope = new Set(subjectKeys.map(text).filter(Boolean));
  const scopeLabels = new Set(subjectLabels.map(text).filter(Boolean));
  const safeEntries = entries.filter(isRecord).filter((entry) => subjectInScope(entry.subject, scope, scopeLabels));
  const safeHistory = historySessions.filter(isRecord).filter((session) => subjectInScope(session.subject, scope, scopeLabels));
  const safeCards = flashcards.filter(isRecord).filter((card) => subjectInScope(card.subjectKey || card.subject, scope, scopeLabels));
  const activeEntries = safeEntries.filter((entry) => text(entry.status) !== "mastered");
  const dueEntries = activeEntries.filter((entry) => {
    const due = localDateOnly(entry.nextReview);
    return Boolean(due && due <= end);
  });
  const recentEntries = safeEntries.filter((entry) => inRange(entry.dateAdded || entry.createdAt || entry.updatedAt, start, end));
  const recentHistory = safeHistory.filter((session) => inRange(session.updatedAt || session.createdAt, start, end));
  const recentCards = safeCards.filter((card) => inRange(card.createdAt || card.updatedAt, start, end));
  const unknownDateCards = safeCards.filter((card) => !recordDateForCard(card));
  const repeatedEntries = activeEntries.filter((entry) => number(entry.reviewCount) >= 2);
  const unclassifiedEntries = activeEntries.filter((entry) => !text(entry.chapter) || !text(entry.category));

  const evidence: LearningReportEvidence[] = [];
  const evidenceKeys = new Set<string>();
  const addEntryEvidence = (
    kind: LearningReportEvidenceKind,
    entry: RecordLike,
    detail: string,
    action: LearningReportAction,
  ) => {
    const entityId = text(entry.id);
    const key = `wrong:${entityId}`;
    if (!entityId || evidenceKeys.has(key)) return;
    evidenceKeys.add(key);
    const recordDate = recordDateForEntry(entry);
    const stuckPoint = stuckPointForEntry(entry);
    const evidenceDetail = [
      detail,
      reportCopy.recordDate(recordDate || reportCopy.unknown),
      stuckPoint ? paperUiCopy.recordedEvidence(stuckPoint) : paperUiCopy.noEvidence,
    ].join(reportCopy.detailSeparator);
    evidence.push({
      id: `${kind}:${entityId}`,
      kind,
      entityId,
      targetKind: "wrong",
      recordDate: recordDate || reportCopy.unknown,
      available: true,
      label: displayEntryLabel(entry),
      detail: evidenceDetail,
      action,
    });
  };

  const addHistoryEvidence = (session: RecordLike) => {
    const entityId = text(session.id);
    const key = `history:${entityId}`;
    if (!entityId || evidenceKeys.has(key)) return;
    evidenceKeys.add(key);
    const complete = session.summaryOnly !== true && Array.isArray(session.messages) && session.messages.length > 0;
    const recordDate = recordDateForHistory(session);
    evidence.push({
      id: `history:${entityId}`,
      kind: "history",
      entityId,
      targetKind: "history",
      recordDate: recordDate || reportCopy.unknown,
      available: complete,
      label: displayHistoryLabel(session),
      detail: [
        complete ? reportCopy.historyComplete : reportCopy.historySummaryOnly,
        reportCopy.recordDate(recordDate || reportCopy.unknown),
      ].join(reportCopy.detailSeparator),
      action: "history",
    });
  };

  dueEntries.slice(0, 2).forEach((entry) => addEntryEvidence(
    "due",
    entry,
    reportCopy.dueDetail(localDateOnly(entry.nextReview) || reportCopy.unknown, dueEntries.length),
    "redo",
  ));
  repeatedEntries.slice(0, 2).forEach((entry) => addEntryEvidence(
    "repeat",
    entry,
    reportCopy.repeatDetail(Math.max(0, Math.floor(number(entry.reviewCount)))),
    "wrong-book",
  ));
  recentEntries.slice(0, 2).forEach((entry) => addEntryEvidence(
    "recent",
    entry,
    reportCopy.recentDetail,
    "card",
  ));
  unclassifiedEntries.slice(0, 2).forEach((entry) => addEntryEvidence(
    "classification",
    entry,
    reportCopy.unclassifiedDetail,
    "wrong-book",
  ));
  recentHistory.slice(0, 2).forEach(addHistoryEvidence);

  const activeCount = activeEntries.length;
  const summary = activeCount > 0
    ? reportCopy.summaryActive(activeCount, dueEntries.length)
    : safeHistory.length > 0 || safeCards.length > 0
      ? reportCopy.summaryQuiet(recentHistory.length, recentCards.length, unknownDateCards.length)
      : reportCopy.summaryEmpty;

  const nextSteps: LearningReportNextStep[] = [];
  if (dueEntries.length > 0) {
    const entry = dueEntries[0];
    nextSteps.push({
      id: `redo:${entry.id}`,
      entityId: text(entry.id),
      targetKind: "wrong",
      available: true,
      label: actionLabel("redo"),
      detail: paperUiCopy.redoReady(displayEntryLabel(entry), Boolean(stuckPointForEntry(entry))),
      action: "redo",
    });
  }
  if (unclassifiedEntries.length > 0) {
    const entry = unclassifiedEntries[0];
    nextSteps.push({
      id: `wrong-book:${entry.id}`,
      entityId: text(entry.id),
      targetKind: "wrong",
      available: true,
      label: actionLabel("wrong-book"),
      detail: reportCopy.fillIn(displayEntryLabel(entry), unclassifiedEntries.length),
      action: "wrong-book",
    });
  }
  if (nextSteps.length < 3 && activeCount > 0) {
    const entry = activeEntries.find((candidate) => candidate.id !== dueEntries[0]?.id) || activeEntries[0];
    nextSteps.push({
      id: `card:${entry.id}`,
      entityId: text(entry.id),
      targetKind: "wrong",
      available: true,
      label: actionLabel("card"),
      detail: reportCopy.cardFrom(displayEntryLabel(entry)),
      action: "card",
    });
  }
  if (nextSteps.length < 2 && recentHistory.length > 0) {
    const session = recentHistory[0];
    const sessionId = text(session.id);
    nextSteps.push({
      id: `history:${sessionId}`,
      entityId: sessionId,
      targetKind: "history",
      available: session.summaryOnly !== true && Array.isArray(session.messages) && session.messages.length > 0,
      label: actionLabel("history"),
      detail: reportCopy.checkHistory(displayHistoryLabel(session)),
      action: "history",
    });
  }

  const distributionBase = new Map<string, number>();
  REPORT_CATEGORY_LABELS.forEach((label) => distributionBase.set(label, 0));
  activeEntries.forEach((entry) => {
    const label = categoryFor(entry);
    distributionBase.set(label, (distributionBase.get(label) || 0) + 1);
  });
  const distribution = [...distributionBase.entries()]
    .filter(([, count]) => count > 0)
    .map(([label, count]) => ({ label, count, percent: percent(count, activeCount) }));

  return {
    period: {
      start,
      end,
      label: reportCopy.periodLabel(start, end),
    },
    summary,
    evidence: evidence.slice(0, 3),
    nextSteps: nextSteps.slice(0, 3),
    change: {
      label: reportCopy.change,
      detail: reportCopy.changeDetail,
    },
    distribution,
    counts: {
      entries: safeEntries.length,
      activeEntries: activeCount,
      dueEntries: dueEntries.length,
      recentEntries: recentEntries.length,
      historySessions: recentHistory.length,
      cards: safeCards.length,
      recentCards: recentCards.length,
      unknownDateCards: unknownDateCards.length,
    },
  };
}
