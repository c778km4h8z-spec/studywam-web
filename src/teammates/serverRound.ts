import { referencePreparedStudyImages, sameOwnerSession, forgetStudyDrafts } from "../images/studyImagePreupload.ts";
import { fetchWithAuthRetry, type AuthSessionGetter } from "../auth/sessionRequest.ts";
import { getLocale } from "../i18n/locale.ts";
import { ACCOUNT_LOCAL_STORAGE_KEYS, readAccountStorageValue, removeAccountStorageValue, writeAccountStorageValue } from "../account/localAccountStorage.ts";
import { readHistorySessionRaw, updateTeammateClassroom } from "../localStudyStorage.ts";
import { validRoundJob, ROUND_JOB_TTL_MS, type TeammateRoundJob } from "../../shared/teammateRoundJob.ts";
import { mergePair, mergeRound } from "../../shared/teammateRoundMerge.ts";
import { applyRosterState, pairTarget } from "../../shared/teammateRoster.ts";
import { validClassroom, type TeammateClassroom } from "../../shared/teammates.ts";
import { ensureTeammateConversation } from "./teammateConversation.ts";
import { noteRoundStream } from "./serverRoundStream.ts";
import { readRoster, saveRoster } from "./rosterStorage.ts";

/** The browser's side of rounds the server runs (docs/MULTIPLAYER_PLAN.md, B4): handing a round over, reading how far it
 * got, and merging its results into the local conversation, roster and private conversations. Which rounds this browser
 * handed over (and what of them is merged) is kept per account, so the chat can pick a round up again after a reload or
 * after the learner was away. */

export type RoundAuth = { accessToken: string; getSession?: AuthSessionGetter; signal?: AbortSignal };
export type RoundSubmission = Omit<TeammateRoundJob, "version" | "id" | "status" | "createdAt" | "updatedAt" | "turns" | "privateAsks" | "events" | "error" | "stopAfterActive">;
type RoundRecord = { roundId: string; sessionId: string; merged: string[]; at: number };

/** The server cannot take the round (not deployed there, unavailable, or the round does not fit): run it in the browser. */
export class ServerRoundUnavailable extends Error {}
const ENDPOINT = "/api/teammate-rounds";

function readRecords(ownerId: string): RoundRecord[] {
  try {
    const value = JSON.parse(readAccountStorageValue(ownerId, ACCOUNT_LOCAL_STORAGE_KEYS.teammateServerRounds) || "[]");
    return Array.isArray(value) ? value.filter((item): item is RoundRecord => Boolean(item) && typeof item.roundId === "string" && typeof item.sessionId === "string"
      && Array.isArray(item.merged) && typeof item.at === "number" && Date.now() - item.at < ROUND_JOB_TTL_MS) : [];
  } catch { return []; }
}
function writeRecords(ownerId: string, records: readonly RoundRecord[]) {
  try {
    if (records.length) writeAccountStorageValue(ownerId, ACCOUNT_LOCAL_STORAGE_KEYS.teammateServerRounds, JSON.stringify(records));
    else removeAccountStorageValue(ownerId, ACCOUNT_LOCAL_STORAGE_KEYS.teammateServerRounds);
  } catch { /* best-effort */ }
}
export const serverRoundFor = (ownerId: string, sessionId: string) => readRecords(ownerId).find(record => record.sessionId === sessionId);
export const serverRounds = (ownerId: string) => readRecords(ownerId);
function remember(ownerId: string, record: RoundRecord) {
  writeRecords(ownerId, [...readRecords(ownerId).filter(item => item.roundId !== record.roundId), record]);
}
export function forgetServerRound(ownerId: string, roundId: string) {
  writeRecords(ownerId, readRecords(ownerId).filter(item => item.roundId !== roundId));
}

async function call(path: string, init: { method: string; headers?: Record<string, string>; body?: string }, auth: RoundAuth) {
  const response = await fetchWithAuthRetry(path, { accessToken: auth.accessToken, getSession: auth.getSession, signal: auth.signal, ...init });
  const data = await response.json().catch(() => null) as Record<string, any> | null;
  return { response, data };
}
const failure = (status: number, data: Record<string, any> | null) => Object.assign(new Error(typeof data?.error === "string" ? data.error : ""), { status, reason: data?.reason });

