import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createD1MemoryStore } from "../cloudflare/api/memory/d1Store.ts";
import { selectMemoryStore } from "../cloudflare/api/memory/storeSelection.ts";
import { accountRestriction, deleteOwnedAccount, purgeBannedMemoriesD1 } from "../cloudflare/api/account-lifecycle.ts";
import { createAccountStatusHandler } from "../cloudflare/api/handlers/account-status.ts";
import { runCloudflareMaintenance } from "../cloudflare/api/jobs/scheduled.ts";
import { runAccountRetention } from "../cloudflare/compat/account-retention-scheduled.ts";
import { LearningStateService } from "../cloudflare/api/mcp/learningState.ts";
import type { CloudflareEnv } from "../cloudflare/api/types.ts";
import { createStudentPlanStore } from "../cloudflare/api/studentPlan/store.ts";
import { fenceStudyAccount } from "../cloudflare/api/studyDomain/lifecycle.ts";
import { createTestD1 } from "./support-d1.ts";

const fp = (n: number) => n.toString(16).padStart(64, "0");
const NOW = new Date("2026-10-18T00:00:00.000Z");
const mem = (content: string, n: number, extra: { subject?: "math" | null } = {}) =>
  ({ source: "user" as const, kind: "preference" as const, subject: extra.subject ?? null, content, fingerprint: fp(n), evidence: [] });

async function d1WithMemories() {
  const d1 = createTestD1();
  d1.sqlite.exec(await readFile(new URL("../d1/0001_learning_memories.sql", import.meta.url), "utf8"));
  const store = createD1MemoryStore(d1);
  for (const [user, n] of [["owner", 1], ["owner", 2], ["other", 3]] as const) await store.add(user, mem(`记忆${n}`, n), 50);
  await store.remove("owner", ((await store.listActive("owner"))[0]).id, "user"); // one tombstone
  const count = (user: string) => Number((d1.sqlite.prepare("select count(*) as n from learning_memories where user_id = ?").get(user) as { n: number }).n);
  return { d1, store, count };
}

/** A Supabase stand-in for deleteOwnedAccount: records the order of the steps. */
function deletionClient(calls: string[], options: { authFails?: boolean } = {}) {
  return {
    from: () => { const query: any = { select: () => query, eq: () => query, range: async () => ({ data: [], error: null }), maybeSingle: async () => ({ data: null, error: null }) }; return query; },
    rpc: async (name: string) => { calls.push(name); return { data: null, error: null }; },
    storage: { from: () => ({ list: async () => ({ data: [], error: null }) }) },
    auth: { admin: { deleteUser: async (owner: string) => { calls.push(`auth:${owner}`); return { error: options.authFails ? new Error("failed") : null }; } } },
  } as unknown as SupabaseClient;
}

for (const mode of [undefined, "readonly", "d1"]) {
  test(`注销账号（LEARNING_MEMORY_STORE=${mode ?? "未设置"}）：先清 D1 里该用户的全部记忆（含墓碑），再删 Auth，别人的不受影响`, async () => {
    const { d1, count } = await d1WithMemories();
    const calls: string[] = [];
    const wrapped = { ...d1, prepare: (sql: string) => { if (/^DELETE/.test(sql)) calls.push("d1-delete"); return d1.prepare(sql); } };
    await deleteOwnedAccount(deletionClient(calls), "owner", { STUDY_DB: wrapped, LEARNING_MEMORY_STORE: mode } as unknown as CloudflareEnv);
    assert.equal(count("owner"), 0);
    assert.equal(count("other"), 1);
    // Learning memories, the history-search index (docs/TEACHER_HISTORY_PLAN.md H2), then the three student plan tables
    // (profile, exams, tasks; S2), plus three S8 tables (missing before 0016) and three Notion tables (F22, missing before 0017 / 0018),
    // all before Auth deletion.
    assert.deepEqual(calls.filter((c) => c === "d1-delete" || c.startsWith("auth:")), [...Array(15).fill("d1-delete"), "auth:owner"]);
  });
}

