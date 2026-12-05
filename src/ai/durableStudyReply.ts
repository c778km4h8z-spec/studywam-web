import { replyRecoveryCopy } from "../copy/replyRecovery.ts";
import {
  getReplyRecovery, prepareReplyRecovery, recoveryStoppedError, stopReplyRecovery, storeReplyResponse, acknowledgeReplyCancellation,
  canRetryFailedReply, hasRetryableFailedReply, retryFailedReplyRecovery, recoveryAttemptChangedError, recoveryMatchesHistory,
  type ReplyRecoveryIdentity, type ReplyRecoveryMode, type ReplyRecoveryRecord,
  type ReplyFailureProof,
} from "./replyRecoveryStorage.ts";
import type { ImageReplyProgress } from "./imageReplyJob.ts";
import { readHistorySessionRaw } from "../localStudyStorage.ts";

type Request = (path: string, init: RequestInit) => Promise<Record<string, any>>;
type Options = {
  signal?: AbortSignal;
  onProgress?: (progress: ImageReplyProgress) => void;
  now?: () => number;
  pause?: (ms: number, signal?: AbortSignal) => Promise<void>;
  /** Durable delivery channel. Disconnecting never cancels its executor. */
  openStream?: (jobId: string) => Promise<Record<string, any>>;
  /** Only a user Retry action can offer a new attempt for a cached failure. */
  retryFailed?: boolean;
  confirmRetry?: (message: string) => boolean | Promise<boolean>;
  /** Client-only receipt fence for the subsequent canonical save acknowledgement. */
  onRecoveryJob?: (jobId: string) => void;
};
const error = (reason: string, message: string) => Object.assign(new Error(message), { reason });
const wait = (ms: number, signal?: AbortSignal) => new Promise<void>((resolve, reject) => {
  signal?.throwIfAborted();
  const cleanup = () => { clearTimeout(timer); signal?.removeEventListener("abort", abort); if (typeof window !== "undefined") { window.removeEventListener("online", finish); window.removeEventListener("pageshow", finish); document.removeEventListener("visibilitychange", visible); } };
  const finish = () => { cleanup(); resolve(); };
  const visible = () => { if (document.visibilityState === "visible") finish(); };
  const abort = () => { cleanup(); reject(signal?.reason); };
  const timer = setTimeout(finish, ms);
  signal?.addEventListener("abort", abort, { once: true });
  if (typeof window !== "undefined") { window.addEventListener("online", finish); window.addEventListener("pageshow", finish); document.addEventListener("visibilitychange", visible); }
});
function decodedResponse(response: NonNullable<ReplyRecoveryRecord["response"]>): Record<string, any> {
  let data: Record<string, any>;
  try { data = JSON.parse(response.body); } catch { throw error("study_job_invalid", replyRecoveryCopy.invalid); }
  if (!data || typeof data !== "object" || Array.isArray(data)) throw error("study_job_invalid", replyRecoveryCopy.invalid);
  if (response.statusCode !== 200) throw Object.assign(error(data.reason || "ai_provider_error", data.error || replyRecoveryCopy.failed), { status: response.statusCode, usageRefunded: data.usageRefunded === true, terminalJob: true });
  return data;
}
function failureProof(status: Record<string, any>): ReplyFailureProof | undefined {
  if (status.status !== "failed" || status.executionStatus !== "failed" || status.cancelled || status.resultExpired
    || status.finalizationError || typeof status.jobId !== "string") return;
  // A refund claim inside the response cannot override pending/unknown ledger
  // finalization. Require the service's actual terminal accounting state.
  if (["settled", "not_required", "refunded"].includes(status.billingStatus))
    return { jobId: status.jobId, executionStatus: "failed", billingStatus: status.billingStatus };
}
/** A browser connection admits or observes a durable task. It never owns the
 * executor lifetime and never falls back to another provider request. */
