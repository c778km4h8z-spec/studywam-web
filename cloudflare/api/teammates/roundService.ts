import type { RoomAiNotificationSource } from "../multiplayer/roomAiNotification.ts";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createStudyJobHandlers } from "../../../cloudflare/compat/_lib/study-jobs.ts";
import { createAskClaudeHandler } from "../ai/study-answer.js";
import { studyAccessDecision } from "../ai/studyAdmission.ts";
import { resolveAttachmentReferences } from "../ai/attachment-references.ts";
import { localUnlimitedModeEnabled } from "../../../shared/runtimeFlags.ts";
import { LOCALE_HEADER } from "../../../shared/i18n.ts";
import { nextStep, replyTaskBody, type ReplyResponse } from "../../../shared/teammateRoundSteps.ts";
import type { TeammateRoundJob } from "../../../shared/teammateRoundJob.ts";
import { QUEUE_RUNTIME_SECRET, queueFetch, queueRuntimeEnv, workerClient } from "../jobs/legacy-runtime.ts";
import { invalidSessionError } from "../supabase.ts";
import type { CloudflareEnv } from "../types.ts";
import { readRound, readRoundImages, writeRound } from "./roundStore.ts";
import { runRoundStep, type RoundRunnerPorts, type StepResult } from "./roundRunner.ts";
import { isStudyTaskTemporaryError, TransientStudyTaskError } from "./studyTaskTransient.ts";

/** Wires the round runner to the real services: the round in R2, the reply tasks through the same submit and status
 * handlers the browser uses (acting for the round's owner, whose account the admission checks and bills), the queue. */

const studyHandlers = createStudyJobHandlers as any;
/** Ordinary shared callers poll within this slice; rooms and queue rounds check once. The task's own 12-minute budget is unchanged. */
export const ROUND_STEP_WAIT_MS = 30_000;
export const ROUND_SERVICE_CALL_MS = 10_000;
const POLL_MS = 2000;
/** The reply task runs right here, inside the round step or the room's alarm (no second queue hop). Its queue message
 * still goes out, delayed, only as the backup: if this run dies before claiming the task, the backup claims it; once
 * this run holds it, the backup's claim finds it taken and does nothing. */
export const INLINE_BACKUP_DELAY_SECONDS = 15;
/** The inline run is bounded by the task's own 12-minute budget; this only stops waiting for a run that hangs past it,
 * within the 15-minute wall time of a queue consumer or an alarm. */
export const INLINE_RUN_MS = 12 * 60_000 + 30_000;
/** One admission pre-check per owner and mode is reused within this time (the worker's admission rechecks and bills). */
export const ACCESS_CACHE_MS = 60_000;
/** Streaming rounds (STUDY_TEAMMATE_STREAM_ENABLED): the open chat claims the turn's task through
 * /api/study-reply-stream and streams it token by token. The step leaves it this long before running it itself. */
export const STREAM_CLAIM_GRACE_MS = 1500;
/** A task another executor holds (the chat's stream, the backup) is followed at this pace until it finishes. */
export const FOLLOW_POLL_MS = 1000;

type LegacyResult = { statusCode?: number; body?: string };
const parsed = (result: LegacyResult): Record<string, any> => { try { return JSON.parse(result.body || "{}"); } catch { return {}; } };

/** The owner, read with the service role (the round runs while the learner may be away; no session of theirs is used). */
export function roundOwner(ownerId: string) {
  let user: unknown;
  return async (_event: unknown, client: SupabaseClient) => {
    if (user) return user;
    const { data, error } = await client.auth.admin.getUserById(ownerId);
    if (error || !data?.user) throw Object.assign(invalidSessionError(), { statusCode: 401 });
    return (user = data.user);
  };
}

type AccessDecision = (client: SupabaseClient, userId: string, mode: string) => Promise<"ok" | "billing_skipped" | "unavailable">;
/** The submission's admission pre-check, remembered per owner and mode for a short while: one round (or room) submits
 * several reply tasks for the same owner in a row. Only an admitted result is kept; a refusal or an error is not. The
 * worker's own admission (admit_study_answer) still checks and bills every task, so a stale "ok" refuses nothing. */
