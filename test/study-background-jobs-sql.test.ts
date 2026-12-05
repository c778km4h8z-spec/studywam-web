import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";

type Job = {
  id: string;
  user_id: string;
  mode: string;
  status: string;
  request_payload: unknown;
  request_hash: string | null;
  progress_text: string | null;
  progress_search: unknown | null;
  progress_revision: number;
  thinking_started_at: Date | null;
  result_expired_at: Date | null;
  cancel_requested_at: Date | null;
  provider_started_at: Date | null;
  provider: string | null;
  attempt_count: number;
  billing_status: string;
  billing_result: unknown;
  billing_operation_id: string;
  reservation_key: string | null;
  parsed_result: unknown;
  response: unknown;
  error_reason: string | null;
  last_error_code: string | null;
};

const backgroundMigration = new URL("../supabase_study_reply_background.sql", import.meta.url);
const cancelResponse = {
  statusCode: 409,
  body: JSON.stringify({ reason: "study_job_cancelled" }),
};
const oldHeartbeat = "2026-09-09T23:00:00.000Z";
const staleBefore = "2026-09-10T00:00:00.000Z";

function uuid(value: number) {
  return `00000000-0000-4000-8000-${String(value).padStart(12, "0")}`;
}

async function createDatabase(applyBackground = true) {
  const db = new PGlite();
  try {
    // Only the existing billing ledger dependencies are scaffolded. All job
    // tables, constraints, privileges and lifecycle functions come from the
    // actual migrations, including the current execution fencing contract.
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
    for (const migration of [
      "supabase_study_reply_jobs.sql",
      "supabase_study_reply_jobs_receipts.sql",
      "supabase_batch_check_jobs.sql",
      "supabase_batch_check_jobs_b1_b5.sql",
      "supabase_batch_check_jobs_ef.sql",
      "supabase_cf_job_001_execution_fencing.sql",
    ]) {
      await db.exec(await readFile(new URL(`../${migration}`, import.meta.url), "utf8"));
    }
    if (applyBackground) await db.exec(await readFile(backgroundMigration, "utf8"));
    return db;
  } catch (error) {
    await db.close();
    throw error;
  }
}

test("background pre/postflight scripts execute read-only, check real catalog/ACL contracts, expose no body, and report rollback drainage", async () => {
  const db = await createDatabase(false);
  try {
    const userId = uuid(61), jobId = uuid(6101);
    await addUser(db, userId); await insertQueued(db, jobId, userId);
    const secretBody = "PRIVATE_BODY_MUST_NOT_APPEAR_IN_PREFLIGHT_RESULTS";
    await db.query("update public.study_reply_jobs set request_payload=$2::jsonb where id=$1", [jobId,
      JSON.stringify({ modelKey: "default", messages: [{ role: "user", content: secretBody }] })]);
    const original = await getJob(db, jobId);
    const scripts = await Promise.all(["preflight", "postflight"].map(name =>
      readFile(new URL(`../docs/sql/background-recovery-${name}.sql`, import.meta.url), "utf8")));
    const execute = async (script: string) => {
      assert.match(script, /begin transaction read only;/i);
      assert.match(script, /rollback;\s*$/i);
      const statements = script.replace(/--[^\n]*/g, "").replace(/'(?:''|[^'])*'/g, "''");
      assert.doesNotMatch(statements, /\b(insert|update|delete|create|drop|alter|truncate|grant|revoke|commit)\b/i);
      const rows = (await db.exec(script)).flatMap(result => result.rows as Record<string, unknown>[]);
      assert.doesNotMatch(JSON.stringify(rows), new RegExp(secretBody));
      assert.ok(rows.some(row => row.check_name === "read_only_transaction" && row.ok === true));
      return rows;
    };
    const pre = await execute(scripts[0]);
    const preChecks = pre.filter(row => row.check_name);
    assert.ok(preChecks.length >= 10);
    assert.ok(preChecks.every(row => row.ok === true), JSON.stringify(preChecks));
    assert.deepEqual(await getJob(db, jobId), original);

    const migration = await readFile(backgroundMigration, "utf8");
    assert.equal(createHash("sha256").update(migration).digest("hex"),
      "ad441a99bbe2861d5edcb53fd2f8cbf6ee63d707d285fcbbf26db7ed1f5da149");
    await db.exec(migration);
    const afterMigration = await getJob(db, jobId);
    const post = await execute(scripts[1]);
    const postChecks = post.filter(row => row.check_name);
    assert.ok(postChecks.length >= 13);
    assert.ok(postChecks.every(row => row.ok === true), JSON.stringify(postChecks));
    assert.equal(post.find(row => "rollback_safe" in row)?.rollback_safe, true);
    assert.deepEqual(await getJob(db, jobId), afterMigration);

    await db.query("update public.study_reply_jobs set request_hash='owned-durable-input',status='running' where id=$1", [jobId]);
    const running = await execute(scripts[1]);
    assert.equal(running.find(row => "rollback_safe" in row)?.rollback_safe, false);
    assert.equal(running.find(row => "rollback_safe" in row)?.durable_active_jobs, 1);

    await db.exec("grant execute on function public.cancel_study_reply_job(uuid,uuid,text,jsonb) to authenticated");
    const unsafe = await execute(scripts[1]);
    assert.equal(unsafe.find(row => row.check_name === "background_rpc:public.cancel_study_reply_job(uuid,uuid,text,jsonb)")?.ok, false);
  } finally { await db.close(); }
});

