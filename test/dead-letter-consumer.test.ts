import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import worker from "../cloudflare/worker.ts";
import { consumeAsyncJobMessage, validMessage } from "../cloudflare/api/jobs/consumer.ts";
import { STUDY_JOBS_DEAD_LETTER_QUEUE } from "../cloudflare/api/jobs/constants.ts";
import { consumeDeadLetterBatch, consumeDeadLetterMessage } from "../cloudflare/api/jobs/dead-letter-consumer.ts";
import { updateOwnedJob, isExecutionLost } from "../cloudflare/compat/_lib/job-execution-fencing.ts";
import type { AsyncJobMessage, CloudflareEnv } from "../cloudflare/api/types.ts";

const ID = "11111111-1111-4111-8111-111111111111";
const USER = "22222222-2222-4222-8222-222222222222";
const tables = {
  study_reply: "study_reply_jobs", batch_check: "batch_check_jobs",
  practice_generation: "practice_generation_jobs", card_generation: "card_generation_jobs",
} as const;
type Row = Record<string, any>;

function fixture(initial?: Row, behavior: { insert?: "error" | "hang"; beforeUpdate?: () => void } = {}) {
  const rows = new Map<string, Row>();
  if (initial) rows.set(ID, {
    id: ID, user_id: USER, attempt_count: 2, billing_status: "pending", billing_finalized_at: null,
    request_payload: { retained: true }, ...initial,
  });
  const writes: Array<{ table: string; changes: Row; filters: string[] }> = [];
  const inserts: Row[] = [];
  let aborted = false;
  const client = {
    from(table: string) {
      let action: "select" | "update" | "insert" = "select";
      let changes: Row = {};
      let fields = "";
      const predicates: Array<(row: Row) => boolean> = [];
      const filters: string[] = [];
      function runUpdate() {
        behavior.beforeUpdate?.();
        const row = rows.get(ID);
        writes.push({ table, changes, filters });
        if (table === "batch_check_jobs") assert.notEqual(changes.request_payload, null);
        if (row && predicates.every(predicate => predicate(row))) {
          const updated = { ...row, ...changes };
          rows.set(ID, updated);
          return { data: fields === "*" ? updated : [{ id: ID }], error: null };
        }
        return { data: fields === "*" ? null : [], error: null };
      }
      const builder = {
        select(value: string) { fields = value; return builder; },
        update(value: Row) { action = "update"; changes = value; return builder; },
        insert(value: Row) { action = "insert"; changes = value; return builder; },
        eq(key: string, value: unknown) { filters.push(`${key}=${String(value)}`); predicates.push(row => row[key] === value); return builder; },
        is(key: string, value: null) { filters.push(`${key}=null`); predicates.push(row => row[key] == value); return builder; },
        not(key: string, _op: string, value: null) { filters.push(`${key}!=null`); predicates.push(row => row[key] != value); return builder; },
        abortSignal(signal: AbortSignal) { signal.addEventListener("abort", () => { aborted = true; }); return builder; },
        async maybeSingle() {
          if (action === "update") return runUpdate();
          if (table.startsWith("practice") || table.startsWith("card")) assert.equal(fields, "id,user_id,status");
          return { data: rows.get(ID) || null, error: null };
        },
        then(resolve: (value: unknown) => void) {
          if (action === "insert") {
            inserts.push(changes);
            if (behavior.insert === "hang") return;
            resolve(behavior.insert === "error" ? { error: { code: "unavailable" } } : { data: null, error: null });
            return;
          }
          assert.equal(action, "update");
          resolve(runUpdate());
        },
      };
      return builder;
    },
  };
  return { rows, writes, inserts, client, get aborted() { return aborted; } };
}

function envelope(body: unknown) {
  const calls: string[] = [];
  return { calls, message: { body: body as AsyncJobMessage, ack() { calls.push("ack"); }, retry() { calls.push("retry"); } } };
}

function env(): CloudflareEnv { return { ASSETS: { fetch: async () => new Response("asset") } }; }

