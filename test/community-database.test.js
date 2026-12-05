import test from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { readFile } from "node:fs/promises";
import assert from "node:assert/strict";
const base = new URL("../", import.meta.url);
test("数据库迁移、按任务原子计费、封禁保留与级联删除", async () => {
  const db = new PGlite();
  try {
    await db.exec(
      `create role anon;create role authenticated;create role service_role bypassrls;create schema auth;create schema storage;create table auth.users(id uuid primary key,email text);create function auth.uid() returns uuid language sql as $$select null::uuid$$;create table storage.buckets(id text primary key,name text,public boolean,file_size_limit bigint,allowed_mime_types text[]);`,
    );
    for (const f of [
      "supabase_initial_schema.sql",
      "supabase_subscription_runtime.sql",
      "supabase_topup_runtime.sql",
      "supabase_advance_credit_v2.sql",
      "supabase_usage_refund_runtime.sql",
      "supabase_advance_credit_v3.sql",
      "supabase_payment_state_machine_v2.sql",
      "supabase_cloud_backup.sql",
      "supabase_cloud_backup_service_boundary.sql",
      "supabase_community.sql",
      "supabase_card_generation.sql",
      "supabase_practice_generation.sql",
      "supabase_wrong_book_image_retention.sql",
      "supabase_deepseek_token_billing.sql",
      "supabase_provider_token_billing_v2.sql",
      "supabase_subscription_billing_v3.sql",
      "supabase_wrong_book_image_quota.sql",
      "supabase_admin_grants.sql",
      "supabase_admin_grant_payment_source_hotfix.sql",
      "supabase_max_gift.sql",
      "supabase_token_overbudget_cap_v1.sql",
      "supabase_plan_label_pro_v1.sql",
      "supabase_free_sliding_window_v1.sql",
    ]) {
      try {
        await db.exec(await readFile(new URL(f, base), "utf8"));
        console.log("migration OK", f);
      } catch (e) {
        throw new Error(`migration FAILED ${f}: ${e.message}`);
      }
    }
    for (const f of [
      "supabase_community.sql",
      "supabase_card_generation.sql",
      "supabase_practice_generation.sql",
      "supabase_subscription_billing_v3.sql",
      "supabase_wrong_book_image_quota.sql",
      "supabase_admin_grants.sql",
      "supabase_admin_grant_payment_source_hotfix.sql",
      "supabase_max_gift.sql",
      "supabase_token_overbudget_cap_v1.sql",
      "supabase_plan_label_pro_v1.sql",
      "supabase_free_sliding_window_v1.sql",
    ])
      await db.exec(await readFile(new URL(f, base), "utf8"));
    const admin = "00000000-0000-4000-8000-000000000001",
      u = "00000000-0000-4000-8000-000000000002";
    await db.query("insert into auth.users(id,email) values($1,$2),($3,$4)", [
      admin,
      "admin@test.invalid",
      u,
      "user@test.invalid",
    ]);
    await db.query("insert into public.admin_users(user_id) values($1)", [
      admin,
    ]);
    await db.query(
      "update public.usage_entitlements set plan_key='pro',quota_limit=400,period_started_at=now(),period_ends_at=now()+interval '30 days' where user_id=$1",
      [u],
    );

    // 生产中的 restore 仍经 cloud-backup Function（service_role）；浏览器的
    // authenticated 角色只保留自己的 SELECT，直接 PostgREST 写入必须被表权限挡住。
    const otherUser = "00000000-0000-4000-8000-000000000005";
    await db.query("insert into auth.users(id,email) values($1,$2)", [
      otherUser,
      "other@test.invalid",
    ]);
    await db.query(
      "insert into public.study_records(user_id,record_type,local_id,payload) values($1,'history','own-record','{}'),($2,'history','other-record','{}')",
      [u, otherUser],
    );
    await db.query(
      "insert into public.study_backup_sync_state(user_id,last_sync_at) values($1,now())",
      [u],
    );
    await db.exec("create or replace function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;");
    await db.query("select set_config('request.jwt.claim.sub',$1,false)", [u]);
    await db.exec("set role authenticated");

    const visibleRecords = await db.query(
      "select local_id from public.study_records order by local_id",
    );
    assert.deepEqual(visibleRecords.rows.map((row) => row.local_id), ["own-record"]);
    const visibleSync = await db.query(
      "select user_id from public.study_backup_sync_state",
    );
    assert.equal(visibleSync.rows.length, 1);
    assert.equal(visibleSync.rows[0].user_id, u);

    for (const statement of [
      "insert into public.study_records(user_id,record_type,local_id,payload) values($1,'history','direct-insert','{}')",
      "update public.study_records set payload='{}' where user_id=$1",
      "delete from public.study_records where user_id=$1",
      "insert into public.study_backup_sync_state(user_id,last_sync_at) values($1,now())",
      "update public.study_backup_sync_state set updated_at=now() where user_id=$1",
      "delete from public.study_backup_sync_state where user_id=$1",
    ]) {
      await assert.rejects(
        db.query(statement, [u]),
        /permission denied/,
        `authenticated direct write must be denied: ${statement}`,
      );
    }
    await db.exec("reset role");
    await db.query("select set_config('request.jwt.claim.sub','',false)");

    // cloud-backup Function uses the service-role client. Its sanitized,
    // server-side writes must remain possible after the browser grants close.
    await db.exec("set role service_role");
    await db.query(
      "insert into public.study_records(user_id,record_type,local_id,payload) values($1,'history','service-role-record','{}')",
      [u],
    );
    await db.query(
      "update public.study_records set payload='{}' where user_id=$1 and local_id='service-role-record'",
      [u],
    );
    await db.query(
      "delete from public.study_records where user_id=$1 and local_id='service-role-record'",
      [u],
    );
    await db.query(
      "insert into public.study_backup_sync_state(user_id,last_sync_at) values($1,now())",
      [otherUser],
    );
    await db.query(
      "update public.study_backup_sync_state set updated_at=now() where user_id=$1",
      [otherUser],
    );
    await db.query(
      "delete from public.study_backup_sync_state where user_id=$1",
      [otherUser],
    );
    await db.exec("reset role");
    // create function 不校验函数体，只有真正调用才会暴露里面的 SQL 错误：
    // admin_feedback_inbox 曾经因为 admin_users.user_id 没写全限定、跟 returns
    // table 的同名输出列冲突（42702），线上收件箱从上线起就一直打不开，而迁移
    // 本身跑得好好的。所以这些 RPC 必须被真的调用一次。
    // 用独立账号提交，免得占掉后面“每 24 小时 5 条”那个上限用例的名额。
    const feedbackUser = "00000000-0000-4000-8000-000000000003";
    await db.query("insert into auth.users(id,email) values($1,$2)", [
      feedbackUser,
      "feedback@test.invalid",
    ]);
    await db.query(
      "select public.submit_user_feedback($1,$2,'bug','收件箱要能真的打开')",
      ["00000000-0000-4000-8000-000000000101", feedbackUser],
    );
    const inbox = await db.query(
      "select * from public.admin_feedback_inbox($1,null,0,20)",
      [admin],
    );
    assert.equal(inbox.rows.length, 1);
    assert.equal(inbox.rows[0].user_id, feedbackUser);
    assert.equal(inbox.rows[0].email, "feedback@test.invalid");
    await assert.rejects(
      db.query("select * from public.admin_feedback_inbox($1,null,0,20)", [u]),
      /admin_required/,
      "非管理员必须被函数自己挡住",
    );
    const found = await db.query(
      "select * from public.lookup_moderation_account($1)",
      ["user@test.invalid"],
    );
    assert.equal(found.rows[0].user_id, u);
    console.log("PASS admin RPCs are callable, not just creatable");

    // 退订 90 天后清理云端错题图片。同样必须真的调用一次：returns table 的
    // 输出列跟表字段同名，函数体里不写全限定就是 42702，而迁移本身不会报错。
    const lapsedUser = "00000000-0000-4000-8000-000000000004";
    await db.query("insert into auth.users(id,email) values($1,$2)", [
      lapsedUser,
      "lapsed@test.invalid",
    ]);
    await db.query(
      "update public.usage_entitlements set unlocked=false,plan_key='pro',period_ends_at=now()-interval '100 days' where user_id=$1",
      [lapsedUser],
    );
    const dueNow = () =>
      db.query(
        "select * from public.wrong_book_image_retention_due(now()-interval '90 days', 20)",
      );
    const due = await dueNow();
    assert.ok(due.rows.some((row) => row.user_id === lapsedUser));
    // 仍在订阅期内的账号不能被清理
    assert.ok(!due.rows.some((row) => row.user_id === u));
    await db.query("select public.mark_wrong_book_images_purged($1)", [
      lapsedUser,
    ]);
    assert.ok(
      !(await dueNow()).rows.some((row) => row.user_id === lapsedUser),
      "标记清理后不该重复进入清理集合",
    );
    // 续订后再次到期：上次清理早于这一轮到期时间，应当重新进入集合
    await db.query(
      "update public.usage_entitlements set wrong_book_images_purged_at=now()-interval '200 days' where user_id=$1",
      [lapsedUser],
    );
    assert.ok(
      (await dueNow()).rows.some((row) => row.user_id === lapsedUser),
      "再次到期后应当重新清理",
    );
    console.log("PASS lapsed-subscription image retention selects and marks correctly");

    // pending_review 的首次订阅只临时覆盖 effective plan；额度上限和已用量仍来自
    // usage_entitlements。这里直接调用结算 RPC，覆盖卡片、练习题、Max/Fable 以及
    // 订单拒绝后的即时回收，避免只测前端 mock 而漏掉生产数据库边界。
    const pendingProUser = "00000000-0000-4000-8000-000000000006";
    const pendingMaxUser = "00000000-0000-4000-8000-000000000007";
    await db.query(
      "insert into auth.users(id,email) values($1,$2),($3,$4)",
      [pendingProUser, "pending-pro@test.invalid", pendingMaxUser, "pending-max@test.invalid"],
    );
    await db.query(
      "update public.usage_entitlements set plan_key='free',quota_limit=13,quota_used=0,period_ends_at=null where user_id in ($1,$2)",
      [pendingProUser, pendingMaxUser],
    );
    await db.query(
      `insert into public.payment_orders
        (order_id,user_id,status,amount_cents,expires_at,plan_key,payment_kind,advance_tier,submitted_at)
       values
        ('pending-pro-order',$1,'pending_review',1990,now()+interval '7 days','pro','new','new',now()),
        ('pending-max-order',$2,'pending_review',4990,now()+interval '7 days','max','new','new',now())`,
      [pendingProUser, pendingMaxUser],
    );
    assert.equal(
      (await db.query("select public.resolve_effective_plan_key($1) as plan", [pendingProUser])).rows[0].plan,
      "pro",
    );
    assert.equal(
      (await db.query("select public.resolve_effective_plan_key($1) as plan", [pendingMaxUser])).rows[0].plan,
      "max",
    );

    const pendingCardJob = "00000000-0000-4000-8000-000000000008";
    await db.query(
      `insert into public.card_generation_jobs
        (id,user_id,requested_count,free_generation,subject,chapter,source_id,status)
       values($1,$2,3,false,'数学','其他','source','running')`,
      [pendingCardJob, pendingProUser],
    );
    await db.query("select public.finish_card_generation($1,$2,$3,false)", [
      pendingCardJob,
      JSON.stringify([{ front: "题目", back: "答案" }]),
      "",
    ]);
    assert.equal(
      (await db.query("select status,charged_credits from public.card_generation_jobs where id=$1", [pendingCardJob])).rows[0].status,
      "succeeded",
    );
    assert.equal(
      (await db.query("select quota_used from public.usage_entitlements where user_id=$1", [pendingProUser])).rows[0].quota_used,
      3,
    );

    const pendingPracticeJob = "00000000-0000-4000-8000-000000000009";
    await db.query(
      `insert into public.practice_generation_jobs
        (id,user_id,requested_count,free_generation,subject,source_ids,status)
       values($1,$2,3,false,'数学','["source"]'::jsonb,'running')`,
      [pendingPracticeJob, pendingProUser],
    );
    await db.query("select public.finish_practice_generation($1,$2,$3,false)", [
      pendingPracticeJob,
      JSON.stringify([{ question: "练习题" }]),
      "",
    ]);
    assert.equal(
      (await db.query("select status,charged_credits from public.practice_generation_jobs where id=$1", [pendingPracticeJob])).rows[0].status,
      "succeeded",
    );
    assert.equal(
      (await db.query("select quota_used from public.usage_entitlements where user_id=$1", [pendingProUser])).rows[0].quota_used,
      8,
    );

    const pendingMaxFable = (
      await db.query("select * from public.consume_subscription_usage($1,'fable',20)", [pendingMaxUser])
    ).rows[0];
    assert.equal(pendingMaxFable.plan_key, "max");
    assert.equal(pendingMaxFable.model_allowed, false);
    assert.equal(pendingMaxFable.reason, "model_locked");
    assert.equal(pendingMaxFable.ok, false);

    // 用户取消和管理员拒绝最终都写入 rejected；解析器看到状态变化后立即回落到
    // free，即使临时 quota_limit 的回收更新尚未完成，也不会继续开放 Pro 功能/模型。
    await db.query("update public.payment_orders set status='rejected' where order_id='pending-pro-order'");
    assert.equal(
      (await db.query("select public.resolve_effective_plan_key($1) as plan", [pendingProUser])).rows[0].plan,
      "free",
    );
    const rejectedProModel = (
      await db.query("select * from public.consume_subscription_usage($1,'sonnet',2)", [pendingProUser])
    ).rows[0];
    assert.equal(rejectedProModel.model_allowed, false);
    assert.equal(rejectedProModel.reason, "model_locked");
    console.log("PASS pending effective plan covers card/practice, unified AI route, and rejection rollback");

    const card = [{ front: "题目", back: "答案" }];
    let seq = 10;
    async function makeJob(free = false) {
      const id = `00000000-0000-4000-8000-${String(seq++).padStart(12, "0")}`;
      await db.query(
        "insert into public.card_generation_jobs(id,user_id,requested_count,free_generation,subject,chapter,source_id,status) values($1,$2,3,$3,'数学','其他','source','running')",
        [id, u, free],
      );
      return id;
    }
    const j = await makeJob();
    await db.query("select public.finish_card_generation($1,$2,$3,false)", [
      j,
      JSON.stringify(card),
      "",
    ]);
    await db.query("select public.finish_card_generation($1,$2,$3,false)", [
      j,
      JSON.stringify(card),
      "",
    ]);
    assert.equal(
      (
        await db.query(
          "select quota_used from public.usage_entitlements where user_id=$1",
          [u],
        )
      ).rows[0].quota_used,
      3,
    );
    console.log("PASS idempotent billing charges one fixed task once");
    const free = await makeJob(true);
    await db.query("select public.finish_card_generation($1,$2,$3,false)", [
      free,
      JSON.stringify(card),
      "",
    ]);
    assert.equal(
      (
        await db.query(
          "select quota_used from public.usage_entitlements where user_id=$1",
          [u],
        )
      ).rows[0].quota_used,
      3,
    );
    const fail = await makeJob();
    await db.query("select public.finish_card_generation($1,$2,$3,true)", [
      fail,
      "[]",
      "失败",
    ]);
    assert.equal(
      (
        await db.query(
          "select charged_credits from public.card_generation_jobs where id=$1",
          [fail],
        )
      ).rows[0].charged_credits,
      0,
    );
    console.log("PASS free mode and failed generation do not charge");
    await db.query("select public.set_account_restriction($1,$2,true,$3)", [
      admin,
      u,
      "违反使用政策",
    ]);
    const banned = await makeJob();
    await db.query("select public.finish_card_generation($1,$2,$3,false)", [
      banned,
      JSON.stringify(card),
      "",
    ]);
    assert.equal(
      (
        await db.query(
          "select status from public.card_generation_jobs where id=$1",
          [banned],
        )
      ).rows[0].status,
      "failed",
    );
    await assert.rejects(
      () =>
        db.query("select public.set_account_restriction($1,$1,true,$2)", [
          admin,
          "错误封禁",
        ]),
      /admin_protected/,
    );
    assert.equal(
      (
        await db.query(
          "select public.purge_banned_learning_data($1) as purged",
          [u],
        )
      ).rows[0].purged,
      false,
    );
    await db.query(
      "update public.account_restrictions set banned_at=now()-interval '91 days',delete_after=now()-interval '1 day' where user_id=$1",
      [u],
    );
    assert.equal(
      (
        await db.query(
          "select public.purge_banned_learning_data($1) as purged",
          [u],
        )
      ).rows[0].purged,
      true,
    );
    assert.equal(
      (
        await db.query(
          "select count(*)::int as n from public.card_generation_jobs where user_id=$1",
          [u],
        )
      ).rows[0].n,
      0,
    );
    assert.equal(
      (
        await db.query(
          "select count(*)::int as n from auth.users where id=$1",
          [u],
        )
      ).rows[0].n,
      1,
    );
    console.log(
      "PASS ban prevents billing; admin protection; 90-day cleanup retains identity",
    );
    for (let i = 0; i < 5; i++)
      await db.query(
        "select public.submit_user_feedback(gen_random_uuid(),$1,$2,$3)",
        [u, "bug", "反馈具体说明"],
      );
    await assert.rejects(
      () =>
        db.query(
          "select public.submit_user_feedback(gen_random_uuid(),$1,$2,$3)",
          [u, "bug", "反馈具体说明"],
        ),
      /feedback_limit/,
    );
    console.log("PASS feedback rate limit");
    await db.query("delete from auth.users where id=$1", [u]);
    for (const t of [
      "user_feedback",
      "account_restrictions",
      "account_restriction_events",
      "usage_entitlements",
    ])
      assert.equal(
        (
          await db.query(
            `select count(*)::int as n from public.${t} where user_id=$1`,
            [u],
          )
        ).rows[0].n,
        0,
      );
    console.log("PASS account deletion cascades through account contents");
  } finally {
    await db.close();
  }
});
