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

async function addUser(db, suffix, plan = "free") {
  const id = `10000000-0000-4000-8000-${String(suffix).padStart(12, "0")}`;
  await db.query("insert into auth.users(id,email) values($1,$2)", [id, `${suffix}@test.invalid`]);
  if (plan !== "free") {
    const limit = { plus: 200, pro: 400, max: 1000 }[plan];
    await db.query(
      "update public.usage_entitlements set plan_key=$2,quota_limit=$3,quota_used=0,period_started_at=now(),period_ends_at=now()+interval '30 days' where user_id=$1",
      [id, plan, limit],
    );
  }
  return id;
}

test("Free 在最近五小时内限 20，旧周期字段不续期", async () => {
  const db = await database();
  try {
    const user = await addUser(db, 1);
    const initial = (await db.query(
      "select quota_limit,quota_used,period_started_at,period_ends_at from public.usage_entitlements where user_id=$1", [user],
    )).rows[0];
    assert.equal(initial.quota_limit, 20);
    const first = (await db.query("select * from public.consume_subscription_usage($1,'default',20)", [user])).rows[0];
    assert.equal(first.ok, true);
    assert.equal(first.quota_used, 20);
    const exhausted = (await db.query("select * from public.consume_subscription_usage($1,'default',1)", [user])).rows[0];
    assert.equal(exhausted.ok, false);
    assert.equal(exhausted.reason, "quota_exhausted");
    await db.query("update public.usage_entitlements set period_ends_at=now()-interval '1 second' where user_id=$1", [user]);
    const refreshed = (await db.query("select (public.refresh_usage_period($1)).*", [user])).rows[0];
    assert.equal(refreshed.quota_used, 20);
    assert.equal(refreshed.period_started_at, null);
    assert.equal(refreshed.period_ends_at, null);
    await db.query("update public.free_usage_events set occurred_at=now()-interval '5 hours 1 second' where user_id=$1", [user]);
    const slid = (await db.query("select (public.refresh_usage_period($1)).*", [user])).rows[0];
    assert.equal(slid.quota_used, 0);
  } finally { await db.close(); }
});

test("周期额度归零前不消耗 top-up，归零后才使用额外用量", async () => {
  const db = await database();
  try {
    const user = await addUser(db, 2, "pro");
    await db.query("update public.usage_entitlements set quota_used=399,topup_balance=10,topup_granted=10 where user_id=$1", [user]);
    const cycle = (await db.query("select * from public.consume_subscription_usage($1,'default',1)", [user])).rows[0];
    assert.equal(cycle.used_topup, false);
    assert.equal(cycle.quota_used, 400);
    assert.equal(cycle.topup_balance, 10);
    const topup = (await db.query("select * from public.consume_subscription_usage($1,'default',5)", [user])).rows[0];
    assert.equal(topup.used_topup, true);
    assert.equal(topup.quota_used, 400);
    assert.equal(topup.topup_balance, 5);

    await db.query("update public.usage_entitlements set quota_used=399,topup_balance=10 where user_id=$1", [user]);
    const noStraddle = (await db.query("select * from public.consume_subscription_usage($1,'default',5)", [user])).rows[0];
    assert.equal(noStraddle.ok, false);
    assert.equal(noStraddle.topup_balance, 10);
  } finally {
    await db.close();
  }
});

