import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";

const migrations = [
  "supabase_initial_schema.sql", "supabase_subscription_runtime.sql",
  "supabase_topup_runtime.sql", "supabase_advance_credit_v2.sql",
  "supabase_usage_refund_runtime.sql", "supabase_advance_credit_v3.sql",
  "supabase_payment_state_machine_v2.sql", "supabase_community.sql",
  "supabase_card_generation.sql", "supabase_practice_generation.sql",
  "supabase_deepseek_token_billing.sql", "supabase_provider_token_billing_v2.sql",
  "supabase_subscription_billing_v3.sql", "supabase_wrong_book_image_quota.sql",
  "supabase_admin_grants.sql", "supabase_admin_grant_payment_source_hotfix.sql",
  "supabase_wrong_book_image_retention.sql", "supabase_max_gift.sql",
  "supabase_token_overbudget_cap_v1.sql", "supabase_plan_label_pro_v1.sql",
  "supabase_free_sliding_window_v1.sql",
];
const user = "50000000-0000-4000-8000-000000000001";
async function database() {
  const db = new PGlite();
  await db.exec("create role anon; create role authenticated; create role service_role bypassrls; "
    + "create schema auth; create schema storage; "
    + "create table auth.users(id uuid primary key,email text); "
    + "create function auth.uid() returns uuid language sql as $$ select null::uuid $$; "
    + "create table storage.buckets(id text primary key,name text,public boolean,file_size_limit bigint,allowed_mime_types text[]);");
  for (const name of migrations) await db.exec(await readFile(new URL(`../${name}`, import.meta.url), "utf8"));
  await db.query("insert into auth.users(id,email) values($1,'window@test.invalid')", [user]);
  return db;
}
async function consume(db: PGlite, weight: number) {
  return (await db.query<{ok:boolean; quota_used:number; used_topup:boolean; reason:string}>(
    "select * from public.consume_subscription_usage($1,'default',$2)", [user,weight])).rows[0];
}
async function used(db: PGlite) {
  return (await db.query<{quota_used:number}>("select (public.refresh_usage_period($1)).quota_used", [user])).rows[0].quota_used;
}

test("Free boundary, sliding expiry, weight and top-up never straddle pools", async () => {
  const db = await database(); try {
    assert.equal((await consume(db, 19)).quota_used, 19);
    assert.equal((await consume(db, 2)).ok, false);
    assert.equal((await consume(db, 1)).quota_used, 20);
    assert.equal((await consume(db, 1)).reason, "quota_exhausted");
    await db.query("update public.usage_entitlements set topup_balance=10 where user_id=$1", [user]);
    assert.equal((await consume(db, 3)).used_topup, true);
    assert.equal(await used(db), 20);
    await db.query("update public.free_usage_events set occurred_at=now()-interval '5 hours 1 second' where user_id=$1 and original_credits=19", [user]);
    assert.equal(await used(db), 1);
    assert.equal((await consume(db, 20)).ok, false);
    assert.equal((await consume(db, 19)).quota_used, 20);
    await db.query("update public.free_usage_events set occurred_at=now()-interval '5 hours 1 second' where user_id=$1", [user]);
    assert.equal(await used(db), 0);
    assert.equal((await consume(db, 20)).ok, true);
    assert.equal((await consume(db, 1)).used_topup, true);
    const eventCount = (await db.query<{n:number}>("select count(*)::int n from public.free_usage_events where user_id=$1", [user])).rows[0].n;
    await db.query("update public.usage_entitlements set plan_key='max',quota_limit=3000,quota_used=0,period_started_at=now(),period_ends_at=now()+interval '30 days' where user_id=$1", [user]);
    assert.equal((await consume(db, 21)).ok, true);
    assert.equal((await db.query<{n:number}>("select count(*)::int n from public.free_usage_events where user_id=$1", [user])).rows[0].n,eventCount);
  } finally { await db.close(); }
});

test("ledger release, partial settle and over-budget charge keep the original Free event", async () => {
  const db = await database(); try {
    const reserve = async (key:string, points:number) =>
      (await db.query<{ok:boolean;reserved_credits:number}>("select * from public.reserve_deepseek_token_usage($1,$2,'default',$3)", [user,key,points])).rows[0];
    assert.equal((await reserve("release", 8)).ok, true);
    await db.query("update public.free_usage_events set occurred_at=now()-interval '5 hours 1 second' where reservation_key='release'");
    assert.equal(await used(db), 0);
    await reserve("fresh", 6);
    const released = (await db.query<{quota_used:number}>(
      "select * from public.release_deepseek_token_usage($1,'release','test')", [user])).rows[0];
    assert.equal(released.quota_used, 6);
    assert.equal(await used(db), 6);
    assert.equal((await db.query<{credits:number}>("select credits from public.free_usage_events where reservation_key='release'")).rows[0].credits, 0);
    const partial = (await db.query<{quota_used:number}>(
      "select * from public.settle_deepseek_token_usage($1,'fresh',1,1,0,0,4,true,false)", [user])).rows[0];
    assert.equal(partial.quota_used, 4);
    assert.equal(await used(db), 4);
    await reserve("over", 10);
    const capped = (await db.query<{charged_credits:number;status:string;quota_used:number}>(
      "select * from public.settle_deepseek_token_usage($1,'over',1,1,0,0,30,true,false)", [user])).rows[0];
    assert.equal(capped.status, "settled");
    assert.equal(capped.charged_credits, 16);
    assert.equal(capped.quota_used, 20);
    assert.equal(await used(db), 20);
    assert.equal((await reserve("reject",1)).ok, false);
  } finally { await db.close(); }
});

