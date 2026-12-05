import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";

const root = new URL("../", import.meta.url);
const BASE_MIGRATIONS = [
  "supabase_initial_schema.sql",
  "supabase_subscription_runtime.sql",
  "supabase_topup_runtime.sql",
  "supabase_advance_credit_v2.sql",
  "supabase_advance_credit_v3.sql",
  "supabase_payment_state_machine_v2.sql",
  "supabase_payment_state_machine_v2_tighten.sql",
  "supabase_payment_release_closure.sql",
];

async function createDb({ adminGrants = false, adminGrantHotfix = false } = {}) {
  const db = new PGlite();
  await db.exec(
    "create role anon; create role authenticated; create role service_role bypassrls; "
    + "create schema auth; create schema storage; "
    + "create table auth.users(id uuid primary key,email text); "
    + "create function auth.uid() returns uuid language sql as $$ select null::uuid $$; "
    + "create table storage.buckets(id text primary key,name text,public boolean,file_size_limit bigint,allowed_mime_types text[]);",
  );
  for (const file of BASE_MIGRATIONS) {
    await db.exec(await readFile(new URL(`../${file}`, import.meta.url), "utf8"));
  }
  // Production already has this referential-integrity contract.  The tracked
  // base schema declares the nullable column but does not contain the FK DDL,
  // so the SQL integration fixture adds the observed Production constraint.
  await db.exec(`
    alter table public.usage_entitlements
      add constraint usage_entitlements_activation_order_id_fkey
      foreign key (activation_order_id)
      references public.payment_orders(order_id)
  `);
  if (adminGrants) {
    await db.exec(await readFile(new URL("../supabase_admin_grants.sql", import.meta.url), "utf8"));
  }
  if (adminGrantHotfix) {
    await db.exec(await readFile(new URL("../supabase_admin_grant_payment_source_hotfix.sql", import.meta.url), "utf8"));
  }
  return db;
}

async function insertUser(db, id, email) {
  await db.query("insert into auth.users(id,email) values($1,$2)", [id, email]);
}

async function createPendingOrder(db, { userId, orderId, proof = true, advance = false }) {
  await db.exec("set role service_role");
  await db.query(
    `select public.create_payment_order(
      $1, $2, $3, $4, 1234, 'CNY', 'future-plan', 'new', null, now() + interval '1 day'
    )`,
    [`create:${orderId}`, `create-digest:${orderId}`, orderId, userId],
  );
  if (proof) {
    await db.query(
      "select public.register_payment_proof($1,$2,$3,$4)",
      [`proof:${orderId}`, `proof-digest:${orderId}`, orderId, userId],
    );
    await db.query(
      "select public.finalize_payment_submission($1,$2,$3,$4,$5,$6)",
      [
        `finalize:${orderId}`,
        `finalize-digest:${orderId}`,
        orderId,
        userId,
        advance ? "new" : null,
        advance ? 7 : null,
      ],
    );
  }
  await db.exec("reset role");
}

async function seedRealPaymentActivation(db, {
  adminId,
  userId,
  orderId,
  planKey = "plus",
  quotaLimit = 100,
}) {
  await createPendingOrder(db, { userId, orderId });
  await db.exec("set role service_role");
  try {
    await db.query(
      `select public.approve_payment_order(
        $1,$2,$3,$4,now(),true,null,'plan',$5,$6,$7::timestamptz,$8::timestamptz,false,null
      )`,
      [
        `seed-approve:${orderId}`,
        `seed-approve-digest:${orderId}`,
        orderId,
        adminId,
        planKey,
        quotaLimit,
        "2026-09-10T00:00:00Z",
        "2026-10-10T00:00:00Z",
      ],
    );
  } finally {
    await db.exec("reset role");
  }
}

async function applyAdminGrant(db, args) {
  await db.exec("set role service_role");
  try {
    return await db.query(
      "select public.apply_admin_entitlement_grant($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) as result",
      args,
    );
  } finally {
    await db.exec("reset role");
  }
}

