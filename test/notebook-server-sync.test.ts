import test from "node:test";
import assert from "node:assert/strict";
import { createCloudBackupHandler as workerFactory } from "../cloudflare/api/handlers/cloud-backup.ts";
import { legacyFixtureAdapter } from "./worker-contract-adapter.ts";
import { NotebookCloudClient } from "./notebook-cloud-support.ts";
import { notebookMemoryStorage, NOW } from "./notebook-test-support.ts";
import { buildNotebookMigration } from "../src/notebooks/notebookMigration.ts";
import { MIGRATED_NOTEBOOK_TIMESTAMP } from "../src/notebooks/notebookModel.ts";
import { createCloudStudySync, buildLocalCloudRecords, mergeCloudStudyRecords, toCloudRecord, createCloudTombstone,
  type CloudRecord } from "../src/cloudStudySync.ts";
import type { AuthFetch } from "../src/auth/sessionRequest.ts";

const later = "2026-09-18T00:00:00.000Z";
const latest = "2026-09-19T00:00:00.000Z";
const migration = (chapter: string, now = NOW) => buildNotebookMigration({
  entries: [{ id: chapter, subject: "physics", chapter, updatedAt: "2026-09-01T00:00:00.000Z" }], flashcards: [], now,
});
type Event = { headers?: Record<string, string> };
type ResponseBody = { statusCode: number; body: string };
type Factory = (options: Record<string, any>) => (event: { httpMethod: string; body: string; headers: Record<string, string> }) => Promise<ResponseBody>;

