import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";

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
  const root = new URL("../", import.meta.url);
  for (const file of [
    "supabase_study_reply_jobs.sql",
    "supabase_study_reply_jobs_receipts.sql",
    "supabase_batch_check_jobs.sql",
    "supabase_batch_check_jobs_b1_b5.sql",
    "supabase_batch_check_jobs_ef.sql",
    "supabase_cf_job_001_execution_fencing.sql",
  ]) {
    await db.exec(await readFile(new URL(file, root), "utf8"));
  }
  return db;
}

const JOB_ID = "00000000-0000-4000-8000-000000000099";
const USER_ID = "00000000-0000-4000-8000-000000000098";
const RESERVATION_KEY = "missing-reservation";

test("CF-JOB-001 owner billing wrappers no-op cleanly when the job is absent", async () => {
  const db = await createDatabase();
  try {
    const commonArgs = [
      JOB_ID,
      0,
      USER_ID,
      RESERVATION_KEY,
      0,
      0,
      0,
      0,
    ];
    const calls = [
      [
        "record_study_reply_provider_usage_if_owner",
        `select * from public.record_study_reply_provider_usage_if_owner(
          $1::uuid,$2::integer,$3::uuid,$4::text,$5::integer,$6::integer,$7::integer,$8::integer,0,true,false
        )`,
        commonArgs,
      ],
      [
        "settle_study_reply_token_usage_if_owner",
        `select * from public.settle_study_reply_token_usage_if_owner(
          $1::uuid,$2::integer,$3::uuid,$4::text,$5::integer,$6::integer,$7::integer,$8::integer,0,true,false
        )`,
        commonArgs,
      ],
      [
        "release_study_reply_token_usage_if_owner",
        `select * from public.release_study_reply_token_usage_if_owner(
          $1::uuid,$2::integer,$3::uuid,$4::text,'test'
        )`,
        commonArgs.slice(0, 4),
      ],
      [
        "record_batch_check_provider_usage_if_owner",
        `select * from public.record_batch_check_provider_usage_if_owner(
          $1::uuid,$2::integer,$3::uuid,$4::text,$5::integer,$6::integer,$7::integer,$8::integer,0,true,false
        )`,
        commonArgs,
      ],
      [
        "settle_batch_check_token_usage_if_owner",
        `select * from public.settle_batch_check_token_usage_if_owner(
          $1::uuid,$2::integer,$3::uuid,$4::text,$5::integer,$6::integer,$7::integer,$8::integer,0,true,false
        )`,
        commonArgs,
      ],
      [
        "release_batch_check_token_usage_if_owner",
        `select * from public.release_batch_check_token_usage_if_owner(
          $1::uuid,$2::integer,$3::uuid,$4::text,'test'
        )`,
        commonArgs.slice(0, 4),
      ],
    ] as const;

    for (const [name, query, args] of calls) {
      const result = await db.query(query, args);
      assert.deepEqual(result.rows, [], `${name} should return no rows for a missing job`);
    }
  } finally {
    await db.close();
  }
});
