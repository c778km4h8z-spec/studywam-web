import test from "node:test";
import assert from "node:assert/strict";
import { ACCESS_CACHE_MS, cachedAccessDecision, FOLLOW_POLL_MS, INLINE_RUN_MS, STREAM_CLAIM_GRACE_MS, roundAnswerFactory, roundPorts, ROUND_CHAIN_MS, runTeammateRoundStep, studyTaskPorts, ROUND_SERVICE_CALL_MS, ROUND_STEP_WAIT_MS } from "../cloudflare/api/teammates/roundService.ts";
import { runRoundStep, ROUND_PENDING_RETRY_SECONDS } from "../cloudflare/api/teammates/roundRunner.ts";
import { isTransientStudyTaskError } from "../cloudflare/api/teammates/studyTaskTransient.ts";
import { readRound, writeRound } from "../cloudflare/api/teammates/roundStore.ts";
import { queueFetch } from "../cloudflare/api/jobs/legacy-runtime.ts";
import { A, AT, B, OWNER, answer, memoryBucket, memoryQueue, roundJob } from "./support-teammate-round.ts";

const json = (statusCode: number, body: unknown) => ({ statusCode, body: JSON.stringify(body) });
async function ports(status: (event: any) => Promise<{ statusCode: number; body: string }> | { statusCode: number; body: string },
  submit: (event: any) => Promise<{ statusCode: number; body: string }> | { statusCode: number; body: string } = (_event: any) => json(202, { jobId: "j", status: "queued" }),
  options: { waitMs?: number; callMs?: number } = {}, mode: "round" | "shared" = "round") {
  const bucket = memoryBucket(), queue = memoryQueue(), job = roundJob();
  await writeRound(bucket as any, OWNER, job);
  let clock = Date.parse(AT), pauses = 0;
  const events: any[] = [];
  const wiring = {
    now: () => clock, pause: async (ms: number) => { pauses++; clock += ms; }, ...options,
    handlers: { submit: async (event: any) => { events.push(event); return submit(event); }, status: async (event: any) => { events.push(event); return status(event); } },
  };
  const env = { R2_CONVERSATIONS: bucket, STUDY_JOBS: queue } as any;
  const result = (mode === "round" ? roundPorts(env, OWNER, job.id, wiring) : studyTaskPorts(env, OWNER, wiring)) as ReturnType<typeof roundPorts>;
  return { ports: result, queue, events, job, advance: (ms: number) => { clock += ms; },
    pauses: () => pauses, elapsed: () => clock - Date.parse(AT) };
}

test("submit goes out in the round's language for its owner; a refusal throws with its reason", async () => {
  const { ports: p, events } = await ports(() => json(200, {}), () => json(402, { reason: "token_usage_exhausted", error: "no credits" }));
  await p.load();
  await assert.rejects(p.submit({ jobId: "j" }), (error: any) => error.statusCode === 402 && error.reason === "token_usage_exhausted");
  assert.equal(events[0].headers["x-studywam-locale"], "en");
  assert.equal(JSON.parse(events[0].body).jobId, "j");
});

test("waitFor polls the task's status until it has its final response", async () => {
  let polls = 0;
  const { ports: p, events } = await ports(() => ++polls < 3 ? json(200, { status: "running" })
    : json(200, { status: "succeeded", response: { statusCode: 200, body: "{\"content\":[]}" } }), undefined, {}, "shared");
  assert.deepEqual(await p.waitFor("job-1"), { statusCode: 200, body: "{\"content\":[]}" });
  assert.equal(polls, 3);
  assert.equal(events[0].queryStringParameters.jobId, "job-1");
});

test("waitFor gives up at the step's time limit, and returns a status error as the response", async () => {
  const slow = await ports(() => json(200, { status: "running" }), undefined, {}, "shared");
  assert.equal(await slow.ports.waitFor("job-1"), null);
  assert.equal(slow.pauses(), ROUND_STEP_WAIT_MS / 2000);
  assert.equal(slow.elapsed(), ROUND_STEP_WAIT_MS);
  const broken = await ports(() => json(403, { reason: "account_banned" }));
  assert.deepEqual(await broken.ports.waitFor("job-1"), { statusCode: 403, body: JSON.stringify({ reason: "account_banned" }) });
  assert.ok(ROUND_STEP_WAIT_MS < 15 * 60_000);
  assert.equal(ROUND_STEP_WAIT_MS, 30_000);
  assert.equal(ROUND_SERVICE_CALL_MS, 10_000);
});