test("expired provider receipt stub survives late SQL persistence and original billing finalizes only to the retained 410 response", async () => {
  const db = await createDatabase();
  try {
    const userId = uuid(51), jobId = uuid(5101), ledgerKey = "expired-original-reservation";
    await addUser(db, userId); await insertQueued(db, jobId, userId);
    const claimed = (await claim(db, jobId))[0];
    await beginProvider(db, jobId, userId, claimed.attempt_count);
    await db.query("insert into public.token_usage_ledger(reservation_key,user_id,status,reserved_credits) values($1,$2,'settled',12)", [ledgerKey, userId]);
    const stub = { content: [], expired: true };
    const expired = { statusCode: 410, body: JSON.stringify({ reason: "study_job_result_expired" }) };
    await db.query(`update public.study_reply_jobs set request_hash='immutable-original-input', parsed_result=$2::jsonb,
      result_expired_at=now(), result_persisted_at=now()-interval '8 days', reservation_key=$3, response=$4::jsonb where id=$1`,
    [jobId, JSON.stringify(stub), ledgerKey, JSON.stringify(expired)]);
    const late = (await db.query<Job>(`select * from public.persist_study_reply_provider_result(
      $1::uuid,$2::text,$3::integer,'deepseek','deepseek-flash',null,'{"prompt_tokens":10,"completion_tokens":12}'::jsonb,true,'stop',$4::jsonb)`,
    [jobId, claimed.billing_operation_id, claimed.attempt_count, JSON.stringify({ content: [{ type: "text", text: "Late private answer" }] })])).rows[0];
    assert.deepEqual(late.parsed_result, stub); assert.ok(late.result_expired_at);
    const finalize = async () => (await db.query<Job>(
      "select * from public.finalize_study_reply_job($1::uuid,$2::text,$3::integer,$4::jsonb,null::jsonb)",
      [jobId, claimed.billing_operation_id, claimed.attempt_count, JSON.stringify({ statusCode: 200, body: "late answer" })],
    )).rows[0];
    const settled = await finalize();
    assert.equal(settled.billing_status, "settled"); assert.equal(settled.status, "succeeded");
    assert.deepEqual(settled.response, expired); assert.deepEqual(settled.parsed_result, stub);
    const replay = await finalize();
    assert.deepEqual(replay.response, expired); assert.ok(replay.result_expired_at);
    assert.equal(replay.request_hash, "immutable-original-input");
    assert.equal((await claim(db, jobId)).length, 0);
  } finally { await db.close(); }
});