/** Hands the round to the server; returns its id. */
export async function submitServerRound(ownerId: string, submission: RoundSubmission, images: readonly unknown[], auth: RoundAuth): Promise<string> {
  const prepared = await referencePreparedStudyImages([{ role: "user", content: images }], auth) as Array<{ content: unknown[] }>;
  const transportImages = prepared[0].content;
  let result;
  try {
    result = await call(ENDPOINT, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ round: submission, images: transportImages }) }, { ...auth, getSession: sameOwnerSession(ownerId, auth.getSession) });
  } catch (cause) {
    if (auth.signal?.aborted) throw cause;
    throw new ServerRoundUnavailable("teammate_round_unreachable");
  }
  const { response, data } = result;
  if (typeof data?.reason === "string" && data.reason.startsWith("study_draft_")) {
    if (["study_draft_expired", "study_draft_missing", "study_draft_conflict"].includes(data.reason)) forgetStudyDrafts(ownerId);
    throw failure(response.status, data);
  }
  // Not there (an older deployment), down, malformed for this server version or too large: the browser runs it.
  if ([400, 404, 405, 413, 503].includes(response.status) || response.status >= 500) throw new ServerRoundUnavailable(String(data?.reason || response.status));
  if (!response.ok || typeof data?.round?.id !== "string") throw failure(response.status, data);
  remember(ownerId, { roundId: data.round.id, sessionId: submission.sessionId, merged: [], at: Date.now() });
  return data.round.id;
}
/** The round as the server has it; null when it is gone (finished long ago, or never existed there). */
export async function fetchServerRound(roundId: string, auth: RoundAuth): Promise<TeammateRoundJob | null> {
  const { response, data } = await call(`${ENDPOINT}?id=${encodeURIComponent(roundId)}`, { method: "GET" }, auth);
  if (response.status === 404) return null;
  if (!response.ok || !validRoundJob(data?.round)) throw failure(response.status, data);
  noteRoundStream(roundId, data!.stream === true);
  return data!.round;
}
export async function stopServerRound(roundId: string, auth: RoundAuth, afterActive = false): Promise<TeammateRoundJob | null> {
  const { response, data } = await call(`${ENDPOINT}?id=${encodeURIComponent(roundId)}&stop=${afterActive ? "after-active" : "1"}`, { method: "DELETE" }, auth);
  if (response.status === 404) return null;
  if (!response.ok || !validRoundJob(data?.round)) throw failure(response.status, data);
  return data!.round;
}
async function discardServerRound(roundId: string, auth: RoundAuth) {
  const { response } = await call(`${ENDPOINT}?id=${encodeURIComponent(roundId)}`, { method: "DELETE" }, auth);
  if (!response.ok && response.status !== 404) throw new Error("teammate_round_discard_failed");
}

/** Merges what is new in the round; when the round is over and fully merged, the server's copy and the record go. */
export async function mergeServerRound(ownerId: string, job: TeammateRoundJob, auth: RoundAuth, options: { remember?: boolean } = {}): Promise<TeammateClassroom | null> {
  const record = readRecords(ownerId).find(item => item.roundId === job.id) || { roundId: job.id, sessionId: job.sessionId, merged: [], at: Date.now() };
  const session = await readHistorySessionRaw(ownerId, job.sessionId);
  const current = validClassroom(session?.teammates) ? session!.teammates as TeammateClassroom : null;
  const merge = mergeRound(current, job, record.merged);
  let room = current;
  const over = job.status !== "running";
  if (!merge.stale) {
    if (merge.room) room = await updateTeammateClassroom(ownerId, job.sessionId, current, () => merge.room);
    // Recorded as merged as soon as the conversation has it, so a later merge never applies a state block twice.
    if (!over) remember(ownerId, { ...record, merged: merge.merged });
    if (merge.states.length) {
      try { saveRoster(ownerId, merge.states.reduce((roster, write) => applyRosterState(roster, write.speaker, write.update, write.groupId, options), readRoster(ownerId))); }
      catch { /* state is best-effort, as in the browser's own rounds */ }
    }
    for (const write of merge.pairs) {
      try {
        const { sessionId, room: pair } = await ensureTeammateConversation(ownerId, pairTarget(write.from, write.to),
          `${job.names[write.from] || write.from} ↔ ${job.names[write.to] || write.to}`);
        const next = pair.pending ? null : mergePair(pair, write);
        if (next) await updateTeammateClassroom(ownerId, sessionId, pair, () => next);
      } catch { /* the private conversation is a copy for reading; the main chat already has the relay */ }
    }
  }
  if (over) {
    forgetServerRound(ownerId, job.id);
    await discardServerRound(job.id, auth).catch(() => undefined);
  }
  return merge.stale ? current : room;
}

/** Rounds handed over from this browser that are still open: merges each one (e.g. when the teammates page opens). */
export async function syncServerRounds(ownerId: string, auth: RoundAuth, options: { remember?: boolean } = {}): Promise<void> {
  for (const record of readRecords(ownerId)) {
    try {
      const job = await fetchServerRound(record.roundId, auth);
      if (job) await mergeServerRound(ownerId, job, auth, options); else forgetServerRound(ownerId, record.roundId);
    } catch { /* next time */ }
  }
}

export const submissionLocale = () => getLocale();
