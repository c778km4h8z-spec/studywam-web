import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import { createTestD1 } from "./support-d1.ts";
import { contentHash, stableJson } from "../shared/conversationCloud.ts";
import { searchHistory } from "../cloudflare/api/history/index.ts";
import { backfillConversationIndex, backfillHasErrors, boundedObjectBytes, cloudflareR2Reader, requireOnlineConfirmation,
  supabaseConversationPage, type ConversationPointer } from "../scripts/d1/backfill-conversation-index.ts";

const A = "11111111-1111-4111-8111-111111111111";
const B = "22222222-2222-4222-8222-222222222222";
const at = "2026-10-20T00:00:00.000Z";
const normal = (id: string, text: string) => ({ schemaVersion: 1, imageMode: "text", assets: [], session: {
  id, updatedAt: at, messages: [{ id: "m1", role: "user", displayText: text }] } });
const teammate = (text: string) => ({ kind: "teammates-segment", schemaVersion: 1, sessionId: "s1", epoch: "epoch1", segment: 0,
  imageMode: "text", messages: [{ id: "tm1", role: "user", text, at }], assets: [] });
async function pointer(user_id: string, conversation_id: string, document: unknown, revision = 1) {
  const bytes = new TextEncoder().encode(stableJson(document));
  const content_hash = await contentHash(bytes);
  return { row: { user_id, conversation_id, revision, content_hash, object_key: `${user_id}/documents/${content_hash}.json` }, bytes };
}
async function db() {
  const d1 = createTestD1();
  d1.sqlite.exec(await readFile(new URL("../d1/0010_conversation_text_index.sql", import.meta.url), "utf8"));
  d1.sqlite.exec(await readFile(new URL("../d1/0011_conversation_text_index_folded.sql", import.meta.url), "utf8"));
  return d1;
}

test("keyset pages across accounts, indexes normal and teammate text, repeats safely, and keeps newer revision", async () => {
  const a = await pointer(A, "c1", normal("c1", "A".repeat(2100)));
  const b = await pointer(A, "tm:s1:0", teammate("teammate Δ É proof"));
  const c = await pointer(B, "c1", normal("c1", "other account"));
  const rows = [a, b, c];
  const d1 = await db();
  const seen: Array<string | null> = [];
  const ports = {
    db: d1,
    page: async (cursor: { user_id: string; conversation_id: string } | null, limit: number) => {
      seen.push(cursor ? `${cursor.user_id}:${cursor.conversation_id}` : null);
      return rows.filter(({ row }) => !cursor || `${row.user_id}\0${row.conversation_id}` > `${cursor.user_id}\0${cursor.conversation_id}`)
        .slice(0, limit).map(({ row }) => row);
    },
    readObject: async (key: string) => new Response(rows.find(({ row }) => row.object_key === key)!.bytes),
  };
  const report = await backfillConversationIndex(ports, 1);
  assert.deepEqual(report, { read: 3, indexed: 3, noText: 0, missing: 0, badPath: 0, badHash: 0, badDocument: 0, readFailed: 0, indexFailed: 0 });
  assert.equal(seen.length, 4);
  assert.equal((await backfillConversationIndex(ports, 2)).indexed, 3);
  assert.equal(Number(d1.sqlite.prepare("select count(*) n from conversation_text_index").get()!.n), 3);
  assert.equal((d1.sqlite.prepare("select text from conversation_text_index where user_id = ? and conversation_id = 'c1'").get(A) as any).text.length, 2000);
  assert.equal((d1.sqlite.prepare("select kind from conversation_text_index where conversation_id = 'tm:s1:0'").get() as any).kind, "teammates");
  assert.deepEqual((await searchHistory(d1, A, "δ é")).map(hit => hit.kind), ["teammates"], "backfilled teammate text is Unicode searchable");
  assert.equal((d1.sqlite.prepare("select text from conversation_text_index where user_id = ? and conversation_id = 'c1'").get(B) as any).text, "other account");
  const newer = await pointer(A, "c1", { ...normal("c1", "new version"), session: { ...normal("c1", "new version").session,
    messages: [{ id: "m1", role: "user", displayText: "new version" }, { id: "new-only", role: "assistant", displayText: "new-only text" }] } }, 2);
  await backfillConversationIndex({ ...ports, page: async () => [newer.row], readObject: async () => new Response(newer.bytes) });
  const older = await pointer(A, "c1", { ...normal("c1", "old version"), session: { ...normal("c1", "old version").session,
    messages: [{ id: "m1", role: "user", displayText: "old version" }, { id: "old-only", role: "assistant", displayText: "old-only text" }] } });
  await backfillConversationIndex({ ...ports, page: async () => [older.row], readObject: async () => new Response(older.bytes) });
  assert.deepEqual(d1.sqlite.prepare("select revision, text from conversation_text_index where user_id = ? and conversation_id = 'c1' order by ordinal").all(A).map(row => ({ ...row })),
    [{ revision: 2, text: "new version" }, { revision: 2, text: "new-only text" }]);
});

