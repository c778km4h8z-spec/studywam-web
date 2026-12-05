import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import { createConversationHandler, boundedBytes, conversationAccess } from "../cloudflare/api/handlers/conversations.ts";
import { buildConversationDocument, syncConversations, syncOneConversation, restoreConversation, type ConversationSyncDependencies } from "../src/cloud/conversationSync.ts";
import { contentHash, conversationOperationId, stableJson, validateConversation } from "../shared/conversationCloud.ts";
import { cloudServerCopy } from "../shared/copy/serverCloud.ts";
import { turnsFromMessages } from "../src/ui/workingLineModel.ts";
import type { ConversationSyncRecord } from "../src/cloud/conversationStorage.ts";

const alice = "00000000-0000-4000-8000-000000000001";
const bob = "00000000-0000-4000-8000-000000000002";
function history(id: string) {
  return { id, ownerId: alice, historyType: "solve", subject: "math", problem: "证明", createdAt: "2026-09-15T00:00:00Z", updatedAt: "2026-09-15T00:00:00Z", messages: [
    { id: "msg-1-p", role: "user", displayText: "原题", hadImage: true, imageCount: 1, imageIds: ["ai-version"] },
    { id: "msg-2-q", role: "assistant", displayText: "先看什么？" },
    { id: "msg-3-a", role: "user", displayText: "我不知道" },
    { id: "msg-4-e", role: "assistant", displayText: "看已知", evaluation: { schemaVersion: 1, source: "ai", targetMessageId: "msg-3-a", verdict: "stuck", stuckPoint: "不知道从哪下手" } },
    { id: "msg-5-a", role: "user", displayText: "找到全等", hadImage: true, imageCount: 1, imageIds: ["followup-version"] },
    { id: "msg-6-e", role: "assistant", displayText: "对", evaluation: { schemaVersion: 1, source: "ai", targetMessageId: "msg-5-a", verdict: "got_it" } },
  ] };
}

