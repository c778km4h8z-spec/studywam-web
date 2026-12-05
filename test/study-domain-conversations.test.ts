import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createSupabaseBackupStore, pushRecords } from "../cloudflare/api/backup/store.ts";
import { createD1BackupStore } from "../cloudflare/api/backup/d1Store.ts";
import type { BackupStore } from "../cloudflare/api/backup/types.ts";
import { createD1ConversationStore, createSupabaseConversationStore, D1_CONVERSATION_SQL, selectConversationStore,
  type ConversationCommit, type ConversationStore } from "../cloudflare/api/studyDomain/conversations.ts";
import { createTestD1 } from "./support-d1.ts";
import { createConversationHandler } from "../cloudflare/api/handlers/conversations.ts";
import { syncOneConversation, type ConversationSyncDependencies } from "../src/cloud/conversationSync.ts";
import type { ConversationSyncRecord } from "../src/cloud/conversationStorage.ts";
import { pgClient, postgresStudyDb } from "./support-study-domain.ts";

// 完整对话目录：同一组提交分别跑 PGlite（commit_study_conversation 及书本 / 搜索元数据两个包装函数）和 D1 版，
// 回执、目录行、placement、搜索元数据必须一致（docs/D1_STUDY_RECORDS_DESIGN_2026-10-18.md §2，PR 2b-2）。

const A = "11111111-1111-4111-8111-111111111111";
const B = "22222222-2222-4222-8222-222222222222";
const now = () => new Date("2026-10-19T12:00:00.000Z");
const PG_FILES = ["cloud_backup", "notebooks", "cloud_backup_cas", "conversations", "notebook_study", "conversation_search_metadata"];
const hex = (n: number) => n.toString(16).padStart(64, "0");

type Backend = { backup: BackupStore; conversations: ConversationStore; close(): Promise<void> };

async function postgresBackend(): Promise<Backend> {
  const db = await postgresStudyDb([A, B], PG_FILES);
  const client = pgClient(db);
  return { backup: createSupabaseBackupStore(client), conversations: createSupabaseConversationStore(client), close: () => db.close() };
}

async function d1Backend(): Promise<Backend> {
  const d1 = createTestD1();
  for (const file of ["0002_study_records.sql", "0003_notebook_study_settings.sql", "0004_study_conversations.sql"]) {
    d1.sqlite.exec(await readFile(new URL(`../d1/${file}`, import.meta.url), "utf8"));
  }
  return { backup: createD1BackupStore(d1), conversations: createD1ConversationStore(d1), close: async () => d1.sqlite.close() };
}

/** Fixture pushes must store every record; a rejected fixture would make the scenario pass vacuously. */
async function pushOk(store: BackupStore, userId: string, body: { records: unknown[] }, clock: () => Date) {
  const result = await pushRecords(store, userId, body, clock);
  assert.deepEqual(result.failed, []);
  return result;
}

function contract(name: string, scenario: (backend: Backend) => Promise<unknown>) {
  test(`contract: ${name}`, async () => {
    const results: unknown[] = [];
    for (const make of [postgresBackend, d1Backend]) {
      const backend = await make();
      try { results.push(await scenario(backend)); } finally { await backend.close(); }
    }
    assert.deepEqual(results[1], results[0]);
  });
}

