import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";

const base = new URL("../", import.meta.url);
const userId = "00000000-0000-4000-8000-000000000001";
const pendingUserId = "00000000-0000-4000-8000-000000000002";
const unknownUserId = "00000000-0000-4000-8000-000000000003";
const retryableUserId = "00000000-0000-4000-8000-000000000004";
const settledJobId = "00000000-0000-4000-8000-000000000011";
const pendingJobId = "00000000-0000-4000-8000-000000000012";
const staleUnknownJobId = "00000000-0000-4000-8000-000000000013";
const staleRetryableJobId = "00000000-0000-4000-8000-000000000014";
const overBudgetJobId = "00000000-0000-4000-8000-000000000015";
const untouchedJobId = "00000000-0000-4000-8000-000000000016";
const staleDispatchStudyJobId = "00000000-0000-4000-8000-000000000017";
const recoveryStudyJobId = "00000000-0000-4000-8000-000000000018";
const staleBatchJobId = "00000000-0000-4000-8000-000000000019";
const operationId = "study-operation-1";
const now = "2026-09-10T00:00:00.000Z";
const old = "2026-09-09T23:00:00.000Z";

async function createDatabase() {
  const db = new PGlite();
  await db.exec(`
    create role anon;
    create role authenticated;
    create role service_role bypassrls;
    create schema auth;
    create table auth.users(id uuid primary key, email text);
    create table public.token_usage_ledger(
      reservation_key text primary key,
      user_id uuid not null,
      provider text not null default 'deepseek',
      provider_model text,
      model_key text not null default 'default',
      reserved_credits integer not null default 1,
      charged_credits integer,
      calculated_credits integer,
      released_credits integer not null default 0,
      status text not null,
      provider_started_at timestamptz,
      provider_completed_at timestamptz,
      settled_at timestamptz,
      input_tokens integer,
      output_tokens integer,
      reasoning_tokens integer,
      image_tokens integer,
      provider_usage_available boolean not null default false,
      image_tokens_reported boolean not null default false,
      metadata jsonb not null default '{}'::jsonb
    );
  `);
  await db.exec(await readFile(new URL("../supabase_study_reply_jobs.sql", import.meta.url), "utf8"));
  await db.exec(await readFile(new URL("../supabase_study_reply_jobs_receipts.sql", import.meta.url), "utf8"));
  await db.exec(await readFile(new URL("../supabase_batch_check_jobs.sql", import.meta.url), "utf8"));
  await db.exec(await readFile(new URL("../supabase_batch_check_jobs_b1_b5.sql", import.meta.url), "utf8"));
  await db.exec(await readFile(new URL("../supabase_batch_check_jobs_ef.sql", import.meta.url), "utf8"));
  await db.exec(await readFile(new URL("../supabase_cf_job_001_execution_fencing.sql", import.meta.url), "utf8"));
  await db.query(
    "insert into auth.users(id,email) values($1,$2),($3,$4),($5,$6),($7,$8)",
    [
      userId,
      "receipt@test.invalid",
      pendingUserId,
      "pending@test.invalid",
      unknownUserId,
      "unknown@test.invalid",
      retryableUserId,
      "retryable@test.invalid",
    ],
  );
  return db;
}

