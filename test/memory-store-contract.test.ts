import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createD1MemoryStore, D1_MEMORY_SQL } from "../cloudflare/api/memory/d1Store.ts";
import { createSupabaseMemoryStore, type MemoryStore, type StoreResult } from "../cloudflare/api/memory/service.ts";
import type { MemoryEvidence } from "../shared/learningMemory.ts";
import { createTestD1 } from "./support-d1.ts";

// 同一套用例分别跑 PGlite（Supabase 版 SQL 函数 + createSupabaseMemoryStore）和 D1 版（createD1MemoryStore），
// 每个用例返回一份「去掉 id 与时间戳」的记录，两边必须完全一致。

const A = "00000000-0000-4000-8000-00000000000a";
const B = "00000000-0000-4000-8000-00000000000b";
const fp = (n: number) => n.toString(16).padStart(64, "0");
const day = 86_400_000;

type Backend = {
  name: string;
  store: MemoryStore;
  /** Move every tombstone of a user `days` into the past. */
  ageTombstones(userId: string, days: number): Promise<void>;
  purge(): Promise<number>;
  /** Raw rows of a user, normalised, for tombstone assertions. */
  rows(userId: string): Promise<Array<{ status: string; content: string | null; previous_content: string | null; evidence: string; fingerprint: string }>>;
  close(): Promise<void>;
};

/** Just enough of the supabase-js query builder for createSupabaseMemoryStore, executed on PGlite. */
function pgClient(db: PGlite): SupabaseClient {
  const rpc = async (name: string, params: Record<string, unknown>) => {
    const keys = Object.keys(params);
    const values = keys.map((key) => (key === "p_evidence" ? JSON.stringify(params[key]) : params[key]));
    try {
      const { rows } = await db.query<{ r: unknown }>(`select public.${name}(${keys.map((key, i) => `${key} => $${i + 1}`).join(", ")}) as r`, values);
      return { data: rows[0].r, error: null };
    } catch (error) { return { data: null, error }; }
  };
  const from = (table: string) => {
    if (table !== "learning_memories") throw new Error(`unexpected table ${table}`);
    const state: { kind: "select" | "update"; cols: string; set: Record<string, unknown>; where: Array<[string, unknown]>; ins: Array<[string, unknown[]]>; order?: string; single?: boolean; range?: [number, number] } =
      { kind: "select", cols: "*", set: {}, where: [], ins: [] };
    const run = async () => {
      const params: unknown[] = [];
      const ph = (value: unknown) => { params.push(value); return `$${params.length}`; };
      const where = [...state.where.map(([col, value]) => `${col} = ${ph(value)}`), ...state.ins.map(([col, values]) => `${col} = any(${ph(values)}::uuid[])`)].join(" and ");
      try {
        if (state.kind === "update") {
          const sets = Object.entries(state.set).map(([col, value]) => `${col} = ${ph(value)}`).join(", ");
          await db.query(`update public.learning_memories set ${sets} where ${where}`, params);
          return { data: null, error: null };
        }
        const { rows } = await db.query(`select ${state.cols} from public.learning_memories where ${where}${state.order ? ` order by ${state.order}` : ""}${state.range ? ` limit ${state.range[1] - state.range[0] + 1} offset ${state.range[0]}` : ""}`, params);
        return { data: state.single ? rows[0] ?? null : rows, error: null };
      } catch (error) { return { data: null, error }; }
    };
    const builder: any = {
      select: (cols: string) => { state.cols = cols; return builder; },
      update: (set: Record<string, unknown>) => { state.kind = "update"; state.set = set; return builder; },
      eq: (col: string, value: unknown) => { state.where.push([col, value]); return builder; },
      in: (col: string, values: unknown[]) => { state.ins.push([col, values]); return builder; },
      order: (col: string) => { state.order = `${col} asc, ctid asc`; return builder; },
      range: (from: number, to: number) => { state.range = [from, to]; return builder; },
      abortSignal: () => builder,
      maybeSingle: () => { state.single = true; return run(); },
      then: (resolve: (value: unknown) => unknown, reject: (reason: unknown) => unknown) => run().then(resolve, reject),
    };
    return builder;
  };
  return { rpc, from } as unknown as SupabaseClient;
}

