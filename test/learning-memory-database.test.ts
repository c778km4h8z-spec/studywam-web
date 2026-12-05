import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";

const A = "00000000-0000-4000-8000-00000000000a";
const B = "00000000-0000-4000-8000-00000000000b";
const fp = (n: number) => n.toString(16).padStart(64, "0");

async function setup({ restrictions = false } = {}) {
  const db = new PGlite();
  await db.exec(`create role anon; create role authenticated; create role service_role bypassrls;
    create schema auth; create table auth.users(id uuid primary key);
    create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;`);
  if (restrictions) {
    await db.exec(`create table public.account_restrictions(user_id uuid primary key, banned boolean, banned_at timestamptz,
      delete_after timestamptz, purged_at timestamptz, retention_pending boolean default false);
      create function public.current_account_active() returns boolean language sql stable security definer as $$
        select not exists(select 1 from public.account_restrictions where user_id=(select auth.uid()) and banned)$$;`);
  }
  await db.query("insert into auth.users values ($1),($2)", [A, B]);
  const migration = await readFile(new URL("../supabase_learning_memory.sql", import.meta.url), "utf8");
  await db.exec(migration);
  await db.exec(migration); // 可重复执行
  await db.exec("set role service_role");
  return db;
}

type Result = { ok: boolean; reason?: string; memory?: Record<string, any>; unchanged?: boolean };
async function call(db: PGlite, sql: string, params: unknown[]): Promise<Result> {
  const { rows } = await db.query<{ r: Result }>(`select ${sql} as r`, params);
  return rows[0].r;
}
const add = (db: PGlite, user: string, source: "ai" | "user", content: string, fingerprint: string, limit = 50) =>
  call(db, "public.learning_memory_add($1,$2,'preference',null,$3,$4,'[]'::jsonb,$5)", [user, source, content, fingerprint, limit]);

test("学习记忆 SQL：新增、去重、上限、AI 不能记回已删除的内容", async () => {
  const db = await setup();
  try {
    const first = await add(db, A, "ai", "喜欢先看图", fp(1));
    assert.equal(first.ok, true);
    assert.equal((await add(db, A, "user", "喜欢先看图。", fp(1))).reason, "duplicate");
    // 不同账号互不影响
    assert.equal((await add(db, B, "ai", "喜欢先看图", fp(1))).ok, true);
    // 学生删除后，AI 不能再记回；学生自己可以重新写
    await call(db, "public.learning_memory_delete($1,$2,'user')", [A, first.memory!.id]);
    assert.equal((await add(db, A, "ai", "喜欢先看图", fp(1))).reason, "forgotten");
    assert.equal((await add(db, A, "user", "喜欢先看图", fp(1))).ok, true);
    // 上限按有效记录计，手动写的也算
    assert.equal((await add(db, A, "ai", "第二条", fp(2), 2)).ok, true);
    assert.equal((await add(db, A, "user", "第三条", fp(3), 2)).reason, "limit_reached");
    assert.equal((await add(db, A, "ai", "第三条", fp(3), 0)).reason, "limit_reached");
  } finally { await db.close(); }
});

test("学习记忆 SQL：AI 只能改删自己记的，学生写的只读", async () => {
  const db = await setup();
  try {
    const mine = await add(db, A, "user", "不想用英文术语", fp(10));
    const ai = await add(db, A, "ai", "喜欢先看图", fp(11));
    assert.equal((await call(db, "public.learning_memory_update($1,$2,'ai',$3,$4)", [A, mine.memory!.id, "改掉", fp(12)])).reason, "forbidden");
    assert.equal((await call(db, "public.learning_memory_delete($1,$2,'ai')", [A, mine.memory!.id])).reason, "forbidden");
    const updated = await call(db, "public.learning_memory_update($1,$2,'ai',$3,$4)", [A, ai.memory!.id, "喜欢先看图再看公式", fp(13)]);
    assert.equal(updated.ok, true);
    assert.equal(updated.memory!.previous_content, "喜欢先看图");
    // 学生可以改删两类
    assert.equal((await call(db, "public.learning_memory_update($1,$2,'user',$3,$4)", [A, mine.memory!.id, "不要英文术语", fp(14)])).ok, true);
    assert.equal((await call(db, "public.learning_memory_delete($1,$2,'user')", [A, ai.memory!.id])).ok, true);
    // 不能操作别人的记录
    assert.equal((await call(db, "public.learning_memory_delete($1,$2,'user')", [B, mine.memory!.id])).reason, "not_found");
    // 改成与另一条相同的内容 → 重复
    const other = await add(db, A, "ai", "期中考试在 11 月", fp(15));
    assert.equal((await call(db, "public.learning_memory_update($1,$2,'ai',$3,$4)", [A, other.memory!.id, "不要英文术语", fp(14)])).reason, "duplicate");
  } finally { await db.close(); }
});

