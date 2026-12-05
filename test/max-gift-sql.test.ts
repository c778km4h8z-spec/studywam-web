import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
const MIGRATIONS = [
  "supabase_initial_schema.sql",
  "supabase_subscription_runtime.sql",
  "supabase_topup_runtime.sql",
  "supabase_advance_credit_v2.sql",
  "supabase_usage_refund_runtime.sql",
  "supabase_advance_credit_v3.sql",
  "supabase_payment_state_machine_v2.sql",
  "supabase_community.sql",
  "supabase_card_generation.sql",
  "supabase_practice_generation.sql",
  "supabase_deepseek_token_billing.sql",
  "supabase_provider_token_billing_v2.sql",
  "supabase_subscription_billing_v3.sql",
  "supabase_wrong_book_image_quota.sql",
  "supabase_admin_grants.sql",
  "supabase_admin_grant_payment_source_hotfix.sql",
  "supabase_wrong_book_image_retention.sql",
  "supabase_max_gift.sql",
  "supabase_token_overbudget_cap_v1.sql",
  "supabase_plan_label_pro_v1.sql",
  "supabase_free_sliding_window_v1.sql",
];

async function database() {
  const db = new PGlite();
  await db.exec(
    "create role anon; create role authenticated; create role service_role bypassrls; "
    + "create schema auth; create schema storage; "
    + "create table auth.users(id uuid primary key,email text); "
    + "create function auth.uid() returns uuid language sql as $$ select null::uuid $$; "
    + "create table storage.buckets(id text primary key,name text,public boolean,file_size_limit bigint,allowed_mime_types text[]);",
  );
  for (const name of MIGRATIONS) {
    await db.exec(await readFile(new URL(`../${name}`, import.meta.url), "utf8"));
  }
  return db;
}


const user = "10000000-0000-4000-8000-000000000001";
async function freeUser(db: PGlite) {
 await db.query<Record<string, unknown>>("insert into auth.users(id,email) values($1,'gift@test.invalid')",[user]);
}
test("signup trigger still creates a Free account under the restricted Auth role after gift migrations", async () => {
 const db=await database(); try {
  await db.exec("create role supabase_auth_admin; grant usage on schema auth to supabase_auth_admin; grant insert on auth.users to supabase_auth_admin; set role supabase_auth_admin;");
  await freeUser(db);
  await db.exec("reset role");
  const row=(await db.query<{plan_key:string;quota_limit:number}>("select plan_key,quota_limit from public.usage_entitlements where user_id=$1",[user])).rows[0];
  assert.deepEqual(row,{plan_key:"free",quota_limit:20});
  assert.equal((await db.query("select id from public.profiles where id=$1",[user])).rows.length,1);
  assert.equal((await db.query("select * from public.max_gift_claims where user_id=$1",[user])).rows.length,0);
 } finally { await db.close(); }
});
async function exhausted(db: PGlite) {
 await freeUser(db);
 for(let i=0;i<3;i++) {
  await db.query<Record<string, unknown>>("select * from public.reserve_deepseek_token_usage($1,$2,'default',10)",[user,`free-${i}`]);
  await db.query<Record<string, unknown>>("select * from public.settle_deepseek_token_usage($1,$2,1,1,0,0,10,true,false)",[user,`free-${i}`]);
 }
}
async function status(db: PGlite, rpc="max_gift_status") {
 return (await db.query<{result: {status:string; endsAt?:string; queued?:unknown[]}}>(`select public.${rpc}($1) result`,[user])).rows[0].result;
}
test("gift SQL eligibility uses settled free consumption and claims exactly once", async()=>{
 const db=await database();
 try {
  await freeUser(db);
  assert.equal((await status(db,"claim_max_gift")).status,"ineligible");
  await db.query<Record<string, unknown>>("select * from public.reserve_deepseek_token_usage($1,'inflight','default',30)",[user]);
  assert.equal((await status(db)).status,"ineligible");
  await db.query<Record<string, unknown>>("select * from public.settle_deepseek_token_usage($1,'inflight',1,1,0,0,30,true,false)",[user]);
  assert.equal((await status(db)).status,"eligible");
  const [first, second] = await Promise.all([status(db,"claim_max_gift"),status(db,"claim_max_gift")]);
  assert.equal(first.status,"active"); assert.deepEqual(second,first);
  const row=(await db.query<{plan_key:string;quota_used:number;quota_limit:number}>("select * from public.usage_entitlements where user_id=$1",[user])).rows[0];
  assert.equal(row.plan_key,"max"); assert.equal(row.quota_limit,3000); assert.equal(row.quota_used,0);
 } finally { await db.close(); }
});

