import {
  fallbackHistoryTitle,
  historyTypeForSession,
  normalizeHistoryTitle,
  HISTORY_TYPES,
} from "../history.ts";
import { openTurnOf, turnsFromMessages } from "../ui/workingLineModel.ts";
import { solveSessionCopy } from "../copy/solveSession.ts";
import { intlLocale } from "../i18n/locale.ts";

export type LastStoppedCertainty = "resume" | "view";

export type LastStoppedCandidate = {
  session: any;
  title: string;
  relativeTime: string;
  certainty: LastStoppedCertainty;
  stoppedAt: string;
};

function validTime(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value !== "string" || !value.trim()) return null;
  const timestamp = Date.parse(value);
  return Number.isNaN(timestamp) ? null : timestamp;
}

export function relativeStoppedTime(value: unknown, now = Date.now()): string {
  const timestamp = validTime(value);
  if (timestamp === null) return solveSessionCopy.unknownTime;
  const elapsed = Math.max(0, now - timestamp);
  const minutes = Math.floor(elapsed / 60_000);
  if (minutes < 1) return solveSessionCopy.justNow;
  if (minutes < 60) return solveSessionCopy.minutesAgo(minutes);
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return solveSessionCopy.hoursAgo(hours);
  const days = Math.floor(hours / 24);
  if (days < 7) return solveSessionCopy.daysAgo(days);
  return new Intl.DateTimeFormat(intlLocale(), { month: "short", day: "numeric" }).format(new Date(timestamp));
}

function lastStoppedAtFor(session: any): string {
  const explicit = validTime(session?.lastStoppedAt) !== null ? String(session.lastStoppedAt) : "";
  if (explicit) return explicit;
  const fallback = [session?.updatedAt, session?.createdAt].find((value) => validTime(value) !== null);
  return fallback ? String(fallback) : "";
}

function candidateFor(session: any, now: number): LastStoppedCandidate | null {
  if (!session || historyTypeForSession(session) !== HISTORY_TYPES.solve) return null;
  if (session.completed === true) return null;
  const messages = Array.isArray(session.messages) ? session.messages : [];
  if (messages.length === 0) return null;

  const hasOpenTurn = Boolean(openTurnOf(turnsFromMessages(messages, "solve")));
  const hasExplicitIncompleteMarker = session.completed === false;
  const stoppedAt = lastStoppedAtFor(session);
  if (!hasOpenTurn && !hasExplicitIncompleteMarker) return null;

  const title = normalizeHistoryTitle(session.title) || fallbackHistoryTitle(session.problem);
  return {
    session,
    title,
    relativeTime: relativeStoppedTime(stoppedAt, now),
    certainty: hasOpenTurn ? "resume" : "view",
    stoppedAt,
  };
}

/**
 * 返回最近一条仍可视为未完成的做题记录。
 *
 * 有真实 open turn（AI 已提问、学生还没回答）才给“继续上次”；只有完成
 * 标记缺失或记录不够完整时，最多给“查看上次记录”，不替用户伪造可恢复点。
 */
export function findLastStoppedSolveSession(sessions: unknown, now = Date.now()): LastStoppedCandidate | null {
  if (!Array.isArray(sessions)) return null;
  return sessions
    .map((session) => candidateFor(session, now))
    .filter(Boolean)
    .sort((left, right) => {
      const rightTime = validTime(right!.stoppedAt) ?? -Infinity;
      const leftTime = validTime(left!.stoppedAt) ?? -Infinity;
      return rightTime - leftTime || String(right!.session.id || "").localeCompare(String(left!.session.id || ""));
    })[0] || null;
}

