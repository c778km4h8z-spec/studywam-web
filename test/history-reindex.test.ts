import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createTestD1 } from "./support-d1.ts";
import { indexableConversation, indexConversation, searchHistory } from "../cloudflare/api/history/index.ts";
import { runHistoryReindex, conversationDeletionKey } from "../cloudflare/api/history/reindex.ts";
import { createConversationHandler } from "../cloudflare/api/handlers/conversations.ts";
import { consumeAsyncJobMessage, validMessage } from "../cloudflare/api/jobs/consumer.ts";
import { contentHash, conversationOperationId, stableJson } from "../shared/conversationCloud.ts";
import type { ConversationRow, ConversationStore } from "../cloudflare/api/studyDomain/conversations.ts";

// 历史搜索索引补建（docs/DSBOT_026_ADOPTION_PLAN.md R2）：索引写失败 → 投任务 → 消费者按存储里的当前对话重建。

const A = "11111111-1111-4111-8111-111111111111";
const B = "22222222-2222-4222-8222-222222222222";

async function db() {
  const d1 = createTestD1();
  for (const file of ["0010_conversation_text_index.sql", "0011_conversation_text_index_folded.sql"]) {
    d1.sqlite.exec(await readFile(new URL(`../d1/${file}`, import.meta.url), "utf8"));
  }
  d1.sqlite.exec("CREATE TABLE study_domain_account_fences (user_id TEXT PRIMARY KEY, reason TEXT)");
  return d1;
}

function bucket() {
  const objects = new Map<string, any>();
  const r2: any = {
    objects,
    put: async (key: string, bytes: Uint8Array, metadata: any) => { objects.set(key, { bytes: new Uint8Array(bytes), ...metadata }); return { key }; },
    head: async (key: string) => { const obj = objects.get(key); return obj ? { size: obj.bytes.length, ...obj } : null; },
    get: async (key: string) => { const obj = objects.get(key); return obj ? { ...obj, body: new Blob([obj.bytes]).stream() } : null; },
  };
  return r2;
}

const documentOf = (id: string, text: string) => ({ schemaVersion: 1, imageMode: "text", assets: [], session: { id, historyType: "solve", subject: "math", problem: text,
  createdAt: "2026-10-01T00:00:00.000Z", updatedAt: "2026-10-01T00:00:00.000Z",
  messages: [{ id: "u1", role: "user", displayText: text }, { id: "a1", role: "assistant", displayText: `${text} 的解答` }] } });

/** A fake of the saved-conversation catalog: put() commits a revision, get() reads it back. */
function harness(options: { queue?: "ok" | "throws" | "none"; failIndexOnce?: boolean } = {}) {
  const r2 = bucket();
  const rows = new Map<string, ConversationRow>();
  const sent: any[] = [];
  const store: ConversationStore = {
    list: async () => [], placement: async () => null, searchMetadata: async () => null, commit: async () => { throw new Error("unused"); },
    get: async (userId, id) => rows.get(`${userId}/${id}`) ?? null,
  };
  const client: any = { from: () => ({ select() { return this; }, eq() { return this; }, maybeSingle: async () => ({ data: null, error: null }) }),
    rpc: async (_name: string, p: any) => {
      const revision = p.p_expected_revision + 1;
      rows.set(`${p.p_user_id}/${p.p_conversation_id}`, { user_id: p.p_user_id, conversation_id: p.p_conversation_id, revision, content_hash: p.p_content_hash,
        object_key: p.p_object_key, image_mode: "text", updated_at: "2026-10-01T00:00:00.000Z" });
      return { data: { ok: true, revision, contentHash: p.p_content_hash }, error: null };
    } };
  return { r2, rows, sent, store, client, options,
    async env(extra: Record<string, unknown> = {}) {
      const d1 = await db();
      let failures = options.failIndexOnce ? 1 : 0;
      const flaky = options.failIndexOnce ? { ...d1, sqlite: d1.sqlite, prepare: d1.prepare, batch: async (list: any) => { if (failures-- > 0) throw new Error("d1_unavailable"); return d1.batch(list); } } : d1;
      const queue = options.queue === "none" ? undefined
        : { send: async (message: any) => { if (options.queue === "throws") throw new Error("queue_down"); sent.push(message); } };
      return { d1, env: { R2_CONVERSATIONS: r2, STUDY_DB: flaky, HISTORY_SEARCH_ENABLED: "true", ...(queue ? { STUDY_JOBS: queue } : {}), ...extra } as any };
    },
    async put(env: any, userId: string, id: string, text: string, expectedRevision = 0) {
      const handler = createConversationHandler({ getClient: () => client, requireUser: async () => ({ id: userId } as any), access: async () => ({ writable: true, images: false }) });
      const document = documentOf(id, text);
      const hash = await contentHash(stableJson(document));
      const response = await handler(new Request("https://app.test/api/conversations", { method: "POST", body: JSON.stringify({
        action: "put", conversationId: id, expectedRevision, operationId: await conversationOperationId(id, expectedRevision, hash), document }) }), env);
      return response.status;
    },
  };
}

