import { validTimeZone } from "../../../shared/studyTurn.ts";

/** Used when the request carries no usable time zone (older clients, server-started room turns). */
export const DEFAULT_LEARNER_TIME_ZONE = "Asia/Shanghai";

/** The learner's valid IANA time zone, or the default. Never throws. */
export function learnerTimeZone(value: unknown): string {
  return validTimeZone(value) ?? DEFAULT_LEARNER_TIME_ZONE;
}

/**
 * One-line clock for the last paragraph of the system prompt, e.g.
 * `Now: Friday 2026-10-23, around 21:00 (Asia/Shanghai).`
 * Minutes are always rounded down to :00, so the text only changes once an hour and the
 * prompt prefix cache stays stable inside that hour.
 */
export function timeContextLine(now: Date, timeZone?: unknown): string {
  const zone = learnerTimeZone(timeZone);
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: zone, weekday: "long", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", hourCycle: "h23",
  }).formatToParts(now);
  const part = (type: Intl.DateTimeFormatPartTypes) => parts.find(item => item.type === type)?.value ?? "";
  return `Now: ${part("weekday")} ${part("year")}-${part("month")}-${part("day")}, around ${part("hour")}:00 (${zone}).`;
}
