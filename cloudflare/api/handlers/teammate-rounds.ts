import { resolveStudyImageDrafts } from "../ai/studyImageDrafts.ts";
import type { SupabaseClient, User } from "@supabase/supabase-js";
import { roundJobExpired, validRoundJob, ROUND_JOB_MAX_BYTES, type TeammateRoundJob } from "../../../shared/teammateRoundJob.ts";
import { TEAMMATE_IMAGES_MAX } from "../../../shared/teammates.ts";
import { teammateRoundsServerCopy as copy } from "../../../shared/copy/serverTeammateRounds.ts";
import { featureErrorResponse, reject, reply } from "../feature-http.ts";
import { createWorkerSupabaseClient, requireVerifiedUser } from "../supabase.ts";
import { methodNotAllowed } from "../responses.ts";
import type { CloudflareEnv } from "../types.ts";
import { deleteRound, indexRound, listRoundIds, readRound, ROUND_IMAGES_MAX_BYTES, validRoundId, validRoundImages, writeRound, writeRoundImages } from "../teammates/roundStore.ts";
import { roundStudyHandlers, submitFirstRoundTask } from "../teammates/roundService.ts";

/**
 * /api/teammate-rounds: a teammate round the server runs to the end, so it finishes after the learner leaves
 * (docs/MULTIPLAYER_PLAN.md, B3).
 * - POST submits a round (everything it needs, frozen), creates its first speaker's reply task and queues its first step;
 * - GET ?id= reads its progress (and re-queues a round that has not moved for a while); GET alone lists the account's rounds;
 * - DELETE ?id=&stop=after-active preserves the active task and stops before another;
 * - DELETE ?id=&stop=1 stops a running round (its reply task is cancelled); DELETE ?id= removes a finished one once merged.
 */

/** Rounds kept per account at once (merged rounds are deleted by the browser, the rest expire after a day). */
export const ROUNDS_PER_ACCOUNT = 20;
export const RUNNING_ROUNDS_PER_ACCOUNT = 3;
/** A running round whose stored state has not changed for this long gets its next step queued again. */
export const ROUND_STALE_MS = 15 * 60_000;
const SUBMIT_MAX_BYTES = ROUND_JOB_MAX_BYTES + ROUND_IMAGES_MAX_BYTES + 10_000;

export interface TeammateRoundOptions {
  getClient?: (env: CloudflareEnv) => SupabaseClient;
  requireUser?: (request: Request, client: SupabaseClient, env: CloudflareEnv) => Promise<User | { id: string }>;
  cancel?: (env: CloudflareEnv, ownerId: string, jobId: string) => Promise<void>;
  now?: () => number;
  newId?: () => string;
  /** Creates the first speaker's reply task with the round (null: the queue step submits it). */
  submitFirst?: (env: CloudflareEnv, user: User | { id: string }, job: TeammateRoundJob, images: unknown[]) => Promise<TeammateRoundJob | null>;
}

const SERVER_FIELDS = ["version", "id", "status", "createdAt", "updatedAt", "turns", "privateAsks", "events", "error", "stopAfterActive"];
/** A submitted round is a fresh one: nothing has happened in it yet. */
function freshRound(job: TeammateRoundJob): boolean {
  const round = job.round;
  return ["message", "peers"].includes(round.mode) && round.index === 0 && round.spoke === 0 && !round.passed.length && !Object.keys(round.answers).length
    && !round.asked && !round.askedTeacherPrivately && round.askedBy === undefined && round.webUses === 0
    && round.selected.length > 0 && round.selected.length <= 6 && round.selected.every(id => id === "teacher" || round.ids.includes(id))
    && (round.mode === "message" || round.selected.every(id => id !== "teacher"));
}
// The pause flag is private runner state. Older APKs use a strict v1 round parser.
const publicRound = ({ stopAfterActive: _stopAfterActive, ...job }: TeammateRoundJob) => job;
const summary = (job: TeammateRoundJob) => ({ id: job.id, sessionId: job.sessionId, status: job.status, updatedAt: job.updatedAt });

async function cancelReplyTask(env: CloudflareEnv, ownerId: string, jobId: string) {
  await roundStudyHandlers(env, ownerId).cancel({ httpMethod: "POST", headers: {}, body: JSON.stringify({ jobId, mode: "chat" }), queryStringParameters: {}, rawQuery: "", rawUrl: "" });
}