for (const [runtime, factory] of [["Cloudflare", legacyFixtureAdapter(workerFactory)]] as [string, Factory][]) {
  function setup() {
    const client = new NotebookCloudClient();
    const handler = factory({ getClient: () => client, now: () => new Date(latest),
      requireUser: async (event: Event) => ({ id: event.headers?.authorization === "Bearer b" ? "user-b" : "user-a" }),
      getProductMode: async () => "subscriptions" });
    const request = async (body: Record<string, unknown>, token = "a") => {
      const response = await handler({ httpMethod: "POST", headers: { authorization: `Bearer ${token}` }, body: JSON.stringify(body) });
      return { status: response.statusCode, body: JSON.parse(response.body) };
    };
    return { client, request };
  }

  test(`${runtime} 书本 API 往返、白名单、未知封面、数量及账号隔离`, async () => {
    const { client, request } = setup();
    const record = toCloudRecord("notebook", { ...migration("力学").notebooks[0], cover: "future" })!;
    record.payload.extra = "secret";
    record.payload.image = "data:image/png;base64,hidden";
    (record.payload.sections as Record<string, unknown>[])[0].image = "hidden";
    const pushed = await request({ action: "push", records: [record] });
    assert.equal(pushed.status, 200, JSON.stringify(pushed.body));
    assert.equal(pushed.body.pushed, 1);
    const payload = client.tables.study_records[0].payload;
    assert.equal(payload.cover, "future");
    assert.equal(payload.extra, undefined);
    assert.equal(payload.image, undefined);
    assert.equal(payload.sections[0].image, undefined);
    assert.equal((await request({ action: "pull" })).body.records.length, 1);
    assert.equal((await request({ action: "pull" }, "b")).body.records.length, 0);
    assert.equal((await request({ action: "status" })).body.counts.notebook, 1);
    for (const payload of [{ ...record.payload, id: "wrong" }, { ...record.payload, name: "" }, { ...record.payload, sections: [{}] }]) {
      const rejected = await request({ action: "push", records: [{ ...record, payload }] });
      assert.equal(rejected.status, 200);
      assert.equal(rejected.body.failed[0].reason, "invalid_payload");
    }
  });

  test(`${runtime} 服务端保留旧客户端遗漏的归属，显式 null/换书本生效且旧内容不覆盖新内容`, async () => {
    const { client, request } = setup();
    for (const type of ["mistake", "flashcard"]) {
      const first = toCloudRecord(type, { id: "same", notebookId: "book-a", sectionId: null, updatedAt: NOW, interval: 2 })!;
      await request({ action: "push", records: [first] });
      await request({ action: "push", records: [toCloudRecord(type, { id: "same", updatedAt: later, interval: 6 })] });
      let stored = client.tables.study_records.find((r) => r.record_type === type)!;
      assert.equal(stored.payload.notebookId, "book-a");
      assert.equal(stored.payload.sectionId, null);
      assert.equal(stored.payload.interval, 6);
      assert.equal((await request({ action: "push", records: [first] })).body.pushed, 0);
      await request({ action: "push", records: [toCloudRecord(type, { id: "same", notebookId: "book-b", updatedAt: latest })] });
      stored = client.tables.study_records.find((r) => r.record_type === type)!;
      assert.equal(stored.payload.notebookId, "book-b");
      assert.equal(Object.hasOwn(stored.payload, "sectionId"), false);
    }
  });

  test(`${runtime} 迁移章节并集可降低时间戳，增量分页仍能拉回，不复活更新的书本墓碑`, async () => {
    const { request } = setup();
    const a = toCloudRecord("notebook", migration("力学").notebooks[0])!;
    const b = toCloudRecord("notebook", migration("电学", later).notebooks[0])!;
    await request({ action: "push", records: [b] });
    const union = await request({ action: "push", records: [a] });
    assert.equal(union.body.pushed, 1);
    const pulled = await request({ action: "pull", since: latest, limit: 1 });
    assert.equal(pulled.body.records.length, 1);
    assert.equal(pulled.body.records[0].updatedAt, MIGRATED_NOTEBOOK_TIMESTAMP);
    assert.deepEqual(pulled.body.records[0].payload.sections.map((s: { name: string }) => s.name), ["力学", "电学"]);
    assert.equal((await request({ action: "push", records: [a, b] })).body.pushed, 0);
    const deletion = createCloudTombstone({ recordType: "notebook", localId: a.localId, updatedAt: latest });
    await request({ action: "push", records: [deletion] });
    assert.equal((await request({ action: "push", records: [b] })).body.pushed, 0);
    assert.equal((await request({ action: "status" })).body.counts.notebook, 0);
    assert.equal((await request({ action: "pull", since: latest })).body.records[0].deletedAt, latest);
  });

  test(`${runtime} 后升级设备的迁移书本在本地合并和服务端推送都不会复活已删除书本`, async () => {
    const { request } = setup();
    const lateMigration = migration("力学", "2099-01-01T00:00:00.000Z").notebooks[0];
    const deletion = createCloudTombstone({
      recordType: "notebook",
      localId: lateMigration.id,
      updatedAt: later,
    })!;

    const locallyMerged = mergeCloudStudyRecords({ notebooks: [lateMigration] }, [deletion]);
    assert.deepEqual(locallyMerged.notebooks, []);

    await request({ action: "push", records: [deletion] });
    const pushed = await request({ action: "push", records: [toCloudRecord("notebook", lateMigration)!] });
    assert.equal(pushed.body.pushed, 0);
    assert.equal((await request({ action: "status" })).body.counts.notebook, 0);
  });

  test(`${runtime} 后升级设备的迁移书本在本地合并和服务端推送都不会覆盖用户改名`, async () => {
    const { client, request } = setup();
    const lateMigration = migration("力学", "2099-01-01T00:00:00.000Z").notebooks[0];
    const renamed = {
      ...lateMigration,
      name: "力学总复习",
      updatedAt: later,
    };
    const remoteRecord = toCloudRecord("notebook", renamed)!;

    const locallyMerged = mergeCloudStudyRecords({ notebooks: [lateMigration] }, [remoteRecord]);
    assert.equal(locallyMerged.notebooks[0].name, renamed.name);
    assert.equal(locallyMerged.notebooks[0].updatedAt, later);

    await request({ action: "push", records: [remoteRecord] });
    const pushed = await request({ action: "push", records: [toCloudRecord("notebook", lateMigration)!] });
    assert.equal(pushed.body.pushed, 0);
    assert.equal(client.tables.study_records[0].payload.name, renamed.name);
    assert.equal(client.tables.study_records[0].updated_at, later);
  });

  test(`${runtime} 同批重复迁移书本也取并集，合并后超 100 KiB 单条失败且不影响其他记录`, async () => {
    const { request, client } = setup();
    const a = toCloudRecord("notebook", migration("力学").notebooks[0])!;
    const b = toCloudRecord("notebook", migration("电学", later).notebooks[0])!;
    const duplicate = await request({ action: "push", records: [a, b] });
    assert.equal(duplicate.body.pushed, 1);
    assert.equal(client.tables.study_records[0].payload.sections.length, 2);
    const largeA = { ...a, localId: "nb-migrated-large", payload: { ...a.payload, id: "nb-migrated-large",
      sections: [{ id: "a", name: "x".repeat(60000), sortOrder: 0 }] } };
    const largeB = { ...largeA, payload: { ...largeA.payload, sections: [{ id: "b", name: "y".repeat(60000), sortOrder: 0 }] } };
    await request({ action: "push", records: [largeA] });
    const result = await request({ action: "push", records: [largeB, toCloudRecord("mistake", { id: "valid", updatedAt: NOW })] });
    assert.equal(result.status, 200);
    assert.equal(result.body.pushed, 1);
    assert.equal(result.body.failed[0].reason, "payload_too_large");
    assert.equal(client.tables.study_records.find((r) => r.local_id === largeA.localId)!.payload.sections.length, 1);
  });

  test(`${runtime} 两设备真实同步队列合并迁移章节，旧时间戳确认不会吞掉并集，重复同步无多余推送`, async () => {
    const { request } = setup();
    let pushes = 0;
    const makeDevice = (initial: ReturnType<typeof migration>) => {
      let local = { entries: initial.entries as Record<string, unknown>[], flashcards: [] as Record<string, unknown>[], notebooks: initial.notebooks };
      const fetchImpl: AuthFetch = async (_url, init) => {
        const input = JSON.parse(String(init?.body));
        if (input.action === "push") pushes++;
        const result = await request(input);
        return new Response(JSON.stringify(result.body), { status: result.status });
      };
      const controller = createCloudStudySync({ storage: notebookMemoryStorage(), fetchImpl, debounceMs: 1_000_000 });
      controller.update({ userId: "user-a", enabled: true, getAccessToken: () => "a",
        readLocalRecords: () => buildLocalCloudRecords(local),
        applyRemoteRecords: async (records) => {
          local = mergeCloudStudyRecords(local, records);
          return { localRecords: buildLocalCloudRecords(local) };
        } });
      return { controller, get local() { return local; } };
    };
    const a = makeDevice(migration("力学"));
    const b = makeDevice(migration("电学", later));
    try {
      await b.controller.flush();
      await a.controller.flush();
      await b.controller.flush();
      await a.controller.flush();
      assert.deepEqual(a.local.notebooks, b.local.notebooks);
      assert.equal(a.local.notebooks[0].sections.length, 2);
      assert.equal(a.local.notebooks[0].updatedAt, MIGRATED_NOTEBOOK_TIMESTAMP);
      const before = pushes;
      await a.controller.flush(); await b.controller.flush();
      assert.equal(pushes, before);
      assert.equal(a.controller.getState().pendingCount, 0);
    } finally { a.controller.destroy(); b.controller.destroy(); }
  });

  test(`${runtime} 关闭同步保存书本删除墓碑，重开后旧云记录不会复活，队列重载仍能送达`, async () => {
    const { request } = setup();
    const book = migration("力学").notebooks[0];
    await request({ action: "push", records: [toCloudRecord("notebook", book)] });
    const storage = notebookMemoryStorage();
    const fetchImpl: AuthFetch = async (_url, init) => {
      const result = await request(JSON.parse(String(init?.body)));
      return new Response(JSON.stringify(result.body), { status: result.status });
    };
    const first = createCloudStudySync({ storage, fetchImpl, debounceMs: 1_000_000 });
    first.update({ userId: "user-a", enabled: false });
    first.schedule([createCloudTombstone({ recordType: "notebook", localId: book.id, updatedAt: latest })!]);
    first.destroy();
    const restored = createCloudStudySync({ storage, fetchImpl, debounceMs: 1_000_000 });
    const applied: CloudRecord[] = [];
    restored.update({ userId: "user-a", enabled: true, getAccessToken: () => "a", readLocalRecords: () => [],
      applyRemoteRecords: async (records) => { applied.push(...records); return { localRecords: [] }; } });
    try {
      await restored.flush();
      assert.equal(applied.some((r) => r.recordType === "notebook" && !r.deletedAt), false);
      assert.equal(restored.getState().pendingCount, 0);
      assert.equal((await request({ action: "status" })).body.counts.notebook, 0);
    } finally { restored.destroy(); }
  });
}