test("注销账号：D1 删除失败时按现有流程返回 503 deletion_incomplete，不删 Auth，可重试", async () => {
  const { d1, count } = await d1WithMemories();
  const calls: string[] = [];
  let broken = true;
  const flaky = { ...d1, prepare: (sql: string) => { if (broken && /^DELETE/.test(sql)) throw new Error("d1 offline"); return d1.prepare(sql); } };
  const env = { STUDY_DB: flaky } as unknown as CloudflareEnv;
  await assert.rejects(deleteOwnedAccount(deletionClient(calls), "owner", env), (error: any) => error.statusCode === 503 && error.reason === "deletion_incomplete");
  assert.ok(!calls.some((c) => c.startsWith("auth:")));
  assert.equal(count("owner"), 2);
  broken = false;
  await deleteOwnedAccount(deletionClient(calls), "owner", env);
  assert.equal(count("owner"), 0);
  assert.ok(calls.includes("auth:owner"));
});

test("注销账号：没有 STUDY_DB 时和以前完全一样", async () => {
  const calls: string[] = [];
  await deleteOwnedAccount(deletionClient(calls), "owner", {} as CloudflareEnv);
  assert.equal(calls.at(-1), "auth:owner");
});

function restrictionClient(row: Record<string, unknown> | null) {
  const events: string[] = [];
  const client = {
    from: (table: string) => {
      events.push(`from:${table}`);
      if (table === "annotation_learning_marks") return { delete: () => ({ eq: async () => ({ data: null, error: null }) }) };
      const query: any = { select: () => query, eq: () => query, lte: () => query, order: () => query, limit: async () => ({ data: row ? [{ user_id: "owner", ...row }] : [], error: null }),
        range: async () => ({ data: [], error: null }), maybeSingle: async () => ({ data: row, error: null }) };
      return query;
    },
    rpc: async (name: string) => { events.push(`rpc:${name}`); return { data: name === "wrong_book_image_retention_due" ? [] : true, error: null }; },
    storage: { from: () => ({ list: async () => ({ data: [], error: null }), remove: async () => ({ data: [], error: null }) }) },
  } as unknown as SupabaseClient;
  return { client, events };
}
const dueBan = { banned: true, reason: "x", banned_at: "2026-06-01T00:00:00Z", delete_after: "2026-09-01T00:00:00Z", purged_at: null };

test("封禁清理规则：只有已到期、未清理的封禁账号才清 D1（规则同 purge_banned_learning_data）", async () => {
  for (const [label, row, expected] of [
    ["到期", dueBan, true],
    ["还没到期", { ...dueBan, delete_after: "2026-12-01T00:00:00Z" }, false],
    ["已经清理过", { ...dueBan, purged_at: "2026-09-02T00:00:00Z" }, false],
    ["清理之后又被封", { ...dueBan, purged_at: "2026-05-01T00:00:00Z" }, true],
    ["已解封", { ...dueBan, banned: false }, false],
    ["没有限制记录", null, false],
  ] as const) {
    const { d1, count } = await d1WithMemories();
    const { client } = restrictionClient(row as Record<string, unknown> | null);
    assert.equal(await purgeBannedMemoriesD1(client, d1, "owner", NOW), expected, label);
    assert.equal(count("owner"), expected ? 0 : 2, label);
    assert.equal(count("other"), 1, label);
  }
});

test("封禁清理：用户登录时发现到期，先清 D1 再调用 Supabase 的清理函数", async () => {
  const { d1, count } = await d1WithMemories();
  const { client, events } = restrictionClient(dueBan);
  const order: string[] = [];
  const watched = { ...d1, prepare: (sql: string) => { if (/^DELETE/.test(sql)) order.push("d1-delete"); return d1.prepare(sql); } };
  const spied = new Proxy(client, { get: (target, prop) => prop === "rpc" ? async (name: string, ...rest: unknown[]) => { order.push(`rpc:${name}`); return (target as any).rpc(name, ...rest); } : (target as any)[prop] });
  await accountRestriction(spied as SupabaseClient, "owner", undefined, undefined, watched);
  assert.equal(count("owner"), 0);
  assert.ok(order.indexOf("d1-delete") < order.indexOf("rpc:purge_banned_learning_data"), order.join(","));
  assert.ok(events.length > 0);
});

