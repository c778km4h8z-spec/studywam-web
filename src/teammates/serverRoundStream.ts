import { streamStudyJobReply, type StudyJobStreamDeps } from "../ai/studyJobReplyStream.ts";
import { restoreLiveDiagramMarkers } from "../../shared/diagramMessage.ts";
import { splitMateState } from "../../shared/mateState.ts";
import type { TeammateRoundJob } from "../../shared/teammateRoundJob.ts";
import type { RoundAuth } from "./serverRound.ts";

/** Rounds whose server streams their replies (STUDY_TEAMMATE_STREAM_ENABLED, default off), as its last read said. */
const streaming = new Map<string, boolean>();
export function noteRoundStream(roundId: string, on: boolean) {
  if (on) streaming.set(roundId, true); else streaming.delete(roundId);
}
export const roundStreams = (roundId: string) => streaming.get(roundId) === true;

/** The turn speaking right now (its reply task is the one to stream). */
export function runningTurn(job: TeammateRoundJob): { jobId: string; speaker: string } | null {
  if (job.status !== "running") return null;
  const turn = job.turns.at(-1);
  return turn?.outcome === "running" ? { jobId: turn.jobId, speaker: turn.speaker } : null;
}

/** Streams one turn's reply as it is written (the turn is recorded before its task is submitted, so a stream opened that
 * early tries again). `onText` gets the visible preview so far, the hidden state block left out as in the browser-run
 * round. The finished reply still comes with the round itself; any failure only ends the preview. */
export const streamServerTurn = (jobId: string, auth: RoundAuth, onText: (text: string) => void, deps?: StudyJobStreamDeps) =>
  streamStudyJobReply(jobId, auth, reply => onText(splitMateState(restoreLiveDiagramMarkers(reply.displayText, reply.diagrams)).text), deps);
