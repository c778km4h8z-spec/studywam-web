import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { PGlite } from "@electric-sql/pglite";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createD1MemoryStore } from "../cloudflare/api/memory/d1Store.ts";
import { createD1HttpDatabase, d1Endpoint, postgresEndpoint, supabaseClientEndpoint } from "../scripts/d1/adapters.ts";
import { copyLearningMemories } from "../scripts/d1/copy-learning-memories.ts";
import { reverseLearningMemories } from "../scripts/d1/reverse-learning-memories.ts";
import { verifyLearningMemories } from "../scripts/d1/verify-learning-memories.ts";
import { DuplicateFingerprintError, MEMORY_COLUMNS, normalizeRecord, scanEndpoint, toIso, type MemoryRecord } from "../scripts/d1/learningMemories.ts";
import { createTestD1 } from "./support-d1.ts";

const A = "00000000-0000-4000-8000-00000000000a";
const B = "00000000-0000-4000-8000-00000000000b";
const fp = (n: number) => n.toString(16).padStart(64, "0");
const id = (n: number) => `10000000-0000-4000-8000-${n.toString(16).padStart(12, "0")}`;
const SECRET = "机密内容不得出现在输出里";

async function postgres() {
  const db = new PGlite();
  await db.exec(`create role anon; create role authenticated; create role service_role bypassrls;
    create schema auth; create table auth.users(id uuid primary key);
    create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;`);
  await db.query("insert into auth.users values ($1),($2)", [A, B]);
  await db.exec(await readFile(new URL("../supabase_learning_memory.sql", import.meta.url), "utf8"));
  const seed = async (row: Partial<Record<(typeof MEMORY_COLUMNS)[number], unknown>> & { id: string; user_id: string; fingerprint: string }) => {
    const full = { source: "ai", kind: "preference", subject: null, content: `${SECRET}${row.id}`, evidence: [], status: "active", deleted_by: null,
      previous_content: null, previous_fingerprint: null, created_at: "2026-09-01T10:00:00.123456+00", updated_at: "2026-09-02T10:00:00+00",
      deleted_at: null, last_used_at: null, ...row };
    await db.query(`insert into public.learning_memories (${MEMORY_COLUMNS.join(",")}) values (${MEMORY_COLUMNS.map((c, i) => (c === "evidence" ? `$${i + 1}::jsonb` : `$${i + 1}`)).join(",")})`,
      MEMORY_COLUMNS.map((c) => (c === "evidence" ? JSON.stringify(full.evidence) : (full as Record<string, unknown>)[c])));
  };
  return { db, seed, endpoint: postgresEndpoint(db) };
}

function sqlite() {
  const d1 = createTestD1();
  return readFile(new URL("../d1/0001_learning_memories.sql", import.meta.url), "utf8").then((sql) => {
    d1.sqlite.exec(sql);
    return { d1, endpoint: d1Endpoint(d1), store: createD1MemoryStore(d1) };
  });
}

async function seedTypical(seed: Awaited<ReturnType<typeof postgres>>["seed"]) {
  await seed({ id: id(1), user_id: A, fingerprint: fp(1), subject: "math", evidence: [{ type: "entry", id: "e1", quote: "先看图" }], last_used_at: "2026-09-10T00:00:00+00" });
  await seed({ id: id(2), user_id: A, fingerprint: fp(2), source: "user", previous_content: `${SECRET}旧`, previous_fingerprint: fp(9), updated_at: "2026-09-05T00:00:00.5+00" });
  await seed({ id: id(3), user_id: A, fingerprint: fp(3), status: "deleted", deleted_by: "ai", deleted_at: "2026-09-20T08:00:00+00" });
  await seed({ id: id(4), user_id: A, fingerprint: fp(4), status: "deleted", deleted_by: "user", deleted_at: "2026-07-01T08:00:00+00", content: null }); // purged tombstone
  await seed({ id: id(5), user_id: B, fingerprint: fp(1), kind: "goal" }); // same fingerprint, other user
  await seed({ id: id(6), user_id: B, fingerprint: fp(6), status: "deleted", deleted_by: "undo", deleted_at: "2026-09-21T08:00:00+00" });
}

const all = async (endpoint: { page: Parameters<typeof scanEndpoint>[0]["page"] } & Parameters<typeof scanEndpoint>[0]) => {
  const rows: MemoryRecord[] = [];
  await scanEndpoint(endpoint, 2, undefined, (row) => { rows.push(row); });
  return rows;
};
const lines = () => { const out: string[] = []; return { out, log: (line: string) => { out.push(line); } }; };

