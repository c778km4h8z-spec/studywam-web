/** The persisted job is the execution authority for both Queue and live SSE. */
import type { StudyTiming } from "../../shared/studyTiming.ts";
import { aiErrorsCopy } from "../copy/aiErrors.ts";
export function containsStudyImages(messages: unknown[]): boolean {
  return messages.some((message: any) => Array.isArray(message?.content) && message.content.some((block: any) => block?.type === "image"));
}
export type ImageReplyProgress = "submitting" | "queued" | "waiting_for_previous" | "running" | "needs_reconcile" | "succeeded" | "failed";
type Request = (path: string, init: RequestInit) => Promise<Record<string, any>>;
/**
 * Temporary gateway failures, including Cloudflare's 520-524 origin errors.
 * Retrying is safe: the submit reuses the same jobId, so the server resumes the
 * original job instead of starting a second generation.
 */
const GATEWAY_RETRY_STATUSES = new Set([502, 503, 504, 520, 521, 522, 523, 524]);
const error = (reason: string, message: string) => Object.assign(new Error(message), { reason });
const wait = (ms: number, signal?: AbortSignal) => new Promise<void>((resolve, reject) => {
  if (signal?.aborted) { reject(signal.reason); return; }
  const abort = () => {
    clearTimeout(timer);
    signal?.removeEventListener("abort", abort);
    reject(signal?.reason);
  };
  const timer = setTimeout(() => {
    signal?.removeEventListener("abort", abort);
    resolve();
  }, ms);
  signal?.addEventListener("abort", abort, { once: true });
});