test("学习记忆 SQL：撤销新增、修改、删除三种操作", async () => {
  const db = await setup();
  try {
    const added = await add(db, A, "ai", "喜欢先看图", fp(20));
    const undoAdd = await call(db, "public.learning_memory_undo($1,$2,'add')", [A, added.memory!.id]);
    assert.equal(undoAdd.memory!.deleted_by, "undo");
    assert.equal((await add(db, A, "ai", "喜欢先看图", fp(20))).reason, "forgotten");

    const kept = await add(db, A, "ai", "初二，人教版", fp(21));
    await call(db, "public.learning_memory_update($1,$2,'ai',$3,$4)", [A, kept.memory!.id, "初三，人教版", fp(22)]);
    const undoUpdate = await call(db, "public.learning_memory_undo($1,$2,'update')", [A, kept.memory!.id]);
    assert.equal(undoUpdate.memory!.content, "初二，人教版");
    assert.equal(undoUpdate.memory!.fingerprint, fp(21));
    assert.equal((await call(db, "public.learning_memory_undo($1,$2,'update')", [A, kept.memory!.id])).reason, "nothing_to_undo");

    await call(db, "public.learning_memory_delete($1,$2,'ai')", [A, kept.memory!.id]);
    const restored = await call(db, "public.learning_memory_undo($1,$2,'forget')", [A, kept.memory!.id]);
    assert.equal(restored.memory!.status, "active");
    // 学生删除的不能用「撤销 AI 删除」恢复
    await call(db, "public.learning_memory_delete($1,$2,'user')", [A, kept.memory!.id]);
    assert.equal((await call(db, "public.learning_memory_undo($1,$2,'forget')", [A, kept.memory!.id])).reason, "nothing_to_undo");
  } finally { await db.close(); }
});

test("学习记忆 SQL：全部清除、墓碑清空内容只留指纹", async () => {
  const db = await setup();
  try {
    await add(db, A, "ai", "一", fp(30));
    await add(db, A, "user", "二", fp(31));
    await add(db, B, "ai", "三", fp(32));
    const { rows: [{ n }] } = await db.query<{ n: number }>("select public.learning_memory_clear_all($1) as n", [A]);
    assert.equal(n, 2);
    assert.equal((await add(db, A, "ai", "一", fp(30))).reason, "forgotten");
    await db.query("update public.learning_memories set deleted_at = now() - interval '31 days' where user_id = $1", [A]);
    const { rows: [{ purged }] } = await db.query<{ purged: number }>("select public.learning_memory_purge_tombstones() as purged");
    assert.equal(purged, 2);
    const rows = (await db.query<{ content: string | null; fingerprint: string }>("select content, fingerprint from public.learning_memories where user_id=$1", [A])).rows;
    assert.ok(rows.every((row) => row.content === null && /^[0-9a-f]{64}$/.test(row.fingerprint)));
    assert.equal((await add(db, A, "ai", "一", fp(30))).reason, "forgotten");
  } finally { await db.close(); }
});

test("学习记忆 SQL：浏览器只读自己的有效记录，不能写，也不能调用写函数；删号级联", async () => {
  const db = await setup();
  try {
    await add(db, A, "ai", "有效", fp(40));
    const gone = await add(db, A, "ai", "已删", fp(41));
    await call(db, "public.learning_memory_delete($1,$2,'user')", [A, gone.memory!.id]);
    await add(db, B, "ai", "别人的", fp(42));
    await db.exec("reset role");
    await db.query("select set_config('request.jwt.claim.sub',$1,false)", [A]);
    await db.exec("set role authenticated");
    assert.deepEqual((await db.query<{ content: string }>("select content from public.learning_memories")).rows.map((r) => r.content), ["有效"]);
    for (const sql of [
      "insert into public.learning_memories(user_id,source,kind,content,fingerprint) values($1,'user','other','x','" + fp(43) + "')",
      "update public.learning_memories set content='x' where user_id=$1",
      "delete from public.learning_memories where user_id=$1",
      "select public.learning_memory_clear_all($1)",
    ]) await assert.rejects(db.query(sql, [A]), /permission denied/);
    await db.exec("reset role");
    await db.query("delete from auth.users where id=$1", [A]);
    assert.equal((await db.query("select 1 from public.learning_memories where user_id=$1", [A])).rows.length, 0);
    assert.equal((await db.query("select 1 from public.learning_memories where user_id=$1", [B])).rows.length, 1);
  } finally { await db.close(); }
});

test("学习记忆 SQL：封禁账号读不到记忆，到期清理连记忆一起删", async () => {
  const db = await setup({ restrictions: true });
  try {
    await add(db, A, "ai", "一条", fp(50));
    await db.exec("reset role");
    await db.query("insert into public.account_restrictions(user_id,banned,banned_at,delete_after) values($1,true,now()-interval '100 days',now()-interval '1 day')", [A]);
    await db.query("select set_config('request.jwt.claim.sub',$1,false)", [A]);
    await db.exec("set role authenticated");
    assert.equal((await db.query("select 1 from public.learning_memories")).rows.length, 0);
    await db.exec("reset role");
    await db.exec("set role service_role");
    const { rows: [{ purged }] } = await db.query<{ purged: boolean }>("select public.purge_banned_learning_data($1) as purged", [A]);
    assert.equal(purged, true);
    assert.equal((await db.query("select 1 from public.learning_memories where user_id=$1", [A])).rows.length, 0);
  } finally { await db.close(); }
});
