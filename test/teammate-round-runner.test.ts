import test from "node:test";
import assert from "node:assert/strict";
import { runRoundStep, ROUND_BUSY_RETRY_SECONDS, ROUND_PENDING_RETRY_SECONDS, ROUND_WAIT_LIMIT_MS, ROUND_WAIT_RETRY_SECONDS, type RoundRunnerPorts } from "../cloudflare/api/teammates/roundRunner.ts";
import { readRound, writeRound } from "../cloudflare/api/teammates/roundStore.ts";
import { finishTurn, nextStep, type ReplyResponse } from "../shared/teammateRoundSteps.ts";
import { TransientStudyTaskError } from "../cloudflare/api/teammates/studyTaskTransient.ts";
import type { TeammateRoundJob } from "../shared/teammateRoundJob.ts";
import { A, AT, B, OWNER, answer, memoryBucket, roundIds, roundJob } from "./support-teammate-round.ts";

/** Ports over an in-memory bucket; `reply` answers each submitted task. */
async function setup(job: TeammateRoundJob, reply: (body: Record<string, any>) => ReplyResponse | null | "busy" | Error) {
  type Body = Record<string, any>;
  const bucket = memoryBucket() as any;
  await writeRound(bucket, OWNER, job);
  const submitted: Record<string, any>[] = [], queued: (number | undefined)[] = [];
  const results = new Map<string, ReplyResponse | null>();
  let onWait = () => {};
  const ports: RoundRunnerPorts = {
    load: () => readRound(bucket, OWNER, job.id),
    save: (next, etag) => writeRound(bucket, OWNER, next, etag),
    images: async () => [],
    submit: async (sent: Body) => {
      const body = sent as Body & { jobId: string };
      submitted.push(body);
      const result = reply(body);
      if (result === "busy") return { status: "waiting_for_previous" };
      if (result instanceof Error) throw result;
      results.set(body.jobId, result);
      return { status: "queued", jobId: body.jobId };
    },
    waitFor: async jobId => { onWait(); return results.get(jobId) ?? null; },
    enqueue: async delay => { queued.push(delay); },
    ids: roundIds(),
  };
  return { bucket, ports, submitted, queued, stored: async () => (await readRound(bucket, OWNER, job.id))!.job, setWait: (fn: () => void) => { onWait = fn; } };
}

test("Each step runs one speaker and queues the next; the last step finishes the round", async () => {
  const run = await setup(roundJob({ ids: [A, B] }), body => answer(`I am ${body.teammate.id}`));
  assert.equal(await runRoundStep(run.ports), "continued");
  assert.equal((await run.stored()).turns[0].outcome, "spoke");
  assert.deepEqual(run.queued, [undefined]);
  assert.equal(await runRoundStep(run.ports), "continued");
  assert.equal(await runRoundStep(run.ports), "idle");
  const done = await run.stored();
  assert.equal(done.status, "done");
  assert.deepEqual(done.turns.map(turn => turn.text), [`I am ${A}`, `I am ${B}`]);
  assert.deepEqual(run.submitted.map(body => body.teammate.id), [A, B]);
});

test("A step retried after its task started reconnects to the same task", async () => {
  let calls = 0;
  const run = await setup(roundJob({ ids: [A, B] }), () => (++calls === 1 ? null : answer("ok")));
  assert.equal(await runRoundStep(run.ports), "waiting", "Not finished within the step");
  assert.deepEqual(run.queued, [ROUND_PENDING_RETRY_SECONDS]);
  assert.equal(await runRoundStep(run.ports), "continued");
  assert.equal(run.submitted[0].jobId, run.submitted[1].jobId, "Same task id: the submit reconnects, nothing is billed twice");
  assert.equal(JSON.stringify(run.submitted[0]), JSON.stringify(run.submitted[1]), "Same request");
});

test("An uncertain reply submit retries the same durable job and request", async () => {
  let calls = 0;
  const run = await setup(roundJob(), () => ++calls === 1 ? new TransientStudyTaskError("submit timed out") : answer("ok"));
  assert.equal(await runRoundStep(run.ports), "waiting");
  assert.equal((await run.stored()).turns[0].outcome, "running");
  assert.equal(await runRoundStep(run.ports), "continued");
  assert.deepEqual(run.queued, [ROUND_WAIT_RETRY_SECONDS, undefined]);
  assert.deepEqual(run.submitted[0], run.submitted[1]);
});