async function deliver(body: AsyncJobMessage, data: ReturnType<typeof fixture>, options: Record<string, unknown> = {}) {
  const item = envelope(body);
  await consumeDeadLetterMessage(item.message, env(), { client: data.client, ...options });
  assert.deepEqual(item.calls, ["ack"]);
  return data.inserts[0];
}

for (const family of Object.keys(tables) as Array<keyof typeof tables>) {
  const body = { family, jobId: ID } as AsyncJobMessage;
  test(`${family}: default adapter closes queued only when safe`, async () => {
    const data = fixture({ status: "queued", provider_started_at: null, parsed_result: null, reservation_key: null });
    const letter = await deliver(body, data);
    assert.equal(data.rows.get(ID)?.status, "failed");
    assert.equal(letter.action, "released");
    assert.equal(data.writes.length, 1);
    assert.ok(data.writes[0].filters.includes("status=queued"));
    if (family === "study_reply" || family === "batch_check") {
      assert.equal(data.rows.get(ID)?.attempt_count, 3);
      assert.equal(data.writes[0].changes.attempt_count, 3);
      assert.ok(data.writes[0].filters.includes("attempt_count=2"));
      assert.ok(data.writes[0].filters.includes("reservation_key=null"));
      assert.ok(data.writes[0].filters.includes("provider_started_at=null"));
      assert.ok(data.writes[0].filters.includes("parsed_result=null"));
      if (family === "batch_check") assert.equal(Object.hasOwn(data.writes[0].changes, "request_payload"), false);
    }
  });
  test(`${family}: default adapter treats running conservatively`, async () => {
    const data = fixture({ status: "running", provider_started_at: null, parsed_result: null, reservation_key: null });
    const letter = await deliver(body, data);
    if (family === "study_reply" || family === "batch_check") {
      assert.equal(data.rows.get(ID)?.status, "running");
      assert.equal(letter.action, "manual_review");
      assert.equal(letter.note, "possibly_active_execution");
      assert.equal(data.rows.get(ID)?.attempt_count, 2);
      assert.equal(data.rows.get(ID)?.billing_status, "pending");
      assert.equal(data.rows.get(ID)?.billing_finalized_at, null);
      assert.equal(data.writes.length, 0);
    } else {
      assert.equal(data.rows.get(ID)?.status, "running");
      assert.equal(letter.action, "manual_review");
      assert.equal(letter.note, "no_provider_receipt");
      assert.equal(data.writes.length, 0);
    }
  });
  test(`${family}: saved result decision does not discard evidence`, async () => {
    const data = fixture({ status: "running", provider_started_at: null, parsed_result: { safe: true }, reservation_key: "reserved" });
    const letter = await deliver(body, data);
    if (family === "study_reply" || family === "batch_check") {
      assert.equal(data.rows.get(ID)?.status, "needs_reconcile");
      assert.deepEqual(data.rows.get(ID)?.parsed_result, { safe: true });
      assert.equal(letter.action, "reconcile_pending");
    } else {
      assert.equal(data.rows.get(ID)?.status, "running");
      assert.equal(letter.action, "manual_review");
    }
  });
  test(`${family}: provider started decision remains unresolved`, async () => {
    const data = fixture({ status: "running", provider_started_at: "2026-10-31T00:00:00Z", parsed_result: null, reservation_key: "reserved" });
    const letter = await deliver(body, data);
    if (family === "study_reply" || family === "batch_check") assert.equal(data.rows.get(ID)?.status, "needs_reconcile");
    else assert.equal(data.rows.get(ID)?.status, "running");
    assert.equal(letter.action, "manual_review");
  });
  test(`${family}: both terminal states remain terminal`, async () => {
    for (const status of ["succeeded", "failed"]) {
      const data = fixture({ status });
      const letter = await deliver(body, data);
      assert.equal(letter.action, "terminal");
      assert.equal(data.writes.length, 0);
    }
  });
}