async function addUser(db: PGlite, id: string) {
  await db.query("insert into auth.users(id,email) values($1,$2)", [id, `${id}@test.invalid`]);
}

async function insertQueued(db: PGlite, id: string, userId: string, mode = "solve") {
  return (await db.query<Job>(
    `insert into public.study_reply_jobs(id,user_id,mode,billing_operation_id,request_payload)
     values($1::uuid,$2::uuid,$3::text,$1::uuid::text,$4::jsonb) returning *`,
    [id, userId, mode, JSON.stringify({ modelKey: "default", messages: [{ role: "user", content: "question" }] })],
  )).rows[0];
}

async function getJob(db: PGlite, id: string) {
  return (await db.query<Job>("select * from public.study_reply_jobs where id=$1", [id])).rows[0];
}

async function cancel(db: PGlite, id: string, userId: string, mode = "solve") {
  return (await db.query<Job>(
    "select * from public.cancel_study_reply_job($1::uuid,$2::uuid,$3::text,$4::jsonb)",
    [id, userId, mode, JSON.stringify(cancelResponse)],
  )).rows;
}

async function claim(db: PGlite, id: string) {
  return (await db.query<Job>(
    "select * from public.claim_study_reply_job($1::uuid,$2::timestamptz)",
    [id, staleBefore],
  )).rows;
}

async function beginProvider(db: PGlite, id: string, userId: string, attempt: number) {
  return (await db.query<Job>(
    "select * from public.begin_study_reply_provider($1::uuid,$2::uuid,$3::integer,$4::text,$5::text)",
    [id, userId, attempt, "deepseek", "deepseek-flash"],
  )).rows;
}

test("background reply SQL upgrades existing jobs repeatedly and preserves old client inserts", async (t) => {
  const db = await createDatabase(false);
  const userId = uuid(1);
  const legacyJobId = uuid(101);
  try {
    await addUser(db, userId);
    const legacyJob = await insertQueued(db, legacyJobId, userId);
    await db.exec(await readFile(backgroundMigration, "utf8"));
    await db.exec(await readFile(backgroundMigration, "utf8"));

    await t.test("legacy job and optional request digest survive a repeated migration", async () => {
      const upgraded = await getJob(db, legacyJobId);
      assert.equal(upgraded.status, "queued");
      assert.equal(upgraded.billing_operation_id, legacyJob.billing_operation_id);
      assert.deepEqual(upgraded.request_payload, legacyJob.request_payload);
      assert.equal(upgraded.request_hash, null);
      assert.equal(upgraded.cancel_requested_at, null);
      assert.equal(upgraded.progress_text, null);
      assert.equal(upgraded.progress_search, null);
      assert.equal(upgraded.progress_revision, 0);
      assert.equal(upgraded.thinking_started_at, null);
    });

    await t.test("mode constraint admits chat, solve and explain while rejecting other modes", async () => {
      const oldClientJob = await insertQueued(db, uuid(102), userId, "explain");
      assert.equal(oldClientJob.mode, "explain");
      assert.equal(oldClientJob.request_hash, null);
      assert.equal(oldClientJob.progress_text, null);
      assert.equal(oldClientJob.progress_search, null);
      assert.equal(oldClientJob.progress_revision, 0);
      assert.equal(oldClientJob.thinking_started_at, null);
      assert.equal((await insertQueued(db, uuid(103), userId, "chat")).mode, "chat");
      await assert.rejects(insertQueued(db, uuid(104), userId, "batch"), /study_reply_jobs_mode_check/);
    });

    await t.test("old same-mode admission still rejects two uncancelled active jobs", async () => {
      await assert.rejects(insertQueued(db, uuid(105), userId), /study_reply_one_active_per_mode/);
      assert.equal((await getJob(db, legacyJobId)).status, "queued");
    });
  } finally {
    await db.close();
  }
});