export async function durableStudyReply(
  body: Record<string, unknown>, identity: ReplyRecoveryIdentity, generationKey: string,
  mode: ReplyRecoveryMode, request: Request, options: Options = {},
): Promise<Record<string, any>> {
  const { signal, onProgress, now = Date.now, pause = wait } = options;
  signal?.throwIfAborted();
  const historySession = await readHistorySessionRaw(identity.ownerId, identity.sessionId);
  signal?.throwIfAborted();
  if (!historySession) throw error("history_deleted", replyRecoveryCopy.stopped);
  let createdHere = false;
  let record = await prepareReplyRecovery(identity, generationKey, mode, body, () => { createdHere = true; });
  signal?.throwIfAborted();
  if (record.state === "stopped") throw recoveryStoppedError();
  if (record.state === "expired") throw error("study_reply_expired", replyRecoveryCopy.expired);
  if (now() - record.createdAt > 7 * 24 * 60 * 60_000) throw error("study_reply_expired", replyRecoveryCopy.expired);
  if (options.retryFailed === true && hasRetryableFailedReply(record) && !canRetryFailedReply(record)) {
    // Older caches have no accounting proof. Verify the original receipt by
    // a read-only query; an uncertain result never causes re-admission.
    const status = await request(`/api/study-reply-status?jobId=${encodeURIComponent(record.jobId)}`, { method: "GET" });
    signal?.throwIfAborted();
    if (status.jobId !== record.jobId) throw recoveryAttemptChangedError();
    const proof = failureProof(status);
    if (proof && status.response && typeof status.response.body === "string" && status.response.statusCode >= 400) {
      record = await storeReplyResponse(identity.ownerId, generationKey, status.response, record.jobId, proof);
    }
  }
  if (options.retryFailed === true && canRetryFailedReply(record)) {
    const confirm = options.confirmRetry || ((message: string) => typeof window !== "undefined" && window.confirm(message));
    const accepted = await confirm(replyRecoveryCopy.retryFailedConfirm);
    signal?.throwIfAborted();
    if (accepted) { record = await retryFailedReplyRecovery(identity.ownerId, generationKey, record.jobId); createdHere = false; }
  }
  // An observation owns exactly one attempt. A newer confirmed attempt may
  // replace the local pointer, but cannot be adopted by this older async run.
  const expectedJobId = record.jobId;
  options.onRecoveryJob?.(expectedJobId);
  const report = (value: ImageReplyProgress) => { try { onProgress?.(value); } catch {} };
  const assertActive = async (checkHistory = false) => {
    signal?.throwIfAborted();
    const latest = await getReplyRecovery(identity.ownerId, generationKey);
    signal?.throwIfAborted();
    if (!latest || latest.state === "stopped") throw recoveryStoppedError();
    if (latest.jobId !== expectedJobId) throw recoveryAttemptChangedError();
    if (checkHistory) {
      const session = await readHistorySessionRaw(identity.ownerId, identity.sessionId);
      signal?.throwIfAborted();
      if (!session || ((latest.attempt || 0) > 0 || latest.kind === "teammate") && !recoveryMatchesHistory(latest, session)) {
        await stopReplyRecovery(identity.ownerId, generationKey, undefined, expectedJobId); throw recoveryStoppedError();
      }
    }
    record = latest;
  };
  await assertActive(true);
  if (record.response) return decodedResponse(record.response);
  const deadline = now() + 16 * 60_000;
  let delay = 1000;
  let streamAttempted = false;
  let firstIteration = true;
  let reconnectRequested = false;
  const reconnect = () => { reconnectRequested = true; };
  const visible = () => { if (document.visibilityState === "visible") reconnect(); };
  if (typeof window !== "undefined") { window.addEventListener("online", reconnect); window.addEventListener("pageshow", reconnect); document.addEventListener("visibilitychange", visible); }
  try {
  while (now() < deadline) {
    if (reconnectRequested) { streamAttempted = false; reconnectRequested = false; await assertActive(true); }
    if (firstIteration) firstIteration = false;
    else await assertActive();
    try {
      let status: Record<string, any> | undefined;
      let submitted = false;
      const directSubmit = createdHere;
      createdHere = false;
      if (!directSubmit) {
        try { status = await request(`/api/study-reply-status?jobId=${encodeURIComponent(record.jobId)}`, { method: "GET" }); }
        catch (cause) { if ((cause as { reason?: string }).reason !== "study_job_not_found") throw cause; }
      }
      if (status === undefined) {
        if (!directSubmit) await assertActive();
        if (record.state === "saved" || !Object.keys(record.body).length) throw error("study_reply_expired", replyRecoveryCopy.expired);
        report("submitting");
        const receipt = await request("/api/study-reply-submit", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(record.body) });
        await assertActive();
        submitted = true;
        if (receipt.jobId !== expectedJobId) throw error("study_job_invalid", replyRecoveryCopy.invalid);
        // Strictly reject a server that ignored durable admission. Opening its
        // live stream would attach executor lifetime to this browser again.
        if (receipt.transport === "stream") throw error("study_durable_unavailable", replyRecoveryCopy.unavailable);
        if (receipt.status === "waiting_for_previous") { report("waiting_for_previous"); await pause(delay, signal); continue; }
        report("queued");
        status = receipt;
      }
      if (!submitted) await assertActive();
      if (status.jobId !== record.jobId || !["queued", "running", "needs_reconcile", "succeeded", "failed"].includes(status.status)) throw error("study_job_invalid", replyRecoveryCopy.invalid);
      if (status.transport === "stream") throw error("study_durable_unavailable", replyRecoveryCopy.unavailable);
      if (status.cancelled) { await stopReplyRecovery(identity.ownerId, generationKey, undefined, expectedJobId); throw recoveryStoppedError(); }
      if (status.status === "succeeded" || status.status === "failed") {
        await assertActive(true);
        if (!status.response || typeof status.response.statusCode !== "number" || typeof status.response.body !== "string") throw error("study_job_invalid", replyRecoveryCopy.invalid);
        // The exact completed response is durable before projecting or saving
        // history. A local save failure can replay it without another call.
        record = await storeReplyResponse(identity.ownerId, generationKey, status.response, expectedJobId, failureProof(status));
        report(status.status);
        return decodedResponse(status.response);
      }
      if (options.openStream && !streamAttempted && ["queued", "running"].includes(status.status)) {
        streamAttempted = true;
        try {
          const data = await options.openStream(record.jobId);
          await assertActive(true);
          await storeReplyResponse(identity.ownerId, generationKey, { statusCode: 200, body: JSON.stringify(data) }, expectedJobId);
          report("succeeded"); return data;
        } catch (cause) {
          signal?.throwIfAborted();
          await assertActive(true);
          // A lost subscription does not re-admit or restart the executor.
          // Query the same durable receipt before deciding its outcome.
          await pause(delay, signal);
          streamAttempted = false;
          delay = Math.min(delay * 2, 8000);
          continue;
        }
      }
      report(status.status); delay = 1500;
    } catch (cause) {
      signal?.throwIfAborted();
      if ((cause as { reason?: string }).reason === "study_job_cancelled") throw cause;
      const failure = cause as { status?: number; reason?: string; retryable?: boolean; terminalJob?: boolean };
      if (failure.terminalJob) throw cause;
      const transient = failure.retryable || ["network_error", "study_job_storage_unavailable", "auth_service_unavailable", "study_job_already_running"].includes(failure.reason || "") || (failure.status || 0) >= 500;
      if (!transient) throw cause;
      delay = Math.min(delay * 2, 8000);
    }
    await pause(delay, signal);
  }
  throw error("study_job_wait_timeout", replyRecoveryCopy.timeout);
  } finally {
    if (typeof window !== "undefined") { window.removeEventListener("online", reconnect); window.removeEventListener("pageshow", reconnect); document.removeEventListener("visibilitychange", visible); }
  }
}

export async function cancelDurableStudyReply(ownerId: string, generationKey: string, request: Request, candidate?: { sessionId: string; studentMessageId: string; replyMessageId: string; mode: ReplyRecoveryMode }, expectedJobId?: string): Promise<Record<string, any> | undefined> {
  const record = await stopReplyRecovery(ownerId, generationKey, candidate, expectedJobId);
  if (!record) return;
  const receipt = await request("/api/study-reply-cancel", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ jobId: record.jobId, mode: record.mode }) });
  if (receipt.jobId !== record.jobId || receipt.cancelled !== true) throw error("study_job_invalid", replyRecoveryCopy.invalid);
  await acknowledgeReplyCancellation(ownerId, generationKey, record.jobId);
  return receipt;
}