const count = (d1: any, userId: string, id: string) => Number(d1.sqlite.prepare("select count(*) n from conversation_text_index where user_id=? and conversation_id=?").get(userId, id).n);
const job = (userId: string, conversationId: string, revision: number) => ({ family: "history_reindex" as const, userId, conversationId, revision });
const quiet = async <T>(run: () => Promise<T>): Promise<T> => { const warn = console.warn; console.warn = () => {}; try { return await run(); } finally { console.warn = warn; } };

test("a failed index write queues a rebuild carrying only identifiers; the save still succeeds", async () => {
  const h = harness({ failIndexOnce: true });
  const { env } = await h.env();
  assert.equal(await quiet(() => h.put(env, A, "c1", "平方差公式")), 200);
  assert.deepEqual(h.sent, [{ family: "history_reindex", userId: A, conversationId: "c1", revision: 1 }]);
  assert.equal(validMessage(h.sent[0]), true);
});

test("a queued rebuild restores the search rows from the stored conversation", async () => {
  const h = harness({ failIndexOnce: true });
  const { env, d1 } = await h.env();
  await quiet(() => h.put(env, A, "c1", "平方差公式"));
  assert.equal((await searchHistory(d1, A, "平方差")).length, 0, "the index write failed");
  const calls: string[] = [];
  await consumeAsyncJobMessage({ body: h.sent[0], ack: () => calls.push("ack"), retry: () => calls.push("retry") },
    { ...env, __store: h.store }, { run: async (message, e) => { assert.equal(await runHistoryReindex(e, message as any, { store: h.store }), "indexed"); return { statusCode: 200 }; } });
  assert.deepEqual(calls, ["ack"]);
  assert.deepEqual((await searchHistory(d1, A, "平方差")).map(hit => hit.title), ["平方差公式"]);
  // Running it again finds the same revision indexed and does nothing.
  assert.equal(await runHistoryReindex(env, h.sent[0], { store: h.store }), "skipped_current");
});

test("a deleted conversation is not revived by a late rebuild", async () => {
  const h = harness({ failIndexOnce: true });
  const { env, d1 } = await h.env();
  await quiet(() => h.put(env, A, "c1", "平方差公式"));
  await env.R2_CONVERSATIONS.put(conversationDeletionKey(A, "c1"), new Uint8Array([1]), { customMetadata: {} });
  assert.equal(await runHistoryReindex(env, h.sent[0], { store: h.store }), "dropped_deleted");
  assert.equal(count(d1, A, "c1"), 0);
});

test("a fenced (banned or deleting) account is not rebuilt", async () => {
  const h = harness({ failIndexOnce: true });
  const { env, d1 } = await h.env();
  await quiet(() => h.put(env, A, "c1", "平方差公式"));
  d1.sqlite.prepare("insert into study_domain_account_fences(user_id, reason) values (?, 'banned')").run(A);
  assert.equal(await runHistoryReindex(env, h.sent[0], { store: h.store }), "dropped_fenced");
  assert.equal(count(d1, A, "c1"), 0);
});

