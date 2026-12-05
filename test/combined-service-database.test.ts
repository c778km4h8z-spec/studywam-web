import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import { sm2Update } from "../src/study/sm2.ts";
import { canonicalSession, contentHash, conversationOperationId, stableJson } from "../shared/conversationCloud.ts";
import { canonicalSession as legacyCanonicalSession, validateConversation as legacyValidateConversation } from "./fixtures/pre-notebook-study-conversation.ts";
import { attachConversationSearchMetadata, type ConversationSearchMetadata } from "../shared/conversationSearchMetadata.ts";
import { buildConversationDocument } from "../src/cloud/conversationSync.ts";
import { formatQuotedReply } from "../shared/quotedReply.ts";
import { mergeNotebookAwarePush } from "../shared/notebooks.ts";
import { toCloudRecord } from "../src/cloudStudySync.ts";
import { createConversationHandler } from "../cloudflare/api/handlers/conversations.ts";
import { normalizePushRecord } from "../cloudflare/api/backup/records.ts";
import type { NotebookStudyPlacement } from "../shared/notebookStudy.ts";

const alice = "00000000-0000-4000-8000-000000000001", bob = "00000000-0000-4000-8000-000000000002";
const version = "2026-10-13T10:00:00.000Z";
const files = ["supabase_cloud_backup.sql", "supabase_cloud_backup_service_boundary.sql", "supabase_notebooks.sql",
  "supabase_mcp_review_widgets.sql", "supabase_cloud_backup_cas.sql", "supabase_conversations.sql", "supabase_notebook_study.sql", "supabase_conversation_search_metadata.sql"];
async function database() {
  const db = new PGlite();
  await db.exec(`create role anon; create role authenticated; create role service_role bypassrls;
    create schema auth; create table auth.users(id uuid primary key);
    create function auth.uid() returns uuid language sql as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;
    create table account_restrictions(user_id uuid primary key references auth.users(id),banned boolean default false,deleting boolean default false);`);
  await db.query("insert into auth.users values($1),($2)", [alice, bob]);
  for (const name of files) await db.exec(await readFile(new URL(`../${name}`, import.meta.url), "utf8"));
  await db.query("insert into study_records(user_id,record_type,local_id,payload,updated_at,created_at) values($1,'notebook','book',$2,$3,$3)",
    [alice, { id: "book", name: "Algebra", cover: "plain", sortOrder: 0, sections: [], createdAt: version, updatedAt: version }, version]);
  return db;
}
async function snapshot(db: PGlite, type: string, id: string, user = alice) {
  return (await db.query<{ row: Record<string, any> }>(`select jsonb_build_object('id',id,'subject',subject,'payload',payload,
    'deleted_at',deleted_at,'updated_at',updated_at,'created_at',created_at) as row from study_records where user_id=$1 and record_type=$2 and local_id=$3`, [user, type, id])).rows[0]?.row ?? null;
}
async function cas(db: PGlite, type: string, id: string, expected: unknown, proposal: unknown, user = alice) {
  return (await db.query<{ result: { applied: boolean } }>("select study_backup_compare_and_set($1,$2,$3,$4,$5) as result",
    [user, type, id, expected, proposal])).rows[0]!.result;
}

