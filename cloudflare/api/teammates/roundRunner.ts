import { finishAsk, finishTurn, nextStep, replyTaskBody, type ReplyResponse, type RoundIds } from "../../../shared/teammateRoundSteps.ts";
import type { TeammateRoundJob } from "../../../shared/teammateRoundJob.ts";
import type { StoredRound } from "./roundStore.ts";
import { isTransientStudyTaskError } from "./studyTaskTransient.ts";

/** Runs one step of a stored teammate round: one reply task (a speaker's turn or a private ask) from submission to its
 * stored result, then queues the next step. Every step starts again from the stored round, so a retried or duplicated
 * queue message reconnects to the same task, and a conditional write makes sure only one runner moves the round on. */

export type SubmitReceipt = { status?: string; jobId?: string };
export type RoundRunnerPorts = {
  load(): Promise<StoredRound | null>;
  /** Conditional on `etag`: null when someone else wrote the round in between. */
  save(job: TeammateRoundJob, etag: string): Promise<string | null>;
  images(): Promise<unknown[]>;
  /** Admits the reply task for the round's owner, the same way the browser's submit does (billing included). */
  submit(body: Record<string, unknown>): Promise<SubmitReceipt>;
  /** The task's final response, or null when it is not finished within this step's time. */
  waitFor(jobId: string): Promise<ReplyResponse | null>;
  enqueue(delaySeconds?: number): Promise<void>;
  /** True: the caller runs the round's next step itself right away (same invocation) instead of queueing it. */
  chain?(): boolean;
  ids: RoundIds;
};
/** "next": the step finished and the caller runs the next one itself (see `chain`). */
export type StepResult = "idle" | "continued" | "next" | "waiting" | "conflict";

/** Another chat answer of the same account is still running: try again shortly instead of failing the round. */
export const ROUND_BUSY_RETRY_SECONDS = 20;
/** A reply task still running after one status check: the next step picks it up again. */
export const ROUND_PENDING_RETRY_SECONDS = 2;
/** A temporary service failure may have happened after submission: reconnect to the same task. */
export const ROUND_WAIT_RETRY_SECONDS = 5;
/** Includes the reply task's execution budget and orphan recovery window. */
export const ROUND_WAIT_LIMIT_MS = 30 * 60_000;

const failure = (cause: unknown): ReplyResponse => {
  const error = cause as { status?: number; statusCode?: number; reason?: string };
  const status = Number(error?.statusCode || error?.status) || 500;
  return { statusCode: status >= 400 ? status : 500, body: JSON.stringify({ reason: typeof error?.reason === "string" ? error.reason : "ai_provider_error" }) };
};

export async function runRoundStep(ports: RoundRunnerPorts): Promise<StepResult> {
  const stored = await ports.load();
  if (!stored) return "idle";
  if (stored.job.status === "running" && stored.job.stopAfterActive && !stored.job.turns.some(turn => turn.outcome === "running")
    && !stored.job.privateAsks.some(ask => ask.outcome === "running")) {
    return await ports.save({ ...stored.job, status: "stopped", updatedAt: ports.ids.now() }, stored.etag) === null ? "conflict" : "idle";
  }
  const { job: started, step } = nextStep(stored.job, ports.ids);
  let etag = stored.etag;
  if (started !== stored.job) {
    const saved = await ports.save(started, etag);
    if (saved === null) return "conflict";
    etag = saved;
  }
  if (step.kind === "idle") return "idle";
  const startedAt = step.kind === "reply" ? started.turns[step.turn].at : started.privateAsks[step.ask].at;
  const expired = () => Date.parse(ports.ids.now()) - Date.parse(startedAt) >= ROUND_WAIT_LIMIT_MS;
  let response: ReplyResponse | null = null;
  let retrySeconds: number | undefined;
  try {
    const receipt = await ports.submit(replyTaskBody(started, step, step.kind === "reply" && step.images ? await ports.images() : []));
    if (receipt.status === "waiting_for_previous") retrySeconds = ROUND_BUSY_RETRY_SECONDS;
    else response = await ports.waitFor(step.jobId);
  } catch (cause) {
    if (isTransientStudyTaskError(cause)) retrySeconds = ROUND_WAIT_RETRY_SECONDS;
    // Refused at submission (no credits left, plan, banned account...): the turn fails with the service's reason.
    else response = failure(cause);
  }
  if (!response && retrySeconds !== undefined && expired()) {
    // Submission can be uncertain; check the persisted task once more before declaring it interrupted.
    try { response = await ports.waitFor(step.jobId); }
    catch (cause) { if (!isTransientStudyTaskError(cause)) response = failure(cause); }
  }
  if (!response) {
    if (!expired()) { await ports.enqueue(retrySeconds ?? ROUND_PENDING_RETRY_SECONDS); return "waiting"; }
    response = { statusCode: 504, body: JSON.stringify({ reason: "study_job_interrupted" }) };
  }
  // The learner may have stopped the round while the task ran: the result is then not used.
  const latest = await ports.load();
  if (!latest || latest.job.status !== "running") return "idle";
  let finished = step.kind === "reply" ? finishTurn(latest.job, step.turn, response, ports.ids) : finishAsk(latest.job, step.ask, response, ports.ids);
  if (finished !== latest.job && latest.job.stopAfterActive && finished.status === "running") {
    // finishTurn may plan a private ask; it has not been submitted, so discard that plan.
    const plannedAsk = finished.privateAsks.length > latest.job.privateAsks.length;
    finished = { ...finished, status: "stopped", privateAsks: finished.privateAsks.slice(0, latest.job.privateAsks.length),
      ...(plannedAsk ? { turns: finished.turns.map((turn, index) => {
        if (step.kind !== "reply" || index !== step.turn) return turn;
        const { sentTo: _sentTo, ...reply } = turn; return reply;
      }) } : {}) };
  }
  if (finished === latest.job) return "idle";
  if (await ports.save(finished, latest.etag) === null) return "conflict";
  if (finished.status === "running") {
    if (ports.chain?.()) return "next";
    await ports.enqueue(); return "continued";
  }
  return "idle";
}
