import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";

// 2026-10-23：实际费用超过预扣时按真实费用扣、最多扣到同一来源余额（supabase_token_overbudget_cap_v1.sql）。
// 最小表结构 + 线上同款 max_gift_refund_cycle，只验证结算分支本身。

const USER = "10000000-0000-4000-8000-000000000001";
const GIFT = "20000000-0000-4000-8000-000000000001";

async function database() {
  const db = new PGlite();
  await db.exec(`
    create role anon; create role authenticated; create role service_role;
    create table public.usage_entitlements(
      user_id uuid primary key, quota_limit integer, quota_used integer not null default 0,
      used_count integer not null default 0, topup_balance integer not null default 0,
      model_usage jsonb not null default '{}'::jsonb, max_gift_period_id uuid, updated_at timestamptz);
    create table public.max_gift_periods(
      id uuid primary key, user_id uuid, quota_limit integer, quota_used integer not null default 0,
      used_count integer not null default 0, model_usage jsonb not null default '{}'::jsonb);
    create table public.token_usage_ledger(
      reservation_key text primary key, user_id uuid, model_key text not null default 'default',
      reserved_credits integer, charged_credits integer, released_credits integer, status text,
      used_topup boolean not null default false, input_tokens integer, output_tokens integer,
      reasoning_tokens integer, image_tokens integer, provider_usage_available boolean,
      image_tokens_reported boolean, metadata jsonb not null default '{}'::jsonb,
      calculated_credits integer, settled_at timestamptz, max_gift_period_id uuid,
      constraint token_usage_ledger_charge_check check (charged_credits is null or charged_credits <= reserved_credits),
      constraint token_usage_ledger_release_check check (released_credits <= reserved_credits));
  `);
  const gift = await readFile(new URL("../supabase_max_gift.sql", import.meta.url), "utf8");
  const refund = gift.match(/create or replace function public\.max_gift_refund_cycle\([\s\S]*?end; \$\$;/);
  assert.ok(refund, "max_gift_refund_cycle definition found");
  await db.exec(refund[0]);
  await db.exec(await readFile(new URL("../supabase_token_overbudget_cap_v1.sql", import.meta.url), "utf8"));
  return db;
}

async function reserve(db, { key, reserved, quotaLimit = 30, quotaUsedBefore = 0, topup = 0, usedTopup = false, giftPeriod = null, giftOnEntitlement = null }) {
  // 模拟预扣已经发生：从对应来源扣掉 reserved。
  await db.query(
    `insert into public.usage_entitlements(user_id,quota_limit,quota_used,used_count,topup_balance,model_usage,max_gift_period_id)
     values($1,$2,$3,1,$4,jsonb_build_object('default',$5::integer),$6)`,
    [USER, quotaLimit, usedTopup || giftPeriod ? quotaUsedBefore : quotaUsedBefore + reserved, usedTopup ? topup - reserved : topup, reserved, giftOnEntitlement],
  );
  await db.query(
    `insert into public.token_usage_ledger(reservation_key,user_id,reserved_credits,status,used_topup,max_gift_period_id)
     values($1,$2,$3,'provider_started',$4,$5)`,
    [key, USER, reserved, usedTopup, giftPeriod],
  );
}

async function settle(db, key, charged) {
  const { rows } = await db.query(
    "select * from public.settle_deepseek_token_usage($1,$2,100,200,300,0,$3,true,false)",
    [USER, key, charged],
  );
  return rows[0];
}

async function state(db, key) {
  const e = (await db.query("select * from public.usage_entitlements where user_id=$1", [USER])).rows[0];
  const l = (await db.query("select * from public.token_usage_ledger where reservation_key=$1", [key])).rows[0];
  return { e, l };
}

test("实际费用超过预扣：按真实费用扣，回答照常交付（settled）", async () => {
  const db = await database();
  await reserve(db, { key: "k1", reserved: 3, quotaLimit: 30, quotaUsedBefore: 10 });
  const row = await settle(db, "k1", 8);
  assert.equal(row.ok, true);
  assert.equal(row.status, "settled");
  assert.equal(row.charged_credits, 8);
  assert.equal(row.reason, null);
  const { e, l } = await state(db, "k1");
  assert.equal(e.quota_used, 18);
  assert.equal(e.model_usage.default, 8);
  assert.equal(e.used_count, 1);
  assert.equal(l.status, "settled");
  assert.equal(l.charged_credits, 8);
  assert.equal(l.calculated_credits, 8);
  assert.equal(l.released_credits, 0);
  assert.equal(l.metadata.capped_at_balance, false);
  await db.close();
});

test("超出余额时只扣到余额为 0，不会是 0，也不会变成负数", async () => {
  const db = await database();
  await reserve(db, { key: "k2", reserved: 2, quotaLimit: 30, quotaUsedBefore: 25 });
  const row = await settle(db, "k2", 20);
  assert.equal(row.status, "settled");
  assert.equal(row.charged_credits, 5);
  const { e, l } = await state(db, "k2");
  assert.equal(e.quota_used, 30);
  assert.equal(l.calculated_credits, 20);
  assert.equal(l.charged_credits, 5);
  assert.equal(l.metadata.capped_at_balance, true);
  await db.close();
});

test("补充包来源：追加部分也从补充包扣，且不超过补充包余额", async () => {
  const db = await database();
  await reserve(db, { key: "k3", reserved: 4, quotaLimit: 30, quotaUsedBefore: 30, topup: 10, usedTopup: true });
  const row = await settle(db, "k3", 50);
  assert.equal(row.charged_credits, 10);
  const { e } = await state(db, "k3");
  assert.equal(e.topup_balance, 0);
  assert.equal(e.quota_used, 30);
  await db.close();
});

test("无限额度（quota_limit 为空）按真实费用全额扣", async () => {
  const db = await database();
  await reserve(db, { key: "k4", reserved: 3, quotaLimit: null, quotaUsedBefore: 0 });
  const row = await settle(db, "k4", 40);
  assert.equal(row.charged_credits, 40);
  await db.close();
});

test("预扣来自已结束的赠送期：追加从该赠送期扣，最多扣到它的余额", async () => {
  const db = await database();
  await db.query("insert into public.max_gift_periods(id,user_id,quota_limit,quota_used,used_count) values($1,$2,100,96,1)", [GIFT, USER]);
  await reserve(db, { key: "k5", reserved: 2, quotaLimit: 30, quotaUsedBefore: 0, giftPeriod: GIFT });
  const row = await settle(db, "k5", 30);
  assert.equal(row.charged_credits, 6);
  const gift = (await db.query("select * from public.max_gift_periods where id=$1", [GIFT])).rows[0];
  assert.equal(gift.quota_used, 100);
  const { e } = await state(db, "k5");
  assert.equal(e.quota_used, 0);
  await db.close();
});

test("重复结算是幂等的：第二次直接返回账本结果，不再追加扣费", async () => {
  const db = await database();
  await reserve(db, { key: "k6", reserved: 3, quotaLimit: 30, quotaUsedBefore: 0 });
  await settle(db, "k6", 9);
  const again = await settle(db, "k6", 25);
  assert.equal(again.ok, true);
  assert.equal(again.status, "settled");
  assert.equal(again.charged_credits, 9);
  const { e } = await state(db, "k6");
  assert.equal(e.quota_used, 9);
  await db.close();
});

test("正常结算（实际 ≤ 预扣）行为不变：退回差额", async () => {
  const db = await database();
  await reserve(db, { key: "k7", reserved: 10, quotaLimit: 30, quotaUsedBefore: 0 });
  const row = await settle(db, "k7", 1);
  assert.equal(row.status, "settled");
  assert.equal(row.charged_credits, 1);
  assert.equal(row.released_credits, 9);
  const { e } = await state(db, "k7");
  assert.equal(e.quota_used, 1);
  await db.close();
});

test("历史 over_budget 账本行保持原样（重复结算分支直接返回）", async () => {
  const db = await database();
  await reserve(db, { key: "k8", reserved: 1, quotaLimit: 30, quotaUsedBefore: 0 });
  await db.query("update public.token_usage_ledger set status='over_budget', charged_credits=0, released_credits=1 where reservation_key='k8'");
  const row = await settle(db, "k8", 5);
  assert.equal(row.ok, false);
  assert.equal(row.status, "over_budget");
  assert.equal(row.reason, "actual_charge_exceeds_reservation");
  await db.close();
});
