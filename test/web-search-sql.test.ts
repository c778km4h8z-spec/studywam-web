import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";

const owner = "00000000-0000-4000-8000-000000000001";
const other = "00000000-0000-4000-8000-000000000002";

test("search quota compatible migration and service-role-only UTC admission", async (t) => {
  const db = new PGlite();
  try {
    await db.exec(`create role anon; create role authenticated; create role service_role bypassrls; create schema auth;
      create table auth.users(id uuid primary key);
      insert into auth.users values ('${owner}'),('${other}');`);
    const migration = await readFile(new URL("../supabase_web_search.sql", import.meta.url), "utf8");
    await db.exec(migration);
    await db.exec(migration);

    await t.test("rerunnable table stores only one account counter and has RLS", async () => {
      const columns = (await db.query<{ column_name: string }>("select column_name from information_schema.columns where table_name='web_search_usage' order by ordinal_position")).rows;
      assert.deepEqual(columns.map((row) => row.column_name), ["user_id", "search_day", "used"]);
      assert.equal((await db.query<{ relrowsecurity: boolean }>("select relrowsecurity from pg_class where oid='web_search_usage'::regclass")).rows[0]?.relrowsecurity, true);
    });

    await t.test("anon and authenticated cannot call RPC or read/write counters", async () => {
      for (const role of ["anon", "authenticated"]) {
        await db.exec(`set role ${role}`);
        await assert.rejects(db.query("select * from public.web_search_usage"), /permission denied/);
        await assert.rejects(db.query("select public.consume_web_search_quota($1)", [owner]), /permission denied/);
        await assert.rejects(db.query("insert into public.web_search_usage values ($1,current_date,1)", [owner]), /permission denied/);
        await db.exec("reset role");
      }
    });

    await t.test("simultaneous requests admit only thirty and leave the counter at thirty", async () => {
      await db.exec("set role service_role");
      const calls = await Promise.all(Array.from({ length: 40 }, () => db.query<{ allowed: boolean }>("select public.consume_web_search_quota($1) as allowed", [owner])));
      assert.equal(calls.filter((result) => result.rows[0]?.allowed).length, 30);
      assert.equal((await db.query<{ used: number }>("select used from web_search_usage where user_id=$1", [owner])).rows[0]?.used, 30);
      await db.exec("reset role");
    });

    await t.test("another account has its own allowance", async () => {
      await db.exec("set role service_role");
      assert.equal((await db.query<{ allowed: boolean }>("select consume_web_search_quota($1) as allowed", [other])).rows[0]?.allowed, true);
      assert.equal((await db.query<{ used: number }>("select used from web_search_usage where user_id=$1", [other])).rows[0]?.used, 1);
      await db.exec("reset role");
    });

    await t.test("UTC rollover resets in place regardless of the database session timezone", async () => {
      await db.exec("set timezone to 'Pacific/Kiritimati'");
      await db.query("update web_search_usage set search_day=(clock_timestamp() at time zone 'UTC')::date-1 where user_id=$1", [owner]);
      await db.exec("set role service_role");
      assert.equal((await db.query<{ allowed: boolean }>("select consume_web_search_quota($1) as allowed", [owner])).rows[0]?.allowed, true);
      assert.deepEqual((await db.query<{ used: number; utc_day: boolean }>("select used,search_day=(clock_timestamp() at time zone 'UTC')::date as utc_day from web_search_usage where user_id=$1", [owner])).rows, [{ used: 1, utc_day: true }]);
      assert.equal((await db.query("select * from web_search_usage where user_id=$1", [owner])).rows.length, 1);
      await db.exec("reset role");
    });

    await t.test("null users and nonexistent accounts fail; deletion cascades without retaining queries", async () => {
      await db.exec("set role service_role");
      await assert.rejects(db.query("select consume_web_search_quota(null)"), /user_required/);
      await assert.rejects(db.query("select consume_web_search_quota('00000000-0000-4000-8000-000000000003')"), /foreign key/);
      await db.exec("reset role");
      await db.query("delete from auth.users where id=$1", [owner]);
      assert.equal((await db.query("select * from web_search_usage where user_id=$1", [owner])).rows.length, 0);
      assert.equal((await db.query("select * from web_search_usage where user_id=$1", [other])).rows.length, 1);
    });
  } finally { await db.close(); }
});
