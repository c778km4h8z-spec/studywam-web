import { lessonText, type LessonMessage, type TeammateClassroom, type TeammateMessage, type TeammateSpeaker } from "./teammates.ts";
import { parseMateState, type MateStateUpdate } from "./mateState.ts";
import { validRoundJob, ROUND_JOB_MAX_BYTES, type TeammateRoundJob } from "./teammateRoundJob.ts";

/** Bringing a round the server ran back into the browser's own copy (docs/MULTIPLAYER_PLAN.md, B4): its replies go into
 * the conversation, its state blocks into the roster, its private asks into the pairs' conversations. Each result is
 * merged once (by the ids in `merged`), in the order it happened, so merging again after more of the round has run, or
 * after a reload, adds only what is new. */

export type RoundStateWrite = { speaker: TeammateSpeaker; update: MateStateUpdate; groupId?: string };
export type RoundPairWrite = { from: TeammateSpeaker; to: TeammateSpeaker; messages: TeammateMessage[] };
export type RoundMerge = {
  /** The conversation with the new replies, or null when nothing changes (or the conversation was started over). */
  room: TeammateClassroom | null;
  /** In the order to apply them to the roster. */
  states: RoundStateWrite[];
  pairs: RoundPairWrite[];
  /** Every result merged so far (the previous ones included). */
  merged: string[];
  /** The conversation was started over (or replaced) while the round ran: nothing from it belongs there any more. */
  stale: boolean;
};

export function mergeRound(room: TeammateClassroom | null, job: TeammateRoundJob, merged: readonly string[]): RoundMerge {
  const done = new Set(merged);
  if (!room || room.epoch !== job.room.epoch || !room.messages.some(message => message.id === job.userMessageId)) {
    return { room: null, states: [], pairs: [], merged: [...done], stale: true };
  }
  const present = new Set(room.messages.map(message => message.id));
  const added: TeammateMessage[] = [], states: RoundStateWrite[] = [], pairs: RoundPairWrite[] = [];
  let calls = 0;
  const state = (speaker: TeammateSpeaker, raw: string | undefined, groupId?: string) => {
    const update = raw ? parseMateState(raw) : null;
    if (update) states.push({ speaker, update, ...(groupId ? { groupId } : {}) });
  };
  job.turns.forEach((turn, index) => {
    if (turn.outcome === "spoke" || turn.outcome === "passed") {
      if (!done.has(turn.replyMessageId)) {
        done.add(turn.replyMessageId); calls++;
        if (turn.outcome === "spoke" && !present.has(turn.replyMessageId)) added.push({ id: turn.replyMessageId, role: "assistant", speaker: turn.speaker, text: turn.text!, at: turn.at,
          ...(turn.sentTo ? { sentTo: turn.sentTo } : {}), ...(turn.replyFrom ? { replyFrom: turn.replyFrom } : {}) });
        state(turn.speaker, turn.state, job.groupId);
      }
    }
    for (const ask of job.privateAsks) {
      if (ask.turn !== index || ask.outcome !== "answered" || done.has(ask.replyMessageId)) continue;
      done.add(ask.replyMessageId);
      pairs.push({ from: ask.from, to: ask.to, messages: [
        { id: ask.askMessageId, role: "user", text: ask.question, at: ask.at, authored: false, from: ask.from },
        { id: ask.replyMessageId, role: "assistant", speaker: ask.to, text: ask.answer!, at: ask.at }] });
      state(ask.to, ask.state);
    }
  });
  const next = added.length || calls ? { ...room, revision: room.revision + 1, calls: room.calls + calls, messages: [...room.messages, ...added] } : null;
  return { room: next, states, pairs, merged: [...done], stale: false };
}

/** A pair's conversation with the messages of a private ask, unless they are already there. */
export function mergePair(room: TeammateClassroom, write: RoundPairWrite): TeammateClassroom | null {
  const present = new Set(room.messages.map(message => message.id));
  const added = write.messages.filter(message => !present.has(message.id));
  return added.length ? { ...room, revision: room.revision + 1, calls: room.calls + 1, messages: [...room.messages, ...added] } : null;
}

/** The lesson as a round needs it: only what the request reads from each message (its id, role, text and whether it is
 * complete), so a round does not carry the pictures and structured parts of the solve page's messages. */
export function roundLesson(lesson: readonly LessonMessage[]): LessonMessage[] {
  return lesson.map(message => ({ ...(message.id ? { id: message.id } : {}), ...(message.role ? { role: message.role } : {}), text: lessonText(message),
    ...(message.generationStatus === "incomplete" ? { generationStatus: "incomplete" } : {}) }));
}

/** Whether a submission is one the server accepts (checked before sending it, so a round that does not fit — a very long
 * lesson, an oversized conversation — simply runs in the browser instead). */
export function roundFits(submission: Omit<TeammateRoundJob, "version" | "id" | "status" | "createdAt" | "updatedAt" | "turns" | "privateAsks" | "events" | "error">): boolean {
  const at = new Date(0).toISOString();
  const job = { ...submission, version: 1, id: "00000000-0000-4000-8000-000000000000", status: "running", createdAt: at, updatedAt: at, turns: [], privateAsks: [], events: [] };
  return validRoundJob(job) && JSON.stringify(job).length <= ROUND_JOB_MAX_BYTES;
}