test("时间规整：Postgres 的各种写法都变成 Z 结尾的 ISO，不可读的时间报错", () => {
  assert.equal(toIso("2026-09-01 10:00:00+00"), "2026-09-01T10:00:00.000Z");
  assert.equal(toIso("2026-09-01T18:00:00.123456+08:00"), "2026-09-01T10:00:00.123Z");
  assert.equal(toIso(new Date("2026-09-01T10:00:00Z")), "2026-09-01T10:00:00.000Z");
  assert.equal(toIso("2026-09-01T10:00:00"), "2026-09-01T10:00:00.000Z");
  assert.equal(toIso(null), null);
  assert.throws(() => toIso("not a time"), /unreadable_timestamp/);
  assert.deepEqual(normalizeRecord({ id: "i", user_id: "u", source: "ai", kind: "other", fingerprint: fp(1), evidence: "[1]", status: "active", created_at: "2026-09-01 10:00:00+00", updated_at: "2026-09-01 10:00:00+00" }).evidence, [1]);
});

test("复制 Supabase → D1：原样保留 id、墓碑、previous_*、fingerprint，时间变 Z 结尾；可重复执行；核对一致", async () => {
  const pg = await postgres();
  const target = await sqlite();
  try {
    await seedTypical(pg.seed);
    const logs = lines();
    const first = await copyLearningMemories(pg.endpoint, target.endpoint, { pageSize: 2, log: logs.log });
    assert.deepEqual([first.read, first.written, first.skippedDuplicates], [6, 6, 0]);
    const source = await all(pg.endpoint), copied = await all(target.endpoint);
    assert.deepEqual(copied, source);
    assert.ok(copied.every((row) => /Z$/.test(row.created_at) && /Z$/.test(row.updated_at) && (!row.deleted_at || /Z$/.test(row.deleted_at))));
    const kept = copied.find((row) => row.id === id(2))!;
    assert.deepEqual([kept.previous_content, kept.previous_fingerprint, kept.source], [`${SECRET}旧`, fp(9), "user"]);
    assert.deepEqual(copied.find((row) => row.id === id(1))!.evidence, [{ type: "entry", id: "e1", quote: "先看图" }]);
    const purged = copied.find((row) => row.id === id(4))!;
    assert.deepEqual([purged.content, purged.status, purged.deleted_by], [null, "deleted", "user"]);
    assert.equal(copied.find((row) => row.id === id(1))!.last_used_at, "2026-09-10T00:00:00.000Z");
    assert.ok(logs.out.every((line) => !line.includes(SECRET)), "no memory content in the output");

    // D1 is usable by the real store afterwards (tombstone still prevents the AI from re-adding)
    assert.deepEqual(await target.store.add(A, { source: "ai", kind: "other", subject: null, content: "x", fingerprint: fp(3), evidence: [] }, 50), { ok: false, reason: "forgotten" });

    const verifyLogs = lines();
    const report = await verifyLearningMemories(pg.endpoint, target.endpoint, { pageSize: 2, log: verifyLogs.log });
    assert.equal(report.ok, true, verifyLogs.out.join("\n"));
    assert.deepEqual([report.sourceRows, report.targetRows, report.usersCompared], [6, 6, 2]);

    // repeat after the source changed: edit, delete, undo and a brand new row that reuses a deleted row's fingerprint
    await pg.db.query("update public.learning_memories set content = $2, fingerprint = $3, previous_content = null, previous_fingerprint = null where id = $1", [id(2), "改过", fp(22)]);
    await pg.db.query("update public.learning_memories set status = 'deleted', deleted_by = 'user', deleted_at = now() where id = $1", [id(1)]);
    await pg.seed({ id: id(0), user_id: A, fingerprint: fp(1) }); // active again with the fingerprint of the row just deleted; smaller id than it
    await pg.db.query("update public.learning_memories set status = 'active', deleted_by = null, deleted_at = null where id = $1", [id(3)]);
    await pg.seed({ id: id(7), user_id: B, fingerprint: fp(7) });
    const second = await copyLearningMemories(pg.endpoint, target.endpoint, { pageSize: 3 });
    assert.equal(second.written, 8);
    assert.deepEqual(await all(target.endpoint), await all(pg.endpoint));
    assert.equal((await verifyLearningMemories(pg.endpoint, target.endpoint)).ok, true);
    const third = await copyLearningMemories(pg.endpoint, target.endpoint);
    assert.equal(third.written, 8);
    assert.equal((await all(target.endpoint)).length, 8);
  } finally { await pg.db.close(); }
});