const commit = (id: string, expectedRevision: number, n: number, extra: Partial<ConversationCommit> = {}, userId = A): ConversationCommit => ({
  userId, conversationId: id, expectedRevision, operationId: hex(1000 + n), contentHash: hex(n),
  objectKey: `${userId}/documents/${hex(n)}.json`, imageMode: "text", mode: "plain", ...extra,
});
/** A receipt or the error a failing commit raises (both stores answer 503 feature_storage_unavailable). */
const attempt = async (store: ConversationStore, input: ConversationCommit) => {
  try { return await store.commit(input); } catch (error: any) { return { error: error.statusCode ?? error.status, reason: error.reason }; }
};
const state = async (store: ConversationStore, id: string, userId = A) => {
  const row = await store.get(userId, id);
  const placement = await store.placement(userId, id);
  const search = await store.searchMetadata(userId, id);
  return {
    row: row && { conversation_id: row.conversation_id, revision: Number(row.revision), content_hash: row.content_hash, object_key: row.object_key, image_mode: row.image_mode },
    placement: placement && { ...placement, revision: Number(placement.revision) },
    search: search && { revision: Number(search.revision), metadata: search.metadata },
  };
};
const book = (id: string, deletedAt: string | null = null) => ({ recordType: "notebook", localId: id, updatedAt: "2026-10-10T00:00:00.000Z",
  createdAt: "2026-10-01T00:00:00.000Z", ...(deletedAt ? { deletedAt } : {}), payload: { id, name: id, cover: "blue", sortOrder: 0, sections: [], createdAt: "2026-10-01T00:00:00.000Z", updatedAt: "2026-10-10T00:00:00.000Z" } });

contract("pointer CAS, idempotent receipts, conflicts and invalid commits", async ({ conversations }) => {
  const results = [
    await attempt(conversations, commit("c1", 0, 1)),
    await attempt(conversations, commit("c1", 0, 1)), // same operation: replay
    await attempt(conversations, { ...commit("c1", 0, 1), contentHash: hex(2), objectKey: `${A}/documents/${hex(2)}.json` }), // reused id, other bytes
    await attempt(conversations, commit("c1", 0, 3)), // stale expected revision
    await attempt(conversations, commit("c1", 1, 4, { imageMode: "full" })),
    await attempt(conversations, commit("c1", 5, 5)), // ahead of the server
    await attempt(conversations, { ...commit("c2", 0, 6), objectKey: `${B}/documents/${hex(6)}.json` }), // foreign key path
    await attempt(conversations, { ...commit("c2", 0, 7), imageMode: "gif" }),
    await attempt(conversations, { ...commit("c2", 0, 8), operationId: "not-hex" }),
    await attempt(conversations, commit("c1", 0, 9, {}, B)), // another account, same id
  ];
  return { results, c1: await state(conversations, "c1"), c2: await state(conversations, "c2"), other: await state(conversations, "c1", B) };
});

contract("list: newest first, teammate documents only in their own listing, offsets", async ({ conversations }) => {
  // D1 stamps commits with the Worker clock (milliseconds); space them so the order is by time, not by id tie-break.
  const tick = () => new Promise((resolve) => setTimeout(resolve, 3));
  for (const [i, id] of ["a", "tm:roster", "b", "tm:seg-1", "c"].entries()) { await conversations.commit(commit(id, 0, 20 + i)); await tick(); }
  await conversations.commit(commit("a", 1, 30)); // a becomes the newest
  const ids = async (teammates: boolean, offset: number, limit: number) =>
    (await conversations.list(A, { teammates, offset, limit })).map((row) => [row.conversation_id, Number(row.revision)]);
  return { normal: await ids(false, 0, 10), page: await ids(false, 1, 1), teammates: await ids(true, 0, 10), otherAccount: await conversations.list(B, { teammates: false, offset: 0, limit: 10 }) };
});

