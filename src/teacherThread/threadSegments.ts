import { isTeammateConversationSession } from "../../shared/teammateRoster.ts";
import { canOpenHistorySession, type HistorySession } from "../history.ts";

/** 一段老师对话 = 一条历史会话（存储仍按段，界面按时间接起来）。 */
export type ThreadSession = HistorySession & { id: string };

const TEACHER_TYPES = new Set(["solve", "chat"]);

const timeOf = (session: HistorySession) => String(session.updatedAt || session.createdAt || "");

/**
 * 这条历史算不算老师对话的一段（计划 T2）：
 * 做题（solve）和旧的聊天（chat）；不含讲题检查、书架项目里的学习、队友 / 群聊会话、已删除的；
 * 没有任何可显示内容的也不算。没有 historyType 的早期记录按做题处理，与 historyTypeForSession 一致。
 */
export function isTeacherThreadSession(session: HistorySession | null | undefined): session is ThreadSession {
  if (!session || typeof session.id !== "string" || !session.id) return false;
  const type = session.historyType === undefined || session.historyType === "" ? "solve" : String(session.historyType);
  if (!TEACHER_TYPES.has(type)) return false;
  if (session.notebookId) return false;
  if (isTeammateConversationSession(session as { id: string })) return false;
  if (session.deleted === true || session.deletedAt) return false;
  return canOpenHistorySession(session);
}

/** 老师段，按最后活动时间从旧到新（越新越靠下）；排除当前段。不改动输入。 */
export function teacherThreadSegments(sessions: readonly HistorySession[], currentSessionId = ""): ThreadSession[] {
  return sessions
    .filter((session): session is ThreadSession => isTeacherThreadSession(session) && session.id !== currentSessionId)
    .map((session, index) => ({ session, index }))
    .sort((a, b) => timeOf(a.session).localeCompare(timeOf(b.session)) || a.index - b.index)
    .map(({ session }) => session);
}

/** 下一次要载入的段：还没载入的里最新的一段（往上翻一次一段）；没有了返回 null。 */
export function nextOlderSegment(segments: readonly ThreadSession[], loadedIds: ReadonlySet<string>): ThreadSession | null {
  for (let index = segments.length - 1; index >= 0; index -= 1) {
    if (!loadedIds.has(segments[index].id)) return segments[index];
  }
  return null;
}

/** 分隔线上的日期，交给 Intl，按当前界面语言。无法识别的时间返回空串。 */
export function threadDividerDate(session: HistorySession, locale: string, now: Date = new Date()): string {
  const date = new Date(timeOf(session));
  if (Number.isNaN(date.getTime())) return "";
  const sameYear = date.getFullYear() === now.getFullYear();
  return new Intl.DateTimeFormat(locale, sameYear
    ? { month: "long", day: "numeric", weekday: "short" }
    : { year: "numeric", month: "long", day: "numeric" }).format(date);
}

/** 自动接上的消息数上限（计划 T4）：再长的对话不自动接，留在上面翻。 */
export const RESUME_MAX_MESSAGES = 150;

/** 学习日从凌晨 4 点换天：本地时间减 4 小时后的日期，形如 2026-11-07。 */
export function learningDayKey(date: Date): string {
  const shifted = new Date(date.getTime() - 4 * 60 * 60 * 1000);
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${shifted.getFullYear()}-${pad(shifted.getMonth() + 1)}-${pad(shifted.getDate())}`;
}

/**
 * 打开 App 时该自动接上的那一段（计划 T4）：只看最新的老师段，不往前找。
 * 条件：做题类（旧的聊天类要切页才能接，不自动接）、本机有完整消息、没标做完、不是重做、
 * 最后活动是今天（凌晨 4 点换天）、消息不超过 150 条。
 */
export function resumableTeacherSegment(sessions: readonly HistorySession[], now: Date = new Date()): ThreadSession | null {
  const segments = teacherThreadSegments(sessions);
  const latest = segments[segments.length - 1];
  if (!latest) return null;
  const type = latest.historyType === undefined || latest.historyType === "" ? "solve" : String(latest.historyType);
  if (type !== "solve") return null;
  if (latest.summaryOnly === true) return null;
  if ((latest as { completed?: unknown }).completed) return null;
  if (latest.wrongBookEntryId) return null;
  const count = Array.isArray(latest.messages) ? latest.messages.length : 0;
  if (count === 0 || count > RESUME_MAX_MESSAGES) return null;
  const last = new Date(timeOf(latest));
  if (Number.isNaN(last.getTime())) return null;
  return learningDayKey(last) === learningDayKey(now) ? latest : null;
}

const DAY_MS = 24 * 60 * 60 * 1000;
/** 同一段里相隔超过这么久，也插一行时间。 */
export const THREAD_TIME_GAP_MS = 60 * 60 * 1000;

const startOfDay = (date: Date) => new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();

/**
 * 气泡对话里居中的时间行：今天 / 昨天用相对写法加时刻（「昨天 5:10」），更早的写月日、星期和时刻，跨年再加年份。
 * 全部交给 Intl，按当前界面语言；无法识别的时间返回空串。
 */
export function threadTimeLabel(value: unknown, locale: string, now: Date = new Date()): string {
  const date = new Date(typeof value === "string" || typeof value === "number" ? value : NaN);
  if (Number.isNaN(date.getTime())) return "";
  const time = new Intl.DateTimeFormat(locale, { hour: "numeric", minute: "2-digit" }).format(date);
  const days = Math.round((startOfDay(now) - startOfDay(date)) / DAY_MS);
  if (days === 0 || days === 1) {
    const relative = new Intl.RelativeTimeFormat(locale, { numeric: "auto" }).format(-days, "day");
    return `${relative} ${time}`;
  }
  return new Intl.DateTimeFormat(locale, date.getFullYear() === now.getFullYear()
    ? { month: "long", day: "numeric", weekday: "short", hour: "numeric", minute: "2-digit" }
    : { year: "numeric", month: "long", day: "numeric", hour: "numeric", minute: "2-digit" }).format(date);
}

const messageTime = (message: unknown): number => {
  const source = message as { at?: unknown; createdAt?: unknown } | null;
  const raw = source?.at ?? source?.createdAt;
  const time = typeof raw === "string" || typeof raw === "number" ? new Date(raw).getTime() : NaN;
  return time;
};

/** 把一段消息在「相隔超过 1 小时」的地方切开；没有时间的消息不切。每块带自己的开头时间（没有则为 null）。 */
export function splitMessagesByGap<T>(messages: readonly T[], gapMs: number = THREAD_TIME_GAP_MS): Array<{ at: number | null; messages: T[] }> {
  const chunks: Array<{ at: number | null; messages: T[] }> = [];
  let previous = NaN;
  messages.forEach((message) => {
    const time = messageTime(message);
    const last = chunks[chunks.length - 1];
    if (!last || (!Number.isNaN(time) && !Number.isNaN(previous) && time - previous > gapMs)) {
      chunks.push({ at: Number.isNaN(time) ? null : time, messages: [message] });
    } else {
      last.messages.push(message);
      if (last.at === null && !Number.isNaN(time)) last.at = time;
    }
    if (!Number.isNaN(time)) previous = time;
  });
  return chunks;
}
