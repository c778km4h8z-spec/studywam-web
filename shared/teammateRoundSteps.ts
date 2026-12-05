import { emptyClassroom, teammateAnswerWithDiagrams, teammateInput, type TeammateClassroom, type TeammateMessage, type TeammateSpeaker } from "./teammates.ts";
import { applyRosterState, pairTarget } from "./teammateRoster.ts";
import { parseMateState, splitMateState, type MateStateUpdate } from "./mateState.ts";
import { createTeachingReplyProjector } from "./teachingReply.ts";
import { storedSearchStatus } from "./webSearch.ts";
import { afterReply, endTurn, learnerNamed, mayGoOnline, privateAnswered, privateRecipient, recordPass, recordState, roundDone, searched,
  teacherJoinsUninvited, turnFlags, type RoundEvent } from "./teammateRound.ts";
import { privateAskExtra, speakerExtra } from "./teammateRequest.ts";
import type { RoundJobEvent, RoundPrivateAsk, RoundTurn, TeammateRoundJob } from "./teammateRoundJob.ts";

/** The server's side of a round (docs/MULTIPLAYER_PLAN.md, B3), as pure steps over the stored round: what to ask next,
 * the request for it, and how its finished reply changes the round. The same rules as the browser
 * (shared/teammateRound.ts, shared/teammateRequest.ts); the runner only adds storage, the reply task and the queue.
 *
 * One step is one reply task. A turn is recorded as running (with its task id) before the task is submitted, and every
 * step is rebuilt from the stored round alone, so a retried step reconnects to the same task with the same request. */

export type RoundIds = { messageId: () => string; jobId: () => string; now: () => string };
/** A finished reply task, as its status reports it. */
export type ReplyResponse = { statusCode: number; body: string };
export type RoundStep =
  | { kind: "idle" }
  | { kind: "reply"; turn: number; speaker: TeammateSpeaker; jobId: string; input: string; webSearch: boolean; images: boolean }
  | { kind: "ask"; ask: number; speaker: TeammateSpeaker; jobId: string; input: string };

const nameFor = (job: TeammateRoundJob) => (id: string) => job.names[id] || (id === "teacher" ? job.teacher.name : id);
const speakerContext = (job: TeammateRoundJob) => ({ roster: job.roster, ids: job.round.ids, groupsAllowed: job.groupsAllowed, teacher: job.teacher,
  groupId: job.groupId, name: nameFor(job) });

/** The conversation as it stands after the first `turns` turns of the round: what was submitted plus the replies. */
export function roundMessages(job: TeammateRoundJob, turns = job.turns.length): TeammateMessage[] {
  const replies = job.turns.slice(0, turns).flatMap((turn): TeammateMessage[] => turn.outcome === "spoke" ? [{ id: turn.replyMessageId, role: "assistant",
    speaker: turn.speaker, text: turn.text!, at: turn.at, ...(turn.sentTo ? { sentTo: turn.sentTo } : {}), ...(turn.replyFrom ? { replyFrom: turn.replyFrom } : {}) }] : []);
  return [...job.room.messages, ...replies];
}
const lastId = (messages: readonly TeammateMessage[]) => messages.at(-1)?.id || "";

/** The frozen request of turn `index` (rebuilt identically on every retry). */
export function turnInput(job: TeammateRoundJob, index: number): string {
  const speaker = job.round.selected[index], messages = roundMessages(job, index);
  const { askedBy, ...flags } = turnFlags(job.round);
  const extra = { ...speakerExtra(speakerContext(job), speaker, messages, askedBy), ...(job.archive ? { archive: job.archive } : {}), ...flags,
    ...(job.images ? { images: job.images } : {}) };
  const room: TeammateClassroom = { ...job.room, messages };
  return teammateInput(job.problem, job.lesson, room, job.question, job.round.mode === "message" ? job.quote : undefined, speaker, extra);
}
/** The private ask's request: the one asked answers in the two participants' own conversation. */
export function askInput(job: TeammateRoundJob, ask: RoundPrivateAsk): string {
  const pair = job.pairs?.[pairTarget(ask.from, ask.to)];
  if (!pair) throw new Error("round_pair_missing");
  return teammateInput(job.problem, [], pair, ask.question, undefined, ask.to, privateAskExtra(job.roster, job.teacher, ask.from, ask.to, nameFor(job)));
}

/** What the runner does next. Starting a turn or a private ask records it as running first (the returned round is what
 * must be stored before the task is submitted). */