contract("notebook placement commits with the pointer, checks the notebook and never moves on a replay", async ({ backup, conversations }) => {
  await pushOk(backup, A, { records: [book("book-1"), book("book-2"), book("gone", "2026-10-11T00:00:00.000Z")] }, now);
  const placement = (n: number, expected: number, value: Record<string, unknown>) => commit("p1", expected, n, { mode: "placement", placement: value });
  const steps = [
    await attempt(conversations, placement(1, 0, { notebookId: "book-1", studyMode: "learn" })),
    await state(conversations, "p1"),
    await attempt(conversations, placement(2, 1, { studyMode: "review" })), // keeps the notebook
    await attempt(conversations, placement(3, 2, { notebookId: "book-2" })), // new notebook resets the mode
    await state(conversations, "p1"),
    await attempt(conversations, placement(4, 3, { notebookId: "gone" })), // tombstoned: the whole commit fails
    await attempt(conversations, placement(5, 3, { notebookId: "missing" })),
    await state(conversations, "p1"),
    await attempt(conversations, placement(6, 3, { notebookId: null, studyMode: "learn" })), // a mode without a notebook
    await attempt(conversations, placement(7, 3, { other: "x" })),
    await attempt(conversations, placement(8, 3, {})),
    await attempt(conversations, placement(9, 3, { notebookId: "book-2", studyMode: "napping" })),
    await attempt(conversations, placement(1, 0, { notebookId: "book-1", studyMode: "learn" })), // replay of the first operation
    await attempt(conversations, placement(10, 3, { notebookId: null })), // unlink
    await state(conversations, "p1"),
  ];
  // Deleting a linked notebook later keeps the placement: history can still name it.
  await pushOk(backup, A, { records: [book("book-1", "2026-10-12T00:00:00.000Z")] }, now);
  await conversations.commit(commit("p2", 0, 11, { mode: "placement", placement: { notebookId: "book-2", studyMode: "ask" } }));
  await pushOk(backup, A, { records: [book("book-2", "2026-10-12T00:00:00.000Z")] }, now);
  const unchangedLink = await attempt(conversations, commit("p2", 1, 12, { mode: "placement", placement: { studyMode: "practice" } }));
  assert.equal((steps[0] as any).ok, true);
  assert.equal((steps[4] as any).placement.notebook_id, "book-2");
  assert.equal((steps[5] as any).error, 503);
  assert.equal((unchangedLink as any).ok, true);
  return { steps, unchangedLink, p2: await state(conversations, "p2") };
});

contract("search metadata merges by message hash and commits with the pointer", async ({ backup, conversations }) => {
  await pushOk(backup, A, { records: [book("book-1")] }, now);
  const versions = { m1: hex(101), m2: hex(102), m3: hex(103) };
  const user = (id: string) => ({ messageId: id, role: "user", messageHash: (versions as Record<string, string>)[id], webSearch: true });
  const assistant = (id: string, hash = (versions as Record<string, string>)[id]) => ({ messageId: id, role: "assistant", messageHash: hash,
    searchSources: [{ title: "Source", url: "https://example.com/a", site: "example.com" }] });
  const search = (n: number, expected: number, metadata: unknown, messageVersions: Record<string, string> = versions, placement: Record<string, unknown> | null = null) =>
    commit("s1", expected, n, { mode: "search", searchMetadata: metadata, messageVersions, placement });
  const steps = [
    await attempt(conversations, search(1, 0, null, {})), // metadata-free: no sidecar
    await state(conversations, "s1"),
    await attempt(conversations, search(2, 1, { schemaVersion: 1, entries: [assistant("m2"), user("m1")] })),
    await state(conversations, "s1"),
    // m2 was edited (new hash): its old entry is dropped; m3 is added; m1 is kept.
    await attempt(conversations, search(3, 2, { schemaVersion: 1, entries: [assistant("m3")] }, { ...versions, m2: hex(202) })),
    await state(conversations, "s1"),
    // A metadata-free commit still rewrites an existing sidecar, filtered by the current message versions.
    await attempt(conversations, search(4, 3, null, { m1: hex(101) })),
    await state(conversations, "s1"),
    // Invalid metadata fails the whole commit.
    await attempt(conversations, search(5, 4, { schemaVersion: 1, entries: [assistant("m1", hex(999))] })),
    await attempt(conversations, search(6, 4, { schemaVersion: 2, entries: [] })),
    await attempt(conversations, search(7, 4, { schemaVersion: 1, entries: [{ ...user("m1"), webSearch: false }] })),
    await attempt(conversations, search(8, 4, { schemaVersion: 1, entries: [user("m1"), user("m1")] })),
    await attempt(conversations, search(9, 4, { schemaVersion: 1, entries: [{ ...assistant("m1"), searchSources: [{ title: "x", url: "http://insecure", site: "s" }] }] })),
    await attempt(conversations, search(10, 4, { schemaVersion: 1, entries: [] }, { m1: "short" })),
    await state(conversations, "s1"),
    // Placement and metadata together.
    await attempt(conversations, search(11, 4, { schemaVersion: 1, entries: [user("m1")] }, versions, { notebookId: "book-1", studyMode: "learn" })),
    await attempt(conversations, search(12, 5, null, versions, { notebookId: "missing" })),
    await state(conversations, "s1"),
  ];
  assert.equal((steps[3] as any).search.metadata.entries.length, 2);
  assert.equal((steps[17] as any).placement.notebook_id, "book-1");
  assert.equal((steps[16] as any).error, 503);
  return steps;
});