export async function imageReplyJob(
  payload: Record<string, unknown>, accessToken: string, request: Request,
  { now = Date.now, pause = wait, storage = typeof sessionStorage !== "undefined" ? sessionStorage : undefined, signal, onProgress, timing, preparationDurations = [], openStream, generationKey }: {
    now?: () => number; pause?: (ms: number, signal?: AbortSignal) => Promise<void>; storage?: Pick<Storage, "getItem" | "setItem" | "removeItem">; signal?: AbortSignal;
    onProgress?: (progress: ImageReplyProgress) => void;
    timing?: StudyTiming;
    preparationDurations?: number[];
    /** Optional live delivery. Only a server-admitted queued job may connect. */
    openStream?: (jobId: string) => Promise<Record<string, any>>;
    /** Canonical session/user-message identity, unchanged by retry or reload. */
    generationKey?: string;
  } = {}
): Promise<Record<string, any>> {
  // Store only a task ID and expiry, never the image, text or access token.
  // Same account + same question can reconnect after a lost submit response/retry.
  let account = accessToken;
  try { account = JSON.parse(atob(accessToken.split(".")[1].replace(/-/g, "+").replace(/_/g, "/"))).sub || accessToken; } catch {}
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify(generationKey ? [account, "generation", generationKey] : [account, payload])));
  const hex = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
  const key = `study-image-job:${hex}`;
  // Existing RPCs accept UUIDv4. Use a deterministic, account-scoped identity
  // when canonical turn identity is available, even if sessionStorage is lost.
  let jobId: string = generationKey
    ? `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-${((parseInt(hex[16], 16) & 3) | 8).toString(16)}${hex.slice(17, 20)}-${hex.slice(20, 32)}`
    : crypto.randomUUID();
  let deadline = now() + 16 * 60_000;
  const maximumDeadline = deadline + 16 * 60_000;
  const save = () => {
    try { storage?.setItem(key, JSON.stringify({ jobId, expiresAt: now() + 24 * 60 * 60_000 })); } catch {}
  };
  try {
    const previous = JSON.parse(storage?.getItem(key) || "null");
    if (previous?.expiresAt > now() && typeof previous.jobId === "string") jobId = previous.jobId;
    storage?.setItem(key, JSON.stringify({ jobId, expiresAt: now() + 24 * 60 * 60_000 }));
  } catch { /* Private browsing can disable storage. The current request still works. */ }
  timing?.identify(jobId);
  preparationDurations.forEach(duration => timing?.preparedImage(duration));
  const measuredRequest: Request = (path, init) => {
    const send = () => request(path, { ...init, headers: { ...init.headers,
      ...(timing ? { "x-study-request-id": timing.requestId } : {}) } });
    return timing ? timing.timed(init.method === "POST" ? "upload_roundtrip" : "poll_roundtrip", send) : send();
  };
  const clear = () => { try { storage?.removeItem(key); } catch {} };
  const reportProgress = (progress: ImageReplyProgress) => {
    // UI telemetry must never turn a valid job response into a failed request.
    try { onProgress?.(progress); } catch {}
  };
  let submitted = false;
  let direct = false;
  let streamAttempted = false;
  let streamFailure: unknown;
  let waitingFor: string | undefined;
  let delay = 1000;
  while (now() < deadline) {
    signal?.throwIfAborted();
    try {
      if (!submitted && !waitingFor) {
        reportProgress("submitting");
        const receipt = await measuredRequest("/api/study-reply-submit", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ...payload, jobId, recoveryProtocol: 1, ...(openStream ? { stream: true } : {}) }) });
        if (receipt.resumed === true && typeof receipt.jobId === "string"
          && /^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/i.test(receipt.jobId)) {
          jobId = receipt.jobId;
          timing?.identify(jobId);
          save();
        }
        if (receipt.jobId !== jobId) throw error("study_job_invalid", aiErrorsCopy.imageJobCreateFailed);
        if (receipt.status === "waiting_for_previous") {
          if (typeof receipt.activeJobId !== "string" || receipt.activeJobId === jobId) {
            throw error("study_job_invalid", aiErrorsCopy.imageJobCreateFailed);
          }
          waitingFor = receipt.activeJobId;
          reportProgress("waiting_for_previous");
        } else {
          submitted = true;
          direct = receipt.transport === "stream";
          reportProgress("queued");
        }
      }
      const polledId = waitingFor || jobId;
      const result = await measuredRequest(`/api/study-reply-status?jobId=${encodeURIComponent(polledId)}`, { method: "GET" });
      if (result.jobId !== polledId || !["queued", "running", "needs_reconcile", "succeeded", "failed"].includes(result.status)) throw error("study_job_invalid", aiErrorsCopy.imageJobStatusIncomplete);
      if (waitingFor) {
        if (["succeeded", "failed"].includes(result.status)) {
          waitingFor = undefined;
          deadline = Math.min(maximumDeadline, now() + 16 * 60_000);
          continue; // Never display another question's answer as this turn's result.
        }
        reportProgress("waiting_for_previous");
      } else if (["queued", "running", "needs_reconcile"].includes(result.status)) reportProgress(result.status);
      if (["succeeded", "failed"].includes(result.status)) {
        const response = result.response;
        if (!response || typeof response.statusCode !== "number" || typeof response.body !== "string") throw error("study_job_invalid", aiErrorsCopy.imageJobResultIncomplete);
        let data;
        try { data = JSON.parse(response.body); } catch { throw error("study_job_invalid", aiErrorsCopy.imageJobResultIncomplete); }
        if (!data || typeof data !== "object" || Array.isArray(data)) throw error("study_job_invalid", aiErrorsCopy.imageJobResultIncomplete);
        // Keep direct receipts for explicit retry/reload. A successful generation
        // must not run again just because delivery or local persistence failed.
        if (!direct) clear();
        reportProgress(result.status);
        if (response.statusCode !== 200) throw Object.assign(error(data.reason || "ai_provider_error", data.error || aiErrorsCopy.imageJobFailed), { status: response.statusCode, usageRefunded: data.usageRefunded === true, terminalJob: true });
        return data;
      }
      if (!waitingFor && result.transport === "stream") direct = true;
      if (!waitingFor && direct && result.status === "queued") {
        if (!openStream || streamAttempted) {
          throw error("study_generation_uncertain", aiErrorsCopy.originalNotStarted);
        }
        streamAttempted = true;
        try {
          const data = await openStream!(jobId);
          signal?.throwIfAborted();
          reportProgress("succeeded");
          return data;
        } catch (cause) {
          signal?.throwIfAborted();
          streamFailure = cause;
          // The provider may already be running or done. Query THIS job before
          // deciding anything. Never submit to Queue as a transport fallback.
          continue;
        }
      }
      delay = 1500;
    } catch (cause) {
      const failure = cause as { status?: number; reason?: string; retryable?: boolean; terminalJob?: boolean };
      signal?.throwIfAborted();
      if (failure.terminalJob) throw cause;
      if (streamFailure) {
        throw error("study_generation_uncertain", aiErrorsCopy.connectionLostUncertain);
      }
      if (waitingFor && failure.reason === "study_job_not_found") {
        waitingFor = undefined;
        continue;
      }
      if (["database_migration_required", "study_worker_unconfigured", "worker_origin_missing"].includes(failure.reason || "")) throw cause;
      const transient = failure.retryable || ["network_error", "study_job_already_running", "study_job_storage_unavailable", "auth_service_unavailable"].includes(failure.reason || "") || GATEWAY_RETRY_STATUSES.has(failure.status || 0);
      if (!transient) { if (!submitted && failure.status && failure.status < 500) clear(); throw cause; }
      delay = Math.min(delay * 2, 8000);
    }
    if (timing) await timing.timed("poll_sleep", () => pause(delay, signal));
    else await pause(delay, signal);
  }
  throw error("study_job_wait_timeout", aiErrorsCopy.byReason.study_job_wait_timeout);
}