export function nextStep(job: TeammateRoundJob, ids: RoundIds): { job: TeammateRoundJob; step: RoundStep } {
  if (job.status !== "running") return { job, step: { kind: "idle" } };
  const index = job.round.index, last = job.turns.at(-1), ask = job.privateAsks.at(-1);
  if (ask?.outcome === "running") {
    return { job, step: { kind: "ask", ask: job.privateAsks.length - 1, speaker: ask.to, jobId: ask.jobId, input: askInput(job, ask) } };
  }
  if (job.turns.length === index + 1 && last?.outcome === "running") return { job, step: replyStep(job, index, last) };
  if (job.turns.length !== index) return { job: fail(job, ids, "round_state_invalid"), step: { kind: "idle" } };
  if (roundDone(job.round)) return { job: { ...job, status: "done", updatedAt: ids.now() }, step: { kind: "idle" } };
  const speaker = job.round.selected[index], replyMessageId = ids.messageId(), at = ids.now();
  const turn: RoundTurn = { speaker, replyMessageId, generationKey: `teammate:${job.room.epoch}:${replyMessageId}`, jobId: ids.jobId(), at, outcome: "running" };
  const events: RoundJobEvent[] = teacherJoinsUninvited(job.round) ? [...job.events, { kind: "teacherJoined", after: lastId(roundMessages(job)) }] : job.events;
  const started = { ...job, turns: [...job.turns, turn], events, updatedAt: at };
  return { job: started, step: replyStep(started, index, turn) };
}
function replyStep(job: TeammateRoundJob, index: number, turn: RoundTurn): RoundStep {
  // The learner message's pictures go with every reply to it (not with a private ask).
  return { kind: "reply", turn: index, speaker: turn.speaker, jobId: turn.jobId, input: turnInput(job, index), webSearch: mayGoOnline(job.round), images: Boolean(job.images) };
}

/** The request body for a reply task: the same fields the browser sends (askClaude → buildStudyTurnBody, durable). */
export function replyTaskBody(job: TeammateRoundJob, step: Extract<RoundStep, { kind: "reply" | "ask" }>, images: readonly unknown[] = []): Record<string, unknown> {
  const content = images.length ? [...images, { type: "text", text: step.input }] : step.input;
  return { subject: job.subject, mode: "chat", messages: [{ role: "user", content }], modelKey: "default", thinking: false,
    ...(step.kind === "reply" && step.webSearch ? { webSearch: true } : {}), teammate: { version: 1, id: step.speaker },
    durable: true, recoveryProtocol: 1, jobId: step.jobId };
}

type ReadReply = { ok: true; answer: string; stateJson: string | null; update: MateStateUpdate | null; searched: boolean } | { ok: false; reason: string };
const REASON = /^[a-z][a-z0-9_]{0,63}$/;
/** A finished task's reply as the browser stores it: the visible answer with its diagrams, and the hidden state block. */
export function readReply(response: ReplyResponse, input: string): ReadReply {
  let data: Record<string, unknown>;
  try { data = JSON.parse(response.body); } catch { return { ok: false, reason: "study_job_invalid" }; }
  if (!data || typeof data !== "object") return { ok: false, reason: "study_job_invalid" };
  if (response.statusCode !== 200) return { ok: false, reason: typeof data.reason === "string" && REASON.test(data.reason) ? data.reason : "ai_provider_error" };
  const text = typeof data.text === "string" ? data.text.trim() : (Array.isArray(data.content) ? data.content : [])
    .map((block: { type?: string; text?: string }) => block?.type === "text" ? block.text : "").filter(Boolean).join("\n").trim();
  if (!text) return { ok: false, reason: "empty_ai_response" };
  const reply = createTeachingReplyProjector({ student: input, evaluation: false }).finish(text);
  const split = splitMateState(reply.displayText);
  const answer = teammateAnswerWithDiagrams(split.text, reply.diagrams);
  if (!answer.trim() && !split.json) return { ok: false, reason: "empty_ai_response" };
  return { ok: true, answer: answer.trim() ? answer : "", stateJson: split.json, update: parseMateState(split.json), searched: storedSearchStatus(data) !== undefined };
}

function fail(job: TeammateRoundJob, ids: RoundIds, error: string): TeammateRoundJob {
  return { ...job, status: "failed", error, updatedAt: ids.now() };
}
const withEvents = (job: TeammateRoundJob, events: readonly RoundEvent[], after: string): RoundJobEvent[] => [...job.events, ...events.map(event => ({ ...event, after }))];

/** Turn `index`'s task finished: store its reply (or its silence), apply its state block and move the round on, or start
 * the private ask its speaker decided on. */