test("卡片固定 3，练习 1/6 道与 1/6 源错题都固定 5，失败和重试不重复扣", async () => {
  const db = await database();
  try {
    const user = await addUser(db, 3, "pro");
    let seq = 10;
    const makeCard = async (count) => {
      const id = `20000000-0000-4000-8000-${String(seq++).padStart(12, "0")}`;
      await db.query("insert into public.card_generation_jobs(id,user_id,requested_count,free_generation,subject,chapter,source_id,status) values($1,$2,$3,false,'数学','其他','source','running')", [id, user, count]);
      return id;
    };
    const makePractice = async (count, sourceCount = 1) => {
      const id = `30000000-0000-4000-8000-${String(seq++).padStart(12, "0")}`;
      const sourceIds = JSON.stringify(Array.from({ length: sourceCount }, (_, index) => `source-${index + 1}`));
      await db.query("insert into public.practice_generation_jobs(id,user_id,requested_count,free_generation,subject,source_ids,status) values($1,$2,$3,false,'数学',$4::jsonb,'running')", [id, user, count, sourceIds]);
      return id;
    };
    const cards = (count) => Array.from({ length: count }, (_, index) => ({ front: `F${index}`, back: `B${index}` }));
    const questions = (count) => Array.from({ length: count }, (_, index) => ({ question: `Q${index}` }));

    const c1 = await makeCard(1);
    await db.query("select public.finish_card_generation($1,$2,$3,false)", [c1, JSON.stringify(cards(1)), ""]);
    await db.query("select public.finish_card_generation($1,$2,$3,false)", [c1, JSON.stringify(cards(1)), "retry"]);
    const c10 = await makeCard(10);
    await db.query("select public.finish_card_generation($1,$2,$3,false)", [c10, JSON.stringify(cards(10)), ""]);
    const p1 = await makePractice(1, 1);
    await db.query("select public.finish_practice_generation($1,$2,$3,false)", [p1, JSON.stringify(questions(1)), ""]);
    const p6 = await makePractice(6, 1);
    await db.query("select public.finish_practice_generation($1,$2,$3,false)", [p6, JSON.stringify(questions(6)), ""]);
    const p1six = await makePractice(1, 6);
    await db.query("select public.finish_practice_generation($1,$2,$3,false)", [p1six, JSON.stringify(questions(1)), ""]);
    const p6six = await makePractice(6, 6);
    await db.query("select public.finish_practice_generation($1,$2,$3,false)", [p6six, JSON.stringify(questions(6)), ""]);
    const failed = await makePractice(6);
    await db.query("select public.finish_practice_generation($1,'[]'::jsonb,$2,true)", [failed, "provider failed"]);

    const charges = await db.query(
      "select id,charged_credits,status from public.card_generation_jobs where id in ($1,$2) union all select id,charged_credits,status from public.practice_generation_jobs where id in ($3,$4,$5,$6,$7) order by id",
      [c1, c10, p1, p6, p1six, p6six, failed],
    );
    assert.deepEqual(charges.rows.map((row) => row.charged_credits).sort((a, b) => a - b), [0, 3, 3, 5, 5, 5, 5]);
    assert.equal((await db.query("select quota_used from public.usage_entitlements where user_id=$1", [user])).rows[0].quota_used, 26);
    assert.equal((await db.query("select count(*)::int as n from public.token_usage_ledger where user_id=$1 and provider='fixed'", [user])).rows[0].n, 6);
  } finally {
    await db.close();
  }
});

test("单题主动换题只替换目标、固定 1 point，重试和失败都不重复扣", async () => {
  const db = await database();
  try {
    const user = await addUser(db, 8, "pro");
    const job = "40000000-0000-4000-8000-000000000001";
    const replacement = "40000000-0000-4000-8000-000000000002";
    await db.query(
      "insert into public.practice_generation_jobs(id,user_id,requested_count,free_generation,subject,source_ids,status,questions) values($1,$2,2,false,'数学','[]'::jsonb,'succeeded',$3::jsonb)",
      [job, user, JSON.stringify([
        { generatedId: `${job}:0`, stem: "原题", answer: "原答案" },
        { generatedId: `${job}:1`, stem: "同批第二题", answer: "第二答案" },
      ])],
    );
    await db.query(
      "insert into public.practice_generation_replacements(id,user_id,job_id,question_key,expected_stem,intent,status,request_payload) values($1,$2,$3,$4,'原题','harder','running','{}'::jsonb)",
      [replacement, user, job, `${job}:0`],
    );
    const next = { sourceId: "source-a", stem: "替代后的稍难题", answer: "新答案", difficulty: "harder" };
    await db.query("select public.finish_practice_replacement($1,$2,$3,false)", [replacement, JSON.stringify(next), ""]);
    await db.query("select public.finish_practice_replacement($1,$2,$3,false)", [replacement, JSON.stringify({ stem: "不应再次写入" }), "retry"]);
    const stored = (await db.query("select questions from public.practice_generation_jobs where id=$1", [job])).rows[0].questions;
    assert.equal(stored[0].stem, "替代后的稍难题");
    assert.equal(stored[1].stem, "同批第二题");
    const saved = (await db.query("select status,charged_credits from public.practice_generation_replacements where id=$1", [replacement])).rows[0];
    assert.equal(saved.status, "succeeded");
    assert.equal(saved.charged_credits, 1);
    assert.equal((await db.query("select quota_used from public.usage_entitlements where user_id=$1", [user])).rows[0].quota_used, 1);
    assert.equal((await db.query("select count(*)::int as n from public.token_usage_ledger where reservation_key=$1", [`practice-replace:${replacement}`])).rows[0].n, 1);

    const failedReplacement = "40000000-0000-4000-8000-000000000003";
    await db.query(
      "insert into public.practice_generation_replacements(id,user_id,job_id,question_key,expected_stem,intent,status,request_payload) values($1,$2,$3,$4,'同批第二题','similar','running','{}'::jsonb)",
      [failedReplacement, user, job, `${job}:1`],
    );
    await db.query("select public.finish_practice_replacement($1,null,$2,true)", [failedReplacement, "provider failed"]);
    const failed = (await db.query("select status,charged_credits from public.practice_generation_replacements where id=$1", [failedReplacement])).rows[0];
    assert.equal(failed.status, "failed");
    assert.equal(failed.charged_credits, 0);
    assert.equal((await db.query("select quota_used from public.usage_entitlements where user_id=$1", [user])).rows[0].quota_used, 1);
  } finally {
    await db.close();
  }
});