test("expired pending entitlement fails closed before scheduler, then rollback is repeat-safe", async () => {
  const db = await createDb();
  try {
    const userId = "00000000-0000-4000-8000-000000000101";
    const orderId = "MSC-260910-EXP101";
    await insertUser(db, userId, "expired@test.invalid");
    await createPendingOrder(db, { userId, orderId, advance: true });
    await db.query("update public.payment_orders set expires_at=now()-interval '1 second' where order_id=$1", [orderId]);

    const beforeSweep = await db.query("select public.resolve_effective_plan_key($1) as plan", [userId]);
    assert.equal(beforeSweep.rows[0].plan, "free");

    await db.exec("set role service_role");
    const first = await db.query("select public.expire_payment_orders_due(25) as count");
    const second = await db.query("select public.expire_payment_orders_due(25) as count");
    await db.exec("reset role");
    assert.equal(first.rows[0].count, 1);
    assert.equal(second.rows[0].count, 0);

    const order = (await db.query(
      "select status,advance_reverted_at,proof_delete_due_at from public.payment_orders where order_id=$1",
      [orderId],
    )).rows[0];
    const entitlement = (await db.query(
      "select quota_limit from public.usage_entitlements where user_id=$1",
      [userId],
    )).rows[0];
    assert.equal(order.status, "expired");
    assert.ok(order.advance_reverted_at);
    assert.ok(order.proof_delete_due_at);
    assert.equal(entitlement.quota_limit, 30);
  } finally {
    await db.close();
  }
});

test("historical activated top-up backfill creates only the marker and never changes balance", async () => {
  const db = await createDb();
  try {
    const userId = "00000000-0000-4000-8000-000000000102";
    const orderId = "MSC-260910-BKF102";
    await insertUser(db, userId, "backfill@test.invalid");
    await db.query("update public.usage_entitlements set topup_balance=80 where user_id=$1", [userId]);
    await db.query(
      `insert into public.payment_orders(
        order_id,user_id,status,amount_cents,currency,expires_at,payment_kind,topup_key,activated_at
      ) values($1,$2,'activated',890,'CNY',now()-interval '1 day','topup','small',now()-interval '2 days')`,
      [orderId, userId],
    );
    const backfill = await readFile(new URL("../supabase_payment_backfill.sql", import.meta.url), "utf8");
    await db.exec(backfill);
    await db.exec(backfill);

    const balance = (await db.query(
      "select topup_balance from public.usage_entitlements where user_id=$1",
      [userId],
    )).rows[0].topup_balance;
    const grants = await db.query(
      "select kind,amount from public.entitlement_grants where order_id=$1",
      [orderId],
    );
    assert.equal(balance, 80);
    assert.equal(grants.rows.length, 1);
    assert.equal(grants.rows[0].kind, "topup");
    assert.equal(grants.rows[0].amount, null);
  } finally {
    await db.close();
  }
});

test("proof cleanup metadata is retryable, and success makes later failure records a no-op", async () => {
  const db = await createDb();
  try {
    const userId = "00000000-0000-4000-8000-000000000113";
    const orderId = "MSC-260910-PRF113";
    await insertUser(db, userId, "proof-cleanup@test.invalid");
    await db.query(
      `insert into public.payment_orders(
        order_id,user_id,status,amount_cents,currency,proof_path,expires_at,payment_kind,activated_at,proof_delete_due_at
      ) values($1,$2,'activated',990,'CNY',$3,now()-interval '1 day','new',now(),now())`,
      [orderId, userId, `${userId}/${orderId}`],
    );
    await db.exec("set role service_role");
    assert.equal(
      (await db.query("select public.record_payment_proof_cleanup_failure($1) as attempts", [orderId])).rows[0].attempts,
      1,
    );
    assert.equal(
      (await db.query("select public.mark_payment_proof_deleted($1) as marked", [orderId])).rows[0].marked,
      true,
    );
    await db.query("select public.mark_payment_proof_deleted($1)", [orderId]);
    const afterSuccess = await db.query(
      "select public.record_payment_proof_cleanup_failure($1) as attempts",
      [orderId],
    );
    await db.exec("reset role");
    assert.equal(afterSuccess.rows[0].attempts, null);
    const row = (await db.query(
      "select proof_delete_attempts,proof_deleted_at,proof_delete_due_at from public.payment_orders where order_id=$1",
      [orderId],
    )).rows[0];
    assert.equal(row.proof_delete_attempts, 1);
    assert.ok(row.proof_deleted_at);
    assert.equal(row.proof_delete_due_at, null);
  } finally {
    await db.close();
  }
});