test("direct refund after expiry cannot lower a later window; migration rerun and private cascade", async () => {
  const db = await database(); try {
    assert.equal((await consume(db, 20)).ok, true);
    await db.query("update public.free_usage_events set occurred_at=now()-interval '5 hours 1 second' where user_id=$1", [user]);
    assert.equal(await used(db), 0);
    await db.query("select public.refund_subscription_usage($1,'default',20,false)", [user]);
    assert.equal(await used(db), 0);
    assert.equal((await consume(db, 20)).ok, true);
    // Immediate refund reaches its one identifiable event.
    await db.query("update public.free_usage_events set occurred_at=now()-interval '5 hours 1 second' where user_id=$1", [user]);
    assert.equal((await consume(db, 5)).ok, true);
    await db.query("select public.refund_subscription_usage($1,'default',5,false)", [user]);
    assert.equal(await used(db), 0);
    assert.equal((await consume(db, 5)).ok, true);
    assert.equal(await used(db), 5);
    await db.query("insert into public.token_usage_ledger(reservation_key,user_id,provider,model_key,reserved_credits,status,metadata) values('legacy-inflight',$1,'deepseek','default',1,'reserved','{\"effective_plan_key\":\"free\"}'::jsonb)", [user]);
    const migrationSql = await readFile(new URL("../supabase_free_sliding_window_v1.sql", import.meta.url), "utf8");
    await assert.rejects(db.exec(migrationSql), /free_inflight_reservations_must_drain/);
    await db.exec("rollback");
    await db.query("delete from public.token_usage_ledger where reservation_key='legacy-inflight'");
    const linked = (await db.query<{ok:boolean}>("select * from public.reserve_deepseek_token_usage($1,'linked-inflight','default',1)", [user])).rows[0];
    assert.equal(linked.ok,true);
    const paid = "50000000-0000-4000-8000-000000000002";
    await db.query("insert into auth.users(id,email) values($1,'paid-transition@test.invalid')", [paid]);
    await db.query("select * from public.consume_subscription_usage($1,'default',7)", [paid]);
    await db.query("update public.usage_entitlements set plan_key='max',quota_limit=3000,quota_used=0,period_started_at=now(),period_ends_at=now()+interval '30 days' where user_id=$1", [paid]);
    await db.query("select public.refund_subscription_usage($1,'default',7,false)", [paid]);
    assert.equal((await db.query<{credits:number}>("select credits from public.free_usage_events where user_id=$1", [paid])).rows[0].credits,0);
    assert.equal((await db.query<{quota_used:number}>("select quota_used from public.usage_entitlements where user_id=$1", [paid])).rows[0].quota_used,0);
    await db.query("delete from auth.users where id=$1", [paid]);
    const pending = "50000000-0000-4000-8000-000000000003";
    await db.query("insert into auth.users(id,email) values($1,'pending-projection@test.invalid')", [pending]);
    await db.query("update public.usage_entitlements set quota_limit=30,quota_used=7,advance_granted_at=now() where user_id=$1", [pending]);
    await db.query("insert into public.payment_orders(order_id,user_id,status,amount_cents,expires_at,plan_key,payment_kind,advance_tier) values('pending-projection',$1,'pending_review',4990,now()+interval '1 day','max','new','new')", [pending]);
    const projected = (await db.query<{quota_limit:number;quota_used:number}>("select (public.max_gift_project_entitlement($1)).quota_limit quota_limit,(public.max_gift_project_entitlement($1)).quota_used quota_used", [pending])).rows[0];
    assert.deepEqual(projected,{quota_limit:30,quota_used:7});
    const pendingRefresh = (await db.query<{quota_limit:number;quota_used:number}>("select (public.refresh_usage_period($1)).quota_limit quota_limit,(public.refresh_usage_period($1)).quota_used quota_used", [pending])).rows[0];
    assert.deepEqual(pendingRefresh,{quota_limit:30,quota_used:7});
    await db.query("delete from auth.users where id=$1", [pending]);
    const repeated = "50000000-0000-4000-8000-000000000004";
    await db.query("insert into auth.users(id,email) values($1,'repeated@test.invalid')", [repeated]);
    await db.query("select * from public.consume_subscription_usage($1,'default',1)", [repeated]);
    await db.query("select * from public.consume_subscription_usage($1,'default',1)", [repeated]);
    await db.query("select public.refund_subscription_usage($1,'default',1,false)", [repeated]);
    assert.equal((await db.query<{quota_used:number}>("select quota_used from public.usage_entitlements where user_id=$1", [repeated])).rows[0].quota_used,1);
    await db.query("delete from auth.users where id=$1", [repeated]);
    await db.exec(migrationSql);
    assert.equal(await used(db), 6);
    await db.query("select * from public.release_deepseek_token_usage($1,'linked-inflight','test')", [user]);
    assert.equal(await used(db), 5);
    assert.equal((await db.query<{count:number}>("select count(*)::int count from public.free_usage_events where user_id=$1", [user])).rows[0].count,5);
    await db.exec("set role authenticated");
    await assert.rejects(db.query("select * from public.free_usage_events"), /permission denied/);
    await assert.rejects(db.query("insert into public.free_usage_events(user_id,credits,original_credits) values($1,1,1)", [user]), /permission denied/);
    await db.exec("reset role");
    await db.query("delete from auth.users where id=$1", [user]);
    assert.equal((await db.query<{count:number}>("select count(*)::int count from public.free_usage_events")).rows[0].count,0);
  } finally { await db.close(); }
});
