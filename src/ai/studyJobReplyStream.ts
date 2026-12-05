import { readStudyApiStream } from "./studyApi.ts";
import { createTeachingReplyProjector, type TeachingReplySnapshot } from "../../shared/teachingReply.ts";
import type { AuthSessionGetter } from "../auth/sessionRequest.ts";

/** A task submitted by the server (a teammate round's turn) may be streamed before it exists: try again for a few seconds. */
export const JOB_STREAM_RETRY_MS = 400;
export const JOB_STREAM_ATTEMPTS = 15;
export type StudyJobStreamDeps = { read?: typeof readStudyApiStream; pause?: (ms: number, signal?: AbortSignal) => Promise<void> };
const wait = (ms: number, signal?: AbortSignal) => new Promise<void>((resolve, reject) => {
  if (signal?.aborted) { reject(signal.reason); return; }
  const timer = setTimeout(() => { signal?.removeEventListener("abort", abort); resolve(); }, ms);
  const abort = () => { clearTimeout(timer); reject(signal?.reason); };
  signal?.addEventListener("abort", abort, { once: true });
});

/** Streams a durable reply task by id (/api/study-reply-stream): the first connection to a queued stream task runs it
 * (the home page's direct stream), a later one replays and follows its saved progress. `onReply` gets the projected reply
 * so far. Closing the connection never stops the task. Any failure only ends the stream (resolves). */
export async function streamStudyJobReply(jobId: string, auth: { accessToken: string; getSession?: AuthSessionGetter; signal?: AbortSignal },
  onReply: (reply: TeachingReplySnapshot) => void, deps: StudyJobStreamDeps = {}): Promise<void> {
  const read = deps.read ?? readStudyApiStream, pause = deps.pause ?? wait;
  for (let attempt = 1; ; attempt++) {
    const projector = createTeachingReplyProjector({ student: "", evaluation: false });
    try {
      await read(`/api/study-reply-stream?jobId=${encodeURIComponent(jobId)}`, auth.accessToken, {
        getSession: auth.getSession, signal: auth.signal, expectedJobId: jobId, onDelta: delta => onReply(projector.push(delta)),
      }, { method: "GET" });
      return;
    } catch (cause) {
      if (auth.signal?.aborted) return;
      if ((cause as { status?: number })?.status !== 404 || attempt >= JOB_STREAM_ATTEMPTS) return;
      try { await pause(JOB_STREAM_RETRY_MS, auth.signal); } catch { return; }
    }
  }
}
