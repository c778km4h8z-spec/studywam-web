import { roundJobExpired } from "../../../shared/teammateRoundJob.ts";
import type { CloudflareEnv } from "../types.ts";
import { deleteRound, listIndexedRounds, readRound } from "./roundStore.ts";

/** Scheduled upkeep of the rounds the server runs (docs/MULTIPLAYER_PLAN.md, B5): a round nobody merged is removed a day
 * after its last change, an index entry whose round is gone (merged, or its account deleted) is dropped, and a running
 * round whose next step was lost (a dropped queue message, a restart) gets it queued again. */

/** A running round that has not changed for this long has lost its next step (one step waits at most 13 minutes). */
export const ROUND_MAINTENANCE_STALE_MS = 15 * 60_000;
/** Rounds checked per run; the rest wait for the next run ten minutes later. */
export const ROUND_MAINTENANCE_BATCH = 200;

export async function maintainTeammateRounds(env: Pick<CloudflareEnv, "R2_CONVERSATIONS" | "STUDY_JOBS">, now = new Date()) {
  const bucket = env.R2_CONVERSATIONS;
  const result = { checked: 0, removed: 0, requeued: 0 };
  if (!bucket) return result;
  for (const { ownerId, roundId } of await listIndexedRounds(bucket, ROUND_MAINTENANCE_BATCH)) {
    result.checked++;
    const stored = await readRound(bucket, ownerId, roundId);
    if (!stored || roundJobExpired(stored.job, now.getTime())) {
      await deleteRound(bucket, ownerId, roundId);
      result.removed++;
      continue;
    }
    if (stored.job.status === "running" && env.STUDY_JOBS && now.getTime() - Date.parse(stored.job.updatedAt) > ROUND_MAINTENANCE_STALE_MS) {
      await env.STUDY_JOBS.send({ family: "teammate_round", ownerId, roundId });
      result.requeued++;
    }
  }
  return result;
}