test("duplicate and concurrent admin top-up use one grant row and one balance mutation", async () => {
  const db = await createDb({ adminGrants: true });
  try {
    const adminId = "00000000-0000-4000-8000-000000000103";
    const userId = "00000000-0000-4000-8000-000000000104";
    const grantId = "00000000-0000-4000-8000-000000000105";
    await insertUser(db, adminId, "admin@test.invalid");
    await insertUser(db, userId, "grant@test.invalid");
    await db.query("insert into public.admin_users(user_id) values($1)", [adminId]);
    await db.exec("set role service_role");
    const args = [grantId, adminId, userId, "credits", 60, null, "release test", "credits", null, null, null];
    const sql = "select public.apply_admin_entitlement_grant($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) as result";
    const results = await Promise.all([db.query(sql, args), db.query(sql, args)]);
    await db.exec("reset role");

    assert.equal(results.filter((result) => result.rows[0].result.applied).length, 1);
    assert.equal(
      (await db.query("select topup_balance from public.usage_entitlements where user_id=$1", [userId])).rows[0].topup_balance,
      60,
    );
    assert.equal(
      (await db.query("select count(*)::integer as count from public.entitlement_grants where order_id=$1", [`admin-grant:${grantId}`])).rows[0].count,
      1,
    );
  } finally {
    await db.close();
  }
});

test("admin Max grant keeps the admin ledger key separate from payment source metadata", async () => {
  const db = await createDb({ adminGrants: true, adminGrantHotfix: true });
  try {
    const adminId = "00000000-0000-4000-8000-000000000118";
    const userId = "00000000-0000-4000-8000-000000000119";
    const grantId = "00000000-0000-4000-8000-000000000120";
    const paymentOrderId = "MSC-260911-ADM120";
    await insertUser(db, adminId, "admin-max@test.invalid");
    await insertUser(db, userId, "admin-max-target@test.invalid");
    await db.query("insert into public.admin_users(user_id) values($1)", [adminId]);
    await seedRealPaymentActivation(db, {
      adminId,
      userId,
      orderId: paymentOrderId,
      planKey: "plus",
      quotaLimit: 100,
    });
    await db.query(
      `update public.usage_entitlements set
        plan_key='plus',quota_limit=100,quota_used=23,used_count=4,
        period_started_at='2026-09-10T00:00:00Z',period_ends_at='2026-10-10T00:00:00Z'
       where user_id=$1`,
      [userId],
    );

    const result = await applyAdminGrant(db, [
      grantId, adminId, userId, "plan", null, "max", "grant max", "upgrade", 1000,
      "2026-09-11T00:00:00Z", "2026-10-11T00:00:00Z",
    ]);
    assert.equal(result.rows[0].result.applied, true);

    const entitlement = (await db.query(
      `select plan_key,activation_order_id,subscription_order_id
       from public.usage_entitlements where user_id=$1`,
      [userId],
    )).rows[0];
    assert.equal(entitlement.plan_key, "max");
    assert.equal(entitlement.activation_order_id, paymentOrderId);
    assert.notEqual(entitlement.activation_order_id, `admin-grant:${grantId}`);
    assert.equal(entitlement.subscription_order_id, null);

    const adminGrant = (await db.query(
      "select status,plan_key from public.admin_grants where id=$1",
      [grantId],
    )).rows[0];
    assert.equal(adminGrant.status, "done");
    assert.equal(adminGrant.plan_key, "max");

    const ledger = (await db.query(
      "select order_id,kind,plan_key from public.entitlement_grants where order_id=$1",
      [`admin-grant:${grantId}`],
    )).rows[0];
    assert.equal(ledger.order_id, `admin-grant:${grantId}`);
    assert.equal(ledger.kind, "admin_plan");
    assert.equal(ledger.plan_key, "max");
    assert.equal(
      (await db.query(
        "select count(*)::integer as count from public.payment_orders where order_id=$1",
        [`admin-grant:${grantId}`],
      )).rows[0].count,
      0,
    );
  } finally {
    await db.close();
  }
});

