import { normalizeSearchText } from "./search.ts";
import { historyCopy } from "./copy/history.ts";
import { storedProblemText } from "./study/questionLabel.ts";
import { HISTORY_TITLE_MAX_WIDTH, takeHistoryTitleWidth as takeWidth } from "../shared/historyTitle.ts";
import type { NotebookStudyMode } from "../shared/notebookStudy.ts";
export { HISTORY_TITLE_MAX_WIDTH, HISTORY_TITLE_MAX_LENGTH, normalizeHistoryTitle, parseGeneratedHistoryTitle, type ParsedHistoryTitle } from "../shared/historyTitle.ts";

export const HISTORY_TYPES = Object.freeze({
  solve: "solve",
  explain: "explain",
  chat: "chat",
});

export const HISTORY_TYPE_LABELS = Object.freeze({ ...historyCopy.types });

// 文字定义在 shared，服务端靠同一句识别旧会话里没有包成应用附注的标题要求。
export { HISTORY_TITLE_INSTRUCTION } from "../shared/appNote.ts";

export type HistoryType = "solve" | "explain" | "chat";

// 会话记录来自本地存储或网络，字段很自由；只标出按名读取的部分。
export interface HistorySession {
  notebookId?: string | null;
  studyMode?: NotebookStudyMode | null;
  historyType?: string;
  title?: string;
  problem?: string;
  diagramForbid?: string[];
  hadImage?: boolean;
  createdAt?: string;
  updatedAt?: string;
  messages?: unknown[];
  [key: string]: unknown;
}

/**
 * 这条历史能不能点开：有云端完整对话（cloudBody），或本机就有完整消息。
 * 「最近」和历史页共用这一个判断，两处不会一个能点、一个点了报错。
 */
export function canOpenHistorySession(session: HistorySession | null | undefined): boolean {
  if (!session) return false;
  return Boolean(session.cloudBody || (!session.summaryOnly && (session.messages?.length || 0) > 0));
}

/** Shared recent order for the full history page and navigation; never mutates input. */
export function recentHistory<T extends HistorySession>(sessions: readonly T[], limit = Infinity): T[] {
  return [...sessions].sort((left, right) =>
    String(right.updatedAt || right.createdAt || "").localeCompare(String(left.updatedAt || left.createdAt || ""))
  ).slice(0, Math.max(0, Math.floor(limit)));
}

function titleCharacters(value: unknown): string[] {
  return Array.from(String(value || "").replace(/\s+/g, " ").trim());
}

export function fallbackHistoryTitle(problem: unknown): string {
  const characters = titleCharacters(problem);
  if (characters.length === 0) return historyCopy.untitled;
  const whole = takeWidth(characters, HISTORY_TITLE_MAX_WIDTH);
  if (!whole.truncated) return whole.text;
  return `${takeWidth(characters, HISTORY_TITLE_MAX_WIDTH - 2).text.trimEnd()}…`;
}

export function historyProblemForWrongBook(session: HistorySession | null | undefined): string {
  const problem = storedProblemText(session?.problem);
  if (problem) return problem;
  return session?.hadImage ? historyCopy.imageQuestion : historyCopy.untitled;
}

const SEARCH_DATE_LOCALES = ["zh-CN", "en-US"] as const;

function timeSearchTokens(value: unknown): string[] {
  const date = new Date(String(value ?? ""));
  if (Number.isNaN(date.getTime())) return [];
  const year = date.getFullYear();
  const month = date.getMonth() + 1;
  const day = date.getDate();
  const hour = date.getHours();
  const minute = date.getMinutes();
  const paddedMonth = String(month).padStart(2, "0");
  const paddedDay = String(day).padStart(2, "0");
  const paddedHour = String(hour).padStart(2, "0");
  return [
    date.toISOString(),
    // 中英两种写法都能搜到（「9月3日」「Sep 3」），与当前界面语言无关。
    ...SEARCH_DATE_LOCALES.flatMap((locale) => [
      new Intl.DateTimeFormat(locale, { year: "numeric", month: "long", day: "numeric" }).format(date),
      new Intl.DateTimeFormat(locale, { month: "long", day: "numeric" }).format(date),
      new Intl.DateTimeFormat(locale, { month: "short", day: "numeric" }).format(date),
    ]),
    `${year}/${month}/${day}`,
    `${year}/${paddedMonth}/${paddedDay}`,
    `${month}/${day}`,
    `${paddedMonth}/${paddedDay}`,
    `${paddedHour}:${String(minute).padStart(2, "0")}`,
  ];
}

function messageSearchText(message: unknown): string {
  if (typeof message === "string") return message;
  if (!message || typeof message !== "object") return "";
  const record = message as { displayText?: unknown; text?: unknown; content?: unknown };
  const content = record.displayText ?? record.text ?? record.content;
  if (Array.isArray(content)) return content.map(messageSearchText).join(" ");
  return typeof content === "string" ? content : "";
}

export function historyMatchesQuery(session: HistorySession | null | undefined, query: unknown): boolean {
  const needle = normalizeSearchText(query);
  if (!needle) return true;
  const dateValues = [session?.createdAt, session?.updatedAt];
  const haystack = normalizeSearchText([
    session?.title,
    session?.problem,
    ...(Array.isArray(session?.messages) ? session.messages.map(messageSearchText) : []),
    ...dateValues,
    ...dateValues.flatMap(timeSearchTokens),
  ].filter(Boolean).join(" "));
  return haystack.includes(needle);
}

export function isHistoryType(value: unknown): value is HistoryType {
  return (
    value === HISTORY_TYPES.solve
    || value === HISTORY_TYPES.explain
    || value === HISTORY_TYPES.chat
  );
}

// 早期版本只保存了做题会话，没有 historyType；这些旧记录按做题历史兼容显示。
export function historyTypeForSession(session: HistorySession | null | undefined): HistoryType {
  return isHistoryType(session?.historyType) ? session.historyType : HISTORY_TYPES.solve;
}
