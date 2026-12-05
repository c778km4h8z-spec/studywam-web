import { useEffect, useState } from "react";
import { todayISO } from "./dates.ts";

/** Milliseconds until the next local midnight, plus a second so the new day has begun. */
export function msUntilNextLocalDay(now: Date = new Date()): number {
  const next = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 0, 0, 1);
  return Math.max(1_000, next.getTime() - now.getTime());
}

/** Today's local calendar day, updated at midnight and when the app comes back to the foreground (a phone that slept
 * overnight runs no timers), so lists that depend on "due today" move to the new day without a reload (audit G2). */
export default function useLocalDay(): string {
  const [day, setDay] = useState(() => todayISO());
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const refresh = () => {
      setDay(todayISO());
      clearTimeout(timer);
      timer = setTimeout(refresh, msUntilNextLocalDay());
    };
    timer = setTimeout(refresh, msUntilNextLocalDay());
    const onVisible = () => { if (document.visibilityState === "visible") refresh(); };
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("focus", refresh);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("focus", refresh);
    };
  }, []);
  return day;
}
