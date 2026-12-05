import test from "node:test";
import assert from "node:assert/strict";
import { consumeAsyncJobMessage } from "../cloudflare/api/jobs/consumer.ts";
import { queueFetch } from "../cloudflare/api/jobs/legacy-runtime.ts";
import type { AsyncJobMessage, CloudflareEnv } from "../cloudflare/api/types.ts";

const JOB_ID = "11111111-1111-4111-8111-111111111111";

function queueMessage(body: AsyncJobMessage) {
  const calls: Array<{ action: string; delaySeconds?: number }> = [];
  return {
    calls,
    message: {
      body,
      ack() { calls.push({ action: "ack" }); },
      retry(options?: { delaySeconds?: number }) {
        calls.push({ action: "retry", delaySeconds: options?.delaySeconds });
      },
    },
  };
}

function env(overrides: Partial<CloudflareEnv> = {}): CloudflareEnv {
  return {
    ASSETS: { fetch: async () => new Response("asset") },
    ...overrides,
  };
}

test("Queue producer sends only family and durable record id", async () => {
  const sent: AsyncJobMessage[] = [];
  const fetchImpl = queueFetch(env({
    STUDY_JOBS: { send: async (message) => { sent.push(message); } },
  }));
  const response = await fetchImpl(
    "https://cloudflare-queue.invalid/practice-generation-worker-background",
    {
      method: "POST",
      body: JSON.stringify({ jobId: JOB_ID }),
    },
  );
  assert.equal(response.status, 202);
  assert.deepEqual(sent, [{ family: "practice_generation", jobId: JOB_ID }]);
  assert.equal(JSON.stringify(sent).includes("messages"), false);
  assert.equal(JSON.stringify(sent).includes("token"), false);
});

test("Queue consumer acknowledges completed or duplicate delivery", async () => {
  const queued = queueMessage({ family: "study_reply", jobId: JOB_ID });
  await consumeAsyncJobMessage(queued.message, env(), {
    run: async () => ({ statusCode: 202, body: JSON.stringify({ status: "ignored" }) }),
  });
  assert.deepEqual(queued.calls, [{ action: "ack" }]);
});

test("Queue consumer retries transient persistence and finalization failures", async () => {
  for (const result of [
    { statusCode: 503, body: JSON.stringify({ reason: "storage_unavailable" }) },
    { statusCode: 202, body: JSON.stringify({ status: "finalization_pending" }) },
  ]) {
    const queued = queueMessage({ family: "batch_check", jobId: JOB_ID });
    await consumeAsyncJobMessage(queued.message, env(), { run: async () => result });
    assert.deepEqual(queued.calls, [{ action: "retry", delaySeconds: 30 }]);
  }
});

test("Queue consumer retries unexpected dependency exceptions", async () => {
  const queued = queueMessage({ family: "card_generation", replacementId: JOB_ID });
  await consumeAsyncJobMessage(queued.message, env(), {
    run: async () => { throw new Error("temporary database outage"); },
  });
  assert.deepEqual(queued.calls, [{ action: "retry", delaySeconds: 30 }]);
});

test("Queue consumer discards malformed messages without touching a provider", async () => {
  let executions = 0;
  const queued = queueMessage({ family: "study_reply", jobId: "not-a-uuid" });
  await consumeAsyncJobMessage(queued.message, env(), {
    run: async () => { executions += 1; return { statusCode: 202 }; },
  });
  assert.equal(executions, 0);
  assert.deepEqual(queued.calls, [{ action: "ack" }]);
});

test("Queue adapter delays only the explicit study backup and never expands its payload", async () => {
  const sent: Array<{ message: AsyncJobMessage; options: unknown }> = [];
  const fetchImpl = queueFetch(env({ STUDY_JOBS: { send: async (message, options) => { sent.push({ message, options }); } } }));
  for (const [target, delay] of [
    ["study-reply", "4"], ["study-reply", "4000"], ["study-reply", "3"], ["batch-check", "4"],
    ["practice-generation", "4"], ["card-generation", "4"], ["study-reply", ""],
  ]) {
    await fetchImpl(`https://cloudflare-queue.invalid/${target}-worker-background`, {
      method: "POST", headers: { "x-study-queue-delay-seconds": delay },
      body: JSON.stringify({ jobId: JOB_ID, messages: "private", delaySeconds: 4, deliveryMode: "durable_stream" }),
    });
  }
  assert.deepEqual(sent[0], { message: { family: "study_reply", jobId: JOB_ID }, options: { delaySeconds: 4 } });
  assert.ok(sent.slice(1).every(item => item.options === undefined));
  assert.ok(sent.every(item => Object.keys(item.message).sort().join(",") === "family,jobId"));
});

test("A server-side caller that runs reply tasks itself sends their queue message only as a delayed backup", async () => {
  const sent: Array<{ message: AsyncJobMessage; options: unknown }> = [];
  const fetchImpl = queueFetch(env({ STUDY_JOBS: { send: async (message, options) => { sent.push({ message, options }); } } }), { studyReplyDelaySeconds: 15 });
  for (const [target, delay] of [["study-reply", ""], ["study-reply", "4"], ["batch-check", ""]]) {
    await fetchImpl(`https://cloudflare-queue.invalid/${target}-worker-background`, {
      method: "POST", headers: { "x-study-queue-delay-seconds": delay }, body: JSON.stringify({ jobId: JOB_ID }),
    });
  }
  assert.deepEqual(sent.map(item => item.options), [{ delaySeconds: 15 }, { delaySeconds: 15 }, undefined]);
});