test("P4 full pipeline: real SQL CAS/receipts, Worker R2 confirmation and independent devices", async t => {
  const db = new PGlite();
  await db.exec(`create role anon; create role authenticated; create role service_role bypassrls; create schema auth; create table auth.users(id uuid primary key); insert into auth.users values('${alice}'),('${bob}');`);
  const sql = await readFile(new URL("../supabase_conversations.sql", import.meta.url), "utf8");
  await db.exec(sql);
  await db.exec(sql); // repeatable setup, no data deletion
  const objects = new Map<string, any>();
  let failPut = false, nullPut = false, failHead = false, failDb = false, lostAck = false;
  let puts = 0, commits = 0;
  const r2: any = {
    put: async (key: string, bytes: Uint8Array, metadata: any) => {
      puts++;
      assert.ok(new TextEncoder().encode(JSON.stringify(metadata.customMetadata)).byteLength < 2048, "R2 metadata stays within its independent budget");
      if (failPut) throw new Error("simulated R2 failure");
      if (nullPut) return null;
      objects.set(key, { bytes: new Uint8Array(bytes), ...metadata });
      return { key };
    },
    head: async (key: string) => {
      const obj = objects.get(key);
      return !obj || failHead ? null : { size: obj.bytes.length, ...obj };
    },
    get: async (key: string) => {
      const obj = objects.get(key);
      return obj ? { ...obj, size: obj.bytes.length, body: new Blob([obj.bytes]).stream() } : null;
    },
  };
  const client: any = {
    from: (table: string) => {
      assert.equal(table, "study_conversations");
      const filters: [string, any][] = [];
      let range: [number, number] | null = null;
      const execute = async (single: boolean) => {
        if (failDb) return { data: null, error: new Error("simulated database failure") };
        const result = await db.query<any>(`select * from study_conversations where ${filters.map(([k], i) => k.includes(" ") ? `${k} $${i + 1}` : `${k}=$${i + 1}`).join(" and ")} order by updated_at desc, conversation_id${range ? ` limit ${range[1] - range[0] + 1} offset ${range[0]}` : ""}`, filters.map(([, v]) => v));
        return { data: single ? result.rows[0] || null : result.rows, error: null };
      };
      const builder: any = { select: () => builder, eq: (key: string, value: any) => { filters.push([key, value]); return builder; },
        like: (key: string, value: string) => { filters.push([`${key} like`, value]); return builder; },
        not: (key: string, operator: string, value: string) => { assert.equal(operator, "like"); filters.push([`${key} not like`, value]); return builder; }, order: () => builder, range: (start: number, end: number) => { range = [start, end]; return builder; }, maybeSingle: () => execute(true), then: (a: any, b: any) => execute(false).then(a, b) };
      return builder;
    },
    rpc: async (name: string, p: any) => {
      assert.equal(name, "commit_study_conversation");
      commits++;
      if (failDb) return { data: null, error: new Error("simulated database failure") };
      const result = await db.query<any>("select commit_study_conversation($1,$2,$3,$4,$5,$6,$7) as receipt", [p.p_user_id, p.p_conversation_id, p.p_expected_revision, p.p_operation_id, p.p_content_hash, p.p_object_key, p.p_image_mode]);
      return { data: result.rows[0].receipt, error: null };
    },
  };
  let imageAccess = true;
  const handler = createConversationHandler({ getClient: () => client, requireUser: async request => ({ id: request.headers.get("x-test-user") || alice } as any), access: async () => ({ writable: true, images: imageAccess }) });
  const request = async (body: any, ownerId = alice) => {
    const response = await handler(new Request("https://app.test/api/conversations", { method: "POST", headers: { "x-test-user": ownerId }, body: JSON.stringify(body) }), { R2_CONVERSATIONS: r2 } as any);
    const result: any = await response.json();
    if (!response.ok) throw Object.assign(new Error(result.error), { status: response.status, reason: result.reason });
    if (lostAck && body.action === "put") { lostAck = false; throw new Error("connection lost after commit"); }
    return result;
  };
  const rawRequest = async (body: any, ownerId = alice) => {
    const response = await handler(new Request("https://app.test/api/conversations", { method: "POST", headers: { "x-test-user": ownerId }, body: JSON.stringify(body) }), { R2_CONVERSATIONS: r2 } as any);
    return { status: response.status, body: await response.json() as any };
  };
  const imageRequest = async (hash: string, blob?: Blob, ownerId = alice) => {
    const response = await handler(new Request(`https://app.test/api/conversations?asset=${hash}`, { method: blob ? "PUT" : "GET", headers: { "x-test-user": ownerId, ...(blob ? { "Content-Type": blob.type } : {}) }, ...(blob ? { body: blob } : {}) }), { R2_CONVERSATIONS: r2 } as any);
    if (!response.ok) throw Object.assign(new Error("image request failed"), { status: response.status });
    return response;
  };
  function device(id: string, local: any[] = [history(id)]) {
    const states = new Map<string, ConversationSyncRecord>();
    const blobs = new Map<string, Blob>([["ai-version", new Blob(["exact-ai-bytes"], { type: "image/jpeg" })], ["followup-version", new Blob(["exact-followup-bytes"], { type: "image/webp" })]]);
    const abort = new AbortController();
    const d: ConversationSyncDependencies = {
      ownerId: alice, images: true, writable: true, signal: abort.signal,
      listLocal: async () => structuredClone(local), getImage: async key => blobs.get(key) || null,
      state: async (key, value) => { if (value) states.set(key, structuredClone(value)); return structuredClone(states.get(key) || {}); },
      request, upload: async (hash, blob) => { await imageRequest(hash, blob); }, download: async hash => (await imageRequest(hash)).blob(),
      restore: async (expected, session, images) => {
        const current = local.find(s => s.id === session.id) || null;
        assert.deepEqual(current, expected);
        local = local.filter(s => s.id !== session.id).concat(session);
        images.forEach(image => blobs.set(image.id, image.blob));
      },
    };
    return { d, states, blobs, abort, edit: (edit: (s: any) => void) => edit(local.find(s => s.id === id)), local: () => local };
  }
  try {
    await t.test("full restore keeps ID, all turns, exact attachment bytes and Qing/Zhu evidence mapping", async () => {
      const a = device("roundtrip");
      await syncOneConversation(a.d, "roundtrip");
      const b = device("roundtrip", []);
      await syncOneConversation(b.d, "roundtrip");
      const restored = b.local()[0];
      assert.equal(restored.id, "roundtrip");
      assert.deepEqual(restored.messages.map((m: any) => m.id), history("roundtrip").messages.map(m => m.id));
      assert.deepEqual(turnsFromMessages(restored.messages).map(t => t.state), turnsFromMessages(history("roundtrip").messages).map(t => t.state));
      assert.ok(turnsFromMessages(restored.messages).some(t => t.state === "stuck"));
      assert.ok(turnsFromMessages(restored.messages).some(t => t.state === "got_it"));
      assert.equal(await b.blobs.get(restored.messages[0].imageIds[0])!.text(), "exact-ai-bytes");
      assert.equal(await b.blobs.get(restored.messages[4].imageIds[0])!.text(), "exact-followup-bytes");
      b.edit(s => { s.messages.push({ id: "msg-7-x", role: "user", displayText: "继续原对话" }); });
      await syncOneConversation(b.d, "roundtrip");
      assert.equal((await request({ action: "get", conversationId: "roundtrip" })).document.session.messages.length, 7);
      assert.equal((await db.query("select * from study_conversations where conversation_id='roundtrip'")).rows.length, 1);
      await assert.rejects(syncOneConversation(a.d, "roundtrip"), { name: "ConversationConflict" });
      assert.equal(a.local()[0].messages.length, 6);
    });
    await t.test("stale unknown device and stale known baseline cannot overwrite even with a future local timestamp", async () => {
      const a = device("stale"); await syncOneConversation(a.d, "stale");
      const b = device("stale"); b.edit(s => { s.messages[0].displayText = "older device"; s.updatedAt = "2099-01-01"; });
      await assert.rejects(syncOneConversation(b.d, "stale"), { name: "ConversationConflict" });
      assert.equal((await request({ action: "get", conversationId: "stale" })).document.session.messages[0].displayText, "原题");
    });
    await t.test("R2 throw/null/head failure and DB failure never acknowledge, retry snapshot remains durable", async () => {
      for (const failure of ["put", "null", "head", "db"]) {
        const id = `failed-${failure}`, a = device(id);
        // DB failure must occur at commit, after successful object verification.
        const originalRpc = client.rpc;
        if (failure === "db") client.rpc = async () => ({ data: null, error: new Error("DB unavailable") });
        failPut = failure === "put"; nullPut = failure === "null"; failHead = failure === "head";
        await assert.rejects(syncOneConversation(a.d, id));
        assert.equal(a.states.get(id)?.baseline, undefined);
        assert.ok(a.states.get(id)?.pending);
        assert.equal((await db.query("select * from study_conversations where conversation_id=$1", [id])).rows.length, 0);
        failPut = nullPut = failHead = false; client.rpc = originalRpc;
        await syncOneConversation(a.d, id);
        assert.equal(a.states.get(id)?.baseline?.revision, 1);
      }
    });
    await t.test("lost acknowledgement then new local turn retries old operation before publishing new version", async () => {
      const a = device("lost-ack"); lostAck = true;
      await assert.rejects(syncOneConversation(a.d, "lost-ack"), /connection lost/);
      const operation = a.states.get("lost-ack")!.pending!.operationId;
      a.edit(s => s.messages.push({ id: "msg-8-local", role: "user", displayText: "网络断开后继续写" }));
      await syncOneConversation(a.d, "lost-ack");
      const remote = await request({ action: "get", conversationId: "lost-ack" });
      assert.equal(remote.row.revision, 2);
      assert.equal(remote.document.session.messages.length, 7);
      const receipt = await db.query<any>("select * from study_conversation_receipts where conversation_id='lost-ack' and operation_id=$1", [operation]);
      assert.equal(receipt.rows.length, 1); assert.equal(receipt.rows[0].revision, 1);
    });
    await t.test("Plus sends no image bytes, server denies image upload, downgrade retains old cloud assets", async () => {
      const existing = device("downgrade"); await syncOneConversation(existing.d, "downgrade");
      const before = await request({ action: "get", conversationId: "downgrade" });
      imageAccess = false;
      const plus = device("plus"); plus.d.images = false;
      plus.d.getImage = async () => { throw new Error("Plus must never read images for upload"); };
      await syncOneConversation(plus.d, "plus");
      const remote = await request({ action: "get", conversationId: "plus" });
      assert.deepEqual(remote.document.assets, []);
      assert.equal(remote.document.session.messages.length, 6);
      assert.deepEqual(remote.document.session.messages[3].evaluation, history("plus").messages[3].evaluation);
      assert.doesNotMatch(stableJson(remote.document), /imageIds|data:image|ai-version/);
      const blob = new Blob(["not allowed"], { type: "image/jpeg" });
      await assert.rejects(imageRequest(await contentHash(new Uint8Array(await blob.arrayBuffer())), blob), { status: 403 });
      existing.d.images = false;
      existing.edit(s => s.messages.push({ id: "msg-8-plus", role: "user", displayText: "降级后文字继续" }));
      await syncOneConversation(existing.d, "downgrade");
      const after = await request({ action: "get", conversationId: "downgrade" });
      assert.deepEqual(after.document.assets, before.document.assets);
      assert.equal(after.document.session.messages.length, 7);
      imageAccess = true;
    });
    await t.test("malformed links/missing images reject instead of saving partial history; other owner cannot read", async () => {
      const a = device("bad");
      const snapshot = await buildConversationDocument(history("bad"), true, a.d.getImage);
      snapshot.document.assets[0].messageId = "not-a-message";
      assert.throws(() => validateConversation(snapshot.document), /invalid_image_link/);
      const bad = history("bad"); bad.messages[3].evaluation!.targetMessageId = "missing";
      await assert.rejects(buildConversationDocument(bad, true, a.d.getImage), /dangling_learning_state/);
      a.blobs.delete("followup-version");
      await assert.rejects(syncOneConversation(a.d, "bad"), /缺少/);
      assert.equal((await request({ action: "get", conversationId: "roundtrip" }, bob)).row, null);
      const original = await request({ action: "get", conversationId: "roundtrip" });
      await assert.rejects(imageRequest(original.document.assets[0].hash, undefined, bob), { status: 404 });
    });
    await t.test("every plan paginates the entire index without a 30-session window", async () => {
      for (let n = 0; n < 133; n++) {
        const h = await contentHash(`archive-${n}`);
        await db.query("insert into study_conversations values($1,$2,1,$3,$4,'text',clock_timestamp())", [bob, `archive-${n}`, h, `${bob}/documents/${h}.json`]);
      }
      assert.equal((await request({ action: "list" }, bob)).rows.length, 100);
      imageAccess = false;
      assert.equal((await request({ action: "list" }, bob)).rows.length, 100);
      assert.equal((await db.query("select * from study_conversations where user_id=$1", [bob])).rows.length, 133);
      const second = await request({ action: "list", offset: 100 }, bob);
      assert.equal(second.rows.length, 33);
      assert.equal(second.nextOffset, null);
      const first = await request({ action: "list" }, bob);
      await request({ action: "delete", conversationId: first.rows[0].conversation_id }, bob);
      const filtered = await request({ action: "list" }, bob);
      assert.equal(filtered.rows.length, 99);
      assert.equal(filtered.nextOffset, 100, "deleted rows do not shift the catalog pagination cursor");
      assert.equal((await request({ action: "list", offset: filtered.nextOffset }, bob)).rows.length, 33);
      imageAccess = true;
    });
    await t.test("explicit deletion fences only one account/id and stale put cannot revive it", async () => {
      const one = device("delete-one"); one.d.images = false;
      const two = device("delete-two"); two.d.images = false;
      await syncOneConversation(one.d, "delete-one"); await syncOneConversation(two.d, "delete-two");
      const built = await buildConversationDocument(one.local()[0], false, one.d.getImage);
      assert.equal((await request({ action: "delete", conversationId: "delete-one" })).deleted, true);
      assert.equal((await request({ action: "get", conversationId: "delete-one" })).row, null);
      assert.equal((await request({ action: "get", conversationId: "delete-one" })).deleted, true);
      assert.ok((await request({ action: "get", conversationId: "delete-two" })).document);
      const retry = await rawRequest({ action: "put", conversationId: "delete-one", expectedRevision: 1,
        operationId: await conversationOperationId("delete-one", 1, built.hash), document: built.document });
      assert.equal(retry.status, 409); assert.equal(retry.body.reason, "conversation_deleted");
      const listing = await request({ action: "list" });
      assert.ok(!listing.rows.some((row: any) => row.conversation_id === "delete-one"));
      assert.ok(listing.deletedIds.includes("delete-one"));
      await request({ action: "put", conversationId: "delete-one", expectedRevision: 0,
        operationId: await conversationOperationId("delete-one", 0, built.hash), document: built.document }, bob);
      assert.ok((await request({ action: "get", conversationId: "delete-one" }, bob)).document);
      assert.equal((await rawRequest({ action: "delete", conversationId: "tm:other" })).status, 400);
      assert.equal((await rawRequest({ action: "delete", conversationId: ["delete-two"] })).status, 400);
    });
    await t.test("large Unicode display metadata never reduces the legal document size budget", async () => {
      const one = device("unicode-summary"); one.d.images = false;
      one.edit(local => { local.title = "😀标题".repeat(3000); local.subject = "long-subject-".repeat(1000); });
      await syncOneConversation(one.d, "unicode-summary");
      const remote = await request({ action: "get", conversationId: "unicode-summary" });
      assert.equal(remote.document.session.title, "😀标题".repeat(3000));
      const listed = (await request({ action: "list" })).rows.find((row: any) => row.conversation_id === "unicode-summary");
      assert.equal(listed.summary.id, "unicode-summary");
      assert.ok(new TextEncoder().encode(JSON.stringify(listed.summary)).byteLength <= 1500);
    });
    await t.test("SQL denies direct browser writes/RPC; wrong revision is CAS conflict", async () => {
      await assert.rejects(db.exec(`set role authenticated; insert into study_conversations values('${alice}','attack',1,'x','x','text',now());`), /permission denied/);
      await db.exec("reset role");
      await assert.rejects(db.exec(`set role authenticated; select commit_study_conversation('${alice}','attack',0,'x','x','x','text');`), /permission denied/);
      await db.exec("reset role");
      const h = "a".repeat(64);
      const result = await db.query<any>("select commit_study_conversation($1,'roundtrip',0,$2,$3,$4,'text') as r", [alice, h, h, `${alice}/documents/${h}.json`]);
      assert.equal(result.rows[0].r.reason, "conversation_conflict");
    });
    await t.test("missing/corrupt R2 document cannot restore a summary; cancellation prevents local adoption", async () => {
      const remote = await request({ action: "get", conversationId: "roundtrip" });
      const key = remote.row.object_key, stored = objects.get(key);
      objects.delete(key);
      const a = device("roundtrip", []);
      await assert.rejects(restoreConversation(a.d, "roundtrip", null));
      assert.equal(a.local().length, 0);
      objects.set(key, stored);
      a.abort.abort();
      await assert.rejects(syncConversations(a.d));
      assert.equal(a.local().length, 0);
    });
    await t.test("hash-matching invalid stored schema-1 documents fail GET and PUT without replacing cloud state", async () => {
      const cases = [
        ["invalid-json", new TextEncoder().encode("{")],
        ["missing-assets", undefined],
        ["validation-failure", undefined],
      ] as const;
      for (const [suffix, suppliedBytes] of cases) {
        const id = `legacy-invalid-${suffix}`;
        await syncOneConversation(device(id).d, id);
        const remote = await request({ action: "get", conversationId: id });
        const key = remote.row.object_key;
        const stored = objects.get(key);
        const invalidDocument = suffix === "missing-assets"
          ? { schemaVersion: 1, imageMode: "text", session: remote.document.session }
          : suffix === "validation-failure"
            ? { ...remote.document, session: { ...remote.document.session, messages: [] } }
            : null;
        const bytes = suppliedBytes || new TextEncoder().encode(JSON.stringify(invalidDocument));
        const matchingHash = await contentHash(bytes);
        objects.set(key, { ...stored, bytes: new Uint8Array(bytes) });
        await db.query("update study_conversations set content_hash=$1 where user_id=$2 and conversation_id=$3", [matchingHash, alice, id]);

        const putsBefore = puts, commitsBefore = commits;
        const get = await rawRequest({ action: "get", conversationId: id });
        assert.equal(get.status, 503, `${suffix} GET`);
        assert.deepEqual(get.body, { error: cloudServerCopy.conversationInvalid, reason: "conversation_document_invalid" });

        const replacement = (await buildConversationDocument(history(id), false, async () => null)).document;
        const replacementHash = await contentHash(stableJson(replacement));
        const operationId = await conversationOperationId(id, remote.row.revision, replacementHash);
        const put = await rawRequest({ action: "put", conversationId: id, expectedRevision: remote.row.revision, operationId, document: replacement });
        assert.equal(put.status, 503, `${suffix} PUT`);
        assert.deepEqual(put.body, { error: cloudServerCopy.originalInvalid, reason: "conversation_document_invalid" });
        assert.equal(puts, putsBefore);
        assert.equal(commits, commitsBefore);
        const current = await db.query<any>("select revision,content_hash,object_key from study_conversations where user_id=$1 and conversation_id=$2", [alice, id]);
        assert.equal(current.rows[0].revision, remote.row.revision);
        assert.equal(current.rows[0].content_hash, matchingHash);
        assert.equal(current.rows[0].object_key, key);
        assert.deepEqual(objects.get(key).bytes, bytes);
      }
    });
    await t.test("practice diagramForbid survives native Worker R2/SQL writes and a second device restore", async () => {
      const a = device("practice-forbid-roundtrip");
      a.edit(session => { session.diagramForbid = ["(1, 2)", "x=1"]; });
      await syncOneConversation(a.d, "practice-forbid-roundtrip");
      const remote = await request({ action: "get", conversationId: "practice-forbid-roundtrip" });
      assert.deepEqual(remote.document.session.diagramForbid, ["(1, 2)", "x=1"]);
      const b = device("practice-forbid-roundtrip", []);
      await syncOneConversation(b.d, "practice-forbid-roundtrip");
      assert.deepEqual(b.local()[0].diagramForbid, ["(1, 2)", "x=1"]);
      assert.equal(b.local()[0].answer, undefined);
    });
    await t.test("legacy cloud writer omission keeps local practice labels but explicit empty lists clear them", async () => {
      const a = device("practice-forbid-legacy");
      a.edit(session => { session.diagramForbid = ["x=1"]; });
      await syncOneConversation(a.d, "practice-forbid-legacy");
      const b = device("practice-forbid-legacy", []);
      await syncOneConversation(b.d, "practice-forbid-legacy");
      b.edit(session => { delete session.diagramForbid; });
      await syncOneConversation(b.d, "practice-forbid-legacy");
      const remote = await request({ action: "get", conversationId: "practice-forbid-legacy" });
      assert.equal(remote.document.session.diagramForbid, undefined);
      await restoreConversation(a.d, "practice-forbid-legacy", structuredClone(a.local()[0]));
      assert.deepEqual(a.local()[0].diagramForbid, ["x=1"]);
      b.edit(session => { session.diagramForbid = []; });
      await syncOneConversation(b.d, "practice-forbid-legacy");
      await restoreConversation(a.d, "practice-forbid-legacy", structuredClone(a.local()[0]));
      assert.deepEqual(a.local()[0].diagramForbid, []);
      a.edit(session => { session.diagramForbid = ["x=1"]; });
      b.edit(session => { delete session.diagramForbid; session.problem = "A different practice question."; });
      await syncOneConversation(b.d, "practice-forbid-legacy");
      await restoreConversation(a.d, "practice-forbid-legacy", structuredClone(a.local()[0]));
      assert.equal(a.local()[0].diagramForbid, undefined);
    });
    await t.test("invalid practice forbid metadata is rejected before native cloud storage", async () => {
      for (const value of ["x=1", [7], [""], ["x".repeat(41)], Array.from({ length: 13 }, () => "x=1")]) {
        const snapshot = await buildConversationDocument(history("invalid-forbid"), false, async () => null);
        snapshot.document.session.diagramForbid = value;
        assert.throws(() => validateConversation(snapshot.document), /invalid_diagram_forbid/);
        await assert.rejects(request({ action: "put", conversationId: "invalid-forbid", expectedRevision: 0,
          operationId: "b".repeat(64), document: snapshot.document }), { reason: "invalid_diagram_forbid", status: 400 });
      }
      assert.equal((await db.query("select * from study_conversations where conversation_id='invalid-forbid'")).rows.length, 0);
    });
    assert.ok(puts > 0 && commits > 0);
  } finally { await db.close(); }
});

