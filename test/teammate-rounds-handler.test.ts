import test from "node:test";
import assert from "node:assert/strict";
import { createTeammateRoundHandler, ROUND_STALE_MS, type TeammateRoundOptions } from "../cloudflare/api/handlers/teammate-rounds.ts";
import { readRound, writeRound } from "../cloudflare/api/teammates/roundStore.ts";
import { consumeAsyncJobMessage } from "../cloudflare/api/jobs/consumer.ts";
import { API_ROUTES } from "../cloudflare/api/routes.ts";
import type { TeammateRoundJob } from "../shared/teammateRoundJob.ts";
import { nextStep } from "../shared/teammateRoundSteps.ts";
import { A, B, OWNER, AT, memoryBucket, memoryQueue, roundJob } from "./support-teammate-round.ts";

const NOW = Date.parse(AT);
const ID = "33333333-3333-4333-8333-333333333333";
function setup(options: { now?: number; submitFirst?: TeammateRoundOptions["submitFirst"] } = {}) {
  const bucket = memoryBucket(), queue = memoryQueue(), cancelled: string[] = [];
  const env = { R2_CONVERSATIONS: bucket, STUDY_JOBS: queue } as any;
  const handler = createTeammateRoundHandler({ getClient: () => ({}) as any, requireUser: async () => ({ id: OWNER }),
    cancel: async (_env, _owner, jobId) => { cancelled.push(jobId); }, now: () => options.now ?? NOW, newId: () => ID,
    submitFirst: options.submitFirst || (async () => null) });
  const call = (method: string, query = "", body?: unknown) => handler(new Request(`https://studywam.test/api/teammate-rounds${query}`,
    { method, ...(body ? { body: JSON.stringify(body), headers: { "Content-Type": "application/json" } } : {}) }), env);
  return { bucket, queue, cancelled, env, call };
}
/** What the browser submits: the round without the fields the server sets. */
function submission(job: TeammateRoundJob = roundJob()) {
  const { version, id, status, createdAt, updatedAt, turns, privateAsks, events, error, ...round } = job;
  return round;
}
const IMAGE = { type: "image", source: { type: "base64", media_type: "image/png", data: "iVBORw0KGgo=" } };

test("The route is registered for GET, POST and DELETE", () => {
  const route = API_ROUTES.find(item => item.name === "teammate-rounds");
  assert.deepEqual(route?.methods, ["GET", "POST", "DELETE"]);
});

test("POST stores a fresh round with its pictures and queues its first step", async () => {
  const { call, bucket, queue } = setup();
  const response = await call("POST", "", { round: submission(roundJob({}, job => { job.images = 1; })), images: [IMAGE] });
  assert.equal(response.status, 202);
  assert.deepEqual((await response.json()).round, { id: ID, sessionId: roundJob().sessionId, status: "running", updatedAt: AT });
  const stored = (await readRound(bucket as any, OWNER, ID))!.job;
  assert.equal(stored.status, "running");
  assert.deepEqual(stored.turns, []);
  assert.ok(bucket.objects.has(`${OWNER}/teammate-rounds/${ID}.images.json`));
  assert.ok(bucket.objects.has(`teammate-rounds-index/${OWNER}/${ID}`), "Indexed for maintenance");
  assert.deepEqual(queue.sent, [{ message: { family: "teammate_round", ownerId: OWNER, roundId: ID } }]);
});

test("POST refuses server fields, a round already under way, mismatched pictures and malformed rounds", async () => {
  const cases: [string, unknown][] = [
    ["server field", { round: { ...submission(), status: "done" } }],
    ["not fresh", { round: submission(roundJob({}, job => { job.round.index = 1; })) }],
    ["resume mode", { round: submission(roundJob({ mode: "resume" })) }],
    ["unknown speaker", { round: submission(roundJob({}, job => { job.round.selected = ["mate-000000ff"]; })) }],
    ["pictures missing", { round: submission(roundJob({}, job => { job.images = 1; })) }],
    ["bad picture", { round: submission(roundJob({}, job => { job.images = 1; })), images: [{ type: "image", source: { type: "url", url: "https://x" } }] }],
    ["no round", { images: [] }],
  ];
  for (const [label, body] of cases) {
    const { call, queue } = setup();
    const response = await call("POST", "", body);
    assert.equal(response.status, 400, label);
    assert.equal((await response.json()).reason, "invalid_round", label);
    assert.equal(queue.sent.length, 0, label);
  }
});