test("combined provider-start migration keeps reservation, job and ledger in one transaction", async () => {
  const db = await createDatabase();
  const combinedSql = await readFile(new URL("../supabase_study_reply_provider_start.sql", import.meta.url), "utf8");
  const billingSql = await readFile(new URL("../supabase_deepseek_token_billing.sql", import.meta.url), "utf8");
  const markStart = billingSql.indexOf("create or replace function public.mark_deepseek_provider_started(");
  const markEnd = billingSql.indexOf("$$;", markStart) + 3;
  assert.ok(markStart >= 0 && markEnd > markStart);
  const call = (id: string, user: string, key: string, attempt = 1) => db.query<{ job: Job; ledger: { ok: boolean; status: string } | null }>(
    "select * from public.start_study_reply_provider_with_reservation($1::uuid,$2::uuid,$3::integer,$4::text,$5::text,$6::text,$7::integer,$8::jsonb)",
    [id, user, attempt, "deepseek", "deepseek-flash", key, 7, JSON.stringify({ messages: [{ role: "user", content: "snapshot" }] })],
  );
  const ready = async (n: number) => {
    const user = uuid(n), id = uuid(n * 100 + 1), key = `reservation-${n}`;
    await addUser(db, user); await insertQueued(db, id, user);
    await db.query("update public.study_reply_jobs set status='running',attempt_count=1 where id=$1", [id]);
    return { user, id, key };
  };
  try {
    await db.exec(billingSql.slice(markStart, markEnd));
    await db.exec(combinedSql);
    await db.exec(combinedSql);
    for (const role of ["anon", "authenticated", "service_role"]) {
      const allowed = (await db.query<{ allowed: boolean }>(
        "select has_function_privilege($1,'public.start_study_reply_provider_with_reservation(uuid,uuid,integer,text,text,text,integer,jsonb)','EXECUTE') as allowed",
        [role],
      )).rows[0]!.allowed;
      assert.equal(allowed, role === "service_role");
    }

    const success = await ready(71);
    await db.query("insert into public.token_usage_ledger(reservation_key,user_id,status) values($1,$2,'reserved')", [success.key, success.user]);
    const started = (await call(success.id, success.user, success.key)).rows[0]!;
    assert.equal(started.job.reservation_key, success.key);
    assert.equal(started.ledger?.status, "provider_started");
    assert.ok((await getJob(db, success.id)).provider_started_at);
    assert.equal((await db.query<{ status: string }>("select status from public.token_usage_ledger where reservation_key=$1", [success.key])).rows[0]?.status, "provider_started");
    assert.equal((await call(success.id, success.user, success.key)).rows.length, 0);

    const cancelled = await ready(72);
    await db.query("update public.study_reply_jobs set cancel_requested_at=now() where id=$1", [cancelled.id]);
    await db.query("insert into public.token_usage_ledger(reservation_key,user_id,status) values($1,$2,'reserved')", [cancelled.key, cancelled.user]);
    const stopped = (await call(cancelled.id, cancelled.user, cancelled.key)).rows[0]!;
    assert.ok(stopped.job.cancel_requested_at);
    assert.equal(stopped.ledger, null);
    assert.equal((await getJob(db, cancelled.id)).provider_started_at, null);
    assert.equal((await db.query<{ status: string }>("select status from public.token_usage_ledger where reservation_key=$1", [cancelled.key])).rows[0]?.status, "reserved");

    const missingLedger = await ready(73);
    await db.query("insert into public.token_usage_ledger(reservation_key,user_id,status) values($1,$2,'released')", [missingLedger.key, missingLedger.user]);
    await assert.rejects(call(missingLedger.id, missingLedger.user, missingLedger.key), /study_provider_ledger_rejected/);
    assert.equal((await getJob(db, missingLedger.id)).reservation_key, null);
    assert.equal((await getJob(db, missingLedger.id)).provider_started_at, null);

    const stale = await ready(74);
    assert.equal((await call(stale.id, stale.user, stale.key, 2)).rows.length, 0);
    assert.equal((await getJob(db, stale.id)).reservation_key, null);

    const ledgerFailure = await ready(75);
    await db.query("insert into public.token_usage_ledger(reservation_key,user_id,status) values($1,$2,'reserved')", [ledgerFailure.key, ledgerFailure.user]);
    await db.exec(`create function public.test_combined_ledger_fail() returns trigger language plpgsql as $$
      begin if new.status='provider_started' then raise exception 'test ledger failure'; end if; return new; end $$;
      create trigger test_combined_ledger_fail before update on public.token_usage_ledger
        for each row execute function public.test_combined_ledger_fail();`);
    await assert.rejects(call(ledgerFailure.id, ledgerFailure.user, ledgerFailure.key), /test ledger failure/);
    assert.equal((await getJob(db, ledgerFailure.id)).reservation_key, null);
    assert.equal((await getJob(db, ledgerFailure.id)).provider_started_at, null);
    assert.equal((await db.query<{ status: string }>("select status from public.token_usage_ledger where reservation_key=$1", [ledgerFailure.key])).rows[0]?.status, "reserved");
  } finally {
    await db.close();
  }
});