async function order(db: PGlite, id: string, state = "activated") {
 await db.query<Record<string, unknown>>("insert into public.payment_orders(order_id,user_id,status,amount_cents,expires_at,plan_key,payment_kind) values($1,$2,$3,4990,now()+interval '1 day','max','new')",[id,user,state]);
}
async function paidUser(db: PGlite) {
 await freeUser(db); await order(db,"original");
 await db.query<Record<string, unknown>>("update public.usage_entitlements set plan_key='pro',quota_limit=400,quota_used=123,used_count=7,model_usage='{\"default\":123}',period_started_at=now()-interval '20 days',period_ends_at=now()+interval '10 days',subscription_order_id='original',topup_balance=50 where user_id=$1",[user]);
}
async function grant(db: PGlite,id: string) {
 return db.query<Record<string, unknown>>("select public.apply_payment_entitlement_grant($1,$2,'plan','max',1000,now(),now()+interval '30 days',false,null) applied",[id,user]);
}
async function shift(db: PGlite, days:number) {
 await db.query("update public.usage_entitlements set max_gift_queue_ends_at=max_gift_queue_ends_at-($2*interval '1 day'),max_gift_ends_at=max_gift_ends_at-($2*interval '1 day') where user_id=$1",[user,days]);
 for (const [table,start,end] of [["max_gift_claims","claimed_at","ends_at"],["max_gift_periods","starts_at","ends_at"],["usage_entitlements","period_started_at","period_ends_at"]]) {
  await db.query<Record<string, unknown>>(`update public.${table} set ${start}=${start}-($2*interval '1 day'),${end}=${end}-($2*interval '1 day') where user_id=$1`,[user,days]);
 }
}
test("paid users claim with zero free usage, freeze balances and resume before purchases",async()=>{
 const db=await database();try {
  await paidUser(db);
  assert.equal((await status(db)).status,"eligible");
  await status(db,"claim_max_gift");
  await order(db,"purchase"); await grant(db,"purchase");
  assert.equal((await grant(db,"purchase")).rows[0].applied,false);
  const periods=(await db.query<{source:string;plan_key:string;quota_used:number;days:number}>("select source,plan_key,quota_used,extract(epoch from ends_at-starts_at)/86400 as days from public.max_gift_periods where user_id=$1 order by starts_at",[user])).rows;
  assert.deepEqual(periods.map(r=>[r.source,r.plan_key,r.quota_used]),[["gift","max",0],["paused","pro",123],["purchase","max",0]]);
  assert.ok(Math.abs(Number(periods[1].days)-10)<0.0001);
  assert.equal(Number(periods[2].days),30);
  await shift(db,31);
  const projected=(await db.query<{plan_key:string;quota_used:number}>("select * from public.max_gift_project_entitlement($1)",[user])).rows[0];
  assert.equal(projected.plan_key,"pro");assert.equal(projected.quota_used,123);
  assert.equal((await db.query<Record<string, unknown>>("select public.resolve_effective_plan_key($1) plan",[user])).rows[0].plan,"pro");
  const resumed=(await db.query<Record<string, unknown>>("select * from public.consume_subscription_usage($1,'default',1)",[user])).rows[0];
  assert.equal(resumed.plan_key,"pro");assert.equal(resumed.quota_used,124);assert.equal(resumed.topup_balance,50);
  await shift(db,10);
  const purchased=(await db.query<Record<string, unknown>>("select * from public.consume_subscription_usage($1,'default',1)",[user])).rows[0];
  assert.equal(purchased.plan_key,"max");assert.equal(purchased.quota_used,1);
  await shift(db,30);
  assert.equal((await db.query<Record<string, unknown>>("select (public.refresh_usage_period($1)).plan_key plan",[user])).rows[0].plan,"free");
  assert.equal((await status(db,"claim_max_gift")).status,"claimed");
 }finally{await db.close();}
});

test("late settlement and release refund the originating gift cycle, not resumed Pro",async()=>{
 const db=await database();try {
  await paidUser(db);await status(db,"claim_max_gift");
  await db.query<Record<string, unknown>>("select * from public.reserve_deepseek_token_usage($1,'late-settle','default',10)",[user]);
  await db.query<Record<string, unknown>>("select * from public.reserve_deepseek_token_usage($1,'late-release','default',20)",[user]);
  await shift(db,31);
  await db.query<Record<string, unknown>>("select public.refresh_usage_period($1)",[user]);
  await db.query<Record<string, unknown>>("select * from public.settle_deepseek_token_usage($1,'late-settle',1,1,0,0,3,true,false)",[user]);
  await db.query<Record<string, unknown>>("select * from public.release_deepseek_token_usage($1,'late-release','test')",[user]);
  await db.query<Record<string, unknown>>("select * from public.release_deepseek_token_usage($1,'late-release','test')",[user]);
  assert.equal((await db.query<Record<string, unknown>>("select quota_used from public.usage_entitlements where user_id=$1",[user])).rows[0].quota_used,123);
  assert.equal((await db.query<Record<string, unknown>>("select quota_used from public.max_gift_periods where user_id=$1 and source='gift'",[user])).rows[0].quota_used,3);
 }finally{await db.close();}
});