test("study reply receipt SQL supports durable replay and stale-state separation", async () => {
  const db = await createDatabase();
  try {
    await db.query(
      `insert into public.study_reply_jobs(id,user_id,mode,status,billing_operation_id,request_payload)
       values($1,$2,'solve','running',$3,$4::jsonb)`,
      [settledJobId, userId, operationId, JSON.stringify({ modelKey: "default" })],
    );
    await db.query(
      `insert into public.token_usage_ledger(reservation_key,user_id,status,reserved_credits)
       values($1,$2,'provider_started',12)`,
      ["study-reservation-1", userId],
    );

    const parsedResult = { content: [{ type: "text", text: "durable answer" }] };
    const firstReceipt = await db.query(
      `select * from public.persist_study_reply_provider_result(
        $1::uuid,$2::text,$3::integer,$4::text,$5::text,$6::text,$7::jsonb,$8::boolean,$9::text,$10::jsonb
      )`,
      [
        settledJobId,
        operationId,
        0,
        "deepseek",
        "deepseek-flash",
        "provider-request-1",
        JSON.stringify({ prompt_tokens: 100, completion_tokens: 20 }),
        true,
        "stop",
        JSON.stringify(parsedResult),
      ],
    );
    assert.equal(firstReceipt.rows[0].provider_request_id, "provider-request-1");
    assert.deepEqual(firstReceipt.rows[0].parsed_result, parsedResult);

    await db.query(
      `update public.token_usage_ledger
          set status='settled', charged_credits=1, released_credits=11
        where reservation_key=$1`,
      ["study-reservation-1"],
    );
    await db.query(
      `select * from public.mark_study_reply_billing_finalized($1::uuid,$2::text,$3::integer,'settled',$4::jsonb)`,
      [settledJobId, operationId, 0, JSON.stringify({ billing: { chargedCredits: 1 } })],
    );
    const firstResponse = { statusCode: 200, body: JSON.stringify(parsedResult) };
    const finalized = await db.query(
      `select * from public.finalize_study_reply_job($1::uuid,$2::text,$3::integer,$4::jsonb,null::jsonb)`,
      [settledJobId, operationId, 0, JSON.stringify(firstResponse)],
    );
    assert.equal(finalized.rows[0].status, "succeeded");

    const replayed = await db.query(
      `select * from public.finalize_study_reply_job($1::uuid,$2::text,$3::integer,$4::jsonb,null::jsonb)`,
      [settledJobId, operationId, 0, JSON.stringify({ statusCode: 200, body: "replacement" })],
    );
    assert.deepEqual(replayed.rows[0].response, firstResponse);

    await db.query(
      `insert into public.study_reply_jobs(id,user_id,mode,status,billing_operation_id,updated_at,heartbeat_at,started_at,parsed_result,billing_status)
       values($1,$2,'solve','running',$3,$4,$4,$4,$5::jsonb,'over_budget')`,
      [overBudgetJobId, unknownUserId, "study-operation-over-budget", now, JSON.stringify(parsedResult)],
    );
    await db.query(
      `insert into public.study_reply_jobs(id,user_id,mode,status,billing_operation_id,updated_at,heartbeat_at,started_at)
       values($1,$2,'solve','running',$3,$4,$4,$4)`,
      [untouchedJobId, userId, "study-operation-untouched", now],
    );
    const overBudgetFinalization = await db.query(
      `select * from public.finalize_study_reply_job($1::uuid,$2::text,$3::integer,null::jsonb,$4::jsonb)`,
      [
        overBudgetJobId,
        "study-operation-over-budget",
        0,
        JSON.stringify({ statusCode: 429, body: JSON.stringify({ reason: "actual_usage_exceeds_balance" }) }),
      ],
    );
    assert.equal(overBudgetFinalization.rows[0].status, "failed");
    assert.equal(
      (await db.query("select status from public.study_reply_jobs where id=$1", [untouchedJobId])).rows[0].status,
      "running",
    );

    await db.query(
      `insert into public.token_usage_ledger(reservation_key,user_id,status,reserved_credits)
       values($1,$2,'provider_completed',12)`,
      ["study-reservation-pending", pendingUserId],
    );
    await db.query(
      `insert into public.study_reply_jobs(id,user_id,mode,status,billing_operation_id,reservation_key,reserved_credits,updated_at,heartbeat_at,started_at,parsed_result,billing_status)
       values($1,$2,'solve','running',$3,$4,12,$5,$5,$5,$6::jsonb,'pending')`,
      [pendingJobId, pendingUserId, "study-operation-pending", "study-reservation-pending", now, JSON.stringify(parsedResult)],
    );
    const pendingFinalization = await db.query(
      `select status from public.finalize_study_reply_job($1::uuid,$2::text,$3::integer,$4::jsonb,null::jsonb)`,
      [pendingJobId, "study-operation-pending", 0, JSON.stringify({ statusCode: 200, body: "answer" })],
    );
    assert.equal(pendingFinalization.rows[0].status, "running");

    await db.query(
      `insert into public.study_reply_jobs(id,user_id,mode,status,billing_operation_id,updated_at,heartbeat_at,started_at,provider_started_at)
       values($1,$2,'solve','running',$3,$4,$4,$4,$4)`,
      [staleUnknownJobId, unknownUserId, "study-operation-unknown", old],
    );
    const unknownClaim = await db.query(
      `select * from public.claim_study_reply_job($1::uuid,$2::timestamptz)`,
      [staleUnknownJobId, now],
    );
    assert.equal(unknownClaim.rows.length, 0);
    assert.equal(
      (await db.query("select status from public.study_reply_jobs where id=$1", [staleUnknownJobId])).rows[0].status,
      "needs_reconcile",
    );
    assert.equal(
      (await db.query("select attempt_count from public.study_reply_jobs where id=$1", [staleUnknownJobId])).rows[0].attempt_count,
      1,
    );

    await db.query(
      `insert into public.study_reply_jobs(id,user_id,mode,status,billing_operation_id,updated_at,heartbeat_at,started_at)
       values($1,$2,'solve','running',$3,$4,$4,$4)`,
      [staleRetryableJobId, retryableUserId, "study-operation-retry", old],
    );
    const retryableClaim = await db.query(
      `select * from public.claim_study_reply_job($1::uuid,$2::timestamptz)`,
      [staleRetryableJobId, now],
    );
    assert.equal(retryableClaim.rows[0].status, "running");
    assert.equal(retryableClaim.rows[0].attempt_count, 1);
  } finally {
    await db.close();
  }
});