test("同用户重复的有效指纹：复制前先报告并整体中止，不写任何行；--skip-duplicates 只复制最早的一条；核对也先报告", async () => {
  const pg = await postgres();
  const target = await sqlite();
  try {
    await seedTypical(pg.seed);
    await pg.seed({ id: id(8), user_id: A, fingerprint: fp(1), created_at: "2026-09-03T00:00:00+00" }); // duplicates id(1)
    const logs = lines();
    await assert.rejects(copyLearningMemories(pg.endpoint, target.endpoint, { log: logs.log }), (error) => error instanceof DuplicateFingerprintError && error.duplicates.length === 1);
    assert.equal((await all(target.endpoint)).length, 0);
    assert.ok(logs.out.some((line) => line.includes(`user ${A.slice(0, 8)} fingerprint ${fp(1).slice(0, 8)} x2`)));
    assert.ok(logs.out.every((line) => !line.includes(SECRET) && !line.includes(A) && !line.includes(fp(1))), "only short ids are printed");

    const verifyLogs = lines();
    const report = await verifyLearningMemories(pg.endpoint, target.endpoint, { log: verifyLogs.log });
    assert.equal(report.ok, false);
    assert.equal(report.duplicates.length, 1);
    assert.ok(verifyLogs.out[0].startsWith("duplicate active fingerprints"), "duplicates are reported first");

    const skipped = await copyLearningMemories(pg.endpoint, target.endpoint, { onDuplicate: "skip" });
    assert.equal(skipped.skippedDuplicates, 1);
    const copied = await all(target.endpoint);
    assert.equal(copied.length, 6);
    assert.ok(copied.some((row) => row.id === id(1)) && !copied.some((row) => row.id === id(8)));
  } finally { await pg.db.close(); }
});

test("核对：改了内容、状态、指纹、previous_*、少一行、多一行、条数不同都能发现，输出里没有内容；两边都是墓碑但只有一边被清空算提示项", async () => {
  const pg = await postgres();
  const target = await sqlite();
  try {
    await seedTypical(pg.seed);
    await copyLearningMemories(pg.endpoint, target.endpoint);
    const run = async () => { const logs = lines(); const report = await verifyLearningMemories(pg.endpoint, target.endpoint, { log: logs.log }); return { report, logs }; };
    assert.equal((await run()).report.ok, true);

    // tombstone purge ran on one side only: informational
    target.d1.sqlite.prepare("update learning_memories set content = null, previous_content = null where id = ?").run(id(3));
    let result = await run();
    assert.deepEqual([result.report.ok, result.report.tombstonePurgeDifferences, result.report.coreMismatches], [true, 1, 0]);
    await copyLearningMemories(pg.endpoint, target.endpoint);

    target.d1.sqlite.prepare("update learning_memories set content = 'changed' where id = ?").run(id(1));
    target.d1.sqlite.prepare("update learning_memories set previous_fingerprint = ? where id = ?").run(fp(10), id(2));
    target.d1.sqlite.prepare("delete from learning_memories where id = ?").run(id(5));
    target.d1.sqlite.prepare("insert into learning_memories (id,user_id,source,kind,content,fingerprint) values (?,?,?,?,?,?)").run(id(9), B, "ai", "other", "extra", fp(9));
    result = await run();
    assert.equal(result.report.ok, false);
    assert.deepEqual([result.report.coreMismatches, result.report.extraMismatches, result.report.missingInTarget, result.report.extraInTarget], [1, 1, 1, 1]);
    assert.deepEqual(result.report.countMismatches, []); // B lost one row and gained one: same count, found by the row check
    target.d1.sqlite.prepare("delete from learning_memories where id = ?").run(id(9));
    result = await run();
    assert.deepEqual(result.report.countMismatches, [[B.slice(0, 8), 2, 1]]);
    assert.ok(result.logs.out.some((line) => line.includes("RESULT: DIFFERENCES FOUND")));
    assert.ok(result.logs.out.every((line) => !line.includes(SECRET) && !line.includes("changed")));
  } finally { await pg.db.close(); }
});

