/** Pinned test baseline: origin/main 2ac588cb2088edc6969a4026c28d5bdc0c5d7b9f.
 * Source: cloudflare/api/teammates/roundService.ts, Git blob 762b81f75b538e5fef6507d945eaef52cbdb18f7.
 * studyTaskPorts, event, parsed and polling constants are copied verbatim.
 * Unrelated R2/round wiring is omitted. Handlers must be supplied explicitly;
 * no implementation from current roundService is imported or used as fallback.
 */
import type { ReplyResponse } from "../../shared/teammateRoundSteps.ts";
import type { CloudflareEnv } from "../../cloudflare/api/types.ts";
import { QUEUE_RUNTIME_SECRET } from "../../cloudflare/api/jobs/legacy-runtime.ts";
import { isStudyTaskTemporaryError, TransientStudyTaskError } from "../../cloudflare/api/teammates/studyTaskTransient.ts";
import { LOCALE_HEADER } from "../../shared/i18n.ts";
const ROUND_STEP_WAIT_MS = 30_000, ROUND_SERVICE_CALL_MS = 10_000, POLL_MS = 2000;
const INLINE_RUN_MS = 12 * 60_000 + 30_000, STREAM_CLAIM_GRACE_MS = 1500, FOLLOW_POLL_MS = 1000;
function roundStudyHandlers(..._args: unknown[]): never { throw new Error("Pinned baseline requires explicit test handlers"); }
type LegacyResult = { statusCode?: number; body?: string };
const parsed = (result: LegacyResult): Record<string, any> => { try { return JSON.parse(result.body || "{}"); } catch { return {}; } };

const event = (method: string, locale: string, body?: Record<string, unknown>, query: Record<string, string> = {}) => ({
  httpMethod: method, headers: { [LOCALE_HEADER.toLowerCase()]: locale, "content-type": "application/json" },
  body: body ? JSON.stringify(body) : null, queryStringParameters: query, rawQuery: new URLSearchParams(query).toString(), rawUrl: "",
});

/** `worker` present: the task runs inline in this process after its submission (the real handlers); absent (tests,
 * older wiring): the queue runs it and the status is polled. */
type TaskHandlers = { submit(event: unknown): Promise<LegacyResult>; status(event: unknown): Promise<LegacyResult>; worker?(event: unknown): Promise<LegacyResult> };
/** Submitting a reply task for an owner and waiting for its final response (shared by background rounds and rooms). */
type StudyTaskOptions = { locale?: () => string; now?: () => number; pause?: (ms: number) => Promise<void>;
  handlers?: TaskHandlers; waitMs?: number; callMs?: number; singleCheck?: boolean;
  /** The tasks are streamed by the open chat: leave each a moment to be claimed there before running it here. */
  stream?: boolean; streamGraceMs?: number };