test("combined CAS + MCP review + notebook metadata preserve the winning student grade and full-snapshot conflict", async () => {
  const db = await database();
  try {
    const source = { id: "card", front: "Undo addition?", back: "Subtract", notebookId: "book", sectionId: null,
      easiness: 2.5, repetition: 2, interval: 6, reviewCount: 4, nextReview: "2026-10-13", status: "active", updatedAt: version,
      selfClaim: { source: "student" }, sourceConversationId: "lesson" };
    const proposal = { subject: "math", payload: source, deleted_at: null, updated_at: version, created_at: version };
    assert.deepEqual(await cas(db, "flashcard", "card", null, proposal), { applied: true });
    const stale = await snapshot(db, "flashcard", "card");
    const binding = [alice, "https://chatgpt.com/oauth/client.json", "combined_review_operation_001", "card", version, "UTC", "know", "a".repeat(64)];
    const prepared = (await db.query<{ value: any }>("select prepare_mcp_review($1,$2,$3,$4,$5,$6,$7,$8) as value", binding)).rows[0]!.value;
    assert.equal(prepared.status, "review_ready");
    const update = sm2Update(source, 3), today = new Date(); today.setUTCHours(0, 0, 0, 0); today.setUTCDate(today.getUTCDate() + update.interval);
    const patch = { ...update, nextReview: today.toISOString().slice(0, 10), reviewCount: 5, status: update.interval >= 60 ? "mastered" : "active" };
    const graded = (await db.query<{ value: any }>("select grade_mcp_review($1,$2,$3,$4,$5,$6,$7,$8,$9) as value", [...binding, patch])).rows[0]!.value;
    assert.equal(graded.status, "review_saved");
    const winner = (await snapshot(db, "flashcard", "card"))!;
    assert.equal(winner.payload.interval, update.interval); assert.equal(winner.payload.reviewCount, 5); assert.equal(winner.payload.notebookId, "book"); assert.equal(winner.payload.sectionId, null);
    assert.deepEqual(winner.payload.selfClaim, source.selfClaim);
    assert.deepEqual(await cas(db, "flashcard", "card", stale, { ...proposal, payload: { ...source, front: "Stale edit" } }), { applied: false });
    assert.deepEqual(await snapshot(db, "flashcard", "card"), winner);
    // The protected-widget trigger also rejects changed bytes at equal time,
    // and CAS must report false when the trigger suppresses the UPDATE.
    assert.deepEqual(await cas(db, "flashcard", "card", winner, { ...proposal, updated_at: winner.updated_at, payload: source }), { applied: false });
    const merged = mergeNotebookAwarePush(normalizePushRecord(toCloudRecord("flashcard", { id: "card", front: "New content", updatedAt: "2090-01-01T00:00:00Z" })!),
      winner);
    assert.equal(merged!.payload.notebookId, "book"); assert.equal(merged!.payload.sectionId, null);
    const replay = (await db.query<{ value: any }>("select grade_mcp_review($1,$2,$3,$4,$5,$6,$7,$8,$9) as value", [...binding, patch])).rows[0]!.value;
    assert.deepEqual(replay, { ...graded, replayed: true });
    assert.equal(await snapshot(db, "flashcard", "card", bob), null);
    const count = (await db.query<{ count: number }>("select count(*)::integer as count from study_mcp_review_grants")).rows[0]!.count; assert.equal(count, 1);
    const before = await snapshot(db, "flashcard", "card");
    for (const name of files) await db.exec(await readFile(new URL(`../${name}`, import.meta.url), "utf8"));
    assert.deepEqual(await snapshot(db, "flashcard", "card"), before);
    await db.exec("set role authenticated");
    await assert.rejects(cas(db, "flashcard", "foreign", null, proposal), /permission denied/); await db.exec("reset role");
  } finally { await db.close(); }
});

