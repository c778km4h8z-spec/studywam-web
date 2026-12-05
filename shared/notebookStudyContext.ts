import { copyFor, type Locale } from "./i18n.ts";
import {
  buildNotebookContext as summarizeNotebook,
  learningText,
  projectLearningRecord,
  reviewDay,
  wrongQuestionDetail,
  type LearningItem,
  type LearningRecord,
} from "./learningStateSummary.ts";
import { notebookStudyContextCopy } from "./copy/notebookStudyContext.ts";
import { isNotebookStudyMode, validNotebookStudyId, type NotebookStudyMode } from "./notebookStudy.ts";
import { estimateNotebookTextTokens, NOTEBOOK_STUDY_LIMITS } from "./notebookStudyLimits.ts";

export type NotebookStudyContextRequest = {
  notebookId: string;
  studyMode: NotebookStudyMode;
  l1: string;
  l2?: string;
};
export type NotebookContextLayer = { text: string; tokens: number; truncated: boolean };
export type NotebookContextInput = {
  notebook: { id: string; name: string; sections: readonly { id: string; name: string; sortOrder?: number }[]; updatedAt?: string };
  entries: readonly { id: string; [key: string]: unknown }[];
  cards: readonly { id: string; [key: string]: unknown }[];
  today: string;
  timeZone?: string;
  locale?: Locale;
  sectionId?: string | null;
  entryIds?: readonly string[];
  cardIds?: readonly string[];
};

type ContextParseResult = { ok: true; context: NotebookStudyContextRequest }
  | { ok: false; reason: "invalid_notebook_context" | "notebook_context_too_large" };