test("POST: one running round per conversation, and a few per account", async () => {
  const { call, bucket } = setup();
  await writeRound(bucket as any, OWNER, roundJob({}, job => { job.id = "44444444-4444-4444-8444-444444444444"; }));
  const busy = await call("POST", "", { round: submission() });
  assert.equal(busy.status, 409);
  assert.equal((await busy.json()).reason, "round_already_running");
  for (const [n, id] of ["5", "6"].entries()) await writeRound(bucket as any, OWNER, roundJob({}, job => { job.id = `${id.repeat(8)}-${id.repeat(4)}-4${id.repeat(3)}-8${id.repeat(3)}-${id.repeat(12)}`; job.sessionId = `mates-${String(n).repeat(32)}`; }));
  const other = submission(roundJob({}, job => { job.sessionId = "mates-ffffffffffffffffffffffffffffffff"; }));
  const many = await call("POST", "", { round: other });
  assert.equal(many.status, 429);
});

test("GET reads a round, lists the account's rounds and re-queues a stalled one", async () => {
  const { call, bucket, queue } = setup({ now: NOW + ROUND_STALE_MS + 1 });
  await writeRound(bucket as any, OWNER, roundJob({}, job => { job.id = ID; }));
  const read = await call("GET", `?id=${ID}`);
  assert.equal(read.status, 200);
  assert.equal((await read.json()).round.id, ID);
  assert.deepEqual(queue.sent, [{ message: { family: "teammate_round", ownerId: OWNER, roundId: ID } }], "Stalled: queued again");
  const list = await (await call("GET")).json();
  assert.deepEqual(list.rounds.map((round: { id: string }) => round.id), [ID]);
  assert.equal((await call("GET", "?id=bad")).status, 400);
  assert.equal((await call("GET", "?id=55555555-5555-4555-8555-555555555555")).status, 404);
});

test("GET: a round past its day is gone", async () => {
  const { call, bucket } = setup({ now: NOW + 24 * 60 * 60_000 + 1 });
  await writeRound(bucket as any, OWNER, roundJob({}, job => { job.id = ID; }));
  assert.equal((await call("GET", `?id=${ID}`)).status, 404);
});

test("DELETE ?stop=1 stops a running round and cancels its running task; DELETE removes only a finished round", async () => {
  const { call, bucket, cancelled } = setup();
  const jobId = "00000000-0000-4000-8000-000000000009";
  await writeRound(bucket as any, OWNER, roundJob({}, job => { job.id = ID;
    job.turns = [{ speaker: A, replyMessageId: "msg-r", generationKey: "teammate:epoch-1:msg-r", jobId, at: AT, outcome: "running" }]; }));
  const early = await call("DELETE", `?id=${ID}`);
  assert.equal(early.status, 409);
  const stopped = await call("DELETE", `?id=${ID}&stop=1`);
  assert.equal((await stopped.json()).round.status, "stopped");
  assert.deepEqual(cancelled, [jobId]);
  assert.equal((await readRound(bucket as any, OWNER, ID))!.job.status, "stopped");
  const removed = await call("DELETE", `?id=${ID}`);
  assert.equal(removed.status, 200);
  assert.equal(bucket.objects.size, 0);
});

test("Without the bucket or the queue the endpoint is unavailable", async () => {
  const handler = createTeammateRoundHandler({ getClient: () => ({}) as any, requireUser: async () => ({ id: OWNER }) });
  const response = await handler(new Request("https://studywam.test/api/teammate-rounds"), {} as any);
  assert.equal(response.status, 503);
});

test("The queue accepts a round step and refuses a malformed one", async () => {
  const runs: unknown[] = [];
  const message = (body: unknown) => ({ body, acked: false, retried: false, ack() { this.acked = true; }, retry() { this.retried = true; } });
  const ok = message({ family: "teammate_round", ownerId: OWNER, roundId: ID });
  await consumeAsyncJobMessage(ok as any, {} as any, { run: async body => { runs.push(body); return { statusCode: 200 }; } });
  assert.equal(ok.acked, true);
  assert.equal(runs.length, 1);
  for (const body of [{ family: "teammate_round", ownerId: "x", roundId: ID }, { family: "teammate_round", ownerId: OWNER, roundId: ID, extra: 1 }]) {
    const bad = message(body);
    await consumeAsyncJobMessage(bad as any, {} as any, { run: async () => { runs.push(body); return { statusCode: 200 }; } });
    assert.equal(bad.acked, true);
  }
  assert.equal(runs.length, 1, "Malformed steps are dropped");
});

test("GET says whether the round's replies stream (STUDY_TEAMMATE_STREAM_ENABLED, default off)", async () => {
  const { call, bucket, env } = setup();
  await writeRound(bucket as any, OWNER, roundJob({}, job => { job.id = ID; }));
  assert.equal((await (await call("GET", `?id=${ID}`)).json()).stream, undefined);
  env.STUDY_TEAMMATE_STREAM_ENABLED = "1";
  assert.equal((await (await call("GET", `?id=${ID}`)).json()).stream, true);
});