test("a hanging submit times out; a 5xx or recognized network failure is uncertain, while bugs and refusals stay final", async () => {
  const hanging = await ports(() => json(200, {}), async () => new Promise(() => {}), { callMs: 5 });
  await assert.rejects(hanging.ports.submit({ jobId: "j" }), isTransientStudyTaskError);
  const failed = await ports(() => json(200, {}), () => json(503, { reason: "study_job_storage_unavailable" }));
  await assert.rejects(failed.ports.submit({ jobId: "j" }), isTransientStudyTaskError);
  const network = await ports(() => json(200, {}), () => { throw new TypeError("fetch failed"); });
  await assert.rejects(network.ports.submit({ jobId: "j" }), isTransientStudyTaskError);
  const bug = await ports(() => json(200, {}), () => { throw new Error("unexpected parser bug"); });
  await assert.rejects(bug.ports.submit({ jobId: "j" }), error => !isTransientStudyTaskError(error));
  const refused = await ports(() => json(200, {}), () => json(401, { reason: "invalid_session" }));
  await assert.rejects(refused.ports.submit({ jobId: "j" }), error => !isTransientStudyTaskError(error));
  const thrownRefusal = await ports(() => json(200, {}), () => { throw Object.assign(new Error("forbidden"), { statusCode: 403 }); });
  await assert.rejects(thrownRefusal.ports.submit({ jobId: "j" }), error => !isTransientStudyTaskError(error));
});

test("a hanging status and temporary status failures return null without inventing a final response", async () => {
  const hanging = await ports(async () => new Promise(() => {}), undefined, { callMs: 5 });
  assert.equal(await hanging.ports.waitFor("j"), null);
  const failed = await ports(() => json(503, { reason: "temporarily_unavailable" }));
  assert.equal(await failed.ports.waitFor("j"), null);
  const network = await ports(() => { throw new TypeError("network failed"); });
  assert.equal(await network.ports.waitFor("j"), null);
  const thrownServer = await ports(() => { throw Object.assign(new Error("service failed"), { statusCode: 503 }); });
  assert.equal(await thrownServer.ports.waitFor("j"), null);
  const final = await ports(() => json(200, { status: "failed", response: json(500, { reason: "ai_provider_error" }) }));
  assert.deepEqual(await final.ports.waitFor("j"), json(500, { reason: "ai_provider_error" }));
});

test("submit and polling share one slice, and every status call fits the remaining time", async () => {
  let advance = (_ms: number) => {}, polled = 0;
  const p = await ports(() => { polled++; return json(200, { status: "running" }); },
    () => { advance(8); return json(202, { jobId: "j", status: "queued" }); }, { waitMs: 10, callMs: 9 }, "shared");
  advance = p.advance;
  await p.ports.submit({ jobId: "j" });
  assert.equal(await p.ports.waitFor("j"), null);
  assert.equal(polled, 1, "Only the two milliseconds remaining after submit are used");
});

