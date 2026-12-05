import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
const owner = "00000000-0000-4000-8000-000000000001";
const other = "00000000-0000-4000-8000-000000000002";

test("deletion migration is rerunnable, archives only allowed transaction columns and cascades account data atomically", async () => {
  const db = new PGlite();
  try {
    await db.exec(`create role anon; create role authenticated; create role service_role bypassrls; create schema auth;
      create table auth.users(id uuid primary key, email text);
      create table public.admin_users(user_id uuid primary key references auth.users(id) on delete cascade);
      create table public.account_restrictions(user_id uuid primary key references auth.users(id) on delete cascade, banned boolean not null, reason text not null, updated_by uuid references auth.users(id), banned_at timestamptz);
      create table public.payment_orders(order_id text primary key, user_id uuid references auth.users(id) on delete cascade, amount_cents integer, currency text, created_at timestamptz, status text, proof_path text);
      insert into auth.users values ('${owner}','owner@example.invalid'),('${other}','other@example.invalid');
      insert into payment_orders values ('order-a','${owner}',100,'CNY',now(),'activated','private-proof'),('order-b','${other}',200,'CNY',now(),'created','other-proof');`);
    await db.exec(await readFile(new URL("../supabase_mcp.sql", import.meta.url), "utf8"));
    const migration = await readFile(new URL("../supabase_account_deletion.sql", import.meta.url), "utf8");
    await db.exec(migration); await db.exec(migration);
    assert.equal((await db.query("select * from deleted_account_transactions")).rows.length, 0);
    await db.exec(`insert into study_mcp_tokens values (repeat('a',64),'${owner}','client','issuer','audience','scope',now());
      select begin_account_deletion('${owner}'); select begin_account_deletion('${owner}');`);
    assert.deepEqual((await db.query("select banned,deleting from account_restrictions")).rows, [{ banned: true, deleting: true }]);
    await db.exec(`begin; delete from auth.users where id='${owner}'; rollback;`);
    assert.equal((await db.query("select * from deleted_account_transactions")).rows.length, 0, "rollback cannot retain a partial archive");
    await db.exec(`delete from auth.users where id='${owner}'`);
    const archived = (await db.query<Record<string, unknown>>("select * from deleted_account_transactions")).rows;
    assert.equal(archived.length, 1); assert.equal(archived[0].order_id, "order-a");
    assert.deepEqual(Object.keys(archived[0]).sort(), ["amount_cents", "created_at", "currency", "order_id", "status"]);
    assert.equal((await db.query("select * from study_mcp_tokens")).rows.length, 0);
    assert.equal((await db.query("select * from account_restrictions")).rows.length, 0);
    assert.deepEqual((await db.query("select order_id from payment_orders")).rows, [{ order_id: "order-b" }]);
    await db.exec(`insert into admin_users values ('${other}')`);
    await assert.rejects(db.exec(`select begin_account_deletion('${other}')`), /admin_protected/);
    await assert.rejects(db.exec(`delete from auth.users where id='${other}'`), /admin_protected/);
    await db.exec("set role authenticated");
    await assert.rejects(db.exec("select * from deleted_account_transactions"), /permission denied/);
    await assert.rejects(db.exec(`select public.begin_account_deletion('${other}')`), /permission denied/);
  } finally { await db.close(); }
});