test("study and batch empty needs_reconcile windows preserve ownership and billing", async () => {
  for (const family of ["study_reply", "batch_check"] as const) {
    const data = fixture({
      status: "needs_reconcile", attempt_count: 8, provider_started_at: null,
      parsed_result: null, reservation_key: null, billing_status: "pending", billing_finalized_at: null,
    });
    const before = { ...data.rows.get(ID) };
    const calls: unknown[] = [];
    const letter = await deliver({ family, jobId: ID }, data, {
      terminateUnstarted: async (input: unknown) => { calls.push(input); return true; },
    });
    assert.equal(letter.action, "manual_review");
    assert.equal(letter.note, "possibly_active_execution");
    assert.deepEqual(data.rows.get(ID), before);
    assert.equal(data.writes.length, 0);
    assert.deepEqual(calls, []);
  }
});

test("reserved study and batch jobs require an atomic terminator; all-free jobs do not", async () => {
  for (const family of ["study_reply", "batch_check"] as const) {
    const body = { family, jobId: ID };
    const reserved = fixture({ status: "queued", provider_started_at: null, parsed_result: null, reservation_key: "reserved" });
    assert.equal((await deliver(body, reserved)).note, "pending_atomic_cleanup");
    assert.equal(reserved.rows.get(ID)?.status, "queued");
    assert.equal(reserved.writes.length, 0);
    const calls: unknown[] = [];
    const atomic = fixture({ status: "running", provider_started_at: null, parsed_result: null, reservation_key: "reserved" });
    const letter = await deliver(body, atomic, { terminateUnstarted: async (input: unknown) => { calls.push(input); return true; } });
    assert.equal(letter.action, "released");
    assert.deepEqual(calls, [{ family, jobId: ID, userId: USER, attemptCount: 2, reservationKey: "reserved" }]);
    assert.equal(atomic.writes.length, 0);
    const rejected = fixture({ status: "running", provider_started_at: null, parsed_result: null, reservation_key: "reserved" });
    assert.equal((await deliver(body, rejected, { terminateUnstarted: async () => false })).note, "concurrent_change");
  }
});

test("queued unreserved failure closes with a new epoch; old epoch cannot write", async () => {
  for (const family of ["study_reply", "batch_check"] as const) {
    const data = fixture({ status: "queued", attempt_count: 8,
      provider_started_at: null, parsed_result: null, reservation_key: null });
    const letter = await deliver({ family, jobId: ID }, data);
    assert.equal(letter.action, "released");
    assert.equal(data.rows.get(ID)?.status, "failed");
    assert.equal(data.rows.get(ID)?.attempt_count, 9);
    await assert.rejects(
      updateOwnedJob(data.client, tables[family], ID, 8, { status: "succeeded" }),
      isExecutionLost,
    );
    assert.equal(data.rows.get(ID)?.status, "failed");
    assert.equal(data.rows.get(ID)?.billing_status, "not_required");
    assert.ok(data.rows.get(ID)?.billing_finalized_at);
    assert.equal(data.writes[0].changes.billing_status, "not_required");
    assert.equal(data.writes[0].changes.billing_finalized_at, data.writes[0].changes.finished_at);
    assert.equal(data.writes[0].changes.billing_finalized_at, data.writes[0].changes.updated_at);
  }
});

test("queued read followed by a concurrent claim cannot fail the new epoch", async () => {
  for (const family of ["study_reply", "batch_check"] as const) {
    const data = fixture({ status: "queued", attempt_count: 4,
      provider_started_at: null, parsed_result: null, reservation_key: null }, {
      beforeUpdate() {
        const row = data.rows.get(ID)!;
        row.status = "running";
        row.attempt_count = 5;
      },
    });
    const letter = await deliver({ family, jobId: ID }, data);
    assert.equal(letter.action, "manual_review");
    assert.equal(letter.note, "concurrent_change");
    assert.equal(data.rows.get(ID)?.status, "running");
    assert.equal(data.rows.get(ID)?.attempt_count, 5);
    assert.equal(data.rows.get(ID)?.billing_status, "pending");
    assert.equal(data.writes.length, 1);
  }
});