export function finishTurn(job: TeammateRoundJob, index: number, response: ReplyResponse, ids: RoundIds): TeammateRoundJob {
  const turn = job.turns[index];
  if (!turn || turn.outcome !== "running" || job.round.index !== index) return job;
  const input = turnInput(job, index), read = readReply(response, input), at = ids.now();
  const failed = (reason: string) => fail({ ...job, turns: job.turns.map((item, at) => at === index ? { ...item, outcome: "failed" as const } : item) }, ids, reason);
  if (!read.ok) return failed(read.reason);
  const flags = turnFlags(job.round), before = roundMessages(job, index), name = nameFor(job);
  let round = job.round;
  if (read.searched) round = searched(round);
  let stored: RoundTurn;
  if (!read.answer) {
    // A speaker allowed to stay silent in a group round said nothing: the round goes on without a message from it.
    if (!read.update?.pass || !flags.mayPass) return failed("empty_ai_response");
    round = recordPass(round, turn.speaker);
    stored = { ...turn, outcome: "passed", ...(read.stateJson ? { state: read.stateJson } : {}) };
  } else {
    const requested = (to: TeammateSpeaker) => learnerNamed(job.question, to, name);
    const sentTo = privateRecipient(round, { speaker: turn.speaker, update: read.update, before, resumedRelay: false, requested,
      known: to => job.roster.members.some(member => member.id === to) });
    const replyFrom = job.round.answers[index]?.id;
    stored = { ...turn, outcome: "spoke", text: read.answer, at, ...(read.stateJson ? { state: read.stateJson } : {}),
      ...(sentTo && sentTo !== turn.speaker ? { sentTo } : {}), ...(replyFrom && replyFrom !== turn.speaker ? { replyFrom } : {}) };
  }
  round = recordState(round, turn.speaker, read.update);
  const roster = applyRosterState(job.roster, turn.speaker, read.update, job.groupId);
  let next: TeammateRoundJob = { ...job, roster, round, turns: job.turns.map((item, at) => at === index ? stored : item), updatedAt: at };
  const messages = roundMessages(next);
  const replied = afterReply(next.round, { speaker: turn.speaker, update: read.update, messages, resumedRelay: false,
    requested: to => learnerNamed(job.question, to, name) });
  next = { ...next, round: replied.state, events: withEvents(next, replied.events, lastId(messages)) };
  if (replied.privateAsk) {
    const { from, to, text } = replied.privateAsk, key = pairTarget(from, to);
    const pairs = { ...next.pairs, [key]: next.pairs?.[key] || emptyClassroom() };
    const askMessageId = ids.messageId(), replyMessageId = ids.messageId();
    const ask: RoundPrivateAsk = { turn: index, from, to, question: text.trim().slice(0, 2000), at, askMessageId, replyMessageId,
      generationKey: `teammate:${pairs[key].epoch}:${replyMessageId}`, jobId: ids.jobId(), outcome: "running" };
    return { ...next, pairs, privateAsks: [...next.privateAsks, ask] };
  }
  const ended = endTurn(next.round, messages);
  return { ...next, round: ended.state, events: withEvents(next, ended.events, lastId(messages)) };
}

/** The private ask's task finished: the pair's conversation gets the question and the answer, the speaker who asked
 * speaks again with it, and the turn ends. A failed ask fails the round, as in the browser. */
export function finishAsk(job: TeammateRoundJob, askIndex: number, response: ReplyResponse, ids: RoundIds): TeammateRoundJob {
  const ask = job.privateAsks[askIndex];
  if (!ask || ask.outcome !== "running" || askIndex !== job.privateAsks.length - 1) return job;
  const read = readReply(response, askInput(job, ask)), at = ids.now();
  const failed = (reason: string) => fail({ ...job, privateAsks: job.privateAsks.map((item, index) => index === askIndex ? { ...item, outcome: "failed" as const } : item) }, ids, reason);
  if (!read.ok) return failed(read.reason);
  if (!read.answer) return failed("empty_ai_response");
  const key = pairTarget(ask.from, ask.to), pair = job.pairs![key];
  const pairRoom: TeammateClassroom = { ...pair, revision: pair.revision + 1, calls: pair.calls + 1, messages: [...pair.messages,
    { id: ask.askMessageId, role: "user", text: ask.question, at: ask.at, authored: false, from: ask.from },
    { id: ask.replyMessageId, role: "assistant", speaker: ask.to, text: read.answer, at }] };
  const answered: RoundPrivateAsk = { ...ask, outcome: "answered", answer: read.answer, ...(read.stateJson ? { state: read.stateJson } : {}) };
  const roster = applyRosterState(job.roster, ask.to, read.update);
  let round = privateAnswered(job.round, ask.from, ask.to, read.answer);
  const messages = roundMessages(job);
  const ended = endTurn(round, messages);
  round = ended.state;
  return { ...job, roster, round, pairs: { ...job.pairs, [key]: pairRoom }, privateAsks: job.privateAsks.map((item, index) => index === askIndex ? answered : item),
    events: withEvents(job, ended.events, lastId(messages)), updatedAt: at };
}
