import type { TeammateRoundJob } from "../../shared/teammateRoundJob.ts";

/** Live status of the round in progress (shown while it runs, never stored): who speaks in which order and what each is doing. */
export type LiveState = "waiting" | "thinking" | "recalling" | "reading" | "writing" | "done" | "passed";
/** passed: speakers who decided to stay silent this round. */
export type LiveRound = { order: readonly string[]; active: number; previewing: boolean; pictures: boolean; passed?: readonly string[];
  /** A speaker went to ask someone privately and is waiting for the answer. */
  asking?: { from: string; to: string };
  /** The active speaker is searching the learning memory (the teacher's, which classmates may read). */
  recalling?: boolean };

/** Before the active speaker: done. The active one reads the learner's pictures, then thinks, then writes once text streams in. */
export function liveStates(round: LiveRound): { id: string; state: LiveState }[] {
  return round.order.map((id, at) => ({ id, state: at < round.active ? (round.passed?.includes(id) ? "passed" : "done") : at > round.active ? "waiting"
    : round.previewing ? "writing" : round.recalling ? "recalling" : round.pictures ? "reading" : "thinking" }));
}

/** Small events placed in the conversation after a message, for this visit only. */
export type LiveEvent = { key: string; after: string; kind: "askedTeacher" | "teacherJoined" | "peerStart"; who?: string };

/** How often an open chat reads the progress of a round the server runs, when it has not changed for a while. */
export const SERVER_ROUND_POLL_MS = 2000;
/** Right after a change (the round submitted, a speaker started or finished) the next one usually follows within
 * seconds: read every half second, then back off so a long reply does not cost two reads a second throughout. */
export const SERVER_ROUND_FAST_POLL_MS = 500;
export const SERVER_ROUND_FAST_FOR_MS = 20_000;
export const SERVER_ROUND_MEDIUM_POLL_MS = 1000;
export const SERVER_ROUND_MEDIUM_FOR_MS = 60_000;
export function serverRoundPollMs(sinceChangeMs: number): number {
  return sinceChangeMs < SERVER_ROUND_FAST_FOR_MS ? SERVER_ROUND_FAST_POLL_MS
    : sinceChangeMs < SERVER_ROUND_MEDIUM_FOR_MS ? SERVER_ROUND_MEDIUM_POLL_MS : SERVER_ROUND_POLL_MS;
}
/** The live status of a round the server runs, from its stored state (no streaming preview: each reply appears whole). */
export function liveFromServerRound(job: TeammateRoundJob): LiveRound {
  const ask = job.privateAsks.at(-1), selected = job.round.selected;
  return { order: [...selected], active: Math.min(job.round.index, Math.max(0, selected.length - 1)), previewing: false,
    pictures: Boolean(job.images) && job.round.index === 0, passed: [...job.round.passed],
    ...(ask?.outcome === "running" ? { asking: { from: ask.from, to: ask.to } } : {}) };
}
/** Waits `ms`; while the page is hidden it waits until it is shown again (the server goes on either way). */
export function pauseWhileHidden(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    signal.throwIfAborted();
    const hidden = () => typeof document !== "undefined" && document.visibilityState === "hidden";
    const done = () => { clearTimeout(timer); signal.removeEventListener("abort", abort); if (typeof document !== "undefined") document.removeEventListener("visibilitychange", shown); resolve(); };
    const abort = () => { clearTimeout(timer); if (typeof document !== "undefined") document.removeEventListener("visibilitychange", shown); reject(signal.reason); };
    const shown = () => { if (!hidden()) done(); };
    const timer = setTimeout(() => { if (!hidden()) done(); }, ms);
    signal.addEventListener("abort", abort, { once: true });
    if (typeof document !== "undefined") document.addEventListener("visibilitychange", shown);
  });
}