test("unstarted compare-and-set refuses a concurrent provider start", async () => {
  const data = fixture({ status: "queued", provider_started_at: null, parsed_result: null, reservation_key: null }, {
    beforeUpdate() { data.rows.get(ID)!.provider_started_at = "2026-10-31T01:00:00Z"; },
  });
  const letter = await deliver({ family: "study_reply", jobId: ID }, data);
  assert.equal(letter.note, "concurrent_change");
  assert.equal(data.rows.get(ID)?.attempt_count, 2);
  assert.equal(data.rows.get(ID)?.status, "queued");
});

test("replacement jobs use their own table and queued cleanup shape", async () => {
  for (const family of ["practice_generation", "card_generation"] as const) {
    for (const status of ["queued", "running", "succeeded", "failed"]) {
      const data = fixture({ status });
      const letter = await deliver({ family, replacementId: ID }, data);
      assert.equal(letter.job_kind, "replacement");
      if (status === "queued") {
        assert.equal(data.writes[0].table, family === "practice_generation" ? "practice_generation_replacements" : "card_generation_replacements");
        assert.equal(data.writes[0].changes.request_payload, null);
        assert.equal(data.rows.get(ID)?.status, "failed");
      } else {
        assert.equal(data.rows.get(ID)?.status, status);
        assert.equal(data.writes.length, 0);
        assert.equal(letter.action, status === "running" ? "manual_review" : "terminal");
      }
    }
  }
});

test("missing, malformed, unknown, and new-family messages always ack safely", async () => {
  const data = fixture();
  assert.equal((await deliver({ family: "study_reply", jobId: ID }, data)).action, "missing");
  for (const body of [{ family: "unknown", jobId: ID, private: "secret" }, { family: "__proto__", jobId: ID },
    { family: "toString", jobId: ID }, { family: "study_reply", jobId: "bad" },
    { family: "notebook_material_recognition", jobId: ID }, { family: "teammate_round", ownerId: USER, roundId: ID }]) {
    const item = envelope(body);
    await consumeDeadLetterMessage(item.message, env(), { client: data.client });
    assert.deepEqual(item.calls, ["ack"]);
  }
  assert.equal(data.inserts.length, 1);
});

test("new-family log contains validated identity and no message body", async () => {
  const entries: unknown[][] = [];
  const original = console.error;
  console.error = (...args: unknown[]) => { entries.push(args); };
  try {
    const item = envelope({ family: "teammate_round", ownerId: USER, roundId: ID });
    await consumeDeadLetterMessage(item.message, env());
    assert.deepEqual(item.calls, ["ack"]);
    assert.equal(entries[0][0], "[dead-letter]");
    assert.deepEqual(entries[0][1], { family: "teammate_round", ownerId: USER, roundId: ID,
      action: "manual_review", code: "new_family_manual_review" });
    const invalid = envelope({ family: "study_reply", jobId: ID, secret: "private body" });
    await consumeDeadLetterMessage(invalid.message, env());
    assert.equal(JSON.stringify(entries).includes("private body"), false);
  } finally { console.error = original; }
});

test("memory review dead letter only logs validated identity and acknowledges", async () => {
  const entries: unknown[][] = [];
  let clientReads = 0;
  const original = console.error;
  console.error = (...args: unknown[]) => { entries.push(args); };
  const options = Object.defineProperty({}, "client", {
    get() { clientReads += 1; throw new Error("client must not be accessed"); },
  });
  try {
    const item = envelope({ family: "memory_review", ownerId: USER, conversationId: "conversation-1",
      token: "33333333-3333-4333-8333-333333333333" });
    await consumeDeadLetterMessage(item.message, env(), options);
    assert.deepEqual(item.calls, ["ack"]);
    assert.equal(clientReads, 0);
    assert.equal(entries.length, 1);
    assert.equal(entries[0][0], "[dead-letter]");
    assert.deepEqual(entries[0][1], { family: "memory_review", ownerId: USER, conversationId: "conversation-1",
      action: "manual_review", code: "new_family_manual_review" });
    const logged = JSON.stringify(entries);
    assert.equal(logged.includes("33333333-3333-4333-8333-333333333333"), false);
    assert.equal(logged.includes("student text"), false);
  } finally { console.error = original; }
});

