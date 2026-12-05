import test from "node:test";
import assert from "node:assert/strict";
import { askInput, finishAsk, finishTurn, nextStep, readReply, replyTaskBody, roundMessages, turnInput, type RoundStep } from "../shared/teammateRoundSteps.ts";
import { validRoundJob, type TeammateRoundJob } from "../shared/teammateRoundJob.ts";
import { pairTarget } from "../shared/teammateRoster.ts";
import { A, B, C, answer, refused, roundIds, roundJob } from "./support-teammate-round.ts";

type Reply = Extract<RoundStep, { kind: "reply" }>;
/** Starts the next step and returns it with the round as stored before its task is submitted. */
function start(job: TeammateRoundJob, ids = roundIds()) {
  const next = nextStep(job, ids);
  assert.equal(validRoundJob(next.job), true, "Every stored state is valid");
  return next;
}

test("A round runs every speaker in order and ends; each turn is recorded as running before its task", () => {
  const ids = roundIds();
  let job = roundJob({ ids: [A, B] });
  let { job: started, step } = start(job, ids);
  assert.equal(step.kind, "reply");
  assert.equal((step as Reply).speaker, A);
  assert.equal(started.turns[0].outcome, "running");
  assert.equal(started.turns[0].jobId, (step as Reply).jobId);
  assert.equal(started.turns[0].generationKey, `teammate:epoch-1:${started.turns[0].replyMessageId}`);
  // A retried step rebuilds the same request for the same task.
  const again = nextStep(started, ids);
  assert.equal(again.job, started);
  assert.deepEqual(again.step, step);
  job = finishTurn(started, 0, answer("Because 1 and 2 make 3."), ids);
  assert.equal(validRoundJob(job), true);
  assert.equal(job.turns[0].outcome, "spoke");
  assert.equal(job.round.index, 1);
  ({ job: started, step } = start(job, ids));
  assert.equal((step as Reply).speaker, B);
  assert.ok((step as Reply).input.includes("Because 1 and 2 make 3."), "The next speaker sees the earlier reply");
  job = finishTurn(started, 1, answer("Right, and you can check it by counting."), ids);
  const done = start(job, ids);
  assert.equal(done.step.kind, "idle");
  assert.equal(done.job.status, "done");
  assert.deepEqual(roundMessages(done.job).map(message => message.speaker || "learner"), ["learner", A, B]);
  assert.equal(nextStep(done.job, ids).step.kind, "idle");
});

test("The request is the browser's: same frozen input and the same task body fields", () => {
  const job = roundJob({ ids: [A, B], online: true }, value => { value.images = 1; value.quote = { messageId: "msg-u", text: "why" }; });
  const { job: started, step } = start(job);
  const reply = step as Reply;
  assert.equal(reply.input, turnInput(started, 0));
  assert.equal(reply.webSearch, true);
  assert.equal(reply.images, true);
  const body = replyTaskBody(started, reply, [{ type: "image", source: { type: "base64", media_type: "image/png", data: "AA==" } }]);
  assert.deepEqual(Object.keys(body).sort(), ["durable", "jobId", "messages", "mode", "modelKey", "recoveryProtocol", "subject", "teammate", "thinking", "webSearch"]);
  assert.equal(body.mode, "chat");
  assert.deepEqual(body.teammate, { version: 1, id: A });
  assert.equal((body.messages as { content: unknown[] }[])[0].content.length, 2, "Pictures first, then the text");
  const input = JSON.parse(reply.input);
  assert.equal(input.mayPass, true);
  assert.equal(input.learnerImages, 1);
  assert.ok(JSON.stringify(input).includes("why"), "The quote goes with a learner message");
});

