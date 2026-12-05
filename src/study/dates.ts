import { intlLocale } from "../i18n/locale.ts";
/**
 * 错题本 / 学习卡片使用的「日历日」工具，统一按**设备本地时区**计算。
 *
 * 旧实现（2026-09-17 前，在 App 里）用 `toISOString().slice(0, 10)` 取日期，
 * 那是 UTC 日期，在东八区有两个后果：
 *   1. 本地 0–8 点，「今天」算成了前一天；
 *   2. `addDays` 先取本地零点再转 UTC，结果**总是少一天**——
 *      SM-2 间隔 1 天的题当天就到期，间隔 6 天实际只有 5 天。
 * 统一复习页（review/reviewQueue.ts 的 localDayKey）一直按本地日期计算，
 * 改完后两边对「今天到期」的判断一致。
 *
 * 已经保存的 nextReview / dateAdded 不改写：它们只是比本应的日期早一天，
 * 按新规则计算只会让这些题早一天出现，不会丢题。
 */

const DAY_MS = 86_400_000;
const DATE_ONLY = /^(\d{4})-(\d{2})-(\d{2})$/;

function pad(value: number): string {
  return String(value).padStart(2, "0");
}

/** Date → 本地时区的 YYYY-MM-DD。 */
export function localDateISO(date: Date): string {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/**
 * YYYY-MM-DD → 本地零点。格式不对时返回 Invalid Date，
 * 与旧实现 `new Date(x + "T00:00:00")` 对坏数据的表现一致（后续计算得到 NaN）。
 */
export function parseLocalDate(dateISO: unknown): Date {
  const match = typeof dateISO === "string" ? DATE_ONLY.exec(dateISO) : null;
  if (!match) return new Date(Number.NaN);
  return new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
}

/** 本地时区的今天。 */
export function todayISO(now: Date = new Date()): string {
  return localDateISO(now);
}

/** 本地日历上的第 N 天后（N 可为负）。调用方只传入合法日期；输入不合法时结果为 "NaN-NaN-NaN"。 */
export function addDays(baseISO: string, days: number): string {
  const date = parseLocalDate(baseISO);
  date.setDate(date.getDate() + days);
  return localDateISO(date);
}

/** 距离今天还有几天（今天为 0，过去为负）。按本地零点相减并四舍五入，夏令时不影响。 */
export function daysUntil(dateISO: string, now: Date = new Date()): number {
  const diff = (parseLocalDate(dateISO).getTime() - parseLocalDate(todayISO(now)).getTime()) / DAY_MS;
  return Math.round(diff);
}

/** 「9月17日」这种短日期；与旧实现相同。 */
export function formatShort(dateISO: string): string {
  return new Intl.DateTimeFormat(intlLocale(), { month: "short", day: "numeric" }).format(new Date(dateISO + "T00:00:00"));
}