test("封禁清理：定时任务对每个到期账号先清 D1 再清 Supabase；D1 失败时跳过这个账号，不盖 purged_at，下一轮重试", async () => {
  const { d1, count } = await d1WithMemories();
  const { client, events } = restrictionClient(dueBan);
  let broken = true;
  const flaky = { ...d1, prepare: (sql: string) => { if (broken && /^DELETE/.test(sql)) throw new Error("d1 offline"); return d1.prepare(sql); } };
  const run = () => runAccountRetention({ client, now: () => NOW, removeImages: async () => {},
    purgeExtraData: (c: SupabaseClient, userId: string) => purgeBannedMemoriesD1(c, flaky, userId, NOW) });
  await run();
  assert.ok(!events.includes("rpc:purge_banned_learning_data"), "purged_at must not be stamped while D1 still holds the data");
  assert.equal(count("owner"), 2);
  broken = false;
  await run();
  assert.equal(count("owner"), 0);
  assert.ok(events.includes("rpc:purge_banned_learning_data"));
});

test("定时维护：STUDY_DB 存在时多一项墓碑清理（D1 里满 30 天的墓碑只留指纹）；没有绑定时不跑", async () => {
  const { d1 } = await d1WithMemories();
  const old = new Date(NOW.getTime() - 40 * 86_400_000).toISOString();
  d1.sqlite.prepare("update learning_memories set deleted_at = ? where status = 'deleted'").run(old);
  const offline = new Proxy({}, { get: () => () => { throw new Error("offline"); } }) as unknown as SupabaseClient;
  const withDb = await runCloudflareMaintenance({ STUDY_DB: d1 } as unknown as CloudflareEnv, { client: offline, now: NOW });
  assert.deepEqual(withDb.learningMemoryTombstones, { ok: true, result: 1 });
  assert.equal((d1.sqlite.prepare("select content from learning_memories where status = 'deleted'").get() as { content: string | null }).content, null);
  const without = await runCloudflareMaintenance({} as CloudflareEnv, { client: offline, now: NOW });
  assert.ok(!("learningMemoryTombstones" in without));
});

