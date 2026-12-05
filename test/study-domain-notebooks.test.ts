import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { pushRecords } from "../cloudflare/api/backup/store.ts";
import { createSupabaseBackupStore } from "../cloudflare/api/backup/store.ts";
import { createD1BackupStore } from "../cloudflare/api/backup/d1Store.ts";
import type { BackupStore } from "../cloudflare/api/backup/types.ts";
import { createD1NotebookStudyStore, createSupabaseNotebookStudyStore, D1_NOTEBOOK_STUDY_SQL, selectNotebookStudyStore,
  type NotebookStudyStore } from "../cloudflare/api/studyDomain/notebooks.ts";
import { requireOwnedNotebook } from "../cloudflare/api/notebookStudy/settings.ts";
import { canonicalTimestamp } from "../cloudflare/api/backup/d1Encoding.ts";
import { createTestD1 } from "./support-d1.ts";
import { pgClient, postgresStudyDb } from "./support-study-domain.ts";

// 书本学习设置：同一组场景分别跑 PGlite（put / cleanup_notebook_study_settings）和 D1 版，结果必须一致
// （docs/D1_STUDY_RECORDS_DESIGN_2026-10-18.md §2，PR 2b）。

const A = "11111111-1111-4111-8111-111111111111";
const B = "22222222-2222-4222-8222-222222222222";
const now = () => new Date("2026-10-19T12:00:00.000Z");
const PG_FILES = ["cloud_backup", "notebooks", "cloud_backup_cas", "conversations", "notebook_study"];

type Backend = { backup: BackupStore; notebooks: NotebookStudyStore; close(): Promise<void> };

async function postgresBackend(): Promise<Backend> {
  const db = await postgresStudyDb([A, B], PG_FILES);
  const client = pgClient(db);
  return { backup: createSupabaseBackupStore(client), notebooks: createSupabaseNotebookStudyStore(client), close: () => db.close() };
}

async function d1Backend(): Promise<Backend> {
  const d1 = createTestD1();
  for (const file of ["0002_study_records.sql", "0003_notebook_study_settings.sql"]) {
    d1.sqlite.exec(await readFile(new URL(`../d1/${file}`, import.meta.url), "utf8"));
  }
  return { backup: createD1BackupStore(d1), notebooks: createD1NotebookStudyStore(d1), close: async () => d1.sqlite.close() };
}

const book = (id: string, updatedAt: string, deletedAt: string | null = null) => ({
  recordType: "notebook", localId: id, updatedAt, createdAt: "2026-10-01T00:00:00.000Z", ...(deletedAt ? { deletedAt } : {}),
  payload: { id, name: `Book ${id}`, cover: "blue", sortOrder: 0, sections: [], createdAt: "2026-10-01T00:00:00.000Z", updatedAt },
});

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

const read = async (store: NotebookStudyStore, userId: string, id: string) => {
  const settings = await store.readSettings(userId, id);
  return settings && { ...settings, updatedAt: canonicalTimestamp(settings.updatedAt) };
};

contract("settings need a live notebook and follow last-write-wins on updatedAt", async ({ backup, notebooks }) => {
  const missing = await notebooks.putSettings(A, "book-1", "brief", "2026-10-10T00:00:00.000Z");
  await pushOk(backup, A, { records: [book("book-1", "2026-10-10T00:00:00.000Z")] }, now);
  const first = await notebooks.putSettings(A, "book-1", "first", "2026-10-10T00:00:00.000Z");
  const older = await notebooks.putSettings(A, "book-1", "older", "2026-10-09T00:00:00.000Z");
  const same = await notebooks.putSettings(A, "book-1", "same time", "2026-10-10T00:00:00.000Z");
  const afterOlder = await read(notebooks, A, "book-1");
  const newer = await notebooks.putSettings(A, "book-1", "newer", "2026-10-11T00:00:00.000Z");
  const otherAccount = await notebooks.putSettings(B, "book-1", "not mine", "2026-10-12T00:00:00.000Z");
  assert.deepEqual([missing.ok, first.ok, newer.ok], [false, true, true]);
  assert.equal(afterOlder?.brief, "first");
  return { missing, first, older, same, afterOlder, newer, final: await read(notebooks, A, "book-1"), otherAccount,
    otherRead: await notebooks.readSettings(B, "book-1") };
});