test("admin Max grant replay does not re-extend, reset, or create a payment order", async () => {
  const db = await createDb({ adminGrants: true, adminGrantHotfix: true });
  try {
    const adminId = "00000000-0000-4000-8000-000000000121";
    const userId = "00000000-0000-4000-8000-000000000122";
    const grantId = "00000000-0000-4000-8000-000000000123";
    await insertUser(db, adminId, "admin-replay@test.invalid");
    await insertUser(db, userId, "admin-replay-target@test.invalid");
    await db.query("insert into public.admin_users(user_id) values($1)", [adminId]);
    await db.query(
      `update public.usage_entitlements set
        plan_key='plus',quota_limit=100,quota_used=90,used_count=9,
        period_started_at='2026-09-10T00:00:00Z',period_ends_at='2026-10-10T00:00:00Z'
       where user_id=$1`,
      [userId],
    );
    const args = [
      grantId, adminId, userId, "plan", null, "max", "replay max", "renew", 1000,
      "2026-09-11T00:00:00Z", "2026-11-09T00:00:00Z",
    ];
    const first = await applyAdminGrant(db, args);
    assert.equal(first.rows[0].result.applied, true);
    await db.query(
      "update public.usage_entitlements set quota_used=5,used_count=2 where user_id=$1",
      [userId],
    );
    const second = await applyAdminGrant(db, args);
    assert.equal(second.rows[0].result.replayed, true);

    const entitlement = (await db.query(
      `select plan_key,quota_used,used_count,period_ends_at,activation_order_id,subscription_order_id
       from public.usage_entitlements where user_id=$1`,
      [userId],
    )).rows[0];
    assert.equal(entitlement.plan_key, "max");
    assert.equal(entitlement.quota_used, 5);
    assert.equal(entitlement.used_count, 2);
    assert.equal(new Date(entitlement.period_ends_at).toISOString(), "2026-11-09T00:00:00.000Z");
    assert.equal(entitlement.activation_order_id, null);
    assert.equal(entitlement.subscription_order_id, null);
    assert.equal(
      (await db.query("select count(*)::integer as count from public.admin_grants where id=$1", [grantId])).rows[0].count,
      1,
    );
    assert.equal(
      (await db.query("select count(*)::integer as count from public.entitlement_grants where order_id=$1", [`admin-grant:${grantId}`])).rows[0].count,
      1,
    );
    assert.equal(
      (await db.query("select count(*)::integer as count from public.payment_orders where order_id=$1", [`admin-grant:${grantId}`])).rows[0].count,
      0,
    );
  } finally {
    await db.close();
  }
});

test("admin upgrade, renew, and downgrade never write admin keys into payment source metadata", async () => {
  const scenarios = [
    {
      name: "upgrade",
      userId: "00000000-0000-4000-8000-000000000124",
      grantId: "00000000-0000-4000-8000-000000000125",
      currentPlan: "plus",
      targetPlan: "max",
      mode: "upgrade",
      quotaLimit: 1000,
      quotaUsed: 40,
      expectedQuotaUsed: 40,
    },
    {
      name: "renew",
      userId: "00000000-0000-4000-8000-000000000126",
      grantId: "00000000-0000-4000-8000-000000000127",
      currentPlan: "plus",
      targetPlan: "plus",
      mode: "renew",
      quotaLimit: 200,
      quotaUsed: 40,
      expectedQuotaUsed: 0,
    },
    {
      name: "downgrade",
      userId: "00000000-0000-4000-8000-000000000128",
      grantId: "00000000-0000-4000-8000-000000000129",
      currentPlan: "max",
      targetPlan: "plus",
      mode: "downgrade",
      quotaLimit: 200,
      quotaUsed: 400,
      expectedQuotaUsed: 200,
    },
  ];
  for (const scenario of scenarios) {
    const db = await createDb({ adminGrants: true, adminGrantHotfix: true });
    try {
      const adminId = "00000000-0000-4000-8000-000000000130";
      await insertUser(db, adminId, `admin-${scenario.name}@test.invalid`);
      await insertUser(db, scenario.userId, `${scenario.name}-target@test.invalid`);
      await db.query("insert into public.admin_users(user_id) values($1)", [adminId]);
      await db.query(
        `update public.usage_entitlements set
          plan_key=$2,quota_limit=$3,quota_used=$4,used_count=7,
          period_started_at=now() - interval '1 day',period_ends_at=now() + interval '29 days'
         where user_id=$1`,
        [scenario.userId, scenario.currentPlan, scenario.quotaLimit, scenario.quotaUsed],
      );
      const result = await applyAdminGrant(db, [
        scenario.grantId, adminId, scenario.userId, "plan", null, scenario.targetPlan,
        `admin ${scenario.name}`, scenario.mode, scenario.quotaLimit,
        "2026-09-11T00:00:00Z", "2026-11-09T00:00:00Z",
      ]);
      assert.equal(result.rows[0].result.applied, true, scenario.name);

      const entitlement = (await db.query(
        `select plan_key,quota_used,activation_order_id,subscription_order_id
         from public.usage_entitlements where user_id=$1`,
        [scenario.userId],
      )).rows[0];
      assert.equal(entitlement.plan_key, scenario.targetPlan, scenario.name);
      assert.equal(entitlement.quota_used, scenario.expectedQuotaUsed, scenario.name);
      assert.equal(entitlement.activation_order_id, null, scenario.name);
      assert.equal(entitlement.subscription_order_id, null, scenario.name);
      assert.equal(
        (await db.query("select count(*)::integer as count from public.entitlement_grants where order_id=$1", [`admin-grant:${scenario.grantId}`])).rows[0].count,
        1,
        scenario.name,
      );
      assert.equal(
        (await db.query("select count(*)::integer as count from public.payment_orders where order_id=$1", [`admin-grant:${scenario.grantId}`])).rows[0].count,
        0,
        scenario.name,
      );
    } finally {
      await db.close();
    }
  }
});