async function postgresBackend(): Promise<Backend> {
  const db = new PGlite();
  await db.exec(`create role anon; create role authenticated; create role service_role bypassrls;
    create schema auth; create table auth.users(id uuid primary key);
    create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;`);
  await db.query("insert into auth.users values ($1),($2)", [A, B]);
  await db.exec(await readFile(new URL("../supabase_learning_memory.sql", import.meta.url), "utf8"));
  await db.exec("set role service_role");
  return {
    name: "supabase(PGlite)",
    store: createSupabaseMemoryStore(pgClient(db)),
    ageTombstones: async (userId, days) => { await db.query("update public.learning_memories set deleted_at = now() - ($2 || ' days')::interval where user_id = $1 and status = 'deleted'", [userId, String(days)]); },
    purge: async () => (await db.query<{ n: number }>("select public.learning_memory_purge_tombstones() as n")).rows[0].n,
    rows: async (userId) => (await db.query<any>("select status, content, previous_content, evidence::text as evidence, fingerprint from public.learning_memories where user_id = $1 order by fingerprint", [userId])).rows
      .map((row) => ({ ...row, evidence: JSON.stringify(JSON.parse(row.evidence)) })),
    close: () => db.close(),
  };
}

async function d1Backend(): Promise<Backend> {
  const d1 = createTestD1();
  const migration = await readFile(new URL("../d1/0001_learning_memories.sql", import.meta.url), "utf8");
  d1.sqlite.exec(migration);
  d1.sqlite.exec(migration); // 可重复执行
  const store = createD1MemoryStore(d1);
  return {
    name: "d1(node:sqlite)",
    store,
    ageTombstones: async (userId, days) => { d1.sqlite.prepare("update learning_memories set deleted_at = ? where user_id = ? and status = 'deleted'").run(new Date(Date.now() - days * day).toISOString(), userId); },
    purge: () => store.purgeTombstones(),
    rows: async (userId) => d1.sqlite.prepare("select status, content, previous_content, evidence, fingerprint from learning_memories where user_id = ? order by fingerprint").all(userId).map((row) => ({ ...row })) as never,
    close: async () => {},
  };
}

/** Drops ids and timestamps; keeps whether the nullable timestamps are set. */
function shape(result: StoreResult | unknown): unknown {
  const r = result as { ok: boolean; reason?: string; unchanged?: boolean; memory?: Record<string, any> };
  if (!r.ok) return { ok: false, reason: r.reason };
  const m = r.memory!;
  return {
    ok: true, ...(r.unchanged ? { unchanged: true } : {}),
    source: m.source, kind: m.kind, subject: m.subject, content: m.content, evidence: m.evidence, status: m.status,
    deleted_by: m.deleted_by, fingerprint: m.fingerprint, previous_content: m.previous_content, previous_fingerprint: m.previous_fingerprint,
    deleted: m.deleted_at != null, used: m.last_used_at != null,
  };
}
const listed = async (store: MemoryStore, user: string) =>
  (await store.listActive(user)).map((m) => ({ source: m.source, kind: m.kind, subject: m.subject, content: m.content, evidence: m.evidence, status: m.status, used: m.last_used_at != null }));
const mem = (source: "ai" | "user", content: string, fingerprint: string, extra: { subject?: "math" | null; evidence?: MemoryEvidence[]; kind?: "preference" | "goal" } = {}) =>
  ({ source, kind: extra.kind ?? "preference" as const, subject: extra.subject ?? null, content, fingerprint, evidence: extra.evidence ?? [] });
const idOf = (result: StoreResult): string => { assert.equal(result.ok, true, JSON.stringify(result)); return (result as { ok: true; memory: { id: string } }).memory.id; };