test("combined bound quote + search citations archive through native P4/R2 with notebook sidecar and legacy CAS writer", async () => {
  const db = await database();
  const objects = new Map<string, any>();
  let userId = alice;
  const client: any = {
    from(table: string) {
      let filters: Array<[string, unknown]> = [];
      const run = async () => {
        // app_settings：#220 起会话处理器先读产品模式；无行即 subscriptions，由套餐决定。
        if (table === "admin_users" || table === "payment_orders" || table === "app_settings") return { data: null, error: null };
        if (table === "usage_entitlements") return { data: { user_id: userId, plan_key: "max", period_ends_at: "2090-01-01T00:00:00Z" }, error: null };
        const rows = (await db.query(`select * from ${table} where ${filters.map(([key], n) => `${key}=$${n + 1}`).join(" and ")}`, filters.map(([, value]) => value))).rows;
        return { data: rows[0] ?? null, error: null };
      };
      const query: any = { select: () => query, eq: (key: string, value: unknown) => { assert.match(key, /^[a-z_]+$/); filters.push([key, value]); return query; },
        not: () => query, limit: () => query, maybeSingle: run };
      return query;
    },
    async rpc(name: string, p: any) {
      assert.ok(["commit_study_conversation", "commit_notebook_study_conversation", "commit_study_conversation_search_metadata"].includes(name));
      const values = [p.p_user_id, p.p_conversation_id, p.p_expected_revision, p.p_operation_id, p.p_content_hash, p.p_object_key, p.p_image_mode,
        ...(name === "commit_notebook_study_conversation" ? [p.p_placement] : name === "commit_study_conversation_search_metadata"
          ? [p.p_placement, p.p_search_metadata, p.p_message_versions] : [])];
      return { data: (await db.query<{ value: any }>(`select ${name}(${values.map((_, n) => `$${n + 1}`).join(",")}) as value`, values)).rows[0]!.value, error: null };
    },
  };
  const bucket: any = { async put(key: string, bytes: Uint8Array, metadata: any) { const row = { ...metadata, size: bytes.length, bytes: bytes.slice() }; objects.set(key, row); return row; },
    async head(key: string) { return objects.get(key) ?? null; }, async get(key: string) { const row = objects.get(key); return row ? { ...row, arrayBuffer: async () => row.bytes.buffer, body: row.bytes } : null; } };
  const handler = createConversationHandler({ getClient: () => client, requireUser: async () => ({ id: userId }) as any, access: async () => ({ writable: true, images: false }) });
  const env: any = { R2_CONVERSATIONS: bucket, NOTEBOOK_STUDY_ENABLED: "true", CONVERSATION_SEARCH_METADATA_ENABLED: "true" };
  const reference = { sessionId: "lesson", messageId: "ai-1", ordinal: 1, text: "Subtract from both sides." };
  const sources = [{ title: "Official syllabus", url: "https://www.cambridgeinternational.org/syllabus", site: "www.cambridgeinternational.org" }];
  const built = await buildConversationDocument({ id: "lesson", historyType: "explain", subject: "math", createdAt: version, updatedAt: version,
    notebookId: "book", studyMode: "ask",
    messages: [{ id: "ai-1", role: "assistant", displayText: reference.text }, { id: "student-2", role: "user", displayText: formatQuotedReply(reference, "Why both sides?", "en"), webSearch: true },
      { id: "ai-3", role: "assistant", displayText: "Keep the equality balanced.", searchSources: sources, searchStatus: "limit_reached" }] }, false, async () => null);
  const original = built.document;
  const put = async (document: typeof original, expectedRevision: number, placement?: NotebookStudyPlacement, searchMetadata?: ConversationSearchMetadata, legacyWorker = false) => {
    const hash = await contentHash(stableJson(document));
    const body = { action: "put", conversationId: "lesson", document, expectedRevision, operationId: await conversationOperationId("lesson", expectedRevision, hash, placement, searchMetadata),
      ...(placement === undefined ? {} : { placement }), ...(searchMetadata === undefined ? {} : { searchMetadata }) };
    const response = await handler(new Request("https://test.invalid/api/conversations", { method: "POST", body: JSON.stringify(body) }), legacyWorker ? { ...env, CONVERSATION_SEARCH_METADATA_ENABLED: "false" } : env);
    return { status: response.status, data: await response.json() as any, hash };
  };
  try {
    legacyValidateConversation(original);
    assert.deepEqual(original.session, legacyCanonicalSession(original.session), "real frozen old reader accepts the exact immutable wire bytes");
    assert.equal(Object.hasOwn(original.session.messages[1], "webSearch"), false);
    assert.equal(Object.hasOwn(original.session.messages[2], "searchSources"), false);
    assert.ok(built.searchMetadata, "search provenance must be retained outside old immutable bytes");
    const first = await put(original, 0, built.placement, built.searchMetadata); assert.equal(first.status, 200, JSON.stringify(first.data));
    const key = `${alice}/documents/${first.hash}.json`; assert.equal(await contentHash(objects.get(key).bytes), first.hash);
    assert.equal(Object.hasOwn(JSON.parse(new TextDecoder().decode(objects.get(key).bytes)).session, "notebookId"), false);
    const legacy = { ...original, session: legacyCanonicalSession({ ...original.session, updatedAt: "2026-10-13T11:00:00Z", title: "Later legacy edit" }) };
    legacyValidateConversation(legacy);
    const second = await put(legacy, 1, undefined, undefined, true); assert.equal(second.status, 200, JSON.stringify(second.data)); assert.equal(second.data.revision, 2);
    const replay = await put(original, 0, built.placement, built.searchMetadata); assert.equal(replay.status, 200); assert.equal(replay.data.replayed, true);
    const getRequest = () => new Request("https://test.invalid/api/conversations", { method: "POST", body: JSON.stringify({ action: "get", conversationId: "lesson" }) });
    const fetched = await handler(getRequest(), env);
    const document: any = await fetched.json(); assert.equal(fetched.status, 200); assert.equal(document.row.content_hash, second.hash); assert.equal(document.row.revision, 2);
    assert.deepEqual(document.placement, { notebookId: "book", studyMode: "ask" }); assert.equal(document.document.session.messages[1].displayText, original.session.messages[1].displayText);
    legacyValidateConversation(document.document);
    assert.equal(document.searchMetadataSupported, true);
    const byMessage = (metadata: ConversationSearchMetadata) => ({ ...metadata, entries: [...metadata.entries].sort((a, b) => a.messageId.localeCompare(b.messageId)) });
    assert.deepEqual(byMessage(document.searchMetadata), byMessage(built.searchMetadata), "a real old RPC writer preserves each exact message-bound sidecar and old receipt replay cannot replace it");
    const restored = attachConversationSearchMetadata(document.document.session, document.searchMetadata);
    assert.equal(restored.messages[1].webSearch, true);
    // The old source list is not stored or returned: the answer only says the web was searched.
    assert.equal((restored.messages[2] as { searchSources?: unknown }).searchSources, undefined);
    assert.equal(restored.messages[2].searchStatus, "searched");
    assert.doesNotMatch(JSON.stringify(document), /cambridgeinternational|Official syllabus/);
    const stale = await put({ ...legacy, session: canonicalSession({ ...legacy.session, title: "Stale overwrite" }) }, 1); assert.equal(stale.status, 409);
    userId = bob; const foreign = await handler(getRequest(), env); assert.equal(foreign.status, 200); assert.equal((await foreign.json() as any).row, null);
    assert.equal((await db.query("select * from notebook_study_conversation_placement")).rows.length, 1);
    assert.equal((await db.query("select * from study_conversation_search_metadata")).rows.length, 1);
  } finally { await db.close(); }
});