test("refunded reservations and fabricated balance exhaustion never qualify free users",async()=>{
 const db=await database();try {
  await freeUser(db);
  await db.query<Record<string, unknown>>("update public.usage_entitlements set quota_used=30 where user_id=$1",[user]);
  assert.equal((await status(db)).status,"ineligible");
  await db.query<Record<string, unknown>>("update public.usage_entitlements set quota_used=0 where user_id=$1",[user]);
  await db.query<Record<string, unknown>>("select * from public.reserve_deepseek_token_usage($1,'failed','default',30)",[user]);
  await db.query<Record<string, unknown>>("select * from public.release_deepseek_token_usage($1,'failed','test')",[user]);
  assert.equal((await status(db,"claim_max_gift")).status,"ineligible");
 }finally{await db.close();}
});

test("claim waits for pending orders and reservations; gift orders never receive advances",async()=>{
 const db=await database();try {
  await paidUser(db);
  await db.query<Record<string, unknown>>("select * from public.reserve_deepseek_token_usage($1,'running','default',1)",[user]);
  assert.equal((await status(db,"claim_max_gift")).status,"busy");
  await db.query<Record<string, unknown>>("select * from public.release_deepseek_token_usage($1,'running','test')",[user]);
  await order(db,"pending","created");
  assert.equal((await status(db,"claim_max_gift")).status,"busy");
  await db.query<Record<string, unknown>>("update public.payment_orders set status='expired' where order_id='pending'");
  await status(db,"claim_max_gift");
  await order(db,"new-gift-order","created");
  await db.query<Record<string, unknown>>("update public.payment_orders set proof_path=$1||'/new-gift-order' where order_id='new-gift-order'",[user]);
  await db.query<Record<string, unknown>>("select public.finalize_payment_submission('op','digest','new-gift-order',$1,'new',10)",[user]);
  assert.equal((await db.query<Record<string, unknown>>("select advance_tier,max_gift_queued from public.payment_orders where order_id='new-gift-order'")).rows[0].advance_tier,null);
  assert.equal((await db.query<Record<string, unknown>>("select quota_limit from public.usage_entitlements where user_id=$1",[user])).rows[0].quota_limit,3000);
 }finally{await db.close();}
});

test("gift migration is repeatable, tables and RPCs are private, deletion cascades",async()=>{
 const db=await database();try {
  await exhausted(db);await status(db,"claim_max_gift");
  await db.exec(await readFile(new URL('../supabase_free_sliding_window_v1.sql',import.meta.url),'utf8'));
  assert.equal((await status(db)).status,"active");
  await db.exec('set role authenticated');
  await assert.rejects(db.query<Record<string, unknown>>('select * from public.max_gift_claims'),/permission denied/);
  await assert.rejects(db.query<Record<string, unknown>>('select * from public.max_gift_periods'),/permission denied/);
  await assert.rejects(db.query<Record<string, unknown>>('select public.claim_max_gift($1)',[user]),/permission denied/);
  await db.exec('reset role');
  await db.query<Record<string, unknown>>('delete from auth.users where id=$1',[user]);
  assert.equal((await db.query<Record<string, unknown>>('select count(*)::int n from public.max_gift_periods')).rows[0].n,0);
 }finally{await db.close();}
});

test("late purchase activation after gift and free fallback still starts a full queued month",async()=>{
 const db=await database();try {
  await exhausted(db);await status(db,"claim_max_gift");
  await order(db,"delayed","created");
  await shift(db,50);await db.query<Record<string, unknown>>('select public.refresh_usage_period($1)',[user]);
  await grant(db,"delayed");
  const e=(await db.query<Record<string, unknown>>('select plan_key,quota_limit,quota_used,extract(epoch from period_ends_at-period_started_at)/86400 days from public.usage_entitlements where user_id=$1',[user])).rows[0];
  assert.equal(e.plan_key,'max');assert.equal(e.quota_limit,1000);assert.equal(e.quota_used,0);assert.equal(Number(e.days),30);
 }finally{await db.close();}
});