test("background reply cancellation/provider RPCs and table access are service-role-only", async () => {
  const db = await createDatabase();
  const userId = uuid(2);
  const jobId = uuid(201);
  try {
    await addUser(db, userId);
    const functions = [
      "public.cancel_study_reply_job(uuid,uuid,text,jsonb)",
      "public.begin_study_reply_provider(uuid,uuid,integer,text,text)",
    ];
    for (const role of ["anon", "authenticated", "service_role"]) {
      for (const signature of functions) {
        const privilege = (await db.query<{ allowed: boolean }>(
          "select has_function_privilege($1,$2,'EXECUTE') as allowed", [role, signature],
        )).rows[0];
        assert.equal(privilege.allowed, role === "service_role", `${role}: ${signature}`);
      }
      for (const privilege of ["SELECT", "INSERT", "UPDATE", "DELETE"]) {
        const access = (await db.query<{ allowed: boolean }>(
          "select has_table_privilege($1,'public.study_reply_jobs',$2) as allowed", [role, privilege],
        )).rows[0];
        assert.equal(access.allowed, role === "service_role", `${role}: ${privilege}`);
      }
    }
    const rls = (await db.query<{ enabled: boolean }>(
      "select relrowsecurity as enabled from pg_class where oid='public.study_reply_jobs'::regclass",
    )).rows[0];
    assert.equal(rls.enabled, true);

    for (const role of ["anon", "authenticated"]) {
      await db.exec(`set role ${role}`);
      try {
        await assert.rejects(cancel(db, jobId, userId), /permission denied/);
        await assert.rejects(beginProvider(db, jobId, userId, 0), /permission denied/);
        await assert.rejects(getJob(db, jobId), /permission denied/);
      } finally {
        await db.exec("reset role");
      }
    }
    await db.exec("set role service_role");
    assert.equal((await cancel(db, jobId, userId))[0].status, "failed");
    await db.exec("reset role");
  } finally {
    await db.close();
  }
});