test("An uncertain private ask submit retries with the same ask job id", async () => {
  const ids = roundIds();
  const started = nextStep(roundJob({ ids: [A] }), ids).job;
  const asking = finishTurn(started, 0, answer("Let me ask Ben.", { remember: [], ask: { to: B, text: "How?" } }), ids);
  assert.equal(asking.privateAsks[0].outcome, "running");
  let calls = 0;
  const run = await setup(asking, () => ++calls === 1 ? new TransientStudyTaskError("network failed") : answer("I added them."));
  assert.equal(await runRoundStep(run.ports), "waiting");
  assert.equal((await run.stored()).privateAsks[0].outcome, "running");
  assert.equal(await runRoundStep(run.ports), "continued");
  assert.deepEqual(run.submitted[0], run.submitted[1]);
  assert.equal(run.submitted[0].jobId, asking.privateAsks[0].jobId);
});

test("A completed failed task ends the round, while an unconfirmed status stays running", async () => {
  const run = await setup(roundJob(), () => null);
  assert.equal(await runRoundStep(run.ports), "waiting");
  assert.equal((await run.stored()).status, "running");
  const done = await setup(roundJob(), () => ({ statusCode: 500, body: JSON.stringify({ reason: "ai_provider_error" }) }));
  assert.equal(await runRoundStep(done.ports), "idle");
  assert.equal((await done.stored()).error, "ai_provider_error");
});

test("Another answer of the account still running: the step waits and tries again", async () => {
  const run = await setup(roundJob(), () => "busy");
  assert.equal(await runRoundStep(run.ports), "waiting");
  assert.deepEqual(run.queued, [ROUND_BUSY_RETRY_SECONDS]);
  assert.equal((await run.stored()).turns[0].outcome, "running");
});

test("persisted turn deadline ends pending, temporary and busy waits without another enqueue", async () => {
  for (const [name, reply] of [
    ["pending", null], ["temporary", new TransientStudyTaskError("network failed")], ["busy", "busy"],
  ] as const) {
    const started = nextStep(roundJob(), roundIds()).job;
    const run = await setup(started, () => reply);
    const ids = roundIds();
    run.ports.ids = { ...ids, now: () => new Date(Date.parse(AT) + ROUND_WAIT_LIMIT_MS).toISOString() };
    assert.equal(await runRoundStep(run.ports), "idle", name);
    const ended = await run.stored();
    assert.equal(ended.status, "failed", name);
    assert.equal(ended.error, "study_job_interrupted", name);
    assert.equal(ended.turns[0].outcome, "failed", name);
    assert.deepEqual(run.queued, [], name);
  }
});

test("persisted private ask deadline fails the ask without another enqueue", async () => {
  const ids = roundIds();
  const started = nextStep(roundJob({ ids: [A] }), ids).job;
  const asking = finishTurn(started, 0, answer("Let me ask Ben.", { remember: [], ask: { to: B, text: "How?" } }), ids);
  const run = await setup(asking, () => null);
  run.ports.ids = { ...roundIds(), now: () => new Date(Date.parse(AT) + ROUND_WAIT_LIMIT_MS).toISOString() };
  assert.equal(await runRoundStep(run.ports), "idle");
  const ended = await run.stored();
  assert.equal(ended.status, "failed");
  assert.equal(ended.error, "study_job_interrupted");
  assert.equal(ended.privateAsks[0].outcome, "failed");
  assert.deepEqual(run.queued, []);
});

test("a completed response at the persisted deadline still advances the round", async () => {
  const started = nextStep(roundJob(), roundIds()).job;
  const run = await setup(started, () => answer("Finished just in time"));
  run.ports.ids = { ...roundIds(), now: () => new Date(Date.parse(AT) + ROUND_WAIT_LIMIT_MS).toISOString() };
  assert.equal(await runRoundStep(run.ports), "continued");
  assert.equal((await run.stored()).turns[0].text, "Finished just in time");
});