test("gift expiry refunds top-ups globally and expired or over-budget reservations to their own cycle",async()=>{
 const db=await database();try {
  await paidUser(db);await status(db,"claim_max_gift");
  await db.query<Record<string, unknown>>("select * from public.reserve_deepseek_token_usage($1,'expired','default',20)",[user]);
  await db.query<Record<string, unknown>>("select * from public.reserve_deepseek_token_usage($1,'over','default',10)",[user]);
  await db.query<Record<string, unknown>>("update public.usage_entitlements set quota_used=1000 where user_id=$1",[user]);
  await db.query<Record<string, unknown>>("select * from public.reserve_deepseek_token_usage($1,'topup','default',10)",[user]);
  await shift(db,31);await db.query<Record<string, unknown>>('select public.refresh_usage_period($1)',[user]);
  await db.query<Record<string, unknown>>("update public.token_usage_ledger set expires_at=now()-interval '1 second' where reservation_key='expired'");
  await db.query<Record<string, unknown>>('select public.release_expired_deepseek_reservations($1)',[user]);
  await db.query<Record<string, unknown>>("select * from public.settle_deepseek_token_usage($1,'over',1,1,0,0,11,true,false)",[user]);
  await db.query<Record<string, unknown>>("select * from public.release_deepseek_token_usage($1,'topup','test')",[user]);
  const row=(await db.query<Record<string, unknown>>('select quota_used,topup_balance from public.usage_entitlements where user_id=$1',[user])).rows[0];
  assert.equal(row.quota_used,123);assert.equal(row.topup_balance,50);
  assert.equal((await db.query<Record<string, unknown>>("select quota_used from public.max_gift_periods where user_id=$1 and source='gift'",[user])).rows[0].quota_used,981);
 }finally{await db.close();}
});

test("gift blocks destructive manual plan grants but keeps top-up grants and future image retention",async()=>{
 const db=await database();try {
  await paidUser(db);await status(db,"claim_max_gift");
  await assert.rejects(db.query<Record<string, unknown>>("select public.apply_payment_entitlement_grant('admin-plan',$1,'admin_plan','plus',200,now(),now()+interval '30 days',false,null)",[user]),/gift_plan_adjustment_pending/);
  await db.query<Record<string, unknown>>("select public.apply_payment_entitlement_grant('topup',$1,'topup',null,null,null,null,false,20)",[user]);
  assert.equal((await db.query<Record<string, unknown>>('select topup_balance,quota_limit from public.usage_entitlements where user_id=$1',[user])).rows[0].topup_balance,70);
  for(let i=0;i<4;i++){await order(db,`long-${i}`);await grant(db,`long-${i}`);}
  await shift(db,125);
  const due=await db.query<Record<string, unknown>>("select * from public.wrong_book_image_retention_due(now()-interval '90 days',20)");
  assert.equal(due.rows.length,0);
 }finally{await db.close();}
});

test("ordinary grants after the gift queue ends no longer carry the old cycle identity",async()=>{
 const db=await database();try {
  await exhausted(db);await status(db,"claim_max_gift");await shift(db,31);
  await order(db,"after-gift");await grant(db,"after-gift");
  const row=(await db.query<Record<string,unknown>>('select plan_key,max_gift_period_id from public.usage_entitlements where user_id=$1',[user])).rows[0];
  assert.equal(row.plan_key,'max');assert.equal(row.max_gift_period_id,null);
  await db.query("select * from public.reserve_deepseek_token_usage($1,'new-paid','default',5)",[user]);
  await db.query("select * from public.release_deepseek_token_usage($1,'new-paid','test')",[user]);
  assert.equal((await db.query<Record<string,unknown>>('select quota_used from public.usage_entitlements where user_id=$1',[user])).rows[0].quota_used,0);
 }finally{await db.close();}
});

test("temporary payment advance consumption is not counted as free allowance usage",async()=>{
 const db=await database();try {
  await freeUser(db);await order(db,"advance","pending_review");
  await db.query("update public.payment_orders set advance_tier='new' where order_id='advance'");
  await db.query("update public.usage_entitlements set quota_limit=30 where user_id=$1",[user]);
  await db.query("select * from public.reserve_deepseek_token_usage($1,'advance-use','default',30)",[user]);
  await db.query("select * from public.settle_deepseek_token_usage($1,'advance-use',1,1,0,0,30,true,false)",[user]);
  await db.query("update public.payment_orders set status='expired' where order_id='advance'");
  await db.query("update public.usage_entitlements set quota_limit=20 where user_id=$1",[user]);
  assert.equal((await status(db,'claim_max_gift')).status,'ineligible');
 }finally{await db.close();}
});