test("admin plan replay does not extend the period or reset usage twice", async () => {
  const db = await createDb({ adminGrants: true });
  try {
    const adminId = "00000000-0000-4000-8000-000000000106";
    const userId = "00000000-0000-4000-8000-000000000107";
    const grantId = "00000000-0000-4000-8000-000000000108";
    await insertUser(db, adminId, "admin-plan@test.invalid");
    await insertUser(db, userId, "plan@test.invalid");
    await db.query("insert into public.admin_users(user_id) values($1)", [adminId]);
    await db.query(
      `update public.usage_entitlements set
        plan_key='plus',quota_limit=100,quota_used=90,used_count=9,
        period_started_at='2026-09-10T00:00:00Z',period_ends_at='2026-10-10T00:00:00Z'
       where user_id=$1`,
      [userId],
    );
    const args = [
      grantId, adminId, userId, "plan", null, "plus", "renew once", "renew", 100,
      "2026-09-10T12:00:00Z", "2026-11-09T00:00:00Z",
    ];
    await db.exec("set role service_role");
    await db.query(
      "select public.apply_admin_entitlement_grant($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)",
      args,
    );
    await db.query(
      "select public.apply_admin_entitlement_grant($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)",
      args,
    );
    await db.exec("reset role");
    const row = (await db.query(
      "select quota_used,used_count,period_ends_at from public.usage_entitlements where user_id=$1",
      [userId],
    )).rows[0];
    assert.equal(row.quota_used, 0);
    assert.equal(row.used_count, 0);
    assert.equal(new Date(row.period_ends_at).toISOString(), "2026-11-09T00:00:00.000Z");
  } finally {
    await db.close();
  }
});

test("failed admin grant rolls back the pending row, ledger, and entitlement mutation", async () => {
  const db = await createDb({ adminGrants: true, adminGrantHotfix: true });
  try {
    const adminId = "00000000-0000-4000-8000-000000000131";
    const userId = "00000000-0000-4000-8000-000000000132";
    const grantId = "00000000-0000-4000-8000-000000000133";
    await insertUser(db, adminId, "admin-rollback@test.invalid");
    await insertUser(db, userId, "admin-rollback-target@test.invalid");
    await db.query("insert into public.admin_users(user_id) values($1)", [adminId]);
    const before = (await db.query(
      `select plan_key,quota_limit,quota_used,used_count,period_ends_at,
              activation_order_id,subscription_order_id
       from public.usage_entitlements where user_id=$1`,
      [userId],
    )).rows[0];
    await db.exec(`
      create function public.test_admin_grant_failure()
      returns trigger
      language plpgsql
      as $$
      begin
        raise exception 'admin_grant_test_failure' using errcode = 'P0001';
      end;
      $$;
      create trigger test_admin_grant_failure_trigger
      before update on public.usage_entitlements
      for each row execute function public.test_admin_grant_failure();
    `);

    await db.exec("set role service_role");
    try {
      await assert.rejects(
        db.query(
          "select public.apply_admin_entitlement_grant($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)",
          [
            grantId, adminId, userId, "plan", null, "max", "rollback", "upgrade", 1000,
            "2026-09-11T00:00:00Z", "2026-10-11T00:00:00Z",
          ],
        ),
        /admin_grant_test_failure/,
      );
    } finally {
      await db.exec("reset role");
    }

    const after = (await db.query(
      `select plan_key,quota_limit,quota_used,used_count,period_ends_at,
              activation_order_id,subscription_order_id
       from public.usage_entitlements where user_id=$1`,
      [userId],
    )).rows[0];
    assert.deepEqual(after, before);
    assert.equal(
      (await db.query("select count(*)::integer as count from public.admin_grants where id=$1", [grantId])).rows[0].count,
      0,
    );
    assert.equal(
      (await db.query("select count(*)::integer as count from public.entitlement_grants where order_id=$1", [`admin-grant:${grantId}`])).rows[0].count,
      0,
    );
    assert.equal(
      (await db.query("select count(*)::integer as count from public.payment_orders where order_id=$1", [`admin-grant:${grantId}`])).rows[0].count,
      0,
    );
  } finally {
    await db.close();
  }
});