test("生成题暂存区成功交付后最多保留最近 20 道，已关联错题本的不被清理", async () => {
  const db = await database();
  try {
    const user = await addUser(db, 9, "pro");
    const ids = [];
    for (let index = 0; index < 21; index += 1) {
      const job = `50000000-0000-4000-8000-${String(index + 1).padStart(12, "0")}`;
      ids.push(job);
      await db.query(
        "insert into public.practice_generation_jobs(id,user_id,requested_count,free_generation,subject,source_ids,status,created_at) values($1,$2,1,true,'数学','[]'::jsonb,'running',now()+($3 * interval '1 second'))",
        [job, user, index],
      );
      await db.query(
        "select public.finish_practice_generation($1,$2,$3,false)",
        [job, JSON.stringify([{ generatedId: `${job}:0`, stem: `Q${index}`, answer: `A${index}` }]), ""],
      );
      if (index === 0) {
        await db.query("update public.practice_generation_jobs set questions=jsonb_set(questions,'{0,wrongBookEntryId}','\"entry-keep\"') where id=$1", [job]);
      }
    }
    // One more successful delivery triggers the same bounded prune path.
    const extra = "50000000-0000-4000-8000-000000000099";
    await db.query(
      "insert into public.practice_generation_jobs(id,user_id,requested_count,free_generation,subject,source_ids,status,created_at) values($1,$2,1,true,'数学','[]'::jsonb,'running',now()+interval '30 seconds')",
      [extra, user],
    );
    await db.query(
      "select public.finish_practice_generation($1,$2,$3,false)",
      [extra, JSON.stringify([{ generatedId: `${extra}:0`, stem: "Q-extra", answer: "A-extra" }]), ""],
    );
    const total = (await db.query(
      "select count(*)::int as n from public.practice_generation_jobs j cross join lateral jsonb_array_elements(coalesce(j.questions,'[]'::jsonb)) item where j.user_id=$1 and j.status='succeeded'",
      [user],
    )).rows[0].n;
    assert.equal(total, 20);
    const kept = (await db.query("select questions->0->>'wrongBookEntryId' as entry from public.practice_generation_jobs where id=$1", [ids[0]])).rows[0];
    assert.equal(kept.entry, "entry-keep");
    const pruned = (await db.query("select jsonb_array_length(coalesce(questions,'[]'::jsonb))::int as n from public.practice_generation_jobs where id=$1", [ids[1]])).rows[0];
    assert.equal(pruned.n, 0);
  } finally {
    await db.close();
  }
});

