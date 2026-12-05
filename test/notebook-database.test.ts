import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";

test("书本 SQL 可重复执行且不改旧数据，保留账号隔离、只读浏览器权限与账号级联删除", async () => {
  const db = new PGlite();
  const a = "00000000-0000-4000-8000-000000000001";
  const b = "00000000-0000-4000-8000-000000000002";
  try {
    await db.exec(`create role anon; create role authenticated; create role service_role bypassrls;
      create schema auth; create table auth.users(id uuid primary key);
      create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;`);
    for (const file of ["supabase_cloud_backup.sql", "supabase_cloud_backup_service_boundary.sql"])
      await db.exec(await readFile(new URL(`../${file}`, import.meta.url), "utf8"));
    await db.query("insert into auth.users values ($1),($2)", [a, b]);
    await db.query("insert into study_records(user_id,record_type,local_id,payload,updated_at) values($1,'mistake','old','{\"problem\":\"old\"}','2026-09-01')", [a]);
    const before = (await db.query("select * from study_records")).rows;
    const migration = await readFile(new URL("../supabase_notebooks.sql", import.meta.url), "utf8");
    await db.exec(migration); await db.exec(migration);
    assert.deepEqual((await db.query("select * from study_records")).rows, before);
    await db.exec("set role service_role");
    await db.query("insert into study_records(user_id,record_type,local_id,payload) values($1,'notebook','own','{}'),($2,'notebook','other','{}')", [a, b]);
    await assert.rejects(db.query("insert into study_records(user_id,record_type,local_id,payload) values($1,'unsupported','bad','{}')", [a]), /check constraint/);
    await assert.rejects(db.query("insert into study_records(user_id,record_type,local_id,payload) values($1,'notebook','large',$2)", [a, JSON.stringify({ text: "x".repeat(103000) })]), /100 KiB/);
    await db.exec("reset role");
    await db.query("select set_config('request.jwt.claim.sub',$1,false)", [a]);
    await db.exec("set role authenticated");
    assert.deepEqual((await db.query<{ local_id: string }>("select local_id from study_records order by local_id")).rows.map((r) => r.local_id), ["old", "own"]);
    for (const sql of ["insert into study_records(user_id,record_type,local_id,payload) values($1,'notebook','browser','{}')",
      "update study_records set payload='{}' where user_id=$1", "delete from study_records where user_id=$1"])
      await assert.rejects(db.query(sql, [a]), /permission denied/);
    await db.exec("reset role");
    await db.query("delete from auth.users where id=$1", [a]);
    assert.deepEqual((await db.query<{ local_id: string }>("select local_id from study_records")).rows.map((r) => r.local_id), ["other"]);
  } finally { await db.close(); }
});
