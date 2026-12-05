import test from "node:test";
import assert from "node:assert/strict";
import { noteRoundStream, roundStreams, runningTurn, streamServerTurn } from "../src/teammates/serverRoundStream.ts";
import { JOB_STREAM_ATTEMPTS, JOB_STREAM_RETRY_MS } from "../src/ai/studyJobReplyStream.ts";
import { A, roundJob } from "./support-teammate-round.ts";

const JOB = "66666666-6666-4666-8666-666666666666";
const notFound = () => Object.assign(new Error("not yet"), { status: 404, reason: "study_job_not_found" });

test("a round streams only when its server said so on the last read", () => {
  assert.equal(roundStreams("r1"), false);
  noteRoundStream("r1", true);
  assert.equal(roundStreams("r1"), true);
  noteRoundStream("r1", false);
  assert.equal(roundStreams("r1"), false);
});

test("the running turn is the one to stream; a finished or idle round has none", () => {
  const job = roundJob();
  assert.equal(runningTurn(job), null);
  job.turns.push({ speaker: A, replyMessageId: "m1", generationKey: "g1", jobId: JOB, at: job.createdAt, outcome: "running" } as any);
  assert.deepEqual(runningTurn(job), { jobId: JOB, speaker: A });
  job.turns[0].outcome = "spoke";
  assert.equal(runningTurn(job), null);
});

test("a turn's reply streams through the direct stream, the hidden state left out of the preview", async () => {
  const texts: string[] = [], paths: string[] = [];
  let tries = 0;
  const pauses: number[] = [];
  await streamServerTurn(JOB, { accessToken: "t" }, text => texts.push(text), { read: (async (path: string, _token: string, options: any) => {
    paths.push(path);
    if (++tries < 3) throw notFound();
    assert.equal(options.expectedJobId, JOB);
    options.onDelta("Let's ");
    options.onDelta("factor it.");
    return {} as any;
  }) as any, pause: async ms => { pauses.push(ms); } });
  assert.equal(paths[0], `/api/study-reply-stream?jobId=${JOB}`);
  assert.deepEqual(pauses, [JOB_STREAM_RETRY_MS, JOB_STREAM_RETRY_MS]);
  assert.equal(texts.at(-1), "Let's factor it.");
});

test("not found for too long, any other failure, or a closed chat just ends the preview", async () => {
  let tries = 0;
  await streamServerTurn(JOB, { accessToken: "t" }, () => {}, { read: (async () => { tries++; throw notFound(); }) as any, pause: async () => {} });
  assert.equal(tries, JOB_STREAM_ATTEMPTS);
  tries = 0;
  await streamServerTurn(JOB, { accessToken: "t" }, () => {}, { read: (async () => { tries++; throw Object.assign(new Error("x"), { status: 403 }); }) as any, pause: async () => {} });
  assert.equal(tries, 1);
  const abort = new AbortController(); abort.abort(); tries = 0;
  await streamServerTurn(JOB, { accessToken: "t", signal: abort.signal }, () => {}, { read: (async () => { tries++; throw notFound(); }) as any, pause: async () => {} });
  assert.equal(tries, 1);
});