test("bad pointers, absent objects, bad hashes and documents are counted without exposing content", async () => {
  const good = await pointer(A, "good", normal("good", "private document text"));
  const wrongPath = { ...good.row, conversation_id: "bad-path", object_key: `${B}/documents/${good.row.content_hash}.json` };
  const missing = { ...good.row, conversation_id: "missing" };
  const badHash = (await pointer(A, "bad-hash", normal("bad-hash", "hash source"))).row;
  const badDoc = await pointer(A, "bad-doc", normal("wrong-id", "private document text"));
  const noText = await pointer(B, "tm:s1", { kind: "teammates-head", schemaVersion: 1, sessionId: "s1", epoch: "e", startedAt: null, calls: 0, segments: 0, messageCount: 0 });
  const rows: ConversationPointer[] = [wrongPath, missing, badHash, badDoc.row, noText.row].sort((a, b) => `${a.user_id}\0${a.conversation_id}`.localeCompare(`${b.user_id}\0${b.conversation_id}`));
  const calls: string[] = [];
  const report = await backfillConversationIndex({ db: await db(), page: async () => rows, readObject: async key => {
    calls.push(key);
    if (key === missing.object_key) return new Response(null, { status: 404 });
    if (key === badHash.object_key) return new Response("tampered");
    if (key === badDoc.row.object_key) return new Response(badDoc.bytes);
    return new Response(noText.bytes);
  } });
  assert.equal(report.badPath, 1);
  assert.equal(report.missing, 1);
  assert.equal(report.badHash, 1);
  assert.equal(report.badDocument, 1);
  assert.equal(report.noText, 1);
  assert.equal(calls.includes(wrongPath.object_key), false);
  assert.equal(backfillHasErrors(report), true);
  assert.doesNotMatch(JSON.stringify(report), /private document text|11111111|22222222/);
});

test("unconfirmed CLI exits before connection, and R2 URL encodes key segments", async () => {
  assert.throws(() => requireOnlineConfirmation([]), /Refusing to connect/);
  assert.throws(() => requireOnlineConfirmation(["--confirm-online"]), /freeze history index writers/);
  const processResult = spawnSync(process.execPath, ["--experimental-strip-types", "scripts/d1/backfill-conversation-index.ts"],
    { cwd: new URL("..", import.meta.url), encoding: "utf8", env: { ...process.env, SUPABASE_URL: "https://invalid.example", CF_API_TOKEN: "secret" } });
  assert.equal(processResult.status, 1);
  assert.match(processResult.stderr, /Refusing to connect/);
  assert.doesNotMatch(processResult.stderr, /secret|invalid\.example/);
  let url = "";
  const read = cloudflareR2Reader({ accountId: "a", bucket: "bucket", apiToken: "token", fetch: async input => {
    url = String(input); return new Response("ok");
  } });
  await read("user/documents/a b.json");
  assert.match(url, /\/objects\/user\/documents\/a%20b\.json$/);
});

test("Supabase keyset pages past punctuation in ids and crosses account boundaries", async () => {
  const rows = [
    { user_id: A, conversation_id: "a", revision: 1, content_hash: "0".repeat(64), object_key: "" },
    { user_id: A, conversation_id: "tm:s1:0", revision: 1, content_hash: "0".repeat(64), object_key: "" },
    { user_id: B, conversation_id: "b", revision: 1, content_hash: "0".repeat(64), object_key: "" },
  ];
  const client: any = { from: () => {
    let result = rows;
    const query: any = { select: () => query, eq: (field: string, value: string) => { result = result.filter(row => (row as any)[field] === value); return query; },
      gt: (field: string, value: string) => { result = result.filter(row => (row as any)[field] > value); return query; },
      order: () => query, limit: (count: number) => Promise.resolve({ data: result.slice(0, count), error: null }) };
    return query;
  } };
  const page = supabaseConversationPage(client);
  assert.deepEqual((await page({ user_id: A, conversation_id: "a" }, 2)).map(row => [row.user_id, row.conversation_id]),
    [[A, "tm:s1:0"], [B, "b"]]);
  assert.deepEqual((await page({ user_id: A, conversation_id: "tm:s1:0" }, 1)).map(row => row.user_id), [B]);
});

test("the backfill accepts source ordering that differs from JavaScript string ordering", async () => {
  const first = await pointer(A, "z", normal("z", "last by JS"));
  const second = await pointer(A, "A", normal("A", "first by JS"));
  let calls = 0;
  const report = await backfillConversationIndex({ db: await db(), page: async () => ++calls === 1 ? [first.row, second.row] : [],
    readObject: async key => new Response(key === first.row.object_key ? first.bytes : second.bytes) }, 2);
  assert.equal(report.indexed, 2);
});

test("R2 stream is bounded even without a trustworthy content-length", async () => {
  await assert.rejects(() => boundedObjectBytes(new Response(new Uint8Array(4 * 1024 * 1024 + 1))), /object_too_large/);
});