test("background reply SQL serializes owner cancellation with provider start and keeps receipts fenced", async (t) => {
  const db = await createDatabase();
  try {
    await t.test("cancel before submission leaves an owner-scoped tombstone that denies a late POST", async () => {
      const userId = uuid(3), foreignId = uuid(4), jobId = uuid(301);
      await addUser(db, userId);
      await addUser(db, foreignId);
      const tombstone = (await cancel(db, jobId, userId, "chat"))[0];
      assert.equal(tombstone.mode, "chat");
      assert.equal(tombstone.status, "failed");
      assert.equal(tombstone.billing_status, "not_required");
      assert.equal(tombstone.provider_started_at, null);
      assert.equal(tombstone.request_payload, null);
      assert.ok(tombstone.cancel_requested_at);
      assert.deepEqual(tombstone.response, cancelResponse);
      await db.query(
        `insert into public.study_reply_jobs(id,user_id,mode,status,billing_operation_id,request_payload)
         values($1::uuid,$2::uuid,'chat','queued',$1::uuid::text,'{"late":true}'::jsonb) on conflict(id) do nothing`,
        [jobId, userId],
      );
      assert.deepEqual(await getJob(db, jobId), tombstone);
      assert.deepEqual(await claim(db, jobId), []);
      assert.deepEqual(await cancel(db, jobId, foreignId, "chat"), []);
      assert.deepEqual(await getJob(db, jobId), tombstone);
    });

    await t.test("cancelled queued job cannot be claimed or begin a provider call", async () => {
      const userId = uuid(5), jobId = uuid(501);
      await addUser(db, userId);
      await insertQueued(db, jobId, userId);
      const cancelled = (await cancel(db, jobId, userId))[0];
      assert.equal(cancelled.status, "failed");
      assert.equal(cancelled.billing_status, "not_required");
      assert.equal(cancelled.request_payload, null);
      assert.equal(cancelled.error_reason, "study_job_cancelled");
      assert.equal(cancelled.last_error_code, "study_job_cancelled");
      assert.deepEqual(await claim(db, jobId), []);
      assert.deepEqual(await beginProvider(db, jobId, userId, 0), []);
      assert.equal((await getJob(db, jobId)).attempt_count, 0);
      assert.equal((await getJob(db, jobId)).provider_started_at, null);
      assert.equal((await insertQueued(db, uuid(502), userId)).status, "queued");
    });

    await t.test("queued cancellation does not falsely finalize an existing reservation", async () => {
      const userId = uuid(6), jobId = uuid(601), reservationKey = "background-queued-reservation";
      await addUser(db, userId);
      await insertQueued(db, jobId, userId);
      await db.query(
        "insert into public.token_usage_ledger(reservation_key,user_id,status) values($1,$2,'reserved')",
        [reservationKey, userId],
      );
      await db.query("update public.study_reply_jobs set reservation_key=$2 where id=$1", [jobId, reservationKey]);
      const cancelled = (await cancel(db, jobId, userId))[0];
      assert.equal(cancelled.status, "failed");
      assert.equal(cancelled.billing_status, "pending");
      assert.equal(cancelled.reservation_key, reservationKey);
      assert.equal((await db.query<{ status: string }>(
        "select status from public.token_usage_ledger where reservation_key=$1", [reservationKey],
      )).rows[0].status, "reserved");
    });

    await t.test("claim then cancellation denies the atomic provider boundary without changing its epoch", async () => {
      const userId = uuid(7), jobId = uuid(701);
      await addUser(db, userId);
      await insertQueued(db, jobId, userId);
      const claimed = (await claim(db, jobId))[0];
      assert.equal(claimed.attempt_count, 1);
      const cancelled = (await cancel(db, jobId, userId))[0];
      const denied = (await beginProvider(db, jobId, userId, claimed.attempt_count))[0];
      assert.equal(denied.provider_started_at, null);
      assert.equal(denied.provider, null);
      assert.equal(denied.attempt_count, claimed.attempt_count);
      assert.equal(denied.status, "running");
      assert.deepEqual(denied.cancel_requested_at, cancelled.cancel_requested_at);
    });

    await t.test("foreign owner and stale epoch cannot cross the provider boundary; duplicate start is denied", async () => {
      const userId = uuid(8), foreignId = uuid(9), jobId = uuid(801);
      await addUser(db, userId);
      await addUser(db, foreignId);
      await insertQueued(db, jobId, userId);
      const claimed = (await claim(db, jobId))[0];
      assert.deepEqual(await beginProvider(db, jobId, foreignId, claimed.attempt_count), []);
      assert.deepEqual(await beginProvider(db, jobId, userId, claimed.attempt_count - 1), []);
      assert.equal((await getJob(db, jobId)).provider_started_at, null);
      const started = (await beginProvider(db, jobId, userId, claimed.attempt_count))[0];
      assert.ok(started.provider_started_at);
      assert.deepEqual(await beginProvider(db, jobId, userId, claimed.attempt_count), []);
      assert.deepEqual((await getJob(db, jobId)).provider_started_at, started.provider_started_at);
    });

    await t.test("cancelled provider-started job blocks another same-mode executor until its original result/billing finalizes", async () => {
      const userId = uuid(10), jobId = uuid(1001), nextJobId = uuid(1002);
      const reservationKey = "background-running-reservation";
      const parsedResult = { content: [{ type: "text", text: "complete durable answer" }] };
      const finalResponse = { statusCode: 200, body: JSON.stringify(parsedResult) };
      const billingResult = { billing: { chargedCredits: 2 } };
      await addUser(db, userId);
      await insertQueued(db, jobId, userId);
      await db.query(
        "update public.study_reply_jobs set request_hash='canonical-original-request',progress_text='complete',progress_revision=8,thinking_started_at=now() where id=$1",
        [jobId],
      );
      await db.query(
        "insert into public.token_usage_ledger(reservation_key,user_id,status,reserved_credits) values($1,$2,'reserved',12)",
        [reservationKey, userId],
      );
      await db.query("update public.study_reply_jobs set reservation_key=$2 where id=$1", [jobId, reservationKey]);
      const claimed = (await claim(db, jobId))[0];
      const started = (await beginProvider(db, jobId, userId, claimed.attempt_count))[0];
      const cancelled = (await cancel(db, jobId, userId))[0];
      assert.equal(cancelled.attempt_count, claimed.attempt_count);
      assert.equal(cancelled.reservation_key, reservationKey);
      assert.deepEqual(cancelled.provider_started_at, started.provider_started_at);
      await assert.rejects(insertQueued(db, nextJobId, userId), {
        code: "23505", message: /study_reply_one_active_per_mode/,
      });

      const persist = async (attempt: number, answer = parsedResult) => (await db.query<Job>(
        `select * from public.persist_study_reply_provider_result(
          $1::uuid,$2::text,$3::integer,'deepseek','deepseek-flash','request-original',
          '{"prompt_tokens":100,"completion_tokens":20}'::jsonb,true,'stop',$4::jsonb)`,
        [jobId, claimed.billing_operation_id, attempt, JSON.stringify(answer)],
      )).rows;
      assert.deepEqual(await persist(claimed.attempt_count - 1), []);
      const receipt = (await persist(claimed.attempt_count))[0];
      assert.deepEqual(receipt.parsed_result, parsedResult);
      assert.deepEqual(receipt.cancel_requested_at, cancelled.cancel_requested_at);
      await persist(claimed.attempt_count, { content: [{ type: "text", text: "late replacement" }] });
      assert.deepEqual((await getJob(db, jobId)).parsed_result, parsedResult);

      await db.query(
        "update public.token_usage_ledger set status='settled',charged_credits=2,released_credits=10 where reservation_key=$1",
        [reservationKey],
      );
      const mark = async (attempt: number, status = "settled", result = billingResult) => (await db.query<Job>(
        "select * from public.mark_study_reply_billing_finalized($1::uuid,$2::text,$3::integer,$4::text,$5::jsonb)",
        [jobId, claimed.billing_operation_id, attempt, status, JSON.stringify(result)],
      )).rows;
      assert.deepEqual(await mark(claimed.attempt_count - 1), []);
      const marked = (await mark(claimed.attempt_count))[0];
      assert.equal(marked.billing_status, "settled");
      assert.deepEqual(marked.billing_result, billingResult);
      assert.deepEqual(marked.cancel_requested_at, cancelled.cancel_requested_at);
      const remark = (await mark(claimed.attempt_count, "over_budget", { billing: { chargedCredits: 12 } }))[0];
      assert.equal(remark.billing_status, "settled");
      assert.deepEqual(remark.billing_result, billingResult);
      assert.deepEqual(remark.cancel_requested_at, cancelled.cancel_requested_at);
      const finalize = async (attempt: number, response = finalResponse) => (await db.query<Job>(
        "select * from public.finalize_study_reply_job($1::uuid,$2::text,$3::integer,$4::jsonb,null::jsonb)",
        [jobId, claimed.billing_operation_id, attempt, JSON.stringify(response)],
      )).rows;
      assert.deepEqual(await finalize(claimed.attempt_count - 1), []);
      const completed = (await finalize(claimed.attempt_count))[0];
      assert.equal(completed.status, "succeeded");
      assert.equal(completed.request_payload, null);
      assert.deepEqual(completed.parsed_result, parsedResult);
      assert.deepEqual(completed.response, finalResponse);
      assert.deepEqual(completed.cancel_requested_at, cancelled.cancel_requested_at);
      assert.equal(completed.request_hash, "canonical-original-request");
      const replayed = (await finalize(claimed.attempt_count, { statusCode: 200, body: "replacement" }))[0];
      assert.deepEqual(replayed.response, finalResponse);
      assert.deepEqual(replayed.cancel_requested_at, cancelled.cancel_requested_at);
      assert.equal((await insertQueued(db, nextJobId, userId)).status, "queued");
      await assert.rejects(insertQueued(db, uuid(1003), userId), /study_reply_one_active_per_mode/);
    });

    await t.test("foreign same-ID cancellation cannot mutate an existing running job", async () => {
      const userId = uuid(11), foreignId = uuid(12), jobId = uuid(1101);
      await addUser(db, userId);
      await addUser(db, foreignId);
      await insertQueued(db, jobId, userId, "explain");
      await claim(db, jobId);
      const original = await getJob(db, jobId);
      assert.deepEqual(await cancel(db, jobId, foreignId, "chat"), []);
      assert.deepEqual(await getJob(db, jobId), original);
    });

    await t.test("cancelled running job does not create a provider marker when its old heartbeat is retried", async () => {
      const userId = uuid(13), jobId = uuid(1301);
      await addUser(db, userId);
      await insertQueued(db, jobId, userId);
      await claim(db, jobId);
      const cancelled = (await cancel(db, jobId, userId))[0];
      await db.query("update public.study_reply_jobs set heartbeat_at=$2 where id=$1", [jobId, oldHeartbeat]);
      const recovery = (await claim(db, jobId))[0];
      if (recovery) {
        const denied = (await beginProvider(db, jobId, userId, recovery.attempt_count))[0];
        assert.equal(denied.provider_started_at, null);
      }
      const stored = await getJob(db, jobId);
      assert.equal(stored.provider_started_at, null);
      assert.deepEqual(stored.cancel_requested_at, cancelled.cancel_requested_at);
    });

    await t.test("deleting an account cascades active jobs and cancellation tombstones", async () => {
      const userId = uuid(14), foreignId = uuid(15);
      await addUser(db, userId);
      await addUser(db, foreignId);
      await insertQueued(db, uuid(1401), userId);
      await cancel(db, uuid(1402), userId, "chat");
      await insertQueued(db, uuid(1501), foreignId);
      await db.query("delete from auth.users where id=$1", [userId]);
      assert.equal((await db.query<{ count: number }>(
        "select count(*)::integer as count from public.study_reply_jobs where user_id=$1", [userId],
      )).rows[0].count, 0);
      assert.equal((await getJob(db, uuid(1501))).user_id, foreignId);
      assert.deepEqual(await cancel(db, uuid(1501), userId), []);
    });
  } finally {
    await db.close();
  }
});