const cases: Array<[string, (b: Backend) => Promise<unknown>]> = [
  ["新增：重复、学生删除后 AI 不能记回、学生可重写、上限、跨用户互不影响", async ({ store }) => {
    const out: unknown[] = [];
    const first = await store.add(A, mem("ai", "喜欢先看图", fp(1), { subject: "math", evidence: [{ type: "entry", id: "e1", quote: "先看图" }] }), 50);
    out.push(shape(first));
    out.push(shape(await store.add(A, mem("user", "喜欢先看图。", fp(1)), 50))); // duplicate
    out.push(shape(await store.add(B, mem("ai", "喜欢先看图", fp(1)), 50))); // other account
    out.push(shape(await store.remove(A, idOf(first), "user")));
    out.push(shape(await store.add(A, mem("ai", "喜欢先看图", fp(1)), 50))); // forgotten
    out.push(shape(await store.add(A, mem("user", "喜欢先看图", fp(1)), 50))); // user may rewrite
    out.push(shape(await store.add(A, mem("ai", "第二条", fp(2)), 2)));
    out.push(shape(await store.add(A, mem("user", "第三条", fp(3)), 2))); // limit_reached
    out.push(shape(await store.add(A, mem("ai", "第三条", fp(3)), 0))); // limit 0
    out.push(shape(await store.add(A, mem("ai", "第三条", fp(3)), -5))); // negative limit
    out.push(await listed(store, A), await listed(store, B));
    assert.deepEqual(out.slice(0, 1).map((r) => (r as any).evidence), [[{ type: "entry", id: "e1", quote: "先看图" }]]);
    return out;
  }],
  ["降级超限：已有条数超过上限时不能新增，但仍能改、删", async ({ store }) => {
    const ids: string[] = [];
    for (let i = 0; i < 3; i += 1) ids.push(idOf(await store.add(A, mem("ai", `记忆${i}`, fp(10 + i)), 50)));
    const out: unknown[] = [];
    out.push(shape(await store.add(A, mem("user", "新的", fp(20)), 2)));
    out.push(shape(await store.update(A, ids[0], "ai", "记忆0改", fp(21))));
    out.push(shape(await store.remove(A, ids[1], "user")));
    out.push(shape(await store.add(A, mem("user", "新的", fp(20)), 2))); // 2 active == limit
    out.push(await listed(store, A));
    return out;
  }],
  ["修改与删除：AI 只能动自己记的；学生都能动；重复与防复活", async ({ store }) => {
    const mine = idOf(await store.add(A, mem("user", "不想用英文术语", fp(30)), 50));
    const ai = idOf(await store.add(A, mem("ai", "喜欢先看图", fp(31)), 50));
    const out: unknown[] = [];
    out.push(shape(await store.update(A, mine, "ai", "改掉", fp(32)))); // forbidden
    out.push(shape(await store.remove(A, mine, "ai"))); // forbidden
    out.push(shape(await store.update(A, ai, "ai", "喜欢先看图再看公式", fp(33)))); // previous_content kept
    out.push(shape(await store.update(A, ai, "ai", "喜欢先看图再看公式", fp(33)))); // unchanged
    out.push(shape(await store.update(A, mine, "user", "不要英文术语", fp(34))));
    const other = idOf(await store.add(A, mem("ai", "期中考试在 11 月", fp(35)), 50));
    out.push(shape(await store.update(A, other, "ai", "不要英文术语", fp(34)))); // duplicate
    // AI 不能把内容改成学生删除过的指纹；学生可以
    const gone = idOf(await store.add(A, mem("user", "要删的", fp(36)), 50));
    out.push(shape(await store.remove(A, gone, "user")));
    out.push(shape(await store.update(A, other, "ai", "要删的", fp(36)))); // forgotten
    out.push(shape(await store.update(A, other, "user", "要删的", fp(36)))); // ok for the student
    out.push(shape(await store.remove(A, ai, "user")));
    out.push(shape(await store.remove(A, ai, "user"))); // already deleted: not_found
    out.push(shape(await store.update(A, ai, "user", "x", fp(37)))); // deleted: not_found
    out.push(shape(await store.update(A, "00000000-0000-4000-8000-0000000000ff", "user", "x", fp(38)))); // unknown id
    out.push(await listed(store, A));
    return out;
  }],
  ["跨用户隔离：改、删、撤销、清除、touch 都碰不到别人的记录", async ({ store }) => {
    const mine = idOf(await store.add(A, mem("user", "A 的记录", fp(40)), 50));
    const out: unknown[] = [];
    out.push(shape(await store.update(B, mine, "user", "x", fp(41))));
    out.push(shape(await store.remove(B, mine, "user")));
    out.push(shape(await store.undo(B, mine, "add")));
    out.push(await store.activeEvidence(B, mine), await store.activeEvidence(A, mine));
    await store.touch(B, [mine], "2026-01-01T00:00:00.000Z");
    out.push(await listed(store, A));
    out.push(await store.clearAll(B));
    out.push(await listed(store, A), await listed(store, B));
    return out;
  }],
  ["撤销：新增、修改、删除三种，以及重复与无可撤销", async ({ store }) => {
    const out: unknown[] = [];
    const added = idOf(await store.add(A, mem("ai", "喜欢先看图", fp(50)), 50));
    out.push(shape(await store.undo(A, added, "add")));
    out.push(shape(await store.undo(A, added, "add"))); // already deleted
    out.push(shape(await store.add(A, mem("ai", "喜欢先看图", fp(50)), 50))); // forgotten after undo

    const kept = idOf(await store.add(A, mem("ai", "初二，人教版", fp(51)), 50));
    out.push(shape(await store.undo(A, kept, "update"))); // nothing_to_undo
    await store.update(A, kept, "ai", "初三，人教版", fp(52));
    out.push(shape(await store.undo(A, kept, "update")));
    out.push(shape(await store.undo(A, kept, "update"))); // nothing_to_undo

    out.push(shape(await store.remove(A, kept, "ai")));
    out.push(shape(await store.undo(A, kept, "forget")));
    out.push(shape(await store.remove(A, kept, "user")));
    out.push(shape(await store.undo(A, kept, "forget"))); // student deletions stay deleted
    out.push(shape(await store.undo(A, kept, "bogus" as never)));
    out.push(shape(await store.undo(A, "00000000-0000-4000-8000-0000000000ff", "bogus" as never))); // not_found wins

    // 撤销修改时，旧内容已被另一条有效记录占用 → duplicate
    const x = idOf(await store.add(A, mem("ai", "甲", fp(60)), 50));
    await store.update(A, x, "ai", "乙", fp(61));
    out.push(shape(await store.add(A, mem("user", "甲", fp(60)), 50)));
    out.push(shape(await store.undo(A, x, "update")));
    // 撤销 AI 删除时，同内容已被学生重新写 → duplicate
    const y = idOf(await store.add(A, mem("ai", "丙", fp(62)), 50));
    await store.remove(A, y, "ai");
    out.push(shape(await store.add(A, mem("user", "丙", fp(62)), 50)));
    out.push(shape(await store.undo(A, y, "forget")));
    out.push(await listed(store, A));
    return out;
  }],
  ["全部清除与墓碑清理：留指纹、30 天后清空内容、仍防复活", async (b) => {
    const { store } = b;
    const out: unknown[] = [];
    const withEvidence = idOf(await store.add(A, mem("ai", "一", fp(70), { evidence: [{ type: "card", id: "c1" }] }), 50));
    await store.add(A, mem("user", "二", fp(71)), 50);
    await store.add(B, mem("ai", "三", fp(72)), 50);
    await store.update(A, withEvidence, "ai", "一改", fp(73));
    out.push(await store.clearAll(A), await store.clearAll(A));
    out.push(await listed(store, A), await listed(store, B));
    out.push(shape(await store.add(A, mem("ai", "一", fp(70)), 50)));
    out.push(await b.purge()); // too fresh
    await b.ageTombstones(A, 29);
    out.push(await b.purge());
    await b.ageTombstones(A, 31);
    out.push(await b.purge(), await b.purge());
    out.push(await b.rows(A), await b.rows(B));
    out.push(shape(await store.add(A, mem("ai", "一", fp(70)), 50))); // still forgotten
    out.push(shape(await store.add(A, mem("user", "一", fp(70)), 50)));
    return out;
  }],
  ["touch：只更新自己的有效记录", async ({ store }) => {
    const a1 = idOf(await store.add(A, mem("ai", "一", fp(80)), 50));
    const a2 = idOf(await store.add(A, mem("ai", "二", fp(81)), 50));
    const gone = idOf(await store.add(A, mem("ai", "三", fp(82)), 50));
    const b1 = idOf(await store.add(B, mem("ai", "四", fp(83)), 50));
    await store.remove(A, gone, "user");
    await store.touch(A, [], "2026-01-01T00:00:00.000Z");
    await store.touch(A, [a1, gone, b1], "2026-01-01T00:00:00.000Z");
    const many = [a2];
    for (let i = 0; i < 120; i += 1) many.push(`00000000-0000-4000-8000-${i.toString(16).padStart(12, "0")}`);
    await store.touch(A, many, "2026-01-02T00:00:00.000Z"); // exceeds one statement's parameter budget on D1
    return [await listed(store, A), await listed(store, B)];
  }],
  ["分页读取：MCP 的 listPage（多取一条判断还有没有）与封禁导出的 exportPage", async ({ store }) => {
    const out: unknown[] = [];
    for (let i = 0; i < 5; i += 1) await store.add(A, mem("ai", `记忆${i}`, fp(100 + i), { subject: i < 3 ? "math" : null, evidence: i === 0 ? [{ type: "card", id: "c1" }] : [] }), 50);
    const gone = idOf(await store.add(A, mem("ai", "已删", fp(110)), 50));
    await store.remove(A, gone, "user");
    await store.add(B, mem("ai", "别人的", fp(111)), 50);
    // pages are ordered by id, which differs between the two backends, so compare sizes and the union
    const seen: string[] = [];
    const sizes: number[] = [];
    for (let offset = 0; offset < 10; offset += 2) {
      const page = await store.listPage(A, { offset, limit: 2 });
      sizes.push(page.length);
      seen.push(...page.slice(0, 2).map((row) => row.content as string));
      assert.ok(page.every((row) => row.status === "active"));
      if (page.length <= 2) break;
    }
    out.push(sizes, seen.sort());
    const math = await store.listPage(A, { subject: "math", offset: 0, limit: 10 });
    out.push(math.map((row) => row.content).sort(), math.map((row) => Object.keys(row).sort()));
    out.push(await store.listPage(A, { offset: 50, limit: 5 }), (await store.listPage(B, { offset: 0, limit: 5 })).map((row) => row.content));
    const exported = [...await store.exportPage(A, 0, 2), ...await store.exportPage(A, 2, 2), ...await store.exportPage(A, 4, 2)];
    out.push(exported.map((row) => ({ ...row, created_at: row.created_at != null, updated_at: row.updated_at != null })));
    out.push(await store.exportPage(A, 5, 50), await store.exportPage(B, 1, 50));
    return out;
  }],
  ["只读查询：证据只对有效记录可见，按创建顺序列出", async ({ store }) => {
    const ev: MemoryEvidence[] = [{ type: "conversation", id: "c9", messageId: "m1", quote: "原话" }];
    const first = idOf(await store.add(A, mem("ai", "先", fp(90), { evidence: ev }), 50));
    await store.add(A, mem("ai", "后", fp(91)), 50);
    const out: unknown[] = [await store.activeEvidence(A, first), await store.activeEvidence(A, "00000000-0000-4000-8000-0000000000ff")];
    await store.remove(A, first, "user");
    out.push(await store.activeEvidence(A, first), (await listed(store, A)).map((m) => m.content));
    return out;
  }],
];