test("activated top-up replay cannot add the balance twice", async () => {
  const db = await createDb();
  try {
    const adminId = "00000000-0000-4000-8000-000000000114";
    const userId = "00000000-0000-4000-8000-000000000115";
    const orderId = "MSC-260910-TOP115";
    await insertUser(db, adminId, "topup-admin@test.invalid");
    await insertUser(db, userId, "topup-replay@test.invalid");
    await db.query("insert into public.admin_users(user_id) values($1)", [adminId]);
    await db.exec("set role service_role");
    await db.query(
      "select public.create_payment_order($1,$2,$3,$4,890,'CNY',null,'topup','small',now()+interval '1 day')",
      ["topup-create", "topup-create-digest", orderId, userId],
    );
    await db.query("select public.register_payment_proof($1,$2,$3,$4)", ["topup-proof", "topup-proof-digest", orderId, userId]);
    await db.query("select public.finalize_payment_submission($1,$2,$3,$4,null,null)", ["topup-finalize", "topup-finalize-digest", orderId, userId]);
    await db.query(
      `select public.approve_payment_order(
        'topup-approve','topup-approve-digest',$1,$2,now(),false,'claim',null,null,null,null,null,false,null
      )`,
      [orderId, adminId],
    );
    await db.query(
      "select public.redeem_payment_claim('topup-redeem','topup-redeem-digest',$1,'claim','code')",
      [orderId],
    );
    await db.query(
      `select public.activate_payment_order(
        'topup-activate','topup-activate-digest',$1,$2,'code','topup',null,null,null,null,false,60
      )`,
      [orderId, userId],
    );
    await db.query(
      `select public.activate_payment_order(
        'topup-activate-retry','topup-activate-retry-digest',$1,$2,'code','topup',null,null,null,null,false,60
      )`,
      [orderId, userId],
    );
    await db.exec("reset role");
    assert.equal(
      (await db.query("select topup_balance from public.usage_entitlements where user_id=$1", [userId])).rows[0].topup_balance,
      60,
    );
    assert.equal(
      (await db.query("select count(*)::integer as count from public.entitlement_grants where order_id=$1", [orderId])).rows[0].count,
      1,
    );
  } finally {
    await db.close();
  }
});