test("学习卡片生成记录成功交付后最多保留最近 20 张", async () => {
  const db = await database();
  try {
    const user = await addUser(db, 10, "pro");
    for (let index = 0; index < 21; index += 1) {
      const job = `60000000-0000-4000-8000-${String(index + 1).padStart(12, "0")}`;
      await db.query(
        "insert into public.card_generation_jobs(id,user_id,requested_count,free_generation,subject,chapter,source_id,status,created_at) values($1,$2,1,true,'数学','其他','source','running',now()+($3 * interval '1 second'))",
        [job, user, index],
      );
      await db.query(
        "select public.finish_card_generation($1,$2,$3,false)",
        [job, JSON.stringify([{ generatedId: `${job}:0`, front: `F${index}`, back: `B${index}` }]), ""],
      );
    }
    const total = (await db.query(
      "select count(*)::int as n from public.card_generation_jobs j cross join lateral jsonb_array_elements(coalesce(j.cards,'[]'::jsonb)) item where j.user_id=$1 and j.status='succeeded'",
      [user],
    )).rows[0].n;
    assert.equal(total, 20);
    assert.equal(
      (await db.query("select jsonb_array_length(coalesce(cards,'[]'::jsonb))::int as n from public.card_generation_jobs where id=$1", [
        "60000000-0000-4000-8000-000000000001",
      ])).rows[0].n,
      0,
    );
  } finally {
    await db.close();
  }
});

test("学习卡片重新生成只替换目标卡片，并按固定 3 点幂等结算", async () => {
  const db = await database();
  try {
    const user = await addUser(db, 11, "pro");
    const job = "70000000-0000-4000-8000-000000000001";
    const replacement = "70000000-0000-4000-8000-000000000002";
    await db.query(
      "insert into public.card_generation_jobs(id,user_id,requested_count,free_generation,subject,chapter,source_id,status,cards) values($1,$2,2,false,'数学','其他','source','succeeded',$3::jsonb)",
      [job, user, JSON.stringify([
        { generatedId: `${job}:0`, front: "原核心", back: "原答案" },
        { generatedId: `${job}:1`, front: "同批核心", back: "同批答案" },
      ])],
    );
    await db.query(
      "insert into public.card_generation_replacements(id,user_id,job_id,card_key,expected_front,status,request_payload) values($1,$2,$3,$4,'原核心','running','{}'::jsonb)",
      [replacement, user, job, `${job}:0`],
    );
    await db.query(
      "select public.finish_card_generation_replacement($1,$2,$3,false,'{}'::jsonb)",
      [replacement, JSON.stringify({ front: "新核心", back: "新答案" }), ""],
    );
    await db.query(
      "select public.finish_card_generation_replacement($1,$2,$3,false,'{}'::jsonb)",
      [replacement, JSON.stringify({ front: "不应再次写入", back: "不应再次写入" }), "retry"],
    );
    const stored = (await db.query("select cards from public.card_generation_jobs where id=$1", [job])).rows[0].cards;
    assert.equal(stored[0].front, "新核心");
    assert.equal(stored[1].front, "同批核心");
    const saved = (await db.query("select status,charged_credits from public.card_generation_replacements where id=$1", [replacement])).rows[0];
    assert.equal(saved.status, "succeeded");
    assert.equal(saved.charged_credits, 3);
    assert.equal((await db.query("select quota_used from public.usage_entitlements where user_id=$1", [user])).rows[0].quota_used, 3);
    assert.equal((await db.query("select count(*)::int as n from public.token_usage_ledger where reservation_key=$1", [`card-regenerate:${replacement}`])).rows[0].n, 1);

    const failedReplacement = "70000000-0000-4000-8000-000000000003";
    await db.query(
      "insert into public.card_generation_replacements(id,user_id,job_id,card_key,expected_front,status,request_payload) values($1,$2,$3,$4,'同批核心','running','{}'::jsonb)",
      [failedReplacement, user, job, `${job}:1`],
    );
    await db.query(
      "select public.finish_card_generation_replacement($1,null,$2,true,'{}'::jsonb)",
      [failedReplacement, "provider failed"],
    );
    const failed = (await db.query("select status,charged_credits from public.card_generation_replacements where id=$1", [failedReplacement])).rows[0];
    assert.equal(failed.status, "failed");
    assert.equal(failed.charged_credits, 0);
    assert.equal((await db.query("select quota_used from public.usage_entitlements where user_id=$1", [user])).rows[0].quota_used, 3);
  } finally {
    await db.close();
  }
});