export function studyTaskPorts(env: CloudflareEnv, ownerId: string, options: StudyTaskOptions = {}) {
  const handlers: TaskHandlers = options.handlers || roundStudyHandlers(env, ownerId, { inline: true, stream: options.stream }), locale = options.locale || (() => "zh");
  const now = options.now || Date.now, pause = options.pause || (ms => new Promise<void>(resolve => setTimeout(resolve, ms)));
  const waitMs = options.waitMs ?? ROUND_STEP_WAIT_MS, callMs = options.callMs ?? ROUND_SERVICE_CALL_MS;
  const deadlines = new Map<string, number>();
  /** Tasks submitted through these ports and not yet run here: the next waitFor runs each once, inline. */
  const inline = new Set<string>();
  /** "ignored": another executor holds the task (the chat's stream or the backup); null: not run here. */
  const runInline = async (jobId: string): Promise<string | null> => {
    if (!handlers.worker || !inline.delete(jobId)) return null;
    // The chat streaming this round claims the task within moments of seeing it; otherwise it runs here.
    if (options.stream) await pause(options.streamGraceMs ?? STREAM_CLAIM_GRACE_MS);
    const started = now();
    let timer: ReturnType<typeof setTimeout> | undefined, outcome = "error";
    try {
      const result = await Promise.race([
        handlers.worker({ httpMethod: "POST", headers: { "x-study-worker-secret": QUEUE_RUNTIME_SECRET }, body: JSON.stringify({ jobId }) }),
        new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new TransientStudyTaskError("inline run timed out")), INLINE_RUN_MS); }),
      ]);
      outcome = String(parsed(result).status || result.statusCode || "done");
    } catch (cause) {
      // The status check below decides; the delayed backup (or the next step) still runs a task this run did not finish.
      outcome = cause instanceof TransientStudyTaskError ? "timeout" : "error";
    } finally {
      if (timer !== undefined) clearTimeout(timer);
      console.info("[teammate-task] inline_run", { jobId, outcome, durationMs: now() - started });
    }
    return outcome;
  };
  const timed = async <T>(action: () => Promise<T>, until: number): Promise<T> => {
    const remaining = Math.min(callMs, until - now());
    if (remaining <= 0) throw new TransientStudyTaskError("study task polling slice expired");
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([action(), new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new TransientStudyTaskError("study task service call timed out")), remaining);
      })]);
    } finally { if (timer !== undefined) clearTimeout(timer); }
  };
  return {
    /** A task submitted elsewhere (the round's own submission): waited for here as if submitted through these ports,
     * without submitting it again (no second admission check, no second dispatch). */
    adopt: (jobId: string) => {
      deadlines.set(jobId, now() + waitMs);
      if (handlers.worker) inline.add(jobId);
      return { status: "queued", jobId };
    },
    submit: async (body: Record<string, unknown>) => {
      const until = now() + waitMs, jobId = typeof body.jobId === "string" ? body.jobId : "";
      // A room keeps these ports across alarms. Drop expired slices and replace this job's old slice.
      for (const [id, deadline] of deadlines) if (deadline <= now() || id === jobId) deadlines.delete(id);
      try {
        const result = await timed(() => handlers.submit(event("POST", locale(), body)), until) as LegacyResult, data = parsed(result);
        if ((result.statusCode || 500) >= 500) throw new TransientStudyTaskError(`study task submit returned ${result.statusCode || 500}`);
        if ((result.statusCode || 500) >= 400) throw Object.assign(new Error(String(data.error || "")), { statusCode: result.statusCode, reason: data.reason });
        if (jobId && data.status !== "waiting_for_previous") {
          deadlines.set(jobId, until);
          if (handlers.worker && !["succeeded", "failed"].includes(String(data.status))) inline.add(jobId);
        }
        return data as { status?: string; jobId?: string };
      } catch (cause) {
        if (isStudyTaskTemporaryError(cause)) throw new TransientStudyTaskError("study task submit temporarily unavailable");
        throw cause;
      }
    },
    waitFor: async (jobId: string): Promise<ReplyResponse | null> => {
      const outcome = await runInline(jobId);
      // Held elsewhere: follow it to its end here (no queue hop per check), within the same bound as a run here.
      const following = outcome === "ignored";
      // After an inline run the slice starts again: the status check must not be cut short by the run's own time.
      const until = following ? now() + INLINE_RUN_MS : handlers.worker ? now() + waitMs : deadlines.get(jobId) ?? now() + waitMs;
      try {
        while (now() < until) {
          let result: LegacyResult;
          try { result = await timed(() => handlers.status(event("GET", locale(), undefined, { jobId })), until); }
          catch (cause) {
            if (cause instanceof TransientStudyTaskError || isStudyTaskTemporaryError(cause)) return null;
            throw cause;
          }
          const data = parsed(result);
          if ((result.statusCode || 500) >= 500) return null;
          if ((result.statusCode || 500) >= 400 && result.statusCode !== 404)
            return { statusCode: result.statusCode || 500, body: result.body || "{}" };
          if (["succeeded", "failed"].includes(data.status) && data.response && typeof data.response.body === "string")
            return { statusCode: Number(data.response.statusCode) || 500, body: data.response.body };
          if (options.singleCheck && !following) return null;
          await pause(Math.max(0, Math.min(following ? FOLLOW_POLL_MS : POLL_MS, until - now())));
        }
        return null;
      } finally {
        deadlines.delete(jobId);
      }
    },
  };
}
