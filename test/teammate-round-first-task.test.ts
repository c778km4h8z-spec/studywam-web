import test from "node:test";
import assert from "node:assert/strict";
import { roundPorts, STREAM_CLAIM_GRACE_MS, submitFirstRoundTask } from "../cloudflare/api/teammates/roundService.ts";
import { runRoundStep } from "../cloudflare/api/teammates/roundRunner.ts";
import { readRound, writeRound } from "../cloudflare/api/teammates/roundStore.ts";
import { OWNER, answer, memoryBucket, memoryQueue, roundJob } from "./support-teammate-round.ts";

const json = (statusCode: number, body: unknown) => ({ statusCode, body: JSON.stringify(body) });

test("the round's submission creates the first speaker's task (id = round id); the queue step only waits for it", async () => {
  const bucket = memoryBucket(), queue = memoryQueue(), job = roundJob();
  const submitted: any[] = [], ran: string[] = [];
  let finished = false;
  const handlers = {
    submit: async (event: any) => { submitted.push({ body: JSON.parse(event.body), locale: event.headers["x-studywam-locale"] }); return json(202, { jobId: job.id, status: "queued" }); },
    status: async () => finished ? json(200, { status: "succeeded", response: answer("Hi") }) : json(200, { status: "queued" }),
    worker: async (request: any) => { ran.push(JSON.parse(request.body).jobId); finished = true; return json(202, { status: "succeeded" }); },
  };
  const env = { R2_CONVERSATIONS: bucket, STUDY_JOBS: queue, STUDY_TEAMMATE_STREAM_ENABLED: "1" } as any;
  const first = await submitFirstRoundTask(env, { id: OWNER }, job, [], { handlers });
  assert.ok(first);
  assert.equal(first!.turns.length, 1);
  assert.equal(first!.turns[0].jobId, job.id);
  assert.equal(first!.turns[0].at, job.createdAt);
  assert.equal(first!.updatedAt, job.createdAt);
  assert.equal(submitted.length, 1);
  assert.equal(submitted[0].body.jobId, job.id);
  assert.equal(submitted[0].body.stream, true, "Streaming rounds: the chat can claim the task at once");
  assert.equal(submitted[0].locale, job.locale);
  assert.deepEqual(ran, [], "Created only: the queue step (or the chat's stream) runs it");

  await writeRound(bucket as any, OWNER, first!);
  const pauses: number[] = [];
  assert.equal(await runRoundStep(roundPorts(env, OWNER, job.id, { handlers, pause: async (ms: number) => { pauses.push(ms); } })), "continued");
  assert.equal(submitted.length, 1, "No second submission (no second admission check, no second dispatch)");
  assert.deepEqual(ran, [job.id], "The step runs the same task inline after the stream grace");
  assert.deepEqual(pauses, [STREAM_CLAIM_GRACE_MS]);
  const stored = (await readRound(bucket as any, OWNER, job.id))!.job;
  assert.equal(stored.turns[0].outcome, "spoke");
  assert.equal(stored.turns[0].text, "Hi");
});

test("a first task the submission could not create is left to the queue step as before", async () => {
  const job = roundJob(), env = { R2_CONVERSATIONS: memoryBucket(), STUDY_JOBS: memoryQueue() } as any;
  const status = async () => json(200, { status: "queued" });
  const warn = console.warn; const warned: unknown[] = [];
  console.warn = (...args: unknown[]) => { warned.push(args); };
  try {
    for (const submit of [
      async () => json(402, { reason: "token_usage_exhausted" }),
      async () => json(503, { reason: "study_job_storage_unavailable" }),
      async () => json(202, { status: "waiting_for_previous" }),
      async () => { throw new TypeError("fetch failed"); },
    ]) assert.equal(await submitFirstRoundTask(env, { id: OWNER }, job, [], { handlers: { submit, status } }), null);
  } finally { console.warn = warn; }
  assert.equal(warned.length, 3);
  // An older round (or one whose first task was deferred) submits its turn's task from the step, with a fresh id.
  const bodies: any[] = [];
  const bucket = memoryBucket();
  await writeRound(bucket as any, OWNER, job);
  const handlers = { submit: async (event: any) => { bodies.push(JSON.parse(event.body)); return json(202, { status: "queued" }); },
    status: async () => json(200, { status: "succeeded", response: answer("Hi") }) };
  await runRoundStep(roundPorts({ R2_CONVERSATIONS: bucket, STUDY_JOBS: memoryQueue() } as any, OWNER, job.id, { handlers }));
  assert.equal(bodies.length, 1);
  assert.notEqual(bodies[0].jobId, job.id);
});