for (const [name, run] of cases) {
  test(`记忆存储契约：${name}`, async () => {
    const outcomes: Array<{ name: string; value: unknown }> = [];
    for (const make of [postgresBackend, d1Backend]) {
      const backend = await make();
      try { outcomes.push({ name: backend.name, value: await run(backend) }); } finally { await backend.close(); }
    }
    assert.deepEqual(outcomes[1].value, outcomes[0].value, `${outcomes[1].name} differs from ${outcomes[0].name}`);
  });
}

test("记忆存储契约：关键结果与预期一致（防止两边一起错）", async () => {
  const b = await d1Backend();
  try {
    const first = await b.store.add(A, mem("ai", "喜欢先看图", fp(1)), 1);
    assert.equal(first.ok, true);
    assert.deepEqual(shape(await b.store.add(A, mem("ai", "另一条", fp(2)), 1)), { ok: false, reason: "limit_reached" });
    assert.deepEqual(shape(await b.store.add(A, mem("user", "喜欢先看图", fp(1)), 1)), { ok: false, reason: "duplicate" });
    await b.store.remove(A, idOf(first), "user");
    assert.deepEqual(shape(await b.store.add(A, mem("ai", "喜欢先看图", fp(1)), 5)), { ok: false, reason: "forgotten" });
    assert.equal((await b.store.add(A, mem("user", "喜欢先看图", fp(1)), 5)).ok, true);
  } finally { await b.close(); }
});

