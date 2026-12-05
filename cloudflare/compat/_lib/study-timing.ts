import { AsyncLocalStorage } from "node:async_hooks";
import { createStudyTiming, isStudyTimingId, type StudyTiming, type StudyTimingEvent } from "../../../shared/studyTiming.ts";

// AsyncLocalStorage isolates concurrent executions; no global current-request ID.
const scope = new AsyncLocalStorage<StudyTiming>();
export const currentStudyTiming = () => scope.getStore();
export const timedStudyStage = <T>(stage: string, fn: () => PromiseLike<T> | T): Promise<T> => {
  // Existing billing timers have bounded retry suffixes. No arbitrary labels
  // (or error messages) are admitted into the diagnostic event schema.
  const normalized = stage.replace(/\(attempt [12]\)$/, "");
  if (normalized === "provider_call") scope.getStore()?.mark("provider_start");
  return scope.getStore()?.timed(normalized, fn) ?? Promise.resolve().then(fn);
};

export function withStudyTiming<T>(
  event: { headers?: Record<string, string | undefined>; body?: string | null; queryStringParameters?: Record<string, string | undefined> | null },
  runtime: StudyTimingEvent["runtime"], enabled: boolean, fn: () => T,
): T {
  if (scope.getStore() || !enabled) return fn();
  const header = Object.entries(event.headers || {}).find(([key]) => key.toLowerCase() === "x-study-request-id")?.[1];
  let jobId = event.queryStringParameters?.jobId;
  if (!jobId && event.body) { try { jobId = JSON.parse(event.body)?.jobId; } catch {} }
  const timing = createStudyTiming({ requestId: isStudyTimingId(jobId) ? jobId : header, runtime,
    sink: (entry) => console.log(JSON.stringify(entry)) });
  return scope.run(timing, fn);
}

/** Start the Worker span before consuming the body; nested legacy handlers reuse it. */
export function withRequestBodyTiming<T>(request: Request, enabled: boolean, fn: (body: string) => Promise<T>, readBody: (request: Request) => Promise<string> = request => request.text()): Promise<T> {
  return withStudyTiming({ headers: Object.fromEntries(request.headers) }, "cloudflare", enabled, async () => {
    const body = await timedStudyStage("request_body_read", async () => {
      const text = await readBody(request);
      try { currentStudyTiming()?.identify(JSON.parse(text)?.jobId); } catch { /* Handler owns validation. */ }
      return text;
    });
    return fn(body);
  });
}
