import type { Locale } from "./i18n.ts";
import { notionExportCopyFor } from "./copy/notionExport.ts";

/**
 * 导出到 Notion 的页面内容（docs/NOTION_MCP_PLAN.md N2，决定 D-3）。纯函数，前后端都可引用。
 * 只放文字摘要：不含图片、对话原文、内部 ID。总长不超过 NOTION_EXPORT_MAX_CHARS，超出按节截断并写「已截断」。
 */

export const NOTION_EXPORT_MAX_CHARS = 40_000;
export const NOTION_EXPORT_MAX_WRONG_QUESTIONS = 50;
export const NOTION_EXPORT_WRONG_TITLE_CHARS = 200;
const ITEM_CHARS = 300;
const LIST_LIMIT = 50;

export interface NotionExportCounts { wrongQuestions: number; flashcards: number; dueReviews: number; unresolvedStuckPoints: number }

export interface NotionExportInput {
  /** 生成时间（ISO 8601）。 */
  generatedAt: string;
  /** IANA 时区，用来显示生成时间；无效时按 UTC。 */
  timeZone: string;
  counts: NotionExportCounts;
  subjects: Array<NotionExportCounts & { subject: string }>;
  exams: Array<{ title: string; subject: string | null; examDate: string; scope: string | null }>;
  tasks: Array<{ title: string; subject: string | null; dueDate: string }>;
  dueReviews: Array<{ kind: "mistake" | "flashcard"; title: string; subject: string | null; nextReview: string | null }>;
  wrongQuestions: Array<{ title: string; subject: string | null; mastered: boolean; stuckPoint: string | null }>;
  memories: Array<{ kind: string; subject: string | null; content: string }>;
}

const INTL_TAG: Record<Locale, string> = { zh: "zh-CN", en: "en-US" };

function formatDay(day: string, locale: Locale): string {
  const date = new Date(`${day}T00:00:00Z`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || Number.isNaN(date.getTime())) return day;
  return new Intl.DateTimeFormat(INTL_TAG[locale], { dateStyle: "medium", timeZone: "UTC" }).format(date);
}

function formatMoment(iso: string, timeZone: string, locale: Locale): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  const options: Intl.DateTimeFormatOptions = { dateStyle: "medium", timeStyle: "short" };
  try { return new Intl.DateTimeFormat(INTL_TAG[locale], { ...options, timeZone }).format(date); }
  catch { return new Intl.DateTimeFormat(INTL_TAG[locale], { ...options, timeZone: "UTC" }).format(date); }
}