test("A task refused at submission fails the round with its reason", async () => {
  const run = await setup(roundJob(), () => Object.assign(new Error("no credits"), { statusCode: 402, reason: "token_usage_exhausted" }));
  assert.equal(await runRoundStep(run.ports), "idle");
  const failed = await run.stored();
  assert.equal(failed.status, "failed");
  assert.equal(failed.error, "token_usage_exhausted");
  assert.deepEqual(run.queued, []);
});

test("Stopped while the task ran: its result is not used", async () => {
  const run = await setup(roundJob(), () => answer("late"));
  run.setWait(() => { const stored = run.bucket.objects.get([...run.bucket.objects.keys()][0]); const job = JSON.parse(stored.text); job.status = "stopped"; stored.text = JSON.stringify(job); stored.etag = "changed"; });
  assert.equal(await runRoundStep(run.ports), "idle");
  const stopped = await run.stored();
  assert.equal(stopped.status, "stopped");
  assert.equal(stopped.turns[0].outcome, "running");
  assert.deepEqual(run.queued, []);
});

test("Two runners on the same round: only one moves it on", async () => {
  const run = await setup(roundJob(), () => answer("ok"));
  const save = run.ports.save;
  let saves = 0;
  // The other runner writes between this one's reload and its save of the finished turn.
  run.ports.save = async (job, etag) => { if (++saves === 2) { const stored = run.bucket.objects.get([...run.bucket.objects.keys()][0]); stored.etag = "someone-else"; } return save(job, etag); };
  assert.equal(await runRoundStep(run.ports), "conflict");
  assert.deepEqual(run.queued, [], "The loser queues nothing");
});

test("A queued correction preserves the active reply, then stops without another task or charge", async () => {
  const run = await setup(roundJob({ ids: [A, B] }), () => answer("Finish this reply"));
  run.setWait(() => {
    const stored = run.bucket.objects.get([...run.bucket.objects.keys()][0]);
    const job = JSON.parse(stored.text); job.stopAfterActive = true;
    stored.text = JSON.stringify(job); stored.etag = "cut-received";
  });
  run.ports.chain = () => true;
  assert.equal(await runRoundStep(run.ports), "idle");
  const job = await run.stored();
  assert.equal(job.status, "stopped"); assert.equal(job.turns[0].text, "Finish this reply");
  assert.equal(await runRoundStep(run.ports), "idle");
  assert.equal(run.submitted.length, 1); assert.deepEqual(run.queued, []);
});

test("A correction before the next step submits nothing", async () => {
  const job = roundJob({ ids: [A, B] }); job.stopAfterActive = true;
  const run = await setup(job, () => answer("Must not run"));
  assert.equal(await runRoundStep(run.ports), "idle");
  assert.equal((await run.stored()).status, "stopped"); assert.equal(run.submitted.length, 0);
});

test("Cut after an active reply does not submit its newly planned private ask", async () => {
  const job = nextStep(roundJob({ ids: [A] }), roundIds()).job; job.stopAfterActive = true;
  const run = await setup(job, () => answer("Let me ask Ben.", { remember: [], ask: { to: B, text: "How?" } }));
  assert.equal(await runRoundStep(run.ports), "idle");
  const stopped = await run.stored();
  assert.equal(stopped.status, "stopped"); assert.equal(stopped.turns[0].outcome, "spoke");
  assert.equal(stopped.privateAsks.length, 0); assert.equal(stopped.turns[0].sentTo, undefined);
  assert.equal(run.submitted.length, 1);
});

test("Cut already received while a task waits reconnects to the same task", async () => {
  let calls = 0;
  const job = nextStep(roundJob({ ids: [A, B] }), roundIds()).job; job.stopAfterActive = true;
  const run = await setup(job, () => ++calls === 1 ? null : answer("Preserved"));
  assert.equal(await runRoundStep(run.ports), "waiting");
  assert.equal(await runRoundStep(run.ports), "idle");
  assert.deepEqual(run.submitted[0], run.submitted[1]); assert.equal((await run.stored()).status, "stopped");
});