test("POST creates the first speaker's task with the round, for the account it verified, and stores the round naming it", async () => {
  const calls: any[] = [];
  const { call, bucket, queue } = setup({ submitFirst: async (_env, user, job, images) => {
    calls.push({ user, job, images });
    return nextStep(job, { messageId: () => "msg-1", jobId: () => job.id, now: () => job.createdAt }).job;
  } });
  const response = await call("POST", "", { round: submission(roundJob({}, job => { job.images = 1; })), images: [IMAGE] });
  assert.equal(response.status, 202);
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].user, { id: OWNER }, "The account this request verified");
  assert.equal(calls[0].job.id, ID);
  assert.equal(calls[0].images.length, 1);
  const stored = (await readRound(bucket as any, OWNER, ID))!.job;
  assert.equal(stored.turns.length, 1);
  assert.equal(stored.turns[0].jobId, ID);
  assert.equal(stored.turns[0].outcome, "running");
  // The step still follows the turn to its end (and goes on to the next speakers).
  assert.deepEqual(queue.sent, [{ message: { family: "teammate_round", ownerId: OWNER, roundId: ID } }]);
});

test("POST: a round that cannot be stored cancels the first task it created; a failing first submission stores the round as before", async () => {
  const failing = setup({ submitFirst: async () => null });
  const thrown = setup({ submitFirst: async () => { throw new Error("boom"); } });
  for (const { call, bucket } of [failing, thrown]) {
    assert.equal((await call("POST", "", { round: submission() })).status, 202);
    assert.deepEqual((await readRound(bucket as any, OWNER, ID))!.job.turns, []);
  }
  const { call, bucket, cancelled } = setup({ submitFirst: async (_env, _user, job) => nextStep(job, { messageId: () => "msg-1", jobId: () => job.id, now: () => job.createdAt }).job });
  const put = (bucket as any).put.bind(bucket);
  (bucket as any).put = async (key: string, value: string, options?: unknown) => { if (key.endsWith(`${ID}.json`)) throw new Error("r2 down"); return put(key, value, options); };
  const response = await call("POST", "", { round: submission() });
  assert.equal(response.status >= 500, true);
  assert.deepEqual(cancelled, [ID]);
});

test("DELETE stop=after-active acknowledges the cut without cancelling a running task", async () => {
  const { call, bucket, cancelled } = setup();
  const job = nextStep(roundJob(), { messageId: () => "msg-r", jobId: () => "00000000-0000-4000-8000-000000000009", now: () => AT }).job;
  job.id = ID;
  await writeRound(bucket as any, OWNER, job);
  for (let retry = 0; retry < 2; retry++) {
    const response = await call("DELETE", `?id=${ID}&stop=after-active`);
    assert.equal(response.status, 200);
    const saved = (await response.json()).round;
    assert.equal(saved.status, "running"); assert.equal("stopAfterActive" in saved, false);
    assert.equal((await readRound(bucket as any, OWNER, ID))!.job.stopAfterActive, true);
    assert.equal(saved.turns[0].outcome, "running");
  }
  assert.deepEqual(cancelled, []);
  const read = (await (await call("GET", `?id=${ID}`)).json()).round;
  assert.equal("stopAfterActive" in read, false, "strict older APK parsers receive the original v1 shape");
  assert.deepEqual(read, job, "the active round keeps exactly the legacy public shape");
  const stopped = (await (await call("DELETE", `?id=${ID}&stop=1`)).json()).round;
  assert.equal(stopped.status, "stopped"); assert.equal("stopAfterActive" in stopped, false);
  const repeated = (await (await call("DELETE", `?id=${ID}&stop=after-active`)).json()).round;
  assert.deepEqual(repeated, stopped, "already-stopped response also excludes the private flag");
});

test("A cut between tasks stops immediately, and cannot be forged on POST", async () => {
  const { call, bucket, cancelled } = setup();
  await writeRound(bucket as any, OWNER, { ...roundJob(), id: ID });
  const response = await call("DELETE", `?id=${ID}&stop=after-active`);
  assert.equal((await response.json()).round.status, "stopped"); assert.deepEqual(cancelled, []);
  assert.equal((await call("POST", "", { round: { ...submission(), stopAfterActive: true } })).status, 400);
});

test("A cut that loses every conditional write never claims to have been accepted", async () => {
  const { call, bucket } = setup();
  await writeRound(bucket as any, OWNER, { ...roundJob(), id: ID });
  const put = bucket.put;
  bucket.put = async (key, value, options) => options?.onlyIf ? null : put(key, value, options);
  const response = await call("DELETE", `?id=${ID}&stop=after-active`);
  assert.equal(response.status, 409);
  assert.equal((await readRound(bucket as any, OWNER, ID))!.job.stopAfterActive, undefined);
});