test("DLQ accepts primary consumer payloads and maps validated durable IDs", async () => {
  const validAndEquivalent: Array<{ body: unknown; family: string; table: string; jobKind: string }> = [
    { body: { family: "study_reply", jobId: ID, replacementId: USER, private: "secret" }, family: "study_reply", table: "study_reply_jobs", jobKind: "generation" },
    { body: { family: "batch_check", jobId: ID, replacementId: USER }, family: "batch_check", table: "batch_check_jobs", jobKind: "generation" },
    { body: { family: "practice_generation", jobId: ID, replacementId: "", extra: "ignored" }, family: "practice_generation", table: "practice_generation_jobs", jobKind: "generation" },
    { body: { family: "practice_generation", jobId: null, replacementId: ID }, family: "practice_generation", table: "practice_generation_replacements", jobKind: "replacement" },
    { body: { family: "card_generation", jobId: ID, replacementId: false }, family: "card_generation", table: "card_generation_jobs", jobKind: "generation" },
    { body: { family: "card_generation", jobId: 0, replacementId: ID }, family: "card_generation", table: "card_generation_replacements", jobKind: "replacement" },
  ];
  for (const item of validAndEquivalent) {
    assert.equal(validMessage(item.body), true, item.family + " should be accepted by the primary consumer");
    const data = fixture({ status: "queued", provider_started_at: null, parsed_result: null, reservation_key: null });
    await deliver(item.body as AsyncJobMessage, data);
    assert.equal(data.writes[0].table, item.table);
    assert.equal(data.inserts[0].family, item.family);
    assert.equal(data.inserts[0].job_kind, item.jobKind);
  }

  const rejected = [
    { family: "practice_generation", jobId: ID, replacementId: USER },
    { family: "card_generation", jobId: ID, replacementId: USER },
    { family: "notebook_material_recognition", jobId: ID, extra: "reject" },
    { family: "teammate_round", ownerId: USER, roundId: ID, extra: "reject" },
    { family: "unknown", jobId: ID },
    { family: "study_reply", jobId: "bad" },
  ];
  for (const body of rejected) {
    assert.equal(validMessage(body), false, "invalid payload should be rejected");
    const data = fixture();
    const item = envelope(body);
    await consumeDeadLetterMessage(item.message, env(), { client: data.client });
    assert.deepEqual(item.calls, ["ack"]);
    assert.equal(data.inserts.length, 0);
  }

  const mainAccepted: AsyncJobMessage[] = [];
  const mainCases = [
    { family: "study_reply", jobId: ID, private: "secret" },
    { family: "practice_generation", jobId: ID, replacementId: null },
    { family: "practice_generation", jobId: null, replacementId: ID },
    ...rejected,
  ];
  for (const body of mainCases) {
    const item = envelope(body);
    await consumeAsyncJobMessage(item.message, env(), {
      run: async (message) => { mainAccepted.push(message); return { statusCode: 200 }; },
    });
    assert.deepEqual(item.calls, ["ack"]);
  }
  assert.deepEqual(mainAccepted.map(message => message.family), ["study_reply", "practice_generation", "practice_generation"]);
});