test("回滚 D1 → Supabase：D1 里的新改动写回，往返后核对一致（含墓碑、previous_*）", async () => {
  const pg = await postgres();
  const target = await sqlite();
  try {
    await seedTypical(pg.seed);
    await copyLearningMemories(pg.endpoint, target.endpoint);
    // the app keeps running on D1 for a while
    const added = await target.store.add(A, { source: "user", kind: "goal", subject: "math", content: "D1 里新增", fingerprint: fp(30), evidence: [] }, 50);
    assert.equal(added.ok, true);
    await target.store.update(A, id(1), "ai", "D1 里改过", fp(31));
    await target.store.remove(A, id(2), "user");
    await target.store.clearAll(B);
    const before = await verifyLearningMemories(pg.endpoint, target.endpoint);
    assert.equal(before.ok, false);

    const back = await reverseLearningMemories(target.endpoint, pg.endpoint, { pageSize: 2 });
    assert.equal(back.written, 7);
    assert.deepEqual(await all(pg.endpoint), await all(target.endpoint));
    assert.equal((await verifyLearningMemories(pg.endpoint, target.endpoint)).ok, true);
    const updated = (await all(pg.endpoint)).find((row) => row.id === id(1))!;
    assert.deepEqual([updated.content, updated.previous_fingerprint], ["D1 里改过", fp(1)]);
    // and the real Postgres functions still work on the restored rows
    const { rows } = await pg.db.query<{ r: { ok: boolean; reason?: string } }>("select public.learning_memory_add($1::uuid,'ai','other',null,'x',$2,'[]'::jsonb,50) as r", [A, fp(3)]);
    assert.deepEqual(rows[0].r, { ok: false, reason: "forgotten" });

    // a second rollback run is harmless
    assert.equal((await reverseLearningMemories(target.endpoint, pg.endpoint)).written, 7);
    assert.equal((await verifyLearningMemories(pg.endpoint, target.endpoint)).ok, true);
  } finally { await pg.db.close(); }
});

test("线上适配器只是接口：supabase-js 与 D1 HTTP API 用注入的假实现验证，不联网", async () => {
  const calls: string[] = [];
  const rows = [{ ...Object.fromEntries(MEMORY_COLUMNS.map((c) => [c, null])), id: id(1), user_id: A, source: "ai", kind: "other", content: "x", evidence: [], status: "active", fingerprint: fp(1), created_at: "2026-09-01T00:00:00.5+00:00", updated_at: "2026-09-01T00:00:00+00:00" }];
  const client = { from: (table: string) => {
    calls.push(`from:${table}`);
    const q: any = { select: (cols: string) => { calls.push(`select:${cols.split(",").length}`); return q; }, gt: (c: string, v: string) => { calls.push(`gt:${c}:${v}`); return q; }, eq: (c: string, v: string) => { calls.push(`eq:${c}:${v}`); return q; },
      order: () => q, limit: async () => ({ data: rows, error: null }), upsert: async (batch: unknown[], opts: unknown) => { calls.push(`upsert:${batch.length}:${JSON.stringify(opts)}`); return { error: null }; } };
    return q;
  } } as unknown as SupabaseClient;
  const endpoint = supabaseClientEndpoint(client);
  const page = await endpoint.page({ after: id(0), limit: 10, status: "active" });
  assert.equal(page[0].created_at, "2026-09-01T00:00:00.500Z");
  await endpoint.upsert(page);
  assert.deepEqual(calls, ["from:learning_memories", "select:16", `gt:id:${id(0)}`, "eq:status:active", "from:learning_memories", 'upsert:1:{"onConflict":"id"}']);

  const requests: Array<{ url: string; auth: string; body: any }> = [];
  const http = createD1HttpDatabase({ accountId: "acc", databaseId: "db", apiToken: "token", fetch: async (url, init) => {
    requests.push({ url, auth: init.headers.Authorization, body: JSON.parse(init.body) });
    return { ok: true, status: 200, json: async () => ({ success: true, result: [{ results: [{ n: 1 }], meta: { changes: 2 } }] }) };
  } });
  assert.deepEqual(await http.prepare("select ?1 as n").bind(7).first(), { n: 1 });
  assert.equal((await http.prepare("delete from t where id = ?1").bind("a").run()).meta?.changes, 2);
  assert.equal((await http.batch([http.prepare("select 1"), http.prepare("select 2")])).length, 2);
  assert.equal(requests.length, 4);
  assert.deepEqual(requests[0], { url: "https://api.cloudflare.com/client/v4/accounts/acc/d1/database/db/query", auth: "Bearer token", body: { sql: "select ?1 as n", params: [7] } });
  const failing = createD1HttpDatabase({ accountId: "a", databaseId: "d", apiToken: "t", fetch: async () => ({ ok: false, status: 403, json: async () => ({ success: false }) }) });
  await assert.rejects(failing.prepare("select 1").all(), /d1_http_failed:403/);
});

test("命令行入口：没有 --confirm-online 就拒绝联网，三个脚本都一样", async () => {
  const run = promisify(execFile);
  for (const script of ["copy", "verify", "reverse"]) {
    await assert.rejects(
      run(process.execPath, ["--experimental-strip-types", "--no-warnings", `scripts/d1/${script}-learning-memories.ts`], { cwd: new URL("..", import.meta.url), env: { PATH: process.env.PATH } }),
      (error: any) => error.code !== 0 && /Refusing to connect/.test(String(error.stderr)),
      script,
    );
  }
});