const isObject = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);
const compare = (left: string, right: string) => left < right ? -1 : left > right ? 1 : 0;
const hasMedia = (value: string) => /\bdata:[^\s"'<>]*[,/]|\bblob:(?:https?:|null\/)|\bfile:\/|<img\b|!\[[^\]]*\]\(/iu.test(value);
// F12 already strips images, data URLs and HTTP locations. Local attachment
// schemes need a narrow additional projection here to keep build/parse aligned.
const textJson = (value: unknown): string => JSON.stringify(value, (key, item: unknown) =>
  typeof item === "string" && !["id", "sectionId", "notebookId"].includes(key)
    ? item.replace(/\b(?:blob:|file:)[^\s"'<>)]*/gi, "").trim() : item);

/** Shared parser: the server never accepts browser-reported token counts or instructions. */
export function parseNotebookStudyContext(value: unknown): ContextParseResult {
  if (!isObject(value) || Object.keys(value).some(key => !["notebookId", "studyMode", "l1", "l2"].includes(key))
    || !validNotebookStudyId(value.notebookId) || !isNotebookStudyMode(value.studyMode)
    || typeof value.l1 !== "string" || !value.l1.trim()
    || (value.l2 !== undefined && typeof value.l2 !== "string")) {
    return { ok: false, reason: "invalid_notebook_context" };
  }
  if (estimateNotebookTextTokens(value.l1) > NOTEBOOK_STUDY_LIMITS.l1Tokens
    || (typeof value.l2 === "string" && estimateNotebookTextTokens(value.l2) > NOTEBOOK_STUDY_LIMITS.l2Tokens)) {
    return { ok: false, reason: "notebook_context_too_large" };
  }
  if (hasMedia(value.l1) || (typeof value.l2 === "string" && hasMedia(value.l2))) {
    return { ok: false, reason: "invalid_notebook_context" };
  }
  return { ok: true, context: {
    notebookId: value.notebookId, studyMode: value.studyMode, l1: value.l1,
    ...(typeof value.l2 === "string" && value.l2 ? { l2: value.l2 } : {}),
  } };
}

function layer(text: string, truncated: boolean): NotebookContextLayer {
  return { text, tokens: estimateNotebookTextTokens(text), truncated };
}
const record = (kind: string, payload: { id: string; [key: string]: unknown }): LearningRecord => ({
  record_type: kind, local_id: payload.id, payload,
  subject: typeof payload.subject === "string" ? payload.subject : null,
  updated_at: typeof payload.updatedAt === "string" ? payload.updatedAt : "",
  deleted_at: payload.deletedAt,
});

/** Text-only L1/L2. Counts and stuck-point evidence come from the F12 shared projection. */
export function buildNotebookContext(input: NotebookContextInput) {
  if (!reviewDay(input.today)) throw new Error("invalid_notebook_context_day");
  const copy = copyFor(notebookStudyContextCopy, input.locale ?? "zh");
  const notebookRow: LearningRecord = {
    record_type: "notebook", local_id: input.notebook.id,
    payload: { ...input.notebook, sections: [...input.notebook.sections].sort((a, b) =>
      (a.sortOrder ?? 0) - (b.sortOrder ?? 0) || compare(a.id, b.id)) },
    updated_at: input.notebook.updatedAt ?? "",
  };
  const rows = [...input.entries.map(item => record("mistake", item)), ...input.cards.map(item => record("flashcard", item))]
    .sort((a, b) => compare(a.record_type, b.record_type) || compare(a.local_id, b.local_id));
  const projected = [notebookRow, ...rows].map(row => projectLearningRecord(row, input.timeZone ?? "UTC"))
    .filter((item): item is LearningItem => item !== null);
  const summary = summarizeNotebook(projected, input.notebook.id, input.today);
  if (!summary) throw new Error("invalid_notebook_context_book");
  type Member = Exclude<LearningItem, { kind: "notebook" }>;
  const members = projected.filter((item): item is Member => item.kind !== "notebook" && item.notebookId === input.notebook.id);
  const recentQuestions = summary.recentWrongQuestions.filter((item): item is Member => item.kind !== "notebook")
    .map(item => ({ id: item.id, title: item.title, sectionId: item.sectionId }));
  const sections = [...summary.sections];
  const stuckPoints = members.filter(item => item.kind === "mistake" && item.status !== "mastered" && item.stuckPoint)
    .map(item => ({ id: item.id, sectionId: item.sectionId,
      text: item.kind === "mistake" ? item.stuckPoint!.text : "" }));
  const removed = { recentQuestions: 0, sections: summary.notebook.sectionsTruncated
    ? Math.max(0, input.notebook.sections.length - summary.notebook.sections.length) : 0, stuckPoints: 0 };
  const renderL1 = () => textJson({
    notebook: { id: summary.notebook.id, name: summary.notebook.name }, today: input.today,
    counts: summary.totals, sections, unresolvedStuckPoints: stuckPoints, recentWrongQuestions: recentQuestions,
    ...(Object.values(removed).some(Boolean) ? { omitted: removed, notice: copy.omitted(Object.values(removed).reduce((a, b) => a + b, 0)) } : {}),
  });
  let l1Text = renderL1();
  const overL1 = () => l1Text.length > NOTEBOOK_STUDY_LIMITS.l1Tokens;
  // Binary search preserves the same clipping order without serializing a
  // thousands-item evidence set once per removed item on a mobile browser.
  const shrink = (size: number, key: keyof typeof removed, keep: (count: number) => void) => {
    if (!overL1() || !size) return;
    const originalOmitted = removed[key];
    const apply = (count: number) => {
      keep(count); removed[key] = originalOmitted + size - count; l1Text = renderL1();
    };
    apply(0);
    if (overL1()) return;
    let low = 0, high = size;
    while (low < high) {
      const middle = Math.ceil((low + high) / 2);
      apply(middle);
      if (overL1()) high = middle - 1; else low = middle;
    }
    apply(low);
  };
  const shrinkTail = <T>(group: T[], key: keyof typeof removed) => {
    const original = [...group];
    shrink(original.length, key, count => { group.length = 0; for (const item of original.slice(0, count)) group.push(item); });
  };
  // Preserve unresolved evidence and aggregate due counts until lower-priority data is gone.
  shrinkTail(recentQuestions, "recentQuestions");
  const allMastered = new Map<string, boolean>();
  for (const item of members) if (item.sectionId) {
    allMastered.set(item.sectionId, allMastered.get(item.sectionId) !== false && item.status === "mastered");
  }
  const beforeMasteredClipping = [...sections];
  const mastered = new Map(sections.filter(section => allMastered.get(section.id) === true).map((section, index) => [section.id, index]));
  shrink(mastered.size, "sections", count => {
    sections.length = 0;
    for (const section of beforeMasteredClipping) if (!mastered.has(section.id) || mastered.get(section.id)! < count) sections.push(section);
  });
  shrinkTail(sections, "sections");
  shrinkTail(stuckPoints, "stuckPoints");
  const l1 = layer(l1Text, Object.values(removed).some(Boolean));

  const selectedEntries = new Set(input.entryIds ?? []), selectedCards = new Set(input.cardIds ?? []);
  const explicitItems = selectedEntries.size > 0 || selectedCards.size > 0;
  const selectedRows = rows.filter(row => {
    const item = projectLearningRecord(row, input.timeZone ?? "UTC");
    if (!item || item.kind === "notebook" || item.notebookId !== input.notebook.id) return false;
    return explicitItems ? (row.record_type === "mistake" ? selectedEntries : selectedCards).has(row.local_id)
      : Boolean(input.sectionId && item.sectionId === input.sectionId);
  });
  type Detail = Record<string, string | boolean | null>;
  const details = selectedRows.map((row): Detail => {
    if (row.record_type === "mistake") {
      const item = wrongQuestionDetail(row, input.timeZone ?? "UTC")!;
      return { id: item.id, kind: "mistake", problem: item.problem, chapter: item.chapter,
        chapterDetail: item.chapterDetail, category: item.category, categoryDetail: item.categoryDetail, takeaway: item.takeaway };
    }
    const item = row.payload as Record<string, unknown>;
    return { id: row.local_id, kind: "flashcard", front: learningText(item.front, NOTEBOOK_STUDY_LIMITS.l2Tokens + 1),
      back: learningText(item.back, NOTEBOOK_STUDY_LIMITS.l2Tokens + 1) };
  });
  let l2: NotebookContextLayer | undefined;
  if (details.length) {
    const kept: Detail[] = [];
    let trimmed = false;
    const renderL2 = () => {
      const omitted = details.length - kept.length;
      return textJson({ items: kept, imagesOmitted: true,
        ...(omitted ? { omitted, notice: copy.omitted(omitted) } : {}) });
    };
    for (const detail of details) {
      kept.push({ ...detail });
      if (renderL2().length <= NOTEBOOK_STUDY_LIMITS.l2Tokens) continue;
      const last = kept.at(-1)!;
      last.truncated = true;
      trimmed = true;
      for (const field of ["takeaway", "problem", "chapterDetail", "categoryDetail", "back", "front", "chapter", "category"]) {
        const value = last[field];
        if (typeof value !== "string") continue;
        const overflow = renderL2().length - NOTEBOOK_STUDY_LIMITS.l2Tokens;
        if (overflow <= 0) break;
        last[field] = value.slice(0, Math.max(0, value.length - overflow));
      }
      if (renderL2().length > NOTEBOOK_STUDY_LIMITS.l2Tokens) kept.pop();
      break;
    }
    l2 = layer(renderL2(), trimmed || kept.length < details.length);
  }
  const text = [l1.text, l2?.text].filter(Boolean).join("\n\n");
  return { text, tokens: estimateNotebookTextTokens(text), truncated: l1.truncated || Boolean(l2?.truncated), l1, ...(l2 ? { l2 } : {}) };
}