export function createTeammateRoundHandler(options: TeammateRoundOptions = {}) {
  const getClient = options.getClient || createWorkerSupabaseClient;
  const requireUser = options.requireUser || requireVerifiedUser;
  const cancel = options.cancel || cancelReplyTask;
  const submitFirst = options.submitFirst || submitFirstRoundTask;
  const now = options.now || Date.now, newId = options.newId || (() => crypto.randomUUID());
  return async (request: Request, env: CloudflareEnv): Promise<Response> => {
    if (!["GET", "POST", "DELETE"].includes(request.method)) return methodNotAllowed(["GET", "POST", "DELETE"]);
    const received = now();
    try {
      const bucket = env.R2_CONVERSATIONS;
      if (!bucket || !env.STUDY_JOBS) reject(503, "teammate_rounds_unavailable", copy.unavailable);
      const client = getClient(env);
      const user = await requireUser(request, client, env), ownerId = user.id;
      const url = new URL(request.url), id = url.searchParams.get("id");
      const stored = async () => {
        if (!validRoundId(id)) reject(400, "invalid_round_id", copy.badRequest);
        const round = await readRound(bucket!, ownerId, id!);
        if (!round || roundJobExpired(round.job, now())) reject(404, "round_not_found", copy.notFound);
        return round!;
      };

      if (request.method === "GET") {
        if (id === null) {
          const rounds = (await Promise.all((await listRoundIds(bucket!, ownerId)).slice(0, ROUNDS_PER_ACCOUNT).map(roundId => readRound(bucket!, ownerId, roundId))))
            .filter((round): round is NonNullable<typeof round> => Boolean(round) && !roundJobExpired(round!.job, now()));
          return reply(200, { rounds: rounds.map(round => summary(round.job)) });
        }
        const { job } = await stored();
        // A step lost on the way (a dropped queue message, a restart) is queued again; a duplicate step only reconnects.
        if (job.status === "running" && now() - Date.parse(job.updatedAt) > ROUND_STALE_MS) await env.STUDY_JOBS!.send({ family: "teammate_round", ownerId, roundId: job.id });
        // stream: the open chat may stream the running turn's reply (/api/study-reply-stream); default off.
        return reply(200, { round: publicRound(job), ...(env.STUDY_TEAMMATE_STREAM_ENABLED === "1" ? { stream: true } : {}) });
      }

      if (request.method === "DELETE") {
        const round = await stored();
        const afterActive = url.searchParams.get("stop") === "after-active";
        if (url.searchParams.get("stop") !== "1" && !afterActive) {
          if (round.job.status === "running") reject(409, "round_running", copy.stillRunning);
          await deleteRound(bucket!, ownerId, round.job.id);
          return reply(200, { ok: true });
        }
        let current = round;
        for (let attempt = 0; current.job.status === "running" && attempt < 3; attempt++) {
          const active = current.job.privateAsks.some(ask => ask.outcome === "running") || current.job.turns.some(turn => turn.outcome === "running");
          const stopped: TeammateRoundJob = { ...current.job, ...(afterActive ? { stopAfterActive: true } : {}),
            status: afterActive && active ? "running" : "stopped", updatedAt: new Date(now()).toISOString() };
          if (await writeRound(bucket!, ownerId, stopped, current.etag) !== null) {
            // The task still running is cancelled for the owner; its held credits are released by the task's own rules.
            const running = [...stopped.privateAsks].reverse().find(ask => ask.outcome === "running") || stopped.turns.find(turn => turn.outcome === "running");
            if (running && !afterActive) await cancel(env, ownerId, running.jobId).catch(() => console.warn("[teammate-round] cancel_failed", { roundId: stopped.id }));
            return reply(200, { round: publicRound(stopped) });
          }
          current = await stored();
        }
        if (afterActive && current.job.status === "running" && !current.job.stopAfterActive) reject(409, "round_running", copy.stillRunning);
        return reply(200, { round: publicRound(current.job) });
      }

      const raw = await request.text();
      if (raw.length > SUBMIT_MAX_BYTES) reject(413, "round_too_large", copy.tooLarge);
      let body: { round?: Record<string, unknown>; images?: unknown };
      try { body = JSON.parse(raw); } catch { reject(400, "invalid_round", copy.badRequest); }
      const input = body!.round;
      if (!input || typeof input !== "object" || SERVER_FIELDS.some(field => field in input)) reject(400, "invalid_round", copy.badRequest);
      const at = new Date(now()).toISOString();
      const job = { ...input, version: 1, id: newId(), status: "running", createdAt: at, updatedAt: at, turns: [], privateAsks: [], events: [] } as unknown as TeammateRoundJob;
      const resolved = await resolveStudyImageDrafts([{ role: "user", content: body!.images ?? [] }], ownerId, client, env) as Array<{ content: unknown }>;
      const images = resolved[0].content;
      if (!validRoundJob(job) || !freshRound(job) || !validRoundImages(images, TEAMMATE_IMAGES_MAX) || images.length !== (job.images || 0)) reject(400, "invalid_round", copy.badRequest);
      if (JSON.stringify(job).length > ROUND_JOB_MAX_BYTES) reject(413, "round_too_large", copy.tooLarge);
      const existing = (await Promise.all((await listRoundIds(bucket!, ownerId)).slice(0, ROUNDS_PER_ACCOUNT + 1).map(roundId => readRound(bucket!, ownerId, roundId))))
        .filter((round): round is NonNullable<typeof round> => Boolean(round) && !roundJobExpired(round!.job, now())).map(round => round.job);
      if (existing.length >= ROUNDS_PER_ACCOUNT) reject(429, "too_many_rounds", copy.tooMany);
      const running = existing.filter(round => round.status === "running");
      if (running.some(round => round.sessionId === job.sessionId)) reject(409, "round_already_running", copy.alreadyRunning);
      if (running.length >= RUNNING_ROUNDS_PER_ACCOUNT) reject(429, "too_many_rounds", copy.tooMany);
      if (images.length) await writeRoundImages(bucket!, ownerId, job.id, images);
      // The first turn's task is created first, then the round that names it: a stored round never names a task that
      // does not exist. Should storing the round fail after all, that task is cancelled (its held credits released).
      const first = await submitFirst(env, user, job, images as unknown[]).catch(() => null);
      try { await writeRound(bucket!, ownerId, first || job); }
      catch (error) {
        if (first) await cancel(env, ownerId, first.turns[0].jobId).catch(() => console.warn("[teammate-round] cancel_failed", { roundId: job.id }));
        throw error;
      }
      await indexRound(bucket!, ownerId, job.id);
      await env.STUDY_JOBS!.send({ family: "teammate_round", ownerId, roundId: job.id });
      // Timing only: the queue's first step logs its own start against createdAt ("[teammate-round] step_start").
      console.info("[teammate-round] submitted", { roundId: job.id, firstTask: Boolean(first), speakers: job.round.selected.length, images: images.length, handleMs: now() - received });
      return reply(202, { round: summary(job) });
    } catch (error) { return featureErrorResponse(error); }
  };
}

export const handleTeammateRoundRequest = createTeammateRoundHandler();