test("queue round checks once without pausing and reconnects a fresh port to the same finished task", async () => {
  const bucket = memoryBucket(), queue = memoryQueue(), job = roundJob();
  await writeRound(bucket as any, OWNER, job);
  const children = new Map<string, { response: ReturnType<typeof answer> | null; body: string }>();
  const submits: string[] = [];
  let polls = 0, pauses = 0, clock = Date.parse(AT);
  const handlers = {
    submit: async (request: any) => {
      const body = JSON.parse(request.body);
      submits.push(request.body);
      if (!children.has(body.jobId)) children.set(body.jobId, { response: null, body: request.body });
      return json(202, { jobId: body.jobId, status: "queued" });
    },
    status: async (request: any) => {
      polls++;
      const child = children.get(request.queryStringParameters.jobId);
      return child?.response ? json(200, { status: "succeeded", response: child.response }) : json(200, { status: "running" });
    },
  };
  const env = { R2_CONVERSATIONS: bucket, STUDY_JOBS: queue } as any;
  const options = { now: () => clock, pause: async (ms: number) => { pauses++; clock += ms; }, handlers };
  assert.equal(await runRoundStep(roundPorts(env, OWNER, job.id, options)), "waiting");
  assert.equal(polls, 1);
  assert.equal(pauses, 0);
  assert.equal(clock - Date.parse(AT), 0);
  assert.equal(queue.sent[0].options?.delaySeconds, ROUND_PENDING_RETRY_SECONDS);
  assert.equal(children.size, 1);
  children.values().next().value!.response = answer("Ready");
  assert.equal(await runRoundStep(roundPorts(env, OWNER, job.id, options)), "continued");
  assert.equal(polls, 2);
  assert.equal(children.size, 1);
  assert.equal(submits[0], submits[1]);
  const stored = await readRound(bucket as any, OWNER, job.id);
  assert.equal(stored?.job.turns[0].outcome, "spoke");
  assert.equal(stored?.job.turns[0].text, "Ready");
});

test("enqueue sends the round's next step, with a delay when asked", async () => {
  const { ports: p, queue, job } = await ports(() => json(200, {}));
  await p.enqueue();
  await p.enqueue(20);
  assert.deepEqual(queue.sent, [{ message: { family: "teammate_round", ownerId: OWNER, roundId: job.id } },
    { message: { family: "teammate_round", ownerId: OWNER, roundId: job.id }, options: { delaySeconds: 20 } }]);
});

test("with the real handlers' worker, the task runs inline after submission: no second queue hop, no 2s re-check", async () => {
  const bucket = memoryBucket(), queue = memoryQueue(), job = roundJob();
  await writeRound(bucket as any, OWNER, job);
  const done = new Map<string, ReturnType<typeof answer>>();
  const ran: string[] = [];
  let clock = Date.parse(AT);
  const handlers = {
    submit: async (request: any) => json(202, { jobId: JSON.parse(request.body).jobId, status: "queued" }),
    status: async (request: any) => {
      const response = done.get(request.queryStringParameters.jobId);
      return response ? json(200, { status: "succeeded", response }) : json(200, { status: "queued" });
    },
    worker: async (request: any) => {
      assert.equal(request.headers["x-study-worker-secret"], "cloudflare-queue-runtime");
      const { jobId } = JSON.parse(request.body);
      ran.push(jobId); clock += 5000;
      done.set(jobId, answer(`Reply ${ran.length}`));
      return json(202, { status: "succeeded" });
    },
  };
  const env = { R2_CONVERSATIONS: bucket, STUDY_JOBS: queue } as any;
  const options = { now: () => clock, pause: async (ms: number) => { clock += ms; }, handlers };
  assert.equal(await runRoundStep(roundPorts(env, OWNER, job.id, options)), "continued");
  assert.equal(ran.length, 1);
  assert.deepEqual(queue.sent.map((item: any) => item.options?.delaySeconds), [undefined], "The next speaker is queued at once; nothing waits 2s");
  const stored = await readRound(bucket as any, OWNER, job.id);
  assert.equal(stored?.job.turns[0].text, "Reply 1");
});

test("a failed or hung inline run falls back to the status check and the queued retry", async () => {
  const bucket = memoryBucket(), queue = memoryQueue(), job = roundJob();
  await writeRound(bucket as any, OWNER, job);
  const handlers = {
    submit: async (request: any) => json(202, { jobId: JSON.parse(request.body).jobId, status: "queued" }),
    status: async () => json(200, { status: "running" }),
    worker: async () => { throw new Error("provider exploded"); },
  };
  const env = { R2_CONVERSATIONS: bucket, STUDY_JOBS: queue } as any;
  assert.equal(await runRoundStep(roundPorts(env, OWNER, job.id, { handlers })), "waiting");
  assert.equal((queue.sent[0] as any).options?.delaySeconds, ROUND_PENDING_RETRY_SECONDS);
});