test("stream limit rejects chunked oversize body without accepting a prefix", async () => {
  const request = new Request("https://app.test", { method: "POST", body: new ReadableStream({ start(c) { c.enqueue(new Uint8Array(5)); c.enqueue(new Uint8Array(6)); c.close(); } }), duplex: "half" } as RequestInit);
  await assert.rejects(boundedBytes(request, 10), { reason: "conversation_too_large", statusCode: 413 });
});

test("P4 access: text syncs on every plan (free included, 2026-10-17); pictures only on Pro / Max / lifetime / developer", async () => {
  const cases = [
    { plan: "free", writable: true, images: false },
    { plan: "plus", writable: true, images: false },
    { plan: "pro", writable: true, images: true },
    { plan: "max", writable: true, images: true },
    { plan: "lifetime", unlocked: true, writable: true, images: true },
    { plan: "free", admin: true, writable: true, images: true },
    { plan: "pro", expired: true, writable: true, images: false },
  ];
  for (const c of cases) {
    const client: any = { from: (table: string) => {
      const builder: any = {
        select: () => builder, eq: () => builder, not: () => builder, limit: () => builder,
        maybeSingle: async () => ({ error: null, data: table === "admin_users" ? c.admin ? { user_id: alice } : null
          : table === "usage_entitlements" ? { plan_key: c.plan, unlocked: c.unlocked || false, period_ends_at: c.expired ? "2000-01-01T00:00:00Z" : "2100-01-01T00:00:00Z", quota_limit: 100, quota_used: 0 } : null }),
      };
      return builder;
    } };
    assert.deepEqual(await conversationAccess(client, alice), { writable: c.writable, images: c.images, teammatesWritable: Boolean(c.admin || c.unlocked || (!c.expired && c.plan !== "free")) }, JSON.stringify(c));
  }
});