test("CF-JOB-001 stale retry/recovery and batch lifecycle writes require the current epoch", async () => {
  const db = await createDatabase();
  try {
    await db.query(
      `insert into public.study_reply_jobs(
        id,user_id,mode,status,billing_operation_id,request_payload,attempt_count,updated_at,heartbeat_at
      ) values($1,$2,'solve','running',$3,'{}'::jsonb,2,$4,$4)`,
      [staleDispatchStudyJobId, userId, "study-operation-stale-dispatch", old],
    );

    const staleStudyLease = await db.query(
      `select * from public.lease_study_reply_dispatch($1::uuid,$2::text,$3::integer,$4::integer)`,
      [staleDispatchStudyJobId, "running", 1, 0],
    );
    assert.equal(staleStudyLease.rows.length, 0);
    assert.equal(
      (await db.query("select dispatch_attempt_count from public.study_reply_jobs where id=$1", [staleDispatchStudyJobId])).rows[0].dispatch_attempt_count,
      0,
    );

    const currentStudyLease = await db.query(
      `select * from public.lease_study_reply_dispatch($1::uuid,$2::text,$3::integer,$4::integer)`,
      [staleDispatchStudyJobId, "running", 2, 0],
    );
    assert.equal(currentStudyLease.rows.length, 1);
    assert.equal(currentStudyLease.rows[0].dispatch_attempt_count, 1);

    const parsedResult = { content: [{ type: "text", text: "recoverable" }] };
    await db.query(
      `insert into public.study_reply_jobs(
        id,user_id,mode,status,billing_operation_id,request_payload,parsed_result,billing_status,attempt_count,updated_at,heartbeat_at
      ) values($1,$2,'solve','running',$3,'{}'::jsonb,$4::jsonb,'not_required',1,$5,$5)`,
      [recoveryStudyJobId, pendingUserId, "study-operation-recovery", JSON.stringify(parsedResult), old],
    );
    const recoveryClaim = await db.query(
      `select * from public.claim_study_reply_job($1::uuid,$2::timestamptz)`,
      [recoveryStudyJobId, now],
    );
    assert.equal(recoveryClaim.rows[0].status, "running");
    assert.equal(recoveryClaim.rows[0].attempt_count, 2);
    const staleRecoveryLease = await db.query(
      `select * from public.lease_study_reply_dispatch($1::uuid,$2::text,$3::integer,$4::integer)`,
      [recoveryStudyJobId, "running", 1, 0],
    );
    assert.equal(staleRecoveryLease.rows.length, 0);

    const batchOperationId = "batch-operation-stale-epoch";
    await db.query(
      `insert into public.batch_check_jobs(
        id,user_id,status,request_payload,billing_operation_id,attempt_count,heartbeat_at
      ) values($1,$2,'running','{}'::jsonb,$3,2,$4)`,
      [staleBatchJobId, userId, batchOperationId, old],
    );

    const stalePersist = await db.query(
      `select * from public.persist_batch_check_provider_result(
        $1::uuid,$2::text,$3::integer,$4::jsonb,$5::jsonb
      )`,
      [
        staleBatchJobId,
        batchOperationId,
        1,
        JSON.stringify({ prompt_tokens: 10, completion_tokens: 5 }),
        JSON.stringify(parsedResult),
      ],
    );
    const staleMark = await db.query(
      `select * from public.mark_batch_check_billing_finalized(
        $1::uuid,$2::text,$3::integer,$4::text,$5::jsonb
      )`,
      [staleBatchJobId, batchOperationId, 1, "not_required", JSON.stringify({})],
    );
    const staleFinalize = await db.query(
      `select * from public.finalize_batch_check_job($1::uuid,$2::text,$3::integer)`,
      [staleBatchJobId, batchOperationId, 1],
    );
    const staleBatchLease = await db.query(
      `select * from public.lease_batch_check_dispatch($1::uuid,$2::text,$3::integer,$4::integer)`,
      [staleBatchJobId, "running", 1, 0],
    );
    assert.equal(stalePersist.rows.length, 0);
    assert.equal(staleMark.rows.length, 0);
    assert.equal(staleFinalize.rows.length, 0);
    assert.equal(staleBatchLease.rows.length, 0);

    const unchanged = (await db.query(
      `select status,attempt_count,parsed_result,dispatch_attempt_count
         from public.batch_check_jobs where id=$1`,
      [staleBatchJobId],
    )).rows[0];
    assert.equal(unchanged.status, "running");
    assert.equal(unchanged.attempt_count, 2);
    assert.equal(unchanged.parsed_result, null);
    assert.equal(unchanged.dispatch_attempt_count, 0);

    const currentPersist = await db.query(
      `select * from public.persist_batch_check_provider_result(
        $1::uuid,$2::text,$3::integer,$4::jsonb,$5::jsonb
      )`,
      [
        staleBatchJobId,
        batchOperationId,
        2,
        JSON.stringify({ prompt_tokens: 10, completion_tokens: 5 }),
        JSON.stringify(parsedResult),
      ],
    );
    assert.equal(currentPersist.rows.length, 1);
    const currentMark = await db.query(
      `select * from public.mark_batch_check_billing_finalized(
        $1::uuid,$2::text,$3::integer,$4::text,$5::jsonb
      )`,
      [staleBatchJobId, batchOperationId, 2, "not_required", JSON.stringify({})],
    );
    assert.equal(currentMark.rows[0].billing_status, "not_required");
    const currentFinalize = await db.query(
      `select * from public.finalize_batch_check_job($1::uuid,$2::text,$3::integer)`,
      [staleBatchJobId, batchOperationId, 2],
    );
    assert.equal(currentFinalize.rows[0].status, "succeeded");
  } finally {
    await db.close();
  }
});
