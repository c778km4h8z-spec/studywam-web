import { useEffect, useState } from "react";
import { useAuth } from "../auth/AuthContext.tsx";
import { featureRequest } from "../community/request.ts";
import { memoryReviewCopy as copy } from "../copy/memoryReview.ts";
import type { FreeModelUsageDay } from "../../shared/learningProposals.ts";
export default function FreeModelUsage() {
  const { accessToken, refreshSession } = useAuth();
  const [days, setDays] = useState<FreeModelUsageDay[]>([]), [average, setAverage] = useState(0), [error, setError] = useState(false), [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    if (accessToken) void featureRequest("memory-review", { action: "usage" }, { accessToken, getSession: refreshSession, signal: controller.signal })
      .then(data => { if (!controller.signal.aborted) { setDays(data.days || []); setAverage(data.average || 0); setError(false); } })
      .catch(() => { if (!controller.signal.aborted) setError(true); });
    return () => controller.abort();
  }, [accessToken, refreshSession, attempt]);
  if (!days.length && !error) return null;
  return <div className="my-admin-setting"><div><strong>{copy.usageTitle}</strong>
    {days[0] && <span>{copy.usage(days[0].requests, days[0].failures, days[0].rate_limited)}</span>}
    {days.length > 0 && <details><summary>{copy.week}</summary><ul>{days.map(day => <li key={day.day}>{day.day}: {day.requests} / 950 · {day.failures} · {day.rate_limited}</li>)}</ul></details>}
    {average > 700 && <p role="status">{copy.high}</p>}
    {error && <p role="alert">{copy.failed} <button type="button" onClick={() => setAttempt(n => n + 1)}>{copy.retry}</button></p>}
  </div></div>;
}