test("concurrent commits of the same expected revision: exactly one applies, the other sees a conflict", async () => {
  const backend = await d1Backend();
  try {
    await backend.conversations.commit(commit("race", 0, 1));
    const results = await Promise.all([backend.conversations.commit(commit("race", 1, 2)), backend.conversations.commit(commit("race", 1, 3))]);
    assert.equal(results.filter((result) => result.ok).length, 1);
    assert.deepEqual(results.find((result) => !result.ok), { ok: false, reason: "conversation_conflict", revision: 2 });
  } finally { await backend.close(); }
});

test("a failed guard rolls back the pointer and the receipt (D1 batch is all-or-nothing)", async () => {
  const d1 = createTestD1();
  for (const file of ["0002_study_records.sql", "0003_notebook_study_settings.sql", "0004_study_conversations.sql"]) {
    d1.sqlite.exec(await readFile(new URL(`../d1/${file}`, import.meta.url), "utf8"));
  }
  d1.sqlite.exec(await readFile(new URL("../d1/0004_study_conversations.sql", import.meta.url), "utf8")); // repeatable
  const store = createD1ConversationStore(d1);
  await assert.rejects(store.commit(commit("g", 0, 1, { mode: "placement", placement: { notebookId: "missing" } })));
  assert.equal(Number(d1.sqlite.prepare("select count(*) n from study_conversations").get()!.n), 0);
  assert.equal(Number(d1.sqlite.prepare("select count(*) n from study_conversation_receipts").get()!.n), 0);
  assert.equal(Number(d1.sqlite.prepare("select count(*) n from notebook_study_conversation_placement").get()!.n), 0);
  // An unknown abort reason still aborts.
  assert.throws(() => d1.sqlite.exec("insert into study_batch_abort(reason) values ('something_else')"), /batch_abort/);
  d1.sqlite.close();
});

test("every D1 conversation statement is scoped by user_id", () => {
  for (const [name, statement] of Object.entries(D1_CONVERSATION_SQL)) {
    for (const text of Array.isArray(statement) ? statement : [statement]) {
      if (name === "casGuard") continue; // reads changes() only
      assert.match(text, /user_id = \?1|VALUES \(\?1/, name);
      for (const from of text.matchAll(/FROM (study_records|study_conversations\w*|notebook_study_conversation_placement)\b([^)]*)/g)) {
        assert.match(from[2], /user_id = \?1/, `${name}: ${from[0]}`);
      }
    }
  }
});

test("readonly refuses commits but serves reads; unknown or unbound modes fail closed", async () => {
  const calls: string[] = [];
  const builder: any = { select: () => builder, eq: () => builder, maybeSingle: async () => { calls.push("read"); return { data: null, error: null }; } };
  const client = { from: () => builder, rpc: async () => { calls.push("rpc"); return { data: null, error: null }; } } as never;
  const readonly = selectConversationStore({ STUDY_RECORDS_STORE: "readonly" }, client);
  await assert.rejects(readonly.commit(commit("r", 0, 1)), (error: any) => error.statusCode === 503 && error.reason === "study_records_readonly");
  assert.equal(await readonly.get(A, "r"), null);
  assert.deepEqual(calls, ["read"]);
  assert.throws(() => selectConversationStore({ STUDY_RECORDS_STORE: "nope" }, client), (error: any) => error.statusCode === 503);
  assert.throws(() => selectConversationStore({ STUDY_RECORDS_STORE: "d1" }, client), (error: any) => error.reason === "study_records_store_unbound");
});

