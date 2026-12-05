import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import type { SupabaseClient } from "@supabase/supabase-js";
import { MemoryStoreError } from "../cloudflare/api/memory/service.ts";
import { learningMemoryStoreMode, selectMemoryStore } from "../cloudflare/api/memory/storeSelection.ts";
import { createTestD1 } from "./support-d1.ts";

const fp = (n: number) => n.toString(16).padStart(64, "0");
const input = { source: "user" as const, kind: "preference" as const, subject: null, content: "喜欢先看图", fingerprint: fp(1), evidence: [] };

/** A Supabase client that records which tables and rpc functions were touched. */
function fakeSupabase() {
  const calls: string[] = [];
  const chain: any = new Proxy(function () {}, {
    get: (_t, prop) => (prop === "then" ? (resolve: (v: unknown) => void) => resolve({ data: [], error: null }) : (...args: unknown[]) => { calls.push(String(prop) + ":" + String(args[0])); return chain; }),
  });
  return { client: { from: (t: string) => { calls.push(`from:${t}`); return chain; }, rpc: (name: string) => { calls.push(`rpc:${name}`); return Promise.resolve({ data: { ok: true, memory: {} }, error: null }); } } as unknown as SupabaseClient, calls };
}

test("存储选择：缺省、空值和无法识别的值都用 Supabase", () => {
  for (const value of [undefined, "", "supabase", "  SUPABASE ", "nonsense"]) assert.equal(learningMemoryStoreMode({ LEARNING_MEMORY_STORE: value }), "supabase", String(value));
  assert.equal(learningMemoryStoreMode({ LEARNING_MEMORY_STORE: "ReadOnly" }), "readonly");
  assert.equal(learningMemoryStoreMode({ LEARNING_MEMORY_STORE: "d1" }), "d1");
});

test("存储选择 supabase：走 Supabase 的函数，不碰 D1", async () => {
  const { client, calls } = fakeSupabase();
  const d1 = createTestD1();
  const store = selectMemoryStore({ STUDY_DB: d1 }, client);
  await store.add("u1", input, 5);
  assert.deepEqual(calls, ["rpc:learning_memory_add"]);
  assert.equal(d1.statements.length, 0);
});

test("存储选择 readonly：能读，所有写入抛出 MemoryStoreError（接口映射为 503），touch 静默跳过", async () => {
  const { client, calls } = fakeSupabase();
  const store = selectMemoryStore({ LEARNING_MEMORY_STORE: "readonly", STUDY_DB: createTestD1() }, client);
  assert.deepEqual(await store.listActive("u1"), []);
  assert.deepEqual(calls, ["from:learning_memories", "select:id,source,kind,subject,content,evidence,status,created_at,updated_at,last_used_at", "eq:user_id", "eq:status", "order:created_at"]);
  for (const write of [
    () => store.add("u1", input, 5), () => store.update("u1", "i", "user", "x", fp(2)),
    () => store.remove("u1", "i", "user"), () => store.undo("u1", "i", "add"), () => store.clearAll("u1"),
  ]) await assert.rejects(write, MemoryStoreError);
  await store.touch("u1", ["i"], "2026-01-01T00:00:00.000Z");
  assert.ok(!calls.includes("rpc:learning_memory_add"));
});

test("存储选择 d1：写入前先查账号是否可用，读写落在 D1", async () => {
  const { client, calls } = fakeSupabase();
  const d1 = createTestD1();
  d1.sqlite.exec(await readFile(new URL("../d1/0001_learning_memories.sql", import.meta.url), "utf8"));
  const checked: string[] = [];
  let banned = false;
  const store = selectMemoryStore({ LEARNING_MEMORY_STORE: "d1", STUDY_DB: d1 }, client, {
    assertActive: async (_c, userId) => { checked.push(userId); if (banned) throw new Error("account_banned"); },
  });
  const added = await store.add("u1", input, 5);
  assert.equal(added.ok, true);
  assert.deepEqual(checked, ["u1"]);
  assert.equal((await store.listActive("u1")).length, 1);
  banned = true;
  await assert.rejects(store.add("u1", { ...input, fingerprint: fp(2) }, 5), /account_banned/);
  assert.equal((await store.listActive("u1")).length, 1);
  // 注销自己的数据不被封禁状态拦住
  assert.equal(await store.clearAll("u1"), 1);
  assert.deepEqual(calls, [], "d1 mode must not touch Supabase for memory data");
});

test("存储选择 d1 但没有 STUDY_DB 绑定：记日志并退回只读，不写 Supabase", async () => {
  const { client, calls } = fakeSupabase();
  const logs: string[] = [];
  const store = selectMemoryStore({ LEARNING_MEMORY_STORE: "d1" }, client, { log: (message) => logs.push(message) });
  assert.deepEqual(logs, ["learning_memory_d1_unbound"]);
  await assert.rejects(store.add("u1", input, 5), MemoryStoreError);
  assert.ok(!calls.some((call) => call.startsWith("rpc:")));
});
