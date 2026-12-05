import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";

const root = new URL("../", import.meta.url);

test("付款状态机 SQL 不复制产品目录，并声明 v2 的通用边界", async () => {
  const [runtime, tighten] = await Promise.all([
    readFile(new URL("../supabase_payment_state_machine_v2.sql", import.meta.url), "utf8"),
    readFile(new URL("../supabase_payment_state_machine_v2_tighten.sql", import.meta.url), "utf8"),
  ]);
  const sql = `${runtime}\n${tighten}`;

  for (const productKey of ["plus", "pro", "max", "lifetime", "sonnet", "opus", "fable"]) {
    assert.doesNotMatch(sql, new RegExp(`\\b${productKey}\\b`, "i"));
  }
  for (const productValue of ["priceCents", "PLAN_CATALOG", "TOPUP_CATALOG", "allowedModels"]) {
    assert.doesNotMatch(sql, new RegExp(productValue, "i"));
  }
  assert.doesNotMatch(sql, /plan_key\s+in\s*\(/i);
  assert.doesNotMatch(sql, /quota_limit\s*=\s*(?:3|10|100|300|1000)\b/i);

  for (const table of ["payment_operations", "entitlement_grants"]) {
    assert.match(runtime, new RegExp(`alter table public\\.${table} enable row level security`, "i"));
    assert.match(runtime, new RegExp(`revoke all on table public\\.${table} from public, anon, authenticated`, "i"));
    assert.doesNotMatch(runtime, new RegExp(`create policy[^;]+on public\\.${table}`, "i"));
  }
  assert.match(runtime, /create or replace function public\.create_payment_order/i);
  assert.match(runtime, /create or replace function public\.register_payment_proof/i);
  assert.match(runtime, /create or replace function public\.finalize_payment_submission/i);
  assert.match(runtime, /payment_operation_replay/i);
  assert.match(runtime, /p_advance_quota\s+integer/i);
  assert.match(tighten, /new\.status is distinct from old\.status/i);
  assert.match(tighten, /payment_orders_one_open_per_group/i);
  assert.match(tighten, /revoke insert, update, delete on table public\.payment_orders from service_role/i);
});

test("admin grant hotfix separates the ledger key from payment source metadata", async () => {
  const hotfix = await readFile(
    new URL("../supabase_admin_grant_payment_source_hotfix.sql", import.meta.url),
    "utf8",
  );
  assert.match(hotfix, /create or replace function public\.apply_payment_entitlement_grant/i);
  assert.match(hotfix, /when p_kind = 'admin_plan' then null/i);
  assert.match(hotfix, /when p_kind = 'admin_plan' then current_entitlement\.activation_order_id/i);
  assert.doesNotMatch(hotfix, /alter table public\.|insert into public\.payment_orders/i);
});

test("v2 create/register/finalize 在同一状态边界下工作，且 trigger 允许同状态 metadata 更新", async () => {
  const db = new PGlite();
  try {
    await db.exec(
      "create role anon; create role authenticated; create role service_role bypassrls; "
      + "create schema auth; create schema storage; "
      + "create table auth.users(id uuid primary key,email text); "
      + "create function auth.uid() returns uuid language sql as $$ select null::uuid $$; "
      + "create table storage.buckets(id text primary key,name text,public boolean,file_size_limit bigint,allowed_mime_types text[]);",
    );
    for (const file of [
      "supabase_initial_schema.sql",
      "supabase_subscription_runtime.sql",
      "supabase_topup_runtime.sql",
      "supabase_advance_credit_v2.sql",
      "supabase_advance_credit_v3.sql",
      "supabase_payment_state_machine_v2.sql",
      "supabase_payment_state_machine_v2_tighten.sql",
    ]) {
      await db.exec(await readFile(new URL(`../${file}`, import.meta.url), "utf8"));
    }

    for (let repeat = 0; repeat < 2; repeat++) {
      await db.exec("alter table public.payment_operations enable row level security; alter table public.entitlement_grants enable row level security;");
    }
    const ledgers = await db.query("select relname, relrowsecurity from pg_class where oid in ('public.payment_operations'::regclass, 'public.entitlement_grants'::regclass) order by relname");
    assert.equal(ledgers.rows.length, 2);
    assert.ok(ledgers.rows.every(row => row.relrowsecurity === true));

    const userId = "00000000-0000-4000-8000-000000000021";
    await db.query("insert into auth.users(id,email) values($1,$2)", [userId, "payment@test.invalid"]);
    await db.query(
      "update public.usage_entitlements set free_limit=11, quota_limit=11 where user_id=$1",
      [userId],
    );

    await db.exec("set role service_role");
    const created = await db.query(
      `select public.create_payment_order(
        'create-op', 'create-digest', 'MSC-260910-ABC234', $1,
        1234, 'CNY', 'future-plan', 'new', null, now() + interval '1 day'
      ) as result`,
      [userId],
    );
    assert.equal(created.rows[0].result.status, "created");
    assert.equal(created.rows[0].result.advanceGranted, false);
    const createdEntitlement = (
      await db.query(
        "select quota_limit,advance_granted_at from public.usage_entitlements where user_id=$1",
        [userId],
      )
    ).rows[0];
    assert.equal(createdEntitlement.quota_limit, 11);
    assert.equal(createdEntitlement.advance_granted_at, null);
    assert.equal(
      (await db.query("select count(*)::integer as count from public.payment_orders where status='pending_review'")).rows[0].count,
      0,
    );

    await assert.rejects(
      db.query(
        `select public.create_payment_order(
          'create-op-2', 'create-digest-2', 'MSC-260910-DEF345', $1,
          2345, 'CNY', 'future-plan', 'new', null, now() + interval '1 day'
        )`,
        [userId],
      ),
      /pending_order_exists/,
      "a second subscription draft must be blocked by the group lock",
    );
    const topup = await db.query(
      `select public.create_payment_order(
        'topup-create-op', 'topup-create-digest', 'MSC-260910-GHI678', $1,
        345, 'CNY', null, 'topup', 'future-topup', now() + interval '1 day'
      ) as result`,
      [userId],
    );
    assert.equal(topup.rows[0].result.status, "created");

    const replay = await db.query(
      `select public.create_payment_order(
        'create-op', 'create-digest', 'ignored-order', $1,
        9999, 'CNY', 'other-plan', 'new', null, now() + interval '1 day'
      ) as result`,
      [userId],
    );
    assert.equal(replay.rows[0].result.replayed, true);
    assert.equal(replay.rows[0].result.orderId, "MSC-260910-ABC234");

    await db.query(
      `select public.register_payment_proof(
        'proof-op', 'proof-digest', 'MSC-260910-ABC234', $1
      )`,
      [userId],
    );
    let order = (await db.query(
      "select status,proof_path,submitted_at,advance_tier from public.payment_orders where order_id=$1",
      ["MSC-260910-ABC234"],
    )).rows[0];
    assert.equal(order.status, "created");
    assert.equal(order.proof_path, `${userId}/MSC-260910-ABC234`);
    assert.equal(order.submitted_at, null);
    assert.equal(order.advance_tier, null);

    const finalized = await db.query(
      `select public.finalize_payment_submission(
        'finalize-op', 'finalize-digest', 'MSC-260910-ABC234', $1,
        'new', 7
      ) as result`,
      [userId],
    );
    assert.equal(finalized.rows[0].result.status, "pending_review");
    assert.equal(finalized.rows[0].result.advanceGranted, true);

    order = (await db.query(
      "select status,proof_path,submitted_at,advance_tier,advance_baseline,advance_quota_used from public.payment_orders where order_id=$1",
      ["MSC-260910-ABC234"],
    )).rows[0];
    assert.equal(order.status, "pending_review");
    assert.ok(order.submitted_at);
    assert.equal(order.advance_tier, "new");
    assert.equal(order.advance_baseline, 11);
    assert.equal(order.advance_quota_used, 0);
    assert.equal(
      (await db.query("select quota_limit from public.usage_entitlements where user_id=$1", [userId])).rows[0].quota_limit,
      18,
    );
    const finalizeReplay = await db.query(
      `select public.finalize_payment_submission(
        'finalize-op', 'finalize-digest', 'MSC-260910-ABC234', $1,
        'new', 999
      ) as result`,
      [userId],
    );
    assert.equal(finalizeReplay.rows[0].result.replayed, true);
    assert.equal(
      (await db.query("select quota_limit from public.usage_entitlements where user_id=$1", [userId])).rows[0].quota_limit,
      18,
    );

    await db.exec("reset role");
    const replayPayload = (
      await db.query(
        "select replay_payload from public.payment_operations where operation_id=$1",
        ["finalize-op"],
      )
    ).rows[0].replay_payload;
    assert.doesNotMatch(
      JSON.stringify(replayPayload),
      /proof|data:image|activation|claim|secret|authorization|token/i,
      "operation replay payload must not contain proof or credential material",
    );

    await db.exec("set role service_role");
    await assert.rejects(
      db.query(
        "update public.payment_orders set proof_delete_attempts = proof_delete_attempts + 1 where order_id=$1",
        ["MSC-260910-ABC234"],
      ),
      /permission denied/,
      "tightening migration must remove direct service-role payment writes",
    );
    await db.exec("reset role");
    await db.query(
      "update public.payment_orders set proof_delete_attempts = proof_delete_attempts + 1 where order_id=$1",
      ["MSC-260910-ABC234"],
    );
    assert.equal(
      (await db.query("select proof_delete_attempts from public.payment_orders where order_id=$1", ["MSC-260910-ABC234"])).rows[0].proof_delete_attempts,
      1,
    );
    await assert.rejects(
      db.query("update public.payment_orders set status='code_issued' where order_id=$1", ["MSC-260910-ABC234"]),
      /invalid_payment_order_transition/,
    );
  } finally {
    await db.close();
  }
});
