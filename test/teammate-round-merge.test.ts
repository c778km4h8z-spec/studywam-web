import test from "node:test";
import assert from "node:assert/strict";
import { mergePair, mergeRound, roundFits, roundLesson } from "../shared/teammateRoundMerge.ts";
import { finishAsk, finishTurn, nextStep } from "../shared/teammateRoundSteps.ts";
import { emptyClassroom, teammateInput } from "../shared/teammates.ts";
import { liveFromServerRound } from "../src/teammates/liveRound.ts";
import type { TeammateRoundJob } from "../shared/teammateRoundJob.ts";
import { A, B, C, AT, answer, roundIds, roundJob } from "./support-teammate-round.ts";

/** Runs the round's next `turns` turns with these answers. */
const shared = roundIds();
function play(job: TeammateRoundJob, replies: ReturnType<typeof answer>[], ids = shared) {
  for (const reply of replies) {
    const { job: started, step } = nextStep(job, ids);
    job = step.kind === "ask" ? finishAsk(started, step.ask, reply, ids) : step.kind === "reply" ? finishTurn(started, step.turn, reply, ids) : started;
  }
  return job;
}
const submitted = (job: TeammateRoundJob) => job.room;

test("Replies go into the conversation once, in order; passes count as calls without a message", () => {
  const job = play(roundJob({ ids: [A, B, C] }), [answer("first", { remember: ["a"] }), answer("", { pass: true }), answer("third")]);
  const first = mergeRound(submitted(job), job, []);
  assert.equal(first.stale, false);
  assert.deepEqual(first.room!.messages.map(message => [message.speaker || "learner", message.text]), [["learner", "why is it 3?"], [A, "first"], [C, "third"]]);
  assert.equal(first.room!.calls, submitted(job).calls + 3);
  assert.equal(first.room!.revision, submitted(job).revision + 1);
  assert.deepEqual(first.states.map(write => [write.speaker, write.update.remember]), [[A, ["a"]], [B, []]]);
  assert.equal(first.states[0].groupId, "grp-0000000d");
  const again = mergeRound(first.room, job, first.merged);
  assert.equal(again.room, null, "Nothing new");
  assert.deepEqual(again.states, []);
});

test("A round merged while it runs adds only what is new the next time", () => {
  let job = play(roundJob({ ids: [A, B] }), [answer("one")]);
  const partial = mergeRound(submitted(job), job, []);
  job = play(job, [answer("two")]);
  const rest = mergeRound(partial.room, job, partial.merged);
  assert.deepEqual(rest.room!.messages.slice(-2).map(message => message.text), ["one", "two"]);
  assert.equal(rest.room!.messages.filter(message => message.text === "one").length, 1);
  const running = nextStep(roundJob(), shared).job;
  assert.equal(running.turns[0].outcome, "running");
  assert.equal(mergeRound(submitted(running), running, []).room, null, "A running turn is not merged");
});

test("A conversation started over (or deleted) while the round ran gets nothing", () => {
  const job = play(roundJob(), [answer("one")]);
  assert.equal(mergeRound({ ...emptyClassroom(), epoch: "other" }, job, []).stale, true);
  assert.equal(mergeRound(null, job, []).stale, true);
  assert.equal(mergeRound({ ...submitted(job), messages: [] }, job, []).stale, true, "The learner message is gone");
});

test("A private ask goes into the pair's conversation once; the relay into the chat", () => {
  const job = play(roundJob({ ids: [A] }), [answer("asking", { remember: [], ask: { to: B, text: "how?" } }), answer("like this", { remember: ["asked"] }), answer("Ben says like this")]);
  const merge = mergeRound(submitted(job), job, []);
  assert.deepEqual(merge.room!.messages.map(message => message.text), ["why is it 3?", "asking", "Ben says like this"]);
  assert.equal(merge.room!.messages[1].sentTo, B);
  assert.equal(merge.room!.messages[2].replyFrom, B);
  assert.equal(merge.pairs.length, 1);
  assert.deepEqual(merge.pairs[0].messages.map(message => [message.role, message.text]), [["user", "how?"], ["assistant", "like this"]]);
  assert.deepEqual(merge.states.map(write => write.speaker), [A, B], "The asker, then the one asked (the relay had no state block)");
  assert.equal(merge.states[1].groupId, undefined, "A private answer is not the group's");
  const pair = mergePair(emptyClassroom(), merge.pairs[0])!;
  assert.equal(pair.messages.length, 2);
  assert.equal(mergePair(pair, merge.pairs[0]), null);
});

test("The slim lesson builds exactly the same request as the full one", () => {
  const lesson = [{ id: "l1", role: "assistant", displayText: "Add the numbers.", content: [{ type: "image", data: "x" }] }, { id: "l2", role: "user", text: "ok" },
    { id: "l3", role: "assistant", displayText: "partial", generationStatus: "incomplete" }];
  const room = submitted(roundJob());
  const quote = { messageId: "l1", text: "Add the numbers" };
  assert.equal(teammateInput("1+2", roundLesson(lesson), room, "why?", quote, A), teammateInput("1+2", lesson, room, "why?", quote, A));
  assert.ok(!JSON.stringify(roundLesson(lesson)).includes("image"));
});

test("roundFits: a fresh round fits; one that the server would refuse does not", () => {
  const { version, id, status, createdAt, updatedAt, turns, privateAsks, events, error, ...submission } = roundJob();
  assert.equal(roundFits(submission), true);
  assert.equal(roundFits({ ...submission, lesson: Array.from({ length: 401 }, () => ({ text: "x" })) }), false);
  assert.equal(roundFits({ ...submission, problem: "x".repeat(2_000_001) }), false);
});

test("The live status of a server round: who speaks, who passed, who is asking", () => {
  let job = play(roundJob({ ids: [A, B, C] }, value => { value.images = 1; }), [answer("", { pass: true })]);
  job = nextStep(job, roundIds()).job;
  assert.deepEqual(liveFromServerRound(job), { order: [A, B, C], active: 1, previewing: false, pictures: false, passed: [A] });
  const asking = play(roundJob({ ids: [A] }), [answer("asking", { remember: [], ask: { to: B, text: "how?" } })]);
  assert.deepEqual(liveFromServerRound(asking).asking, { from: A, to: B });
  assert.equal(AT.length > 0, true);
});