test("one queue step chains the round's next speakers itself, reading owner and access once, within its budget", async () => {
  const bucket = memoryBucket(), queue = memoryQueue(), job = roundJob({ ids: [A, B] });
  await writeRound(bucket as any, OWNER, job);
  const done = new Map<string, ReturnType<typeof answer>>();
  let clock = Date.parse(AT), runs = 0;
  const handlers = {
    submit: async (request: any) => json(202, { jobId: JSON.parse(request.body).jobId, status: "queued" }),
    status: async (request: any) => json(200, { status: "succeeded", response: done.get(request.queryStringParameters.jobId) }),
    worker: async (request: any) => { runs++; clock += 4000; done.set(JSON.parse(request.body).jobId, answer(`Reply ${runs}`)); return json(202, {}); },
  };
  const env = { R2_CONVERSATIONS: bucket, STUDY_JOBS: queue } as any;
  assert.equal(await runTeammateRoundStep(env, OWNER, job.id, { now: () => clock, pause: async (ms: number) => { clock += ms; }, handlers }), "idle");
  assert.equal(runs, 2);
  assert.equal(queue.sent.length, 0, "No queue hop between speakers");
  assert.equal((await readRound(bucket as any, OWNER, job.id))?.job.status, "done");
  // Past the chain budget the queue takes over again.
  const later = roundJob({ ids: [A, B] }, round => { round.id = "33333333-3333-4333-8333-333333333333"; });
  await writeRound(bucket as any, OWNER, later);
  const slow = { ...handlers, worker: async (request: any) => { runs++; clock += ROUND_CHAIN_MS; done.set(JSON.parse(request.body).jobId, answer("slow")); return json(202, {}); } };
  assert.equal(await runTeammateRoundStep(env, OWNER, later.id, { now: () => clock, pause: async (ms: number) => { clock += ms; }, handlers: slow }), "continued");
  assert.equal(queue.sent.length, 1);
  assert.ok(ROUND_CHAIN_MS + INLINE_RUN_MS < 15 * 60_000, "The last chained step still fits the consumer's wall time");
});

test("the admission pre-check is cached per owner and mode for a minute; a refusal or error is not", async () => {
  let clock = 0, calls = 0;
  const answers: Array<"ok" | "unavailable" | Error> = ["ok", "unavailable", "unavailable", new Error("rpc down"), "ok"];
  const decide = async () => { calls++; const next = answers.shift()!; if (next instanceof Error) throw next; return next; };
  const cached = cachedAccessDecision(decide as any, () => clock);
  assert.equal(await cached({} as any, "u", "chat"), "ok");
  assert.equal(await cached({} as any, "u", "chat"), "ok");
  assert.equal(calls, 1);
  assert.equal(await cached({} as any, "u", "solve"), "unavailable");
  assert.equal(await cached({} as any, "u", "solve"), "unavailable");
  assert.equal(calls, 3);
  clock += ACCESS_CACHE_MS;
  await assert.rejects(cached({} as any, "u", "chat"));
  assert.equal(await cached({} as any, "u", "chat"), "ok");
  assert.equal(calls, 5);
});

test("a room's task ports (online mode) also run the task inline, then read its result without the 2s polling", async () => {
  let ran = 0, pauses = 0, finished = false;
  const handlers = {
    submit: async () => json(202, { jobId: "j", status: "queued" }),
    status: async () => finished ? json(200, { status: "succeeded", response: answer("Hi") }) : json(200, { status: "queued" }),
    worker: async () => { ran++; finished = true; return json(202, { status: "succeeded" }); },
  };
  const tasks = studyTaskPorts({ R2_CONVERSATIONS: memoryBucket(), STUDY_JOBS: memoryQueue() } as any, OWNER, { handlers, pause: async () => { pauses++; } });
  await tasks.submit({ jobId: "j" });
  assert.deepEqual(await tasks.waitFor("j"), answer("Hi"));
  assert.equal(ran, 1);
  assert.equal(pauses, 0);
  // A later wait for the same task does not run it a second time.
  assert.deepEqual(await tasks.waitFor("j"), answer("Hi"));
  assert.equal(ran, 1);
});