test("the handler syncs, restores and protects a conversation entirely through D1 in d1 mode", async () => {
  const d1 = createTestD1();
  for (const file of ["0002_study_records.sql", "0003_notebook_study_settings.sql", "0004_study_conversations.sql"]) {
    d1.sqlite.exec(await readFile(new URL(`../d1/${file}`, import.meta.url), "utf8"));
  }
  const objects = new Map<string, any>();
  const r2: any = {
    put: async (key: string, bytes: Uint8Array, metadata: any) => { objects.set(key, { bytes: new Uint8Array(bytes), ...metadata }); return { key }; },
    head: async (key: string) => { const obj = objects.get(key); return obj ? { size: obj.bytes.length, ...obj } : null; },
    get: async (key: string) => { const obj = objects.get(key); return obj ? { ...obj, size: obj.bytes.length, body: new Blob([obj.bytes]).stream() } : null; },
  };
  // Supabase is still asked for the account (access is stubbed here); the catalog must not touch it.
  const client: any = { from: () => { throw new Error("catalog read from Supabase"); }, rpc: () => { throw new Error("catalog RPC on Supabase"); } };
  const handler = createConversationHandler({ getClient: () => client, requireUser: async () => ({ id: A } as any), access: async () => ({ writable: true, images: false }) });
  const env = { R2_CONVERSATIONS: r2, STUDY_RECORDS_STORE: "d1", STUDY_DB: d1 } as any;
  const request = async (body: any) => {
    const response = await handler(new Request("https://app.test/api/conversations", { method: "POST", body: JSON.stringify(body) }), env);
    const result: any = await response.json();
    if (!response.ok) throw Object.assign(new Error(result.error), { status: response.status, reason: result.reason });
    return result;
  };
  const session = (id: string) => ({ id, ownerId: A, historyType: "solve", subject: "math", problem: "证明", createdAt: "2026-09-15T00:00:00Z", updatedAt: "2026-09-15T00:00:00Z",
    messages: [{ id: "m1", role: "user", displayText: "原题" }, { id: "m2", role: "assistant", displayText: "先看已知" }] });
  const device = (local: any[]) => {
    const states = new Map<string, ConversationSyncRecord>();
    const d: ConversationSyncDependencies = {
      ownerId: A, images: false, writable: true, signal: new AbortController().signal,
      listLocal: async () => structuredClone(local), getImage: async () => null,
      state: async (key, value) => { if (value) states.set(key, structuredClone(value)); return structuredClone(states.get(key) || {}); },
      request, upload: async () => { throw new Error("no images"); }, download: async () => { throw new Error("no images"); },
      restore: async (_expected, restored) => { local = local.filter((s) => s.id !== restored.id).concat(restored); },
    };
    return { d, local: () => local };
  };
  const a = device([session("d1-roundtrip")]);
  await syncOneConversation(a.d, "d1-roundtrip");
  const b = device([]);
  await syncOneConversation(b.d, "d1-roundtrip");
  assert.deepEqual(b.local()[0].messages.map((m: any) => m.id), ["m1", "m2"]);
  b.local()[0].messages.push({ id: "m3", role: "user", displayText: "继续" });
  await syncOneConversation(b.d, "d1-roundtrip");
  assert.equal((await request({ action: "get", conversationId: "d1-roundtrip" })).document.session.messages.length, 3);
  // Device A still holds revision 1: its stale edit is refused, not merged over B's.
  a.local()[0].messages[0].displayText = "stale edit";
  await assert.rejects(syncOneConversation(a.d, "d1-roundtrip"), { name: "ConversationConflict" });
  const rows = d1.sqlite.prepare("select revision from study_conversations where user_id = ? and conversation_id = 'd1-roundtrip'").all(A);
  assert.deepEqual(rows.map((row: any) => Number(row.revision)), [2]);
  assert.equal(Number(d1.sqlite.prepare("select count(*) n from study_conversation_receipts").get()!.n), 2);
  assert.deepEqual((await request({ action: "list" })).rows.map((row: any) => row.conversation_id), ["d1-roundtrip"]);
  d1.sqlite.close();
});
