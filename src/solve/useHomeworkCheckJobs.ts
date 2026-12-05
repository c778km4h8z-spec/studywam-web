import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { getBatchCheckStatus } from "../ai/studyApi.ts";
import { pollBatchCheckJob } from "../ai/batchCheckPolling.ts";
import { BATCH_CHECK_POLL_TIMEOUT_MS } from "./activeBatchCheckJob.ts";
import { homeworkOutcomeFromJob, homeworkSourceImageCount, pendingHomeworkJobs } from "../teacherTools/homeworkOnMessage.ts";
import type { HomeworkCheckEvent } from "../../shared/teacherTools.ts";

/**
 * Keeps asking the batch check job behind every pending homework check in the conversation (F20 H5b) until it ends, then hands the
 * outcome over: the whole list, or failed (a finished job whose list is not whole is failed, never a part of it). The conversation is
 * the only record of what is pending, so a reload, a restored history session or a session that is opened again picks the same jobs
 * up again. Polls stop with the page (another tab, another session, another account, sign-out); a job that has not ended by then
 * simply stays pending and is asked about on the next visit. `needs_reconcile` is not an end: it stays pending too.
 *
 * A check that cannot be followed any further for now (the poll ran out of time, the job needs reconciling, or the status request failed
 * with an error that is not worth retrying) is reported as stalled, by the id of the reply that holds it: the block under the reply stops
 * its animation and offers "check again". Nothing is saved for this; it is only what the page shows during this visit. The learner's tap,
 * the page coming back to the front and the network coming back all ask again.
 */
export type HomeworkJobsDeps = {
  /** The conversation on screen (only its pending checks matter). */
  conversation: readonly Record<string, unknown>[];
  /** False while the learner is away from the solve page or signed out: no polls run. */
  enabled: boolean;
  /** Part of the poll's identity: a poll never outlives the session or the account it was started for. */
  ownerId: string;
  sessionId: string;
  accessToken: string;
  refreshSession: (options?: unknown) => Promise<{ access_token?: string } | null | undefined> | { access_token?: string } | null | undefined;
  clearSession: () => void;
  applyUsageResult: (usage: unknown) => void;
  /** A pending check ended: finish it on the reply that holds it (the caller saves the conversation). */
  onSettled: (messageId: string, jobId: string, outcome: HomeworkCheckEvent) => void;
};

export type HomeworkJobsResult = {
  /** Replies whose pending check is not being followed right now (see above). */
  stalledMessageIds: readonly string[];
  /** Asks again for every stalled check. */
  retry: () => void;
};

const NO_STALLED: ReadonlySet<string> = new Set();

export default function useHomeworkCheckJobs(deps: HomeworkJobsDeps): HomeworkJobsResult {
  const latest = useRef(deps);
  latest.current = deps;
  const pendingKey = pendingHomeworkJobs(deps.conversation).map(job => `${job.messageId}|${job.jobId}`).join(",");
  const [stalled, setStalled] = useState<ReadonlySet<string>>(NO_STALLED);
  const [attempt, setAttempt] = useState(0);
  const retry = useCallback(() => setAttempt(count => count + 1), []);

  // Stalled checks are asked again when the page comes back to the front or the network comes back.
  const anyStalled = stalled.size > 0;
  useEffect(() => {
    if (!anyStalled || typeof window === "undefined") return undefined;
    const onVisibility = () => { if (typeof document === "undefined" || document.visibilityState === "visible") retry(); };
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("online", retry);
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("online", retry);
    };
  }, [anyStalled, retry]);

  useEffect(() => {
    // A new run asks about everything again: whatever was stalled is spinning until the run says otherwise.
    setStalled(current => current.size ? NO_STALLED : current);
    const { enabled, accessToken } = latest.current;
    if (!pendingKey || !enabled || !accessToken) return undefined;
    const jobs = pendingHomeworkJobs(latest.current.conversation);
    const controller = new AbortController();
    let disposed = false;
    let currentToken = accessToken;
    const authOptions = {
      getSession: async (options?: unknown) => {
        const session = await latest.current.refreshSession(options);
        if (session?.access_token) currentToken = session.access_token;
        return session;
      },
      onAuthFailure: () => latest.current.clearSession(),
      signal: controller.signal,
    };
    const stall = (messageId: string) => {
      if (!disposed) setStalled(current => current.has(messageId) ? current : new Set(current).add(messageId));
    };
    const follow = async (job: { messageId: string; jobId: string }) => {
      try {
        const polled = await pollBatchCheckJob({
          getStatus: () => getBatchCheckStatus(job.jobId, currentToken, authOptions as never),
          deadlineAt: Date.now() + BATCH_CHECK_POLL_TIMEOUT_MS,
          isCancelled: () => disposed,
          signal: controller.signal,
        });
        if (disposed || polled.cancelled) return;
        if (polled.timedOut || !polled.status) return stall(job.messageId);
        const status = polled.status;
        const imageCount = homeworkSourceImageCount(latest.current.conversation, job.messageId);
        const outcome = homeworkOutcomeFromJob(status, job.jobId, imageCount);
        if (!outcome) return stall(job.messageId);
        if (status.status === "succeeded" && status.result?.usage) latest.current.applyUsageResult(status.result.usage);
        latest.current.onSettled(job.messageId, job.jobId, outcome);
      } catch (error) {
        if (disposed) return;
        // The server no longer knows the job: nothing will ever come of it.
        if ((error as { reason?: string } | null)?.reason === "batch_check_not_found") {
          latest.current.onSettled(job.messageId, job.jobId, { status: "failed" });
          return;
        }
        // Any other error that was not worth retrying: the job may well be fine, so the check stays pending and can be asked again.
        stall(job.messageId);
      }
    };
    for (const job of jobs) void follow(job);
    return () => {
      disposed = true;
      controller.abort();
    };
  }, [pendingKey, deps.enabled, deps.ownerId, deps.sessionId, Boolean(deps.accessToken), attempt]);

  const stalledMessageIds = useMemo(() => [...stalled], [stalled]);
  return { stalledMessageIds, retry };
}