test("Max 固定费用与服务端套餐边界由统一账本强制执行", async () => {
  const db = await database();
  try {
    const pro = await addUser(db, 4, "pro");
    const max = await addUser(db, 5, "max");
    const locked = (await db.query("select * from public.settle_fixed_product_usage($1,'locked','weak_knowledge',4,'{}')", [pro])).rows[0];
    assert.equal(locked.ok, false);
    assert.equal(locked.reason, "feature_locked");
    const actions = [
      ["weak", "weak_knowledge", 4], ["long", "long_term_report", 8],
      ["review", "review_plan", 4], ["b10", "batch_wrong_book_10", 6],
      ["b20", "batch_wrong_book_20", 9], ["b30", "batch_wrong_book_30", 12],
    ];
    for (const [key, action, cost] of actions) {
      const settled = (await db.query("select * from public.settle_fixed_product_usage($1,$2,$3,$4,'{}')", [max, key, action, cost])).rows[0];
      assert.equal(settled.charged_credits, cost);
    }
    const retry = (await db.query("select * from public.settle_fixed_product_usage($1,'weak','weak_knowledge',4,'{}')", [max])).rows[0];
    assert.equal(retry.charged_credits, 4);
    assert.equal((await db.query("select quota_used from public.usage_entitlements where user_id=$1", [max])).rows[0].quota_used, 43);
  } finally {
    await db.close();
  }
});

test("云图按错题 entry 计数、同题多图、删除、重试、硬字节上限与 Max 上限", async () => {
  const db = await database();
  try {
    const pro = await addUser(db, 6, "pro");
    const reserve = async (user, entry, image, bytes, operation) => (await db.query(
      "select * from public.reserve_wrong_book_image_upload($1,$2,$3,$4,$5,$6)",
      [user, entry, image, `${user}/${entry}--${image}.jpg`, bytes, operation],
    )).rows[0];
    assert.equal((await reserve(pro, "e1", "i1", 100, "op1")).entry_count, 1);
    assert.equal((await reserve(pro, "e1", "i1", 100, "op1")).entry_count, 1);
    await db.query("select public.finalize_wrong_book_image_upload($1,'op1')", [pro]);
    const second = await reserve(pro, "e1", "i2", 200, "op2");
    assert.equal(second.entry_count, 1);
    assert.equal(Number(second.byte_total), 300);
    await db.query("select public.finalize_wrong_book_image_upload($1,'op2')", [pro]);
    assert.equal(await db.query("select public.delete_wrong_book_image_entry($1,'e1')", [pro]).then((r) => r.rows[0].delete_wrong_book_image_entry), 2);
    const released = (await db.query("select entry_count,byte_total from public.wrong_book_image_usage where user_id=$1", [pro])).rows[0];
    assert.equal(released.entry_count, 0);
    assert.equal(Number(released.byte_total), 0);

    await db.query("insert into public.wrong_book_image_objects(user_id,entry_id,image_id,object_path,byte_size,status) values($1,'big','i','p',402653184,'ready')", [pro]);
    await db.query("select public.rebuild_wrong_book_image_usage($1)", [pro]);
    assert.equal((await reserve(pro, "next", "i", 1, "byte-over")).reason, "byte_limit");

    await db.query("delete from public.wrong_book_image_objects where user_id=$1", [pro]);
    await db.query("insert into public.wrong_book_image_objects(user_id,entry_id,image_id,object_path,byte_size,status) select $1,'e'||g,'i','p'||g,1,'ready' from generate_series(1,300) g", [pro]);
    await db.query("select public.rebuild_wrong_book_image_usage($1)", [pro]);
    assert.equal((await reserve(pro, "e301", "i", 1, "entry-over")).reason, "entry_limit");

    const max = await addUser(db, 7, "max");
    await db.query("insert into public.wrong_book_image_objects(user_id,entry_id,image_id,object_path,byte_size,status) select $1,'e'||g,'i','m'||g,1,'ready' from generate_series(1,999) g", [max]);
    await db.query("select public.rebuild_wrong_book_image_usage($1)", [max]);
    assert.equal((await reserve(max, "e1000", "i", 1, "max-last")).ok, true);
    assert.equal((await reserve(max, "e1001", "i", 1, "max-over")).reason, "entry_limit");
  } finally {
    await db.close();
  }
});