export function cachedAccessDecision(decide: AccessDecision = studyAccessDecision as AccessDecision, now: () => number = Date.now): AccessDecision {
  const cache = new Map<string, { at: number; value: Promise<"ok" | "billing_skipped" | "unavailable"> }>();
  return (client, userId, mode) => {
    const key = `${userId}:${mode}`, hit = cache.get(key);
    if (hit && now() - hit.at < ACCESS_CACHE_MS) return hit.value;
    const value = decide(client, userId, mode);
    cache.set(key, { at: now(), value });
    value.then(result => { if (result === "unavailable") cache.delete(key); }, () => cache.delete(key));
    return value;
  };
}

export function roundStudyHandlers(env: CloudflareEnv, ownerId: string, options: { inline?: boolean; stream?: boolean; user?: unknown; roomNotification?: RoomAiNotificationSource } = {}) {
  return studyHandlers({
    getClient: () => workerClient(env),
    // user: the account the round's own submission already verified (no second read of the owner).
    requireUser: options.user ? async () => options.user : roundOwner(ownerId),
    resolveImages: (messages: unknown, owner: string, client: any) => resolveAttachmentReferences(messages, owner, client, env),
    // Inline: the task's queue message is only the delayed backup of the run in this step (see INLINE_BACKUP_DELAY_SECONDS).
    fetchImpl: queueFetch(env, { ...(options.inline ? { studyReplyDelaySeconds: INLINE_BACKUP_DELAY_SECONDS } : {}),
      ...(options.roomNotification ? { roomNotification: options.roomNotification } : {}) }),
    accessDecision: cachedAccessDecision(),
    // Stream: a task submitted with stream:true is admitted as durable_stream (claimable by the chat's stream).
    ...(options.stream ? { durableStream: true } : {}),
    env: queueRuntimeEnv(env),
    unlimitedMode: localUnlimitedModeEnabled(env as unknown as Record<string, unknown>),
    makeAnswer: roundAnswerFactory(env),
  });
}

/**
 * The handlers' fetchImpl is the Queue binding adapter for job dispatch; it
 * rejects every other URL ("unsupported_queue_target"). An inline step runs the
 * worker in this request, so the provider call must get real HTTP fetch, as the
 * chat stream handler does.
 */
export function roundAnswerFactory(env: CloudflareEnv, create: (options: any) => unknown = createAskClaudeHandler) {
  return (options: Record<string, unknown> = {}) => create({ ...options, env, fetchImpl: (input: RequestInfo | URL, init?: RequestInit) => fetch(input, init) });
}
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
  /** Rooms wait for namespace notifications when another executor holds the task. */
  followHeldTask?: boolean; roomNotification?: RoomAiNotificationSource;
  /** The tasks are streamed by the open chat: leave each a moment to be claimed there before running it here. */
  stream?: boolean; streamGraceMs?: number };

