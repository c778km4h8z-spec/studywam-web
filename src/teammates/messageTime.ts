import { intlLocale } from "../i18n/locale.ts";
import { teammatesCopy as copy } from "../copy/teammates.ts";

/** A private conversation shows the time above a message that starts a new exchange (the first, or after this long). */
export const MESSAGE_TIME_GAP_MS = 30 * 60_000;

/** "Today 12:40", "Yesterday 09:01", else the date and time in the interface language. */
export function messageTime(at: string, now = new Date()): string {
  const date = new Date(at), locale = intlLocale();
  const time = new Intl.DateTimeFormat(locale, { hour: "2-digit", minute: "2-digit" }).format(date);
  const day = (value: Date) => new Date(value.getFullYear(), value.getMonth(), value.getDate()).getTime();
  const days = Math.round((day(now) - day(date)) / 86_400_000);
  if (days === 0) return copy.today(time);
  if (days === 1) return copy.yesterday(time);
  return new Intl.DateTimeFormat(locale, { ...(date.getFullYear() === now.getFullYear() ? {} : { year: "numeric" as const }),
    month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" }).format(date);
}

/** Whether a time goes above this message: the first one, or one that comes long after the one before. */
export const startsExchange = (at: string, previousAt?: string): boolean =>
  !previousAt || Date.parse(at) - Date.parse(previousAt) > MESSAGE_TIME_GAP_MS;