/** 单行、去掉图片 / 链接 / 控制字符、转义 Notion Markdown 的特殊字符，并限制长度。 */
function clean(value: unknown, limit: number): string {
  if (typeof value !== "string") return "";
  const text = value
    .replace(/!\[[^\]]*\]\([^)]*\)/g, "").replace(/<img\b[^>]*>/gi, "").replace(/data:[^\s"'<>]+/gi, "").replace(/https?:\/\/[^\s<>"')]+/gi, "")
    .replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim().slice(0, limit).trim();
  return text.replace(/[\\*~`$\[\]<>{}|^]/g, "\\$&");
}

interface Section { heading: string; lines: string[] }

function subjectName(copy: ReturnType<typeof notionExportCopyFor>, subject: string | null): string {
  if (!subject) return "";
  return copy.subjects[subject] ?? clean(subject, 40);
}

function buildSections(input: NotionExportInput, locale: Locale): Section[] {
  const copy = notionExportCopyFor(locale);
  const bullet = (text: string) => `- ${text}`;
  const emptyLine = bullet(copy.empty);

  const overview: string[] = [
    bullet(copy.overview.wrongQuestions(input.counts.wrongQuestions)),
    bullet(copy.overview.flashcards(input.counts.flashcards)),
    bullet(copy.overview.dueReviews(input.counts.dueReviews)),
    bullet(copy.overview.unresolvedStuckPoints(input.counts.unresolvedStuckPoints)),
  ];
  if (input.subjects.length) {
    overview.push("", `### ${copy.overview.bySubject}`);
    for (const row of input.subjects.slice(0, LIST_LIMIT)) {
      overview.push(bullet(copy.overview.subjectLine(subjectName(copy, row.subject) || clean(row.subject, 40), row.wrongQuestions, row.flashcards, row.dueReviews)));
    }
  }

  const plan: string[] = [`### ${copy.examsHeading}`];
  const exams = [...input.exams].sort((a, b) => a.examDate.localeCompare(b.examDate)).slice(0, LIST_LIMIT);
  plan.push(...(exams.length
    ? exams.map(e => bullet(copy.examLine(clean(e.title, ITEM_CHARS), formatDay(e.examDate, locale), subjectName(copy, e.subject), clean(e.scope, ITEM_CHARS))))
    : [emptyLine]));
  plan.push("", `### ${copy.tasksHeading}`);
  const tasks = [...input.tasks].sort((a, b) => a.dueDate.localeCompare(b.dueDate)).slice(0, LIST_LIMIT);
  plan.push(...(tasks.length
    ? tasks.map(t => bullet(copy.taskLine(clean(t.title, ITEM_CHARS), formatDay(t.dueDate, locale), subjectName(copy, t.subject))))
    : [emptyLine]));

  const due = input.dueReviews.slice(0, LIST_LIMIT).map(item => bullet(copy.dueLine(
    item.kind === "mistake" ? copy.dueMistake : copy.dueCard, clean(item.title, ITEM_CHARS),
    item.nextReview ? formatDay(item.nextReview, locale) : "", subjectName(copy, item.subject))));
  const dueLines = due.length ? due : [emptyLine];
  if (input.dueReviews.length > LIST_LIMIT) dueLines.push("", copy.moreOmitted(input.dueReviews.length - LIST_LIMIT));

  const wrong = input.wrongQuestions.slice(0, NOTION_EXPORT_MAX_WRONG_QUESTIONS).map(q => bullet(copy.wrongLine(
    clean(q.title, NOTION_EXPORT_WRONG_TITLE_CHARS), subjectName(copy, q.subject), q.mastered, clean(q.stuckPoint, ITEM_CHARS))));
  const wrongLines = [copy.wrongNote, "", ...(wrong.length ? wrong : [emptyLine])];
  if (input.wrongQuestions.length > NOTION_EXPORT_MAX_WRONG_QUESTIONS) {
    wrongLines.push("", copy.moreOmitted(input.wrongQuestions.length - NOTION_EXPORT_MAX_WRONG_QUESTIONS));
  }

  const memories = input.memories.slice(0, LIST_LIMIT).map(m => bullet(copy.memoryLine(
    copy.memoryKinds[m.kind] ?? copy.memoryKinds.other!, clean(m.content, ITEM_CHARS))));
  const memoryLines = [copy.memoryNote, "", ...(memories.length ? memories : [emptyLine])];

  return [
    { heading: copy.overviewHeading, lines: overview },
    { heading: copy.planHeading, lines: plan },
    { heading: copy.dueHeading, lines: dueLines },
    { heading: copy.wrongHeading, lines: wrongLines },
    { heading: copy.memoryHeading, lines: memoryLines },
  ];
}

/** 页面标题（创建页面时用；内容里不再重复一级标题）。 */
export function notionExportTitle(locale: Locale): string {
  return notionExportCopyFor(locale).pageTitle;
}

export function buildNotionExportMarkdown(input: NotionExportInput, locale: Locale): string {
  const copy = notionExportCopyFor(locale);
  const parts: string[] = [copy.intro(formatMoment(input.generatedAt, input.timeZone, locale))];
  let used = parts[0]!.length;
  const notice = copy.truncated;
  for (const section of buildSections(input, locale)) {
    const prefix = `## ${section.heading}\n\n`;
    const whole = `${prefix}${section.lines.join("\n")}`;
    const room = NOTION_EXPORT_MAX_CHARS - used - 2; // 2 = 与前一段之间的空行
    if (whole.length <= room) { parts.push(whole); used += whole.length + 2; continue; }
    // 放不下：按行截断本节并写「已截断」，之后的节不再输出。
    const budget = room - prefix.length - notice.length - 2;
    if (budget > 0) {
      const kept: string[] = [];
      let size = 0;
      for (const line of section.lines) {
        if (size + line.length + 1 > budget) break;
        kept.push(line);
        size += line.length + 1;
      }
      parts.push(`${prefix}${kept.join("\n")}\n\n${notice}`);
    } else if (room >= notice.length) {
      parts.push(notice);
    }
    break;
  }
  return parts.join("\n\n");
}