test("an old job never overwrites a newer revision, and a newer stored revision wins over the job's", async () => {
  const h = harness({ failIndexOnce: true });
  const { env, d1 } = await h.env();
  await quiet(() => h.put(env, A, "c1", "旧版本内容"));
  assert.equal(await h.put(env, A, "c1", "新版本内容", 1), 200); // second sync indexes revision 2 directly
  assert.equal(h.rows.get(`${A}/c1`)!.revision, 2);
  assert.equal(await runHistoryReindex(env, h.sent[0], { store: h.store }), "skipped_current");
  assert.equal((await searchHistory(d1, A, "旧版本")).length, 0);
  assert.equal((await searchHistory(d1, A, "新版本")).length, 1);
  // Index empty but the job is older than the stored row: the stored (current) conversation is indexed.
  d1.sqlite.exec("delete from conversation_text_index");
  assert.equal(await runHistoryReindex(env, h.sent[0], { store: h.store }), "indexed");
  assert.equal((await searchHistory(d1, A, "旧版本")).length, 0);
  assert.equal((await searchHistory(d1, A, "新版本")).length, 1);
  assert.equal(Number(d1.sqlite.prepare("select max(revision) r from conversation_text_index").get()!.r), 2);
});

test("another account's rows and conversations are untouched, and a foreign object is refused", async () => {
  const h = harness({ failIndexOnce: true });
  const { env, d1 } = await h.env();
  await indexConversation(d1, B, "c1", 5, indexableConversation(documentOf("c1", "他人内容"))!);
  await quiet(() => h.put(env, A, "c1", "我的内容"));
  assert.equal(await runHistoryReindex(env, h.sent[0], { store: h.store }), "indexed");
  assert.equal((await searchHistory(d1, B, "我的内容")).length, 0);
  assert.equal((await searchHistory(d1, B, "他人内容")).length, 1);
  assert.equal((await searchHistory(d1, A, "他人内容")).length, 0);
  // A forged job naming A with B's object key must not be read.
  h.rows.set(`${A}/c2`, { ...h.rows.get(`${A}/c1`)!, conversation_id: "c2", object_key: `${B}/documents/x.json`, revision: 1 });
  await assert.rejects(runHistoryReindex(env, job(A, "c2", 1), { store: h.store }), /foreign/);
});

test("when the queue is unavailable the save still succeeds", async () => {
  for (const queue of ["throws", "none"] as const) {
    const h = harness({ queue, failIndexOnce: true });
    const { env } = await h.env();
    assert.equal(await quiet(() => h.put(env, A, "c1", "平方差公式")), 200, queue);
    assert.deepEqual(h.sent, []);
  }
});

test("rebuild failures are left to the queue's retry; missing conversations and a disabled switch are dropped", async () => {
  const h = harness({ failIndexOnce: true });
  const { env } = await h.env();
  await quiet(() => h.put(env, A, "c1", "平方差公式"));
  const calls: string[] = [];
  await consumeAsyncJobMessage({ body: h.sent[0], ack: () => calls.push("ack"), retry: () => calls.push("retry") }, env,
    { run: async () => { throw new Error("transient"); } });
  assert.deepEqual(calls, ["retry"]);
  assert.equal(await runHistoryReindex(env, job(A, "nope", 1), { store: h.store }), "dropped_missing");
  assert.equal(await runHistoryReindex({ ...env, HISTORY_SEARCH_ENABLED: "false" }, h.sent[0], { store: h.store }), "disabled");
  for (const bad of [{ family: "history_reindex", userId: "x", conversationId: "c", revision: 1 }, { ...h.sent[0], text: "leak" }, { ...h.sent[0], revision: -1 }]) {
    assert.equal(validMessage(bad), false);
  }
});