export function studyTaskPorts(env: CloudflareEnv, ownerId: string, options: StudyTaskOptions = {}) {
  const handlers: TaskHandlers = options.handlers || roundStudyHandlers(env, ownerId, { inline: true, stream: options.stream, roomNotification: options.roomNotification }), locale = options.locale || (() => "zh");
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
      const following = outcome === "ignored" && options.followHeldTask !== false;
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
          if (result.statusCode === 404 && options.followHeldTask === false)
            return { statusCode: 404, body: result.body || "{}" };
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

export function roundPorts(env: CloudflareEnv, ownerId: string, roundId: string,
  options: StudyTaskOptions = {}): RoundRunnerPorts {
  const bucket = env.R2_CONVERSATIONS!, now = options.now || Date.now;
  let locale = "zh";
  // Default off: with the switch on, each reply task is a stream task the open chat streams token by token.
  const stream = options.stream ?? env.STUDY_TEAMMATE_STREAM_ENABLED === "1";
  const tasks = studyTaskPorts(env, ownerId, { ...options, stream, locale: () => locale, singleCheck: true });
  return {
    load: async () => { const stored = await readRound(bucket, ownerId, roundId); if (stored) locale = stored.job.locale; return stored; },
    save: (job, etag) => writeRound(bucket, ownerId, job, etag),
    images: () => readRoundImages(bucket, ownerId, roundId),
    // The first turn's task, created with the round itself (its jobId is the round's id, see submitFirstRoundTask), is
    // only waited for here. A round without it (that submission deferred, an older round) submits as before.
    submit: async body => body.jobId === roundId ? tasks.adopt(roundId) : tasks.submit(stream ? { ...body, stream: true } : body),
    waitFor: tasks.waitFor,
    enqueue: delaySeconds => env.STUDY_JOBS!.send({ family: "teammate_round", ownerId, roundId }, delaySeconds ? { delaySeconds } : undefined),
    ids: { messageId: () => `msg-${crypto.randomUUID()}`, jobId: () => crypto.randomUUID(), now: () => new Date(now()).toISOString() },
  };
}

/** The round's submission creates its first speaker's reply task right away, for the account it has just verified
 * (the same admission check the queue step would run, run once here): the open chat can stream that turn without
 * waiting for the queue to deliver the round's first step. The task's id is the round's id, so the queue step knows it
 * was submitted and only waits for it. Returns the round with that turn under way; null leaves the turn to the queue
 * step as before (a busy account, a refusal, a service error: the step submits it and handles the outcome). */
export async function submitFirstRoundTask(env: CloudflareEnv, user: { id: string }, job: TeammateRoundJob, images: readonly unknown[],
  options: StudyTaskOptions = {}): Promise<TeammateRoundJob | null> {
  if (!env.R2_CONVERSATIONS || !env.STUDY_JOBS) return null;
  const stream = options.stream ?? env.STUDY_TEAMMATE_STREAM_ENABLED === "1";
  const { job: started, step } = nextStep(job, { messageId: () => `msg-${crypto.randomUUID()}`, jobId: () => job.id, now: () => job.createdAt });
  if (step.kind !== "reply" || started.turns.length !== 1) return null;
  const handlers = options.handlers || roundStudyHandlers(env, user.id, { inline: true, stream, user });
  const tasks = studyTaskPorts(env, user.id, { ...options, handlers, stream, locale: () => job.locale });
  try {
    const body = replyTaskBody(started, step, step.images ? images : []);
    const receipt = await tasks.submit(stream ? { ...body, stream: true } : body);
    if (receipt.status === "waiting_for_previous") return null;
    return started;
  } catch (cause) {
    const reason = (cause as { reason?: unknown })?.reason;
    console.warn("[teammate-round] first_task_deferred", { roundId: job.id, reason: typeof reason === "string" ? reason : "error" });
    return null;
  }
}

/** A queue step goes on to the round's next speaker itself while it is this young, so a group round needs no queue hop
 * between speakers. The last step started may still take the task's whole budget: 2 + 12.5 minutes stays inside the
 * consumer's 15-minute wall time. A cap on steps keeps one invocation's CPU small; past either, the queue takes over. */
export const ROUND_CHAIN_MS = 2 * 60_000;
export const ROUND_CHAIN_STEPS = 8;

/** The queue consumer's entry for a round: its next step, and the steps after it while the chain budget lasts. One set
 * of handlers serves them all, so the owner and the admission pre-check are read once. A crash mid-chain leaves the
 * queue message unacknowledged: its retry (or the stale-round recovery) starts again from the stored round. */
export async function runTeammateRoundStep(env: CloudflareEnv, ownerId: string, roundId: string,
  options: StudyTaskOptions = {}): Promise<StepResult> {
  if (!env.R2_CONVERSATIONS || !env.STUDY_JOBS) return "idle";
  const now = options.now || Date.now, began = now();
  let steps = 0, logged = false;
  const ports = roundPorts(env, ownerId, roundId, options);
  const chained: RoundRunnerPorts = { ...ports, chain: () => steps < ROUND_CHAIN_STEPS && now() - began < ROUND_CHAIN_MS };
  for (;;) {
    steps++;
    const stepBegan = now();
    const result = await runRoundStep({ ...chained, load: async () => {
      const stored = await ports.load();
      // Timing only (no content): how long after the round's submission / last change this step started.
      if (stored && !logged) {
        logged = true;
        console.info("[teammate-round] step_start", { roundId, turns: stored.job.turns.length,
          sinceCreatedMs: stepBegan - Date.parse(stored.job.createdAt), sinceUpdatedMs: stepBegan - Date.parse(stored.job.updatedAt) });
      }
      return stored;
    } });
    console.info("[teammate-round] step_done", { roundId, step: steps, result, durationMs: now() - stepBegan });
    if (result !== "next") return result;
  }
}