contract("a tombstoned notebook refuses settings, cleanup removes them, a restored notebook keeps its new ones", async ({ backup, notebooks }) => {
  await pushOk(backup, A, { records: [book("book-2", "2026-10-10T00:00:00.000Z"), book("book-3", "2026-10-10T00:00:00.000Z")] }, now);
  await notebooks.putSettings(A, "book-2", "two", "2026-10-10T00:00:00.000Z");
  await notebooks.putSettings(A, "book-3", "three", "2026-10-10T00:00:00.000Z");
  await pushOk(backup, A, { records: [book("book-2", "2026-10-11T00:00:00.000Z", "2026-10-11T00:00:00.000Z")] }, now);
  const onTombstone = await notebooks.putSettings(A, "book-2", "late", "2026-10-12T00:00:00.000Z");
  // A delayed cleanup lists both books; only the tombstoned one loses its settings.
  const removed = await notebooks.cleanupSettings(A, ["book-2", "book-3", "book-2", "never-existed"]);
  const afterCleanup = [await read(notebooks, A, "book-2"), await read(notebooks, A, "book-3")];
  // Restore book-2 with new settings; a cleanup queued before the restore must not remove them.
  await pushOk(backup, A, { records: [book("book-2", "2026-10-13T00:00:00.000Z")] }, now);
  await notebooks.putSettings(A, "book-2", "restored", "2026-10-13T00:00:00.000Z");
  const lateCleanup = await notebooks.cleanupSettings(A, ["book-2"]);
  assert.deepEqual([onTombstone.ok, removed, lateCleanup], [false, 1, 0]);
  return { onTombstone, removed, afterCleanup, lateCleanup, restored: await read(notebooks, A, "book-2"), none: await notebooks.cleanupSettings(A, []) };
});

contract("ownership: requireOwnedNotebook accepts a live notebook of this account only", async ({ backup, notebooks }) => {
  await pushOk(backup, A, { records: [book("book-4", "2026-10-10T00:00:00.000Z"),
    book("book-5", "2026-10-10T00:00:00.000Z", "2026-10-10T00:00:00.000Z")] }, now);
  const outcome = async (userId: string, id: string) => {
    try { await requireOwnedNotebook(notebooks, userId, id); return "ok"; } catch (error: any) { return `${error.status}:${error.reason}`; }
  };
  return [await outcome(A, "book-4"), await outcome(A, "book-5"), await outcome(B, "book-4"), await outcome(A, "nope")];
});

test("every D1 notebook-study statement is scoped by user_id", () => {
  for (const [name, statement] of Object.entries(D1_NOTEBOOK_STUDY_SQL)) {
    const text = typeof statement === "function" ? statement(2) : statement;
    for (const from of text.matchAll(/(?:FROM|INTO) (study_records|notebook_study_settings)\b([^)]*)/g)) {
      if (from[0].startsWith("INTO")) continue; // the INSERT binds user_id as a value; its SELECT guard is checked below
      assert.match(from[2], /user_id = \?1/, `${name}: ${from[0]}`);
    }
  }
});

test("the D1 schema enforces the notebook id pattern and the 500-character brief", async () => {
  const d1 = createTestD1();
  for (const file of ["0002_study_records.sql", "0003_notebook_study_settings.sql", "0003_notebook_study_settings.sql"]) {
    d1.sqlite.exec(await readFile(new URL(`../d1/${file}`, import.meta.url), "utf8"));
  }
  const insert = d1.sqlite.prepare("insert into notebook_study_settings(user_id, notebook_id, brief, updated_at) values (?, ?, ?, '2026-10-10T00:00:00.000000Z')");
  for (const id of ["a", "Book-1.x:y_z", "9".repeat(256)]) insert.run(A, id, "ok");
  for (const id of ["", "-leading", ".dot", "has space", "中文", "a/b", "9".repeat(257)]) assert.throws(() => insert.run(A, id, "x"), /CHECK/, id);
  assert.throws(() => insert.run(A, "long-brief", "字".repeat(501)), /CHECK/);
  insert.run(A, "max-brief", "字".repeat(500));
  d1.sqlite.close();
});

test("readonly refuses settings writes; an unknown mode or unbound d1 fails closed", () => {
  const client = {} as never;
  const readonly = selectNotebookStudyStore({ STUDY_RECORDS_STORE: "readonly" }, client);
  return Promise.all([
    assert.rejects(readonly.putSettings(A, "b", "x", "2026-10-10T00:00:00.000Z"), (error: any) => error.statusCode === 503),
    assert.rejects(readonly.cleanupSettings(A, ["b"]), (error: any) => error.statusCode === 503),
  ]).then(() => {
    assert.throws(() => selectNotebookStudyStore({ STUDY_RECORDS_STORE: "sqlite" }, client), (error: any) => error.statusCode === 503);
    assert.throws(() => selectNotebookStudyStore({ STUDY_RECORDS_STORE: "d1" }, client), (error: any) => error.reason === "study_records_store_unbound");
  });
});