test("readReply: the state block is taken out of the answer; a silent reply needs pass; failures keep only a code", () => {
  const read = readReply(answer("Good point.", { level: "unsure", remember: ["x"] }), "{}");
  assert.equal(read.ok && read.answer, "Good point.");
  assert.equal(read.ok && read.update?.level, "unsure");
  assert.deepEqual(readReply(refused(402, "token_usage_exhausted"), "{}"), { ok: false, reason: "token_usage_exhausted" });
  assert.deepEqual(readReply({ statusCode: 500, body: JSON.stringify({ reason: "Provider said: overloaded!" }) }, "{}"), { ok: false, reason: "ai_provider_error" });
  assert.deepEqual(readReply({ statusCode: 200, body: "{\"content\":[]}" }, "{}"), { ok: false, reason: "empty_ai_response" });
  assert.deepEqual(readReply({ statusCode: 200, body: "not json" }, "{}"), { ok: false, reason: "study_job_invalid" });
  const looked = readReply(answer("Looked it up.", undefined, { searchStatus: "searched" }), "{}");
  assert.equal(looked.ok && looked.searched, true);
});

test("A speaker may stay silent only where the round allows it; otherwise the round fails", () => {
  const ids = roundIds();
  let { job } = start(roundJob({ ids: [A, B, C] }), ids);
  job = finishTurn(job, 0, answer("", { pass: true }), ids);
  assert.equal(job.turns[0].outcome, "passed");
  assert.deepEqual(job.round.passed, [A]);
  ({ job } = start(job, ids));
  job = finishTurn(job, 1, answer("", { pass: true }), ids);
  ({ job } = start(job, ids));
  assert.equal(JSON.parse(turnInput(job, 2)).mayPass, undefined, "The last one must answer when nobody has");
  const failed = finishTurn(job, 2, answer("", { pass: true }), ids);
  assert.equal(failed.status, "failed");
  assert.equal(failed.error, "empty_ai_response");
  assert.equal(failed.turns[2].outcome, "failed");
});

test("A refused or failed task fails the round with its reason; a stale finish changes nothing", () => {
  const ids = roundIds();
  const { job } = start(roundJob(), ids);
  const failed = finishTurn(job, 0, refused(402, "token_usage_exhausted"), ids);
  assert.equal(failed.status, "failed");
  assert.equal(failed.error, "token_usage_exhausted");
  assert.equal(validRoundJob(failed), true);
  assert.equal(finishTurn(failed, 0, answer("late"), ids), failed, "Already finished");
  assert.equal(start(failed, ids).step.kind, "idle");
  const stopped = { ...job, status: "stopped" as const };
  assert.equal(nextStep(stopped, ids).step.kind, "idle");
});

test("State blocks update the roster for later speakers; a public @ puts the one asked next", () => {
  const ids = roundIds();
  let { job } = start(roundJob({ ids: [A, B, C] }), ids);
  job = finishTurn(job, 0, answer("Ben, how did you do it?", { level: "lost", learner: "", remember: ["asked Ben"], ask: { to: C, text: "how?" } }), ids);
  assert.deepEqual(job.roster.members.find(member => member.id === A)?.state?.memory, ["asked Ben"]);
  assert.deepEqual(job.round.selected, [A, B, C], "Cleo speaks later anyway");
  ({ job } = start(job, ids));
  job = finishTurn(job, 1, answer("Annie, try counting.", { remember: [], ask: { to: A, text: "count?" } }), ids);
  assert.deepEqual(job.round.selected, [A, B, A, C]);
  ({ job } = start(job, ids));
  assert.equal(JSON.parse(turnInput(job, 2)).mayPass, undefined, "Asked by name: must answer");
});

test("A teammate asking the teacher in: the teacher speaks at the end, with the event recorded after the reply", () => {
  const ids = roundIds();
  let { job } = start(roundJob({ ids: [A, B] }), ids);
  job = finishTurn(job, 0, answer("I'm not sure, let's ask.", { askTeacher: true, remember: [] }), ids);
  assert.deepEqual(job.round.selected, [A, B, "teacher"]);
  assert.deepEqual(job.events, [{ kind: "askedTeacher", who: A, after: job.turns[0].replyMessageId }]);
  ({ job } = start(job, ids));
  job = finishTurn(job, 1, answer("Me neither."), ids);
  const teacherTurn = start(job, ids);
  assert.equal((teacherTurn.step as Reply).speaker, "teacher");
  const input = JSON.parse((teacherTurn.step as Reply).input);
  assert.equal(input.calledIn, true);
  assert.equal(input.askedBy, A);
});