test("wrangler JSONC names the shared DLQ and Worker routes only that exact queue", async () => {
  const source = await readFile(new URL("../wrangler.jsonc", import.meta.url), "utf8");
  const config = JSON.parse(source.replace(/^\s*\/\/.*$/gm, ""));
  const consumers = config.queues?.consumers;
  assert.ok(Array.isArray(consumers) && consumers.length > 0);
  const primaryQueue = config.queues?.producers?.find((producer: { binding?: string }) =>
    producer.binding === "STUDY_JOBS")?.queue;
  assert.equal(primaryQueue, "studywam-candidate-jobs");
  const primaryConsumer = consumers.find((consumer: { queue?: string }) => consumer.queue === primaryQueue);
  assert.ok(primaryConsumer);
  assert.equal(primaryConsumer.dead_letter_queue, STUDY_JOBS_DEAD_LETTER_QUEUE);
  const dlqConsumers = consumers.filter((consumer: { queue?: string }) => consumer.queue === STUDY_JOBS_DEAD_LETTER_QUEUE);
  assert.equal(dlqConsumers.length, 1);
  const dlqConsumer = dlqConsumers[0];
  assert.ok(dlqConsumer);
  assert.equal(dlqConsumer.max_retries, 0);
  assert.equal(dlqConsumer.max_batch_size, 1);
  assert.equal("dead_letter_queue" in dlqConsumer, false);
  assert.equal(config.queues?.producers?.some((producer: { queue?: string }) =>
    producer.queue === STUDY_JOBS_DEAD_LETTER_QUEUE), false);
  for (const queue of [STUDY_JOBS_DEAD_LETTER_QUEUE, "studywam-candidate-jobs", undefined, STUDY_JOBS_DEAD_LETTER_QUEUE + "-extra"]) {
    const item = envelope({ family: "study_reply", jobId: ID });
    await worker.queue({ queue, messages: [item.message] }, env());
    assert.deepEqual(item.calls, queue === STUDY_JOBS_DEAD_LETTER_QUEUE ? ["ack"] : ["retry"], queue || "undefined queue is normal");
  }
});

test("insert failures and timeouts do not prevent ack or cleanup", async () => {
  for (const insert of ["error", "hang"] as const) {
    const data = fixture({ status: "queued", reservation_key: null, provider_started_at: null, parsed_result: null }, { insert });
    const item = envelope({ family: "study_reply", jobId: ID });
    await consumeDeadLetterMessage(item.message, env(), { client: data.client, insertTimeoutMs: 5 });
    assert.deepEqual(item.calls, ["ack"]);
    assert.equal(data.rows.get(ID)?.status, "failed");
    if (insert === "hang") assert.equal(data.aborted, true);
  }
});

test("concurrent row change and cleanup failure leave the job safe", async () => {
  const changed = fixture({ status: "queued", reservation_key: null, provider_started_at: null, parsed_result: null }, {
    beforeUpdate() { changed.rows.get(ID)!.reservation_key = "new-reservation"; },
  });
  const letter = await deliver({ family: "batch_check", jobId: ID }, changed);
  assert.equal(letter.note, "concurrent_change");
  assert.equal(changed.rows.get(ID)?.status, "queued");
  const failed = fixture({ status: "queued", reservation_key: "reserved", provider_started_at: null, parsed_result: null });
  const result = await deliver({ family: "batch_check", jobId: ID }, failed, { terminateUnstarted: async () => { throw new Error("private details"); } });
  assert.equal(result.note, "cleanup_failed");
  assert.equal(result.user_id, USER);
  assert.equal(result.job_status_before, "queued");
  assert.equal(failed.rows.get(ID)?.status, "queued");
});

test("batch processing isolates failures and acknowledges every message", async () => {
  const data = fixture({ status: "queued", reservation_key: null, provider_started_at: null, parsed_result: null });
  const items = [envelope({ family: "study_reply", jobId: ID }), envelope({ family: "study_reply", jobId: "bad" })];
  await consumeDeadLetterBatch({ messages: items.map(item => item.message) }, env(), { client: data.client });
  assert.deepEqual(items.map(item => item.calls), [["ack"], ["ack"]]);
});

test("Worker queue routes the named DLQ to ack and normal queue to retry", async () => {
  const dlq = envelope({ family: "study_reply", jobId: ID });
  await worker.queue({ queue: STUDY_JOBS_DEAD_LETTER_QUEUE, messages: [dlq.message] }, env());
  assert.deepEqual(dlq.calls, ["ack"]);
  const normal = envelope({ family: "study_reply", jobId: ID });
  await worker.queue({ queue: "studywam-candidate-jobs", messages: [normal.message] }, env());
  assert.deepEqual(normal.calls, ["retry"]);
});