test("activated subscription replay cannot extend the period or reset usage", async () => {
  const db = await createDb();
  try {
    const adminId = "00000000-0000-4000-8000-000000000116";
    const userId = "00000000-0000-4000-8000-000000000117";
    const orderId = "MSC-260910-SUB117";
    await insertUser(db, adminId, "subscription-admin@test.invalid");
    await insertUser(db, userId, "subscription-replay@test.invalid");
    await db.query("insert into public.admin_users(user_id) values($1)", [adminId]);
    await db.exec("set role service_role");
    await db.query(
      "select public.create_payment_order($1,$2,$3,$4,1990,'CNY','pro','new',null,now()+interval '1 day')",
      ["subscription-create", "subscription-create-digest", orderId, userId],
    );
    await db.query(
      "select public.register_payment_proof($1,$2,$3,$4)",
      ["subscription-proof", "subscription-proof-digest", orderId, userId],
    );
    await db.query(
      "select public.finalize_payment_submission($1,$2,$3,$4,null,null)",
      ["subscription-finalize", "subscription-finalize-digest", orderId, userId],
    );
    await db.query(
      `select public.approve_payment_order(
        'subscription-approve','subscription-approve-digest',$1,$2,now(),false,'claim',null,null,null,null,null,false,null
      )`,
      [orderId, adminId],
    );
    await db.query(
      "select public.redeem_payment_claim('subscription-redeem','subscription-redeem-digest',$1,'claim','code')",
      [orderId],
    );
    await db.query(
      `select public.activate_payment_order(
        'subscription-activate','subscription-activate-digest',$1,$2,'code','plan','pro',300,
        '2026-09-10T00:00:00Z','2026-10-10T00:00:00Z',false,null
      )`,
      [orderId, userId],
    );
    await db.query(
      "update public.usage_entitlements set quota_used=7,used_count=5 where user_id=$1",
      [userId],
    );
    await db.query(
      `select public.activate_payment_order(
        'subscription-activate-retry','subscription-activate-retry-digest',$1,$2,'code','plan','pro',300,
        '2026-09-10T00:00:00Z','2026-11-09T00:00:00Z',false,null
      )`,
      [orderId, userId],
    );
    await db.exec("reset role");

    const entitlement = (await db.query(
      "select quota_used,used_count,period_ends_at,activation_order_id,subscription_order_id from public.usage_entitlements where user_id=$1",
      [userId],
    )).rows[0];
    assert.equal(entitlement.quota_used, 7);
    assert.equal(entitlement.used_count, 5);
    assert.equal(new Date(entitlement.period_ends_at).toISOString(), "2026-10-10T00:00:00.000Z");
    assert.equal(entitlement.activation_order_id, orderId);
    assert.equal(entitlement.subscription_order_id, orderId);
    assert.equal(
      (await db.query("select count(*)::integer as count from public.entitlement_grants where order_id=$1", [orderId])).rows[0].count,
      1,
    );
  } finally {
    await db.close();
  }
});

test("approve race grants once; approve-vs-reject can produce only one coherent terminal result", async () => {
  const db = await createDb();
  try {
    const adminA = "00000000-0000-4000-8000-000000000109";
    const adminB = "00000000-0000-4000-8000-000000000110";
    const userA = "00000000-0000-4000-8000-000000000111";
    const userB = "00000000-0000-4000-8000-000000000112";
    await insertUser(db, adminA, "admin-a@test.invalid");
    await insertUser(db, adminB, "admin-b@test.invalid");
    await insertUser(db, userA, "race-a@test.invalid");
    await insertUser(db, userB, "race-b@test.invalid");
    await db.query("insert into public.admin_users(user_id) values($1),($2)", [adminA, adminB]);
    await createPendingOrder(db, { userId: userA, orderId: "MSC-260910-RCE111", advance: false });
    await createPendingOrder(db, { userId: userB, orderId: "MSC-260910-RCE112", advance: false });

    const approve = (operation, orderId, adminId) => db.query(
      `select public.approve_payment_order(
        $1,$2,$3,$4,now(),true,null,'plan','future-plan',123,now(),now()+interval '30 days',false,null
      )`,
      [operation, `${operation}:digest`, orderId, adminId],
    );
    await db.exec("set role service_role");
    await Promise.all([
      approve("approve-a", "MSC-260910-RCE111", adminA),
      approve("approve-b", "MSC-260910-RCE111", adminB),
    ]);
    const mixed = await Promise.allSettled([
      approve("approve-c", "MSC-260910-RCE112", adminA),
      db.query(
        "select public.reject_payment_order($1,$2,$3,$4,$5)",
        ["reject-c", "reject-c:digest", "MSC-260910-RCE112", adminB, "cannot verify"],
      ),
    ]);
    await db.exec("reset role");

    assert.equal(
      (await db.query("select count(*)::integer as count from public.entitlement_grants where order_id='MSC-260910-RCE111'")).rows[0].count,
      1,
    );
    const mixedOrder = (await db.query(
      "select status from public.payment_orders where order_id='MSC-260910-RCE112'",
    )).rows[0];
    const mixedGrantCount = (await db.query(
      "select count(*)::integer as count from public.entitlement_grants where order_id='MSC-260910-RCE112'",
    )).rows[0].count;
    assert.equal(mixed.filter((entry) => entry.status === "fulfilled").length, 1);
    assert.ok(
      (mixedOrder.status === "activated" && mixedGrantCount === 1)
      || (mixedOrder.status === "rejected" && mixedGrantCount === 0),
    );
  } finally {
    await db.close();
  }
});