test("D1 表约束：与 Postgres 版同样拒绝不合法的行，有效指纹按用户唯一", async () => {
  const d1 = createTestD1();
  d1.sqlite.exec(await readFile(new URL("../d1/0001_learning_memories.sql", import.meta.url), "utf8"));
  const insert = (over: Record<string, unknown>) => {
    const row = { id: crypto.randomUUID(), user_id: A, source: "ai", kind: "other", subject: null, content: "x", evidence: "[]", status: "active", deleted_by: null, fingerprint: fp(1), deleted_at: null, ...over };
    d1.sqlite.prepare("insert into learning_memories (id,user_id,source,kind,subject,content,evidence,status,deleted_by,fingerprint,deleted_at) values (?,?,?,?,?,?,?,?,?,?,?)")
      .run(row.id as string, row.user_id as string, row.source as string, row.kind as string, row.subject as null, row.content as string, row.evidence as string, row.status as string, row.deleted_by as null, row.fingerprint as string, row.deleted_at as null);
  };
  insert({});
  assert.throws(() => insert({}), /UNIQUE/); // active fingerprint unique per user
  insert({ user_id: B }); // ...but not across users
  insert({ status: "deleted", deleted_by: "user", deleted_at: "2026-01-01T00:00:00.000Z" }); // tombstones may repeat
  insert({ status: "deleted", deleted_by: "ai", deleted_at: "2026-01-01T00:00:00.000Z", content: null, fingerprint: fp(2) });
  for (const [label, over] of Object.entries({
    source: { source: "bot", fingerprint: fp(3) }, kind: { kind: "x", fingerprint: fp(3) }, subject: { subject: "art", fingerprint: fp(3) },
    "fingerprint shape": { fingerprint: "ABC" }, "fingerprint hex": { fingerprint: "g".repeat(64) },
    "evidence not array": { evidence: "{}", fingerprint: fp(3) }, "evidence > 5": { evidence: "[1,2,3,4,5,6]", fingerprint: fp(3) },
    "active needs content": { content: null, fingerprint: fp(3) }, "content too long": { content: "长".repeat(201), fingerprint: fp(3) },
    "empty content": { content: "", fingerprint: fp(3) },
    "active with deleted_by": { deleted_by: "user", fingerprint: fp(3) },
    "deleted without deleted_at": { status: "deleted", deleted_by: "user", fingerprint: fp(3) },
  })) assert.throws(() => insert(over), /CHECK|constraint/i, label);
  insert({ content: "长".repeat(200), fingerprint: fp(4) }); // 200 characters is fine
});