test("The learner's own @teacher where it is not a member records that it joined", () => {
  const { job } = start(roundJob({ ids: [A, B], selected: ["teacher"], named: ["teacher"], question: "@Ms Li help" }));
  assert.deepEqual(job.events, [{ kind: "teacherJoined", after: "msg-u" }]);
});

test("A private ask: the pair's conversation gets both messages and the speaker passes the answer on", () => {
  const ids = roundIds();
  let { job } = start(roundJob({ ids: [A] }), ids);
  job = finishTurn(job, 0, answer("Let me ask Ben.", { remember: [], ask: { to: B, text: " How did you get 3? " } }), ids);
  assert.equal(validRoundJob(job), true);
  assert.equal(job.turns[0].sentTo, B, "The reply says whom its speaker went to message");
  const ask = job.privateAsks[0];
  assert.equal(ask.outcome, "running");
  assert.equal(ask.question, "How did you get 3?");
  assert.equal(job.round.index, 0, "The turn ends only once the answer is back");
  const key = pairTarget(A, B);
  assert.ok(job.pairs?.[key], "A pair conversation is opened when there is none");
  const step = start(job, ids).step;
  assert.equal(step.kind, "ask");
  assert.equal(step.kind === "ask" && step.speaker, B);
  const input = JSON.parse(askInput(job, ask));
  assert.equal(input.askedPrivatelyBy, A);
  job = finishAsk(job, 0, answer("I added 1 and 2.", { remember: ["Annie asked"] }), ids);
  assert.equal(validRoundJob(job), true);
  assert.equal(job.privateAsks[0].outcome, "answered");
  assert.deepEqual(job.pairs![key].messages.map(message => [message.role, message.from || message.speaker, message.text]),
    [["user", A, "How did you get 3?"], ["assistant", B, "I added 1 and 2."]]);
  assert.deepEqual(job.roster.members.find(member => member.id === B)?.state?.memory, ["Annie asked"]);
  assert.deepEqual(job.round.selected, [A, A]);
  const relay = start(job, ids);
  assert.equal(JSON.parse((relay.step as Reply).input).answerFrom.text, "I added 1 and 2.");
  job = finishTurn(relay.job, 1, answer("Ben says he added them."), ids);
  assert.equal(job.turns[1].replyFrom, B);
  assert.equal(start(job, ids).job.status, "done");
});

test("A failed private ask fails the round", () => {
  const ids = roundIds();
  let { job } = start(roundJob({ ids: [A] }), ids);
  job = finishTurn(job, 0, answer("Asking Ben.", { remember: [], ask: { to: B, text: "how?" } }), ids);
  job = finishAsk(job, 0, refused(500, "ai_provider_error"), ids);
  assert.equal(job.status, "failed");
  assert.equal(job.privateAsks[0].outcome, "failed");
  assert.equal(validRoundJob(job), true);
});

test("A peer round needs no learner message and no quote, and the teacher is not part of it", () => {
  const job = roundJob({ ids: [A, B], mode: "peers" }, value => { value.quote = { messageId: "msg-u", text: "why" }; });
  const input = JSON.parse((start(job).step as Reply).input);
  assert.equal(input.peerTurn, true);
  assert.ok(!JSON.stringify(input).includes("\"quote\""));
});

test("A follow-up speaker's request carries followUp and may pass; an old state without the field is still valid", () => {
  const ids = roundIds();
  let { job } = start(roundJob({ ids: [A, B, C], selected: [C, A, B], followUp: [C] }), ids);
  const input = JSON.parse(turnInput(job, 0));
  assert.equal(input.followUp, true);
  assert.equal(input.mayPass, true);
  job = finishTurn(job, 0, answer("", { pass: true }), ids);
  assert.equal(job.turns[0].outcome, "passed");
  ({ job } = start(job, ids));
  assert.equal(JSON.parse(turnInput(job, 1)).followUp, undefined);
  const old = roundJob({ ids: [A, B] });
  delete (old.round as { followUp?: unknown }).followUp;
  assert.equal(validRoundJob(old), true);
  assert.equal(validRoundJob(roundJob({ ids: [A, B], followUp: [B] })), true);
  assert.equal(validRoundJob(roundJob({ ids: [A, B], followUp: ["nobody" as never] })), false);
});