const request = (body: object) => new Request("https://example.invalid/api/account-status", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
const bannedRow = { banned: true, reason: "x", banned_at: "2026-09-08T00:00:00Z", delete_after: "2026-12-07T00:00:00Z", purged_at: null };

function recordingSupabase(rows: unknown[] | "error") {
  const calls: string[] = [];
  const client = {
    from: (table: string) => {
      calls.push(`from:${table}`);
      const query: any = { select: () => query, eq: () => query, order: () => query, range: async () => (rows === "error" ? { data: null, error: { message: "relation does not exist" } } : { data: rows, error: null }) };
      return query;
    },
  } as unknown as SupabaseClient;
  return { client, calls };
}

test("封禁账号导出学习记忆：三种模式各读各的库，Supabase 默认行为不变", async () => {
  const { d1, store } = await d1WithMemories();
  const send = async (env: Partial<CloudflareEnv>, client: SupabaseClient) => {
    const handler = createAccountStatusHandler({ getClient: () => client, requireIdentity: async () => ({ id: "owner" }) as any, readRestriction: async () => bannedRow });
    const response = await handler(request({ action: "exportMemories" }), env as CloudflareEnv);
    return { status: response.status, body: (await response.json()) as { records: Array<{ content: string; evidence: unknown }> } };
  };
  const supabaseRows = [{ source: "ai", kind: "goal", subject: null, content: "来自 Supabase", evidence: [], created_at: "x", updated_at: "x" }];
  // supabase (default): reads Supabase; a missing table still means "no memories"
  const a = recordingSupabase(supabaseRows);
  assert.deepEqual((await send({ STUDY_DB: d1 }, a.client)).body.records, supabaseRows);
  assert.deepEqual(a.calls, ["from:learning_memories"]);
  const missing = await send({}, recordingSupabase("error").client);
  assert.deepEqual([missing.status, missing.body.records], [200, []]);
  // readonly: still Supabase
  const r = recordingSupabase(supabaseRows);
  assert.deepEqual((await send({ LEARNING_MEMORY_STORE: "readonly", STUDY_DB: d1 }, r.client)).body.records, supabaseRows);
  // d1: D1 only (active rows, no tombstones), Supabase untouched
  const d = recordingSupabase([]);
  const out = await send({ LEARNING_MEMORY_STORE: "d1", STUDY_DB: d1 }, d.client);
  assert.deepEqual(d.calls, []);
  assert.deepEqual(out.body.records.map((row) => row.content), ["记忆2"]);
  assert.ok(out.body.records.every((row) => !("user_id" in row) && !("id" in row)));
  assert.equal((await store.listActive("other")).length, 1);
  // d1 read failure is an error, never an empty export
  const broken = { ...d1, prepare: () => { throw new Error("d1 offline"); } };
  assert.notEqual((await send({ LEARNING_MEMORY_STORE: "d1", STUDY_DB: broken as never }, d.client)).status, 200);
});

test("MCP list_memories：按 LEARNING_MEMORY_STORE 选存储；D1 下分页、按学科过滤、只给有效记录、读失败是 503 而不是空列表", async () => {
  const { d1, store } = await d1WithMemories();
  for (let i = 10; i < 14; i += 1) await store.add("owner", mem(`数学${i}`, i, { subject: "math" }), 50);
  const never = new Proxy({}, { get: () => () => { throw new Error("Supabase must not be touched"); } }) as unknown as SupabaseClient;
  const service = (memories = selectMemoryStore({ LEARNING_MEMORY_STORE: "d1", STUDY_DB: d1 }, never, { assertActive: async () => {} })) =>
    new LearningStateService(never, "owner", () => NOW, memories);
  const first: any = await service().call("list_memories", { limit: 3 });
  assert.equal(first.items.length, 3);
  assert.equal(first.nextOffset, 3);
  const second: any = await service().call("list_memories", { limit: 3, offset: first.nextOffset });
  assert.equal(second.nextOffset, null);
  const ids = [...first.items, ...second.items].map((item: any) => item.id);
  assert.equal(new Set(ids).size, ids.length);
  assert.equal(ids.length, 5); // 6 rows written, 1 deleted
  const math: any = await service().call("list_memories", { subject: "math" });
  assert.equal(math.items.length, 4);
  assert.ok(math.items.every((item: any) => item.subject === "math" && !("user_id" in item) && !("fingerprint" in item)));
  const broken = { ...d1, prepare: () => { throw new Error("d1 offline"); } };
  await assert.rejects(service(selectMemoryStore({ LEARNING_MEMORY_STORE: "d1", STUDY_DB: broken as never }, never)).call("list_memories", {}), (e: any) => e.reason === "learning_state_unavailable");
});

test("MCP list_memories：supabase 与 readonly 读 Supabase，不碰 D1", async () => {
  for (const mode of [undefined, "readonly"]) {
    const d1 = createTestD1();
    const rows = [{ id: "m1", source: "user", kind: "goal", subject: null, content: "来自 Supabase", status: "active", updated_at: "2026-01-01T00:00:00Z" }];
    const calls: string[] = [];
    const client = { from: (table: string) => { calls.push(table); const q: any = { select: () => q, eq: () => q, order: () => q, range: () => q, abortSignal: async () => ({ data: rows, error: null }) }; return q; } } as unknown as SupabaseClient;
    const out: any = await new LearningStateService(client, "owner", () => NOW, selectMemoryStore({ LEARNING_MEMORY_STORE: mode, STUDY_DB: d1 }, client)).call("list_memories", {});
    assert.deepEqual(out.items.map((item: any) => item.content), ["来自 Supabase"]);
    assert.deepEqual(calls, ["learning_memories"]);
    assert.equal(d1.statements.length, 0);
  }
});

// 学习档案、考试、任务（d1/0015，docs/STUDENT_ECOSYSTEM_PLAN.md S2）：注销和封禁清理一并删除。
const PLAN_MIGRATIONS = ["0001_learning_memories", "0002_study_records", "0003_notebook_study_settings", "0004_study_conversations", "0005_study_mcp",
  "0006_notebook_materials", "0007_notebook_material_recognition", "0008_study_domain_lifecycle", "0010_conversation_text_index",
  "0011_conversation_text_index_folded", "0012_history_account_fence", "0013_learning_memory_account_fence", "0015_student_plan"];

async function d1WithPlan() {
  const d1 = createTestD1();
  for (const name of PLAN_MIGRATIONS) d1.sqlite.exec(await readFile(new URL(`../d1/${name}.sql`, import.meta.url), "utf8"));
  const store = createStudentPlanStore(d1, { now: () => NOW });
  for (const user of ["owner", "other"]) {
    await store.saveProfile(user, { goal: `目标 of ${user}` }, "user", null);
    await store.addExam(user, { title: "期中考试", examDate: "2026-11-05" }, "user");
    await store.addTasks(user, [{ kind: "study", title: "复习第五章", dueDate: "2026-10-25" }, { kind: "reminder", title: "带尺子", dueDate: "2026-10-26" }], "ai");
  }
  const count = (table: string, user: string) => Number((d1.sqlite.prepare(`select count(*) as n from ${table} where user_id = ?`).get(user) as { n: number }).n);
  return { d1, count };
}

test("注销账号：学习档案、考试、任务一并清掉（别人的不受影响），之后才删 Auth", async () => {
  const { d1, count } = await d1WithPlan();
  const calls: string[] = [];
  const watched = { ...d1, prepare: (sql: string) => { if (/^DELETE FROM (student_profile|study_exams|study_tasks)/.test(sql)) calls.push(`plan:${sql.split(" ")[2]}`); return d1.prepare(sql); } };
  await deleteOwnedAccount(deletionClient(calls), "owner", { STUDY_DB: watched } as unknown as CloudflareEnv);
  assert.deepEqual(["student_profile", "study_exams", "study_tasks"].map((table) => count(table, "owner")), [0, 0, 0]);
  assert.deepEqual(["student_profile", "study_exams", "study_tasks"].map((table) => count(table, "other")), [1, 1, 2]);
  assert.deepEqual(calls.filter((c) => c.startsWith("plan:") || c.startsWith("auth:")),
    ["plan:student_profile", "plan:study_exams", "plan:study_tasks", "auth:owner"]);
});

test("注销账号：学习计划表删除失败时返回 503 deletion_incomplete，不删 Auth，可重试", async () => {
  const { d1, count } = await d1WithPlan();
  const calls: string[] = [];
  let broken = true;
  const flaky = { ...d1, prepare: (sql: string) => { if (broken && /^DELETE FROM study_exams/.test(sql)) throw new Error("d1 offline"); return d1.prepare(sql); } };
  const env = { STUDY_DB: flaky } as unknown as CloudflareEnv;
  await assert.rejects(deleteOwnedAccount(deletionClient(calls), "owner", env), (error: any) => error.statusCode === 503 && error.reason === "deletion_incomplete");
  assert.ok(!calls.some((c) => c.startsWith("auth:")));
  broken = false;
  await deleteOwnedAccount(deletionClient(calls), "owner", env);
  assert.equal(count("study_exams", "owner") + count("study_tasks", "owner") + count("student_profile", "owner"), 0);
  assert.ok(calls.includes("auth:owner"));
});

test("封禁清理：围栏库里按表是否存在一并清掉学习档案、考试、任务；表还没建好时照常清理", async () => {
  const { d1, count } = await d1WithPlan();
  await fenceStudyAccount(d1, "owner", "banned", dueBan.banned_at);
  assert.equal(await purgeBannedMemoriesD1(restrictionClient(dueBan).client, d1, "owner", NOW, dueBan.banned_at), true);
  assert.deepEqual(["student_profile", "study_exams", "study_tasks"].map((table) => count(table, "owner")), [0, 0, 0]);
  assert.deepEqual(["student_profile", "study_exams", "study_tasks"].map((table) => count(table, "other")), [1, 1, 2]);

  // A database that has the fence tables but not d1/0015 yet (or only some of its tables).
  const older = createTestD1();
  for (const name of PLAN_MIGRATIONS.slice(0, -1)) older.sqlite.exec(await readFile(new URL(`../d1/${name}.sql`, import.meta.url), "utf8"));
  older.sqlite.exec("CREATE TABLE study_exams (user_id TEXT NOT NULL, id TEXT NOT NULL); INSERT INTO study_exams VALUES ('owner', 'e1'), ('other', 'e2')");
  await fenceStudyAccount(older, "owner", "banned", dueBan.banned_at);
  assert.equal(await purgeBannedMemoriesD1(restrictionClient(dueBan).client, older, "owner", NOW, dueBan.banned_at), true);
  assert.deepEqual((older.sqlite.prepare("select user_id from study_exams").all() as Array<{ user_id: string }>).map((row) => row.user_id), ["other"]);
});

test("封禁清理：没有围栏表的旧部署也会清学习计划，缺表则跳过", async () => {
  const { d1, count } = await d1WithMemories();
  d1.sqlite.exec("CREATE TABLE student_profile (user_id TEXT PRIMARY KEY); INSERT INTO student_profile VALUES ('owner'), ('other')");
  assert.equal(await purgeBannedMemoriesD1(restrictionClient(dueBan).client, d1, "owner", NOW), true);
  assert.equal(count("owner"), 0);
  assert.deepEqual((d1.sqlite.prepare("select user_id from student_profile").all() as Array<{ user_id: string }>).map((row) => row.user_id), ["other"]);
});

test("注销账号：0016记忆整理游标、个人用量、接受或拒绝提议都在Auth之前清除，别人的与全站用量保留", async () => {
  const { reviewSetup, REVIEW_OWNER } = await import("./support-memory-review.ts");
  const { db } = await reviewSetup();
  for (const owner of [REVIEW_OWNER, "other"]) {
    db.sqlite.prepare("INSERT INTO memory_review_cursor(user_id,conversation_id,response) VALUES(?, 'conv', '{}')").run(owner);
    db.sqlite.prepare("INSERT INTO memory_review_user_usage(user_id,day,requests) VALUES(?, '2026-10-30', 1)").run(owner);
    for (const status of ["pending", "accepted", "rejected"]) db.sqlite.prepare("INSERT INTO learning_proposals(user_id,id,fingerprint,content,reason,evidence,status,created_at) VALUES(?,?,?,'method','reason','[]',?,'2026-10-30')").run(owner, status, status, status);
  }
  db.sqlite.exec("INSERT INTO free_model_usage(day,purpose,requests) VALUES('2026-10-30','memory_review',2)");
  const calls: string[] = [];
  await deleteOwnedAccount(deletionClient(calls), REVIEW_OWNER, { STUDY_DB: db });
  for (const table of ["memory_review_cursor", "memory_review_user_usage", "learning_proposals"]) {
    assert.equal((db.sqlite.prepare(`SELECT count(*) n FROM ${table} WHERE user_id=?`).get(REVIEW_OWNER) as any).n, 0);
    assert.ok((db.sqlite.prepare(`SELECT count(*) n FROM ${table} WHERE user_id='other'`).get() as any).n > 0);
  }
  assert.equal((db.sqlite.prepare("SELECT requests FROM free_model_usage").get() as any).requests, 2);
  assert.equal(calls.at(-1), `auth:${REVIEW_OWNER}`);
});