test("streaming rounds (switch on) submit stream tasks; with the switch off (default) the task body is unchanged", async () => {
  for (const flag of [undefined, "0", "1"]) {
    const bodies: any[] = [];
    const handlers = { submit: async (event: any) => { bodies.push(JSON.parse(event.body)); return json(202, { jobId: "j", status: "queued" }); },
      status: async () => json(200, { status: "queued" }) };
    const env = { R2_CONVERSATIONS: memoryBucket(), STUDY_JOBS: memoryQueue(), STUDY_TEAMMATE_STREAM_ENABLED: flag } as any;
    await roundPorts(env, OWNER, roundJob().id, { handlers }).submit({ jobId: "j" });
    assert.equal(bodies[0].stream, flag === "1" ? true : undefined);
  }
});

test("a streamed task is left to the chat for a moment; when the chat holds it, the step follows it to the end", async () => {
  let clock = 0, statuses = 0;
  const pauses: number[] = [];
  const handlers = {
    submit: async () => json(202, { jobId: "j", status: "queued" }),
    status: async () => ++statuses < 4 ? json(200, { status: "running" }) : json(200, { status: "succeeded", response: answer("Hi") }),
    worker: async () => json(202, { status: "ignored" }),
  };
  const tasks = studyTaskPorts({ R2_CONVERSATIONS: memoryBucket(), STUDY_JOBS: memoryQueue() } as any, OWNER,
    { handlers, stream: true, singleCheck: true, now: () => clock, pause: async (ms: number) => { pauses.push(ms); clock += ms; } });
  await tasks.submit({ jobId: "j" });
  assert.deepEqual(await tasks.waitFor("j"), answer("Hi"));
  assert.deepEqual(pauses, [STREAM_CLAIM_GRACE_MS, FOLLOW_POLL_MS, FOLLOW_POLL_MS, FOLLOW_POLL_MS]);
});

test("a streamed task nobody claimed runs inline after the grace", async () => {
  let ran = 0, finished = false;
  const pauses: number[] = [];
  const handlers = {
    submit: async () => json(202, { jobId: "j", status: "queued" }),
    status: async () => finished ? json(200, { status: "succeeded", response: answer("Hi") }) : json(200, { status: "queued" }),
    worker: async () => { ran++; finished = true; return json(202, { status: "succeeded" }); },
  };
  const tasks = studyTaskPorts({ R2_CONVERSATIONS: memoryBucket(), STUDY_JOBS: memoryQueue() } as any, OWNER,
    { handlers, stream: true, singleCheck: true, pause: async (ms: number) => { pauses.push(ms); } });
  await tasks.submit({ jobId: "j" });
  assert.deepEqual(await tasks.waitFor("j"), answer("Hi"));
  assert.equal(ran, 1);
  assert.deepEqual(pauses, [STREAM_CLAIM_GRACE_MS]);
});

test("an inline step's provider call uses real HTTP, never the Queue dispatch adapter (09:02 unsupported_queue_target)", async () => {
  const adapter = queueFetch({ STUDY_JOBS: { send: async () => {} } } as any);
  // The adapter itself refuses a provider URL: this is what failed the inline run in 0 ms.
  await assert.rejects(adapter("https://api.deepseek.com/chat/completions", { method: "POST", body: "{}" }), /unsupported_queue_target/);
  let seen: any;
  const make = roundAnswerFactory({ DEEPSEEK_API_KEY: "offline" } as any, options => { seen = options; return async () => ({}); });
  make({ fetchImpl: adapter, getClient: () => null });
  assert.notEqual(seen.fetchImpl, adapter);
  assert.equal(seen.env.DEEPSEEK_API_KEY, "offline");
  const realFetch = globalThis.fetch;
  const urls: string[] = [];
  globalThis.fetch = (async (input: any) => { urls.push(String(input)); return new Response("{}"); }) as any;
  try { await seen.fetchImpl("https://api.deepseek.com/chat/completions", { method: "POST" }); }
  finally { globalThis.fetch = realFetch; }
  assert.deepEqual(urls, ["https://api.deepseek.com/chat/completions"]);
});
