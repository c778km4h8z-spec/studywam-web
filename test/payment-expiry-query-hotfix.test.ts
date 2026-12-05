import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";

test("expiry query hotfix restores bounded private reads without changing plans or orders", async () => {
  const db = new PGlite();
  try {
    await db.exec(`create role anon; create role authenticated; create role service_role;
      create table public.payment_orders(order_id text primary key,status text,expires_at timestamptz);
      create function public.resolve_effective_plan_key(uuid) returns text language sql as $$ select 'existing-gift-aware-plan'::text $$;
      insert into public.payment_orders values
        ('older','created',now()-interval '2 days'), ('newer','pending_review',now()-interval '1 day'),
        ('future','created',now()+interval '1 day'), ('paid','activated',now()-interval '3 days');`);
    const migration = await readFile(new URL("../supabase_payment_expiry_query_hotfix.sql", import.meta.url), "utf8");
    await db.exec(migration); await db.exec(migration);
    assert.deepEqual((await db.query("select * from public.payment_orders_expiry_due(1)")).rows, [{order_id:"older"}]);
    assert.deepEqual((await db.query("select * from public.payment_orders_expiry_due(100)")).rows, [{order_id:"older"},{order_id:"newer"}]);
    await assert.rejects(db.query("select * from public.payment_orders_expiry_due(101)"), /invalid_batch_size/);
    assert.equal((await db.query<{plan:string}>("select public.resolve_effective_plan_key(null) as plan")).rows[0].plan,"existing-gift-aware-plan");
    assert.equal((await db.query<{status:string}>("select status from public.payment_orders where order_id='older'")).rows[0].status,"created");
    for (const role of ["anon", "authenticated", "service_role"]) {
      const result=await db.query<{allowed:boolean}>("select has_function_privilege($1,'public.payment_orders_expiry_due(integer)','EXECUTE') as allowed",[role]);
      assert.equal(result.rows[0].allowed,role === "service_role");
    }
  } finally { await db.close(); }
});