test("conversation listing bounds deletion and summary lookups to groups of 25", async () => {
  const rows = Array.from({ length: 100 }, (_, i) => ({ conversation_id: `bounded-${i}`, content_hash: String(i).padStart(64, "0"), revision: 1 }));
  let active = 0, peak = 0, heads = 0;
  const chain: any = {};
  for (const method of ["select", "eq", "not", "order", "range"]) chain[method] = () => chain;
  chain.then = (resolve: any) => Promise.resolve({ data: rows, error: null }).then(resolve);
  const handler = createConversationHandler({ getClient: () => ({ from: () => chain } as any), requireUser: async () => ({ id: alice } as any), access: async () => ({ writable: true, images: false }) });
  const response = await handler(new Request("https://app.test/api/conversations", { method: "POST", body: JSON.stringify({ action: "list" }) }), { R2_CONVERSATIONS: {
    head: async (key: string) => {
      active++; heads++; peak = Math.max(peak, active);
      await new Promise(resolve => setImmediate(resolve));
      active--;
      if (!key.includes("/documents/")) return key.includes("bounded-0") ? {} : null;
      const hash = key.split("/").pop()!.replace(".json", "");
      const i = Number(hash);
      return { customMetadata: { account_id: alice, sha256: hash, history_summary: JSON.stringify({ id: `bounded-${i}`, problem: "Question", messages: [] }) } };
    },
  } } as any);
  assert.equal(response.status, 200);
  const result = await response.json() as any;
  assert.equal(peak, 25);
  assert.equal(heads, 199);
  assert.equal(result.rows.length, 99);
  assert.deepEqual(result.deletedIds, ["bounded-0"]);
  assert.equal(result.nextOffset, 100);
  assert.equal(result.rows[0].summary.id, "bounded-1");
});