test("D1 存储静态检查：每条 SQL 都带 user_id，且没有绕开 D1_MEMORY_SQL 的 prepare", async () => {
  const source = await readFile(new URL("../cloudflare/api/memory/d1Store.ts", import.meta.url), "utf8");
  const statements = Object.entries(D1_MEMORY_SQL).map(([name, value]) => [name, typeof value === "function" ? value(2) : value] as const);
  assert.ok(statements.length >= 12);
  for (const [name, text] of statements) assert.match(text, /\buser_id\b/, `${name} must be scoped by user_id`);
  // Every prepared statement comes from the table above.
  const prepares = source.match(/\.prepare\(([^)]*)\)/g) || [];
  assert.ok(prepares.length >= 1);
  for (const call of prepares) assert.match(call, /prepare\((text|D1_MEMORY_SQL\.\w+)\)/, call);
  // The `sql(...)` helper is only ever called with an entry of D1_MEMORY_SQL.
  for (const call of source.match(/\bsql\((?!text: string)[^,)]+/g) || []) assert.match(call, /^sql\(D1_MEMORY_SQL\./, call);
  // Runtime check too: nothing the store prepared lacks user_id.
  const d1 = createTestD1();
  d1.sqlite.exec(await readFile(new URL("../d1/0001_learning_memories.sql", import.meta.url), "utf8"));
  const store = createD1MemoryStore(d1);
  const id = idOf(await store.add(A, mem("ai", "一", fp(1)), 5));
  await store.update(A, id, "ai", "二", fp(2)); await store.undo(A, id, "update"); await store.remove(A, id, "ai");
  await store.undo(A, id, "forget"); await store.touch(A, [id], "2026-01-01T00:00:00.000Z");
  await store.listActive(A); await store.activeEvidence(A, id); await store.clearAll(A); await store.purgeTombstones();
  assert.ok(d1.statements.length > 10);
  for (const text of d1.statements) assert.match(text, /\buser_id\b/, text);
});
