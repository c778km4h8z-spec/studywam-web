import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { indexedDB } from "fake-indexeddb";
import { featuresForPlan } from "../shared/billing.ts";
import { notebookStudyEnabled } from "../shared/runtimeFlags.ts";
import { preserveNotebookStudyPlacement } from "../shared/notebookStudy.ts";
import { mergeNotebookAwarePush } from "../shared/notebooks.ts";
import { contentHash, conversationOperationId, stableJson, validateConversation } from "../shared/conversationCloud.ts";
import { validateConversation as validateLegacyConversation } from "./fixtures/pre-notebook-study-conversation.ts";
import { sanitizeRecordPayload } from "../cloudflare/api/backup/records.ts";
import { pushRecords } from "../cloudflare/api/backup/store.ts";
import { createNotebookStudySettingsHandler, deleteNotebookStudySettings, loadNotebookStudyAccess } from "../cloudflare/api/notebookStudy/settings.ts";
import { createConversationHandler } from "../cloudflare/api/handlers/conversations.ts";
import { buildConversationDocument, localConversationHash, syncOneConversation } from "../src/cloud/conversationSync.ts";
import type { ConversationSyncDependencies } from "../src/cloud/conversationSync.ts";
import type { ConversationSyncRecord } from "../src/cloud/conversationStorage.ts";
import { listHistorySessions, mergeLocalStudyBackupRecords, saveHistorySession } from "../src/localStudyStorage.ts";
import { toCloudRecord, mergeCloudStudyRecords } from "../src/cloudStudySync.ts";

Object.defineProperty(globalThis, "indexedDB", { value: indexedDB, configurable: true });
type Row = Record<string, any>;
const owner = "00000000-0000-4000-8000-000000000001";
const book = { id: "nb-migrated-math", name: "Math", cover: "plain", sections: [], sortOrder: 0,
  createdAt: "2026-10-01T00:00:00Z", updatedAt: "2026-10-01T00:00:00Z" };

/** Offline platform boundaries only. SQL is inspected below, never executed. */
class Client {
  tables: Record<string, Row[]> = {
    admin_users: [], payment_orders: [], study_conversations: [], notebook_study_conversation_placement: [], notebook_study_settings: [], study_backup_sync_state: [],
    usage_entitlements: [{ user_id: owner, plan_key: "max", period_ends_at: "2100-01-01T00:00:00Z" }],
    study_records: [{ id: "00000000-0000-4000-8000-000000000010", user_id: owner, record_type: "notebook", local_id: book.id, subject: null, payload: book, deleted_at: null,
      created_at: book.createdAt, updated_at: book.updatedAt }],
  };
  reads: string[] = [];
  calls: string[] = [];
  receipts = new Map<string, Row>();
  failCleanup = false;
  beforeBackupCas: (() => void) | null = null;
  from(table: string) {
    this.reads.push(table);
    const filters: ((row: Row) => boolean)[] = [];
    let removing = false;
    const execute = () => {
      const rows = (this.tables[table] || []).filter(row => filters.every(filter => filter(row)));
      if (removing) {
        if (this.failCleanup) return { data: null, error: new Error("cleanup_failed") };
        this.tables[table] = (this.tables[table] || []).filter(row => !rows.includes(row));
      }
      return { data: removing ? null : structuredClone(rows), error: null };
    };
    const query: any = {
      select: () => query, order: () => query, range: () => query, limit: () => query,
      eq: (key: string, value: unknown) => { filters.push(row => row[key] === value); return query; },
      is: (key: string, value: unknown) => query.eq(key, value),
      in: (key: string, values: unknown[]) => { filters.push(row => values.includes(row[key])); return query; },
      not: (key: string, _operator: string, value: unknown) => { filters.push(row => row[key] !== value); return query; },
      delete: () => { removing = true; return query; },
      maybeSingle: async () => { const result = execute(); return { data: result.data?.[0] || null, error: result.error }; },
      upsert: async (input: Row | Row[]) => {
        for (const row of Array.isArray(input) ? input : [input]) {
          const rows = this.tables[table] ||= [];
          const old = rows.find(candidate => candidate.user_id === row.user_id && (table !== "study_records"
            || (candidate.record_type === row.record_type && candidate.local_id === row.local_id)));
          if (old) Object.assign(old, row); else rows.push(structuredClone(row));
        }
        return { data: null, error: null };
      },
      then: (resolve: (value: unknown) => unknown, reject?: (cause: unknown) => unknown) => Promise.resolve(execute()).then(resolve, reject),
    };
    return query;
  }
  rpc(name: string, p: Row) {
    if (name === "max_gift_project_entitlement") return { abortSignal: async () => ({ data: this.tables.usage_entitlements.find(row => row.user_id === p.p_user) || null, error: null }) };
    this.calls.push(name);
    if (name === "study_backup_compare_and_set") {
      const before = this.beforeBackupCas;
      this.beforeBackupCas = null;
      before?.();
      const rows = this.tables.study_records;
      const current = rows.find(row => row.user_id === p.p_user_id && row.record_type === p.p_record_type && row.local_id === p.p_local_id);
      const fields = ["id", "subject", "payload", "deleted_at", "updated_at", "created_at"];
      const sameSnapshot = current && p.p_expected && fields.every(field => {
        assert.ok(Object.hasOwn(p.p_expected, field), `CAS snapshot must contain ${field}`);
        if (field.endsWith("_at")) return current[field] === null || p.p_expected[field] === null
          ? current[field] === p.p_expected[field] : Date.parse(current[field]) === Date.parse(p.p_expected[field]);
        return stableJson(current[field]) === stableJson(p.p_expected[field]);
      });
      if ((p.p_expected === null && current) || (p.p_expected !== null && !sameSnapshot)) {
        return { data: { applied: false }, error: null };
      }
      assert.deepEqual(Object.keys(p.p_record).sort(), ["created_at", "deleted_at", "payload", "subject", "updated_at"], "only the trusted RPC arguments own identity");
      const next = { id: current?.id || crypto.randomUUID(), user_id: p.p_user_id, record_type: p.p_record_type, local_id: p.p_local_id,
        ...structuredClone(p.p_record) };
      if (current) Object.assign(current, next); else rows.push(next);
      return { data: { applied: true }, error: null };
    }
    if (name === "study_backup_prune_history") {
      const stale = this.tables.study_records.filter(row => row.user_id === p.p_user_id && row.record_type === "history" && row.deleted_at === null)
        .sort((a, b) => Date.parse(b.updated_at) - Date.parse(a.updated_at) || String(b.id).localeCompare(String(a.id))).slice(30);
      for (const row of stale) {
        const timestamp = new Date(Math.max(Date.parse(p.p_deleted_at), Date.parse(row.updated_at) + 1)).toISOString();
        Object.assign(row, { subject: null, payload: {}, updated_at: timestamp, deleted_at: timestamp });
      }
      return { data: stale.length, error: null };
    }
    if (name === "cleanup_notebook_study_settings") {
      if (this.failCleanup) return { data: null, error: new Error("cleanup_failed") };
      const liveTombstones = this.tables.study_records.filter(row => row.user_id === p.p_user_id
        && row.record_type === "notebook" && row.deleted_at && p.p_notebook_ids.includes(row.local_id)).map(row => row.local_id);
      this.tables.notebook_study_settings = this.tables.notebook_study_settings.filter(row => row.user_id !== p.p_user_id || !liveTombstones.includes(row.notebook_id));
      return { data: liveTombstones.length, error: null };
    }
    if (name === "put_notebook_study_settings") {
      const rows = this.tables.notebook_study_settings;
      const row = rows.find(row => row.user_id === p.p_user_id && row.notebook_id === p.p_notebook_id);
      const next = { user_id: p.p_user_id, notebook_id: p.p_notebook_id, brief: p.p_brief, updated_at: p.p_updated_at };
      if (!row) rows.push(next); else if (Date.parse(next.updated_at) > Date.parse(row.updated_at)) Object.assign(row, next);
      return { data: { ok: true }, error: null };
    }
    assert.ok(["commit_study_conversation", "commit_notebook_study_conversation"].includes(name));
    const rows = this.tables.study_conversations;
    const current = rows.find(row => row.user_id === p.p_user_id && row.conversation_id === p.p_conversation_id);
    const key = `${p.p_user_id}:${p.p_conversation_id}:${p.p_operation_id}`;
    const prior = this.receipts.get(key);
    if (prior) return { data: { ...prior, replayed: true }, error: null };
    if ((current?.revision || 0) !== p.p_expected_revision) return { data: { ok: false, reason: "conversation_conflict" }, error: null };
    const next = { user_id: p.p_user_id, conversation_id: p.p_conversation_id, revision: p.p_expected_revision + 1,
      content_hash: p.p_content_hash, object_key: p.p_object_key, image_mode: p.p_image_mode };
    if (current) Object.assign(current, next); else rows.push(next);
    if (name === "commit_notebook_study_conversation") {
      const placements = this.tables.notebook_study_conversation_placement;
      const previous = placements.find(row => row.user_id === p.p_user_id && row.conversation_id === p.p_conversation_id);
      const incoming = preserveNotebookStudyPlacement(previous && { notebookId: previous.notebook_id, studyMode: previous.study_mode }, p.p_placement);
      const placement = { user_id: p.p_user_id, conversation_id: p.p_conversation_id, notebook_id: incoming.notebookId ?? null,
        study_mode: incoming.studyMode ?? null, revision: next.revision };
      if (previous) Object.assign(previous, placement); else placements.push(placement);
    }
    const receipt = { ok: true, revision: next.revision, contentHash: next.content_hash };
    this.receipts.set(key, receipt);
    return { data: receipt, error: null };
  }
}

function settingsApi(client: Client) {
  const handler = createNotebookStudySettingsHandler({ getClient: () => client as any, requireUser: async () => ({ id: owner }) as any });
  return async (body: unknown, flag = "true") => {
    const response = await handler(new Request("https://app.test/api/notebook-study", { method: "POST", body: JSON.stringify(body) }), { NOTEBOOK_STUDY_ENABLED: flag } as any);
    return { status: response.status, body: await response.json() as Row };
  };
}

test("F11 uses effective four-plan entitlements, expired Max, lifetime, Developer and pending Max", async () => {
  for (const scenario of [
    { plan: "free", writable: false }, { plan: "plus", writable: false }, { plan: "pro", writable: false }, { plan: "max", writable: true },
    { plan: "max", expired: true, writable: false }, { plan: "lifetime", unlocked: true, writable: true },
    { plan: "free", developer: true, writable: true }, { plan: "free", pending: true, writable: true },
  ]) {
    const client = new Client();
    Object.assign(client.tables.usage_entitlements[0], { plan_key: scenario.plan, unlocked: scenario.unlocked || false,
      period_ends_at: scenario.expired ? "2000-01-01T00:00:00Z" : "2100-01-01T00:00:00Z" });
    if (scenario.developer) client.tables.admin_users.push({ user_id: owner });
    if (scenario.pending) client.tables.payment_orders.push({ user_id: owner, status: "pending_review", plan_key: "max",
      payment_kind: "new", advance_tier: "new", expires_at: "2100-01-01T00:00:00Z" });
    assert.deepEqual(await loadNotebookStudyAccess(client as any, owner), { writable: scenario.writable });
    const api = settingsApi(client);
    const result = await api({ action: "put", notebookId: book.id, brief: "Exam revision", updatedAt: "2026-10-13T00:00:00Z" });
    assert.equal(result.status, scenario.writable ? 200 : 403, JSON.stringify(scenario));
    if (!scenario.writable) assert.equal(result.body.reason, "notebook_study_locked");
    assert.equal((await api({ action: "get", notebookId: book.id })).status, 200);
  }
  assert.deepEqual(["free", "plus", "pro", "max"].map(plan => featuresForPlan(plan).notebookStudy), [false, false, false, true]);
});

test("F11 flag closes before any database/client access; only exact true enables", async () => {
  const client = new Client();
  for (const flag of [undefined, "false", "1", "TRUE"]) {
    assert.equal(notebookStudyEnabled({ NOTEBOOK_STUDY_ENABLED: flag }), false);
    const handler = createNotebookStudySettingsHandler({ getClient: () => { throw new Error("disabled must not construct client"); } });
    const response = await handler(new Request("https://app.test", { method: "POST", body: "{}" }), { NOTEBOOK_STUDY_ENABLED: flag } as any);
    assert.equal(response.status, 403);
    assert.equal((await response.json() as Row).reason, "notebook_study_disabled");
  }
  assert.deepEqual(client.reads, []);
});

test("F11 settings enforce ownership, Unicode length, privacy, timestamps and downgrade read-only", async () => {
  const client = new Client(), api = settingsApi(client);
  const put = (brief: unknown, updatedAt: unknown = "2026-10-13T00:00:00Z") => api({ action: "put", notebookId: book.id, brief, updatedAt });
  assert.equal((await put("😀".repeat(500))).status, 200);
  assert.equal((await put("😀".repeat(501))).body.reason, "notebook_brief_too_long");
  assert.equal((await put("Contact me at student@example.com")).body.reason, "notebook_brief_sensitive");
  assert.equal((await put(17)).status, 400);
  assert.equal((await api({ action: ["put"], notebookId: book.id })).status, 400);
  assert.equal((await api({ action: "get", notebookId: book.id, unknown: true })).status, 400);
  assert.equal((await put("test", "invalid")).status, 400);
  await put("new", "2026-10-14T00:00:00Z");
  await put("old", "2026-10-13T00:00:00Z");
  assert.equal((await api({ action: "get", notebookId: book.id })).body.settings.brief, "new");
  client.tables.usage_entitlements[0].plan_key = "free";
  assert.equal((await api({ action: "get", notebookId: book.id })).body.settings.brief, "new");
  assert.equal((await put("blocked")).status, 403);
  assert.equal((await api({ action: "get", notebookId: "other-owner-book" })).status, 404);
  client.tables.study_records[0].deleted_at = "2026-10-15T00:00:00Z";
  assert.equal((await api({ action: "get", notebookId: book.id })).status, 404);
});

test("F11 chunked settings body cancels and rejects before collecting more than 8192 bytes", async () => {
  const client = new Client();
  let cancelled = false;
  const handler = createNotebookStudySettingsHandler({ getClient: () => client as any, requireUser: async () => ({ id: owner }) as any });
  const request = new Request("https://app.test", { method: "POST", body: new ReadableStream({
    start(controller) { controller.enqueue(new Uint8Array(8192)); controller.enqueue(new Uint8Array(1)); },
    cancel() { cancelled = true; },
  }), duplex: "half" } as RequestInit);
  const response = await handler(request, { NOTEBOOK_STUDY_ENABLED: "true" } as any);
  assert.equal(response.status, 413); assert.equal(cancelled, true);
  assert.deepEqual(client.reads, []);
});

test("F11 preserves placement on legacy local saves, backups and server summary merging; null clears", async () => {
  const source = { id: "f11-local", ownerId: owner, notebookId: book.id, studyMode: "learn" as const,
    updatedAt: "2026-10-13T00:00:00Z", messages: [{ id: "msg-f11", role: "user", displayText: "Question" }] };
  await saveHistorySession(source, { prune: false });
  const { notebookId: _book, studyMode: _mode, ...legacy } = source;
  await saveHistorySession({ ...legacy, updatedAt: "2026-10-14T00:00:00Z" }, { prune: false });
  await mergeLocalStudyBackupRecords({ ownerId: owner, sessions: [{ ...legacy, updatedAt: "2026-10-15T00:00:00Z" }], prune: false });
  const restored = (await listHistorySessions(owner, { prune: false })).find(row => row.id === source.id)!;
  assert.equal(restored.notebookId, book.id); assert.equal(restored.studyMode, "learn");
  assert.deepEqual(sanitizeRecordPayload("history", source).notebookId, book.id);
  const cloud = toCloudRecord("history", source)!;
  assert.equal(cloud.payload.notebookId, book.id);
  const summary = mergeCloudStudyRecords({}, [cloud], { historyOwnerId: owner });
  assert.equal(summary.historySessions[0].notebookId, book.id);
  const olderWriter = { ...cloud, updatedAt: "2026-10-15T00:00:00Z", payload: { question: "Legacy summary" } };
  assert.equal(mergeCloudStudyRecords(summary, [olderWriter], { historyOwnerId: owner }).historySessions[0].studyMode, "learn");
  const current = { payload: { notebookId: book.id, studyMode: "learn" }, updated_at: source.updatedAt };
  const merged = mergeNotebookAwarePush({ recordType: "history", localId: source.id, payload: { question: "Question" } as Record<string, unknown>,
    updatedAt: "2026-10-15T00:00:00Z", createdAt: null, deletedAt: null }, current)!;
  assert.equal(merged.payload.notebookId, book.id); assert.equal(merged.payload.studyMode, "learn");
  assert.deepEqual(preserveNotebookStudyPlacement(source, { notebookId: null, studyMode: null }), { notebookId: null, studyMode: null });
  assert.deepEqual(preserveNotebookStudyPlacement(source, { notebookId: "other-book" }), { notebookId: "other-book" });
});

test("F11 P4 sidecar survives old-client rewrites, new-device restore, stale writes and replay without changing hash receipts", async () => {
  const client = new Client(), objects = new Map<string, Row>();
  const bucket: any = {
    put: async (key: string, bytes: Uint8Array, metadata: Row) => { objects.set(key, { bytes: new Uint8Array(bytes), ...metadata }); return { key }; },
    head: async (key: string) => { const object = objects.get(key); return object && { ...object, size: object.bytes.length }; },
    get: async (key: string) => { const object = objects.get(key); return object && { ...object, body: new Blob([object.bytes]).stream() }; },
  };
  const handler = createConversationHandler({ getClient: () => client as any, requireUser: async () => ({ id: owner }) as any,
    access: async () => ({ writable: true, images: false }) });
  const request = async (body: Row, flag = "true") => {
    const response = await handler(new Request("https://app.test/api/conversations", { method: "POST", body: JSON.stringify(body) }),
      { NOTEBOOK_STUDY_ENABLED: flag, R2_CONVERSATIONS: bucket } as any);
    const result = await response.json() as Row;
    if (!response.ok) throw Object.assign(new Error(result.error), { status: response.status, reason: result.reason });
    return result;
  };
  const session = { id: "f11-p4", notebookId: book.id, studyMode: "learn", messages: [{ id: "msg-p4", role: "user", displayText: "Question" }] };
  const first = await buildConversationDocument(session, false, async () => null);
  validateLegacyConversation(first.document);
  assert.equal(first.document.session.notebookId, undefined);
  assert.deepEqual(first.placement, { notebookId: book.id, studyMode: "learn" });
  const body = { action: "put", conversationId: session.id, expectedRevision: 0, document: first.document, placement: first.placement,
    operationId: await conversationOperationId(session.id, 0, first.hash, first.placement) };
  assert.equal((await request(body)).contentHash, first.hash);
  const old = structuredClone(first.document);
  old.session.messages.push({ id: "msg-old-writer", role: "user", displayText: "Legacy edit" });
  const oldHash = await contentHash(stableJson(old));
  const { placement: _placement, ...oldBody } = body;
  assert.equal((await request({ ...oldBody, expectedRevision: 1, document: old, operationId: await conversationOperationId(session.id, 1, oldHash) })).contentHash, oldHash);
  const remote = await request({ action: "get", conversationId: session.id });
  assert.equal(await contentHash(stableJson(remote.document)), remote.row.content_hash);
  assert.equal(remote.document.session.notebookId, undefined);
  validateLegacyConversation(remote.document);
  assert.deepEqual(remote.placement, { notebookId: book.id, studyMode: "learn" });
  let restored: Row | null = null;
  const dependencies: ConversationSyncDependencies = {
    ownerId: owner, images: false, writable: true, signal: new AbortController().signal,
    listLocal: async () => [], getImage: async () => null, state: async () => ({}), request,
    upload: async () => { throw new Error("no image upload"); }, download: async () => { throw new Error("no image download"); },
    restore: async (_expected, value) => { restored = value; },
  };
  await syncOneConversation(dependencies, session.id);
  assert.equal(restored!.notebookId, book.id); assert.equal(restored!.studyMode, "learn");
  assert.equal(restored!.messages.length, 2);
  let upgradeLocal = structuredClone(old.session);
  let upgradeState: ConversationSyncRecord = { baseline: { revision: 2, hash: oldHash, localHash: await localConversationHash(upgradeLocal) } };
  const upgrade: ConversationSyncDependencies = { ...dependencies,
    listLocal: async () => [structuredClone(upgradeLocal)],
    state: async (_id, value) => { if (value) upgradeState = structuredClone(value); return upgradeState; },
    restore: async (expected, value) => { assert.deepEqual(upgradeLocal, expected); upgradeLocal = value; },
  };
  const callsBeforeUpgrade = client.calls.length;
  await syncOneConversation(upgrade, session.id);
  assert.equal(upgradeLocal.notebookId, book.id); assert.equal(upgradeLocal.studyMode, "learn");
  assert.equal(client.calls.length, callsBeforeUpgrade);
  assert.equal(upgradeState.baseline!.localHash, await localConversationHash(upgradeLocal));
  assert.equal((await request(body)).replayed, true);
  const reviewPlacement = { notebookId: book.id, studyMode: "review" as const };
  assert.notEqual(body.operationId, await conversationOperationId(session.id, 0, first.hash, reviewPlacement));
  await assert.rejects(request({ ...body, placement: reviewPlacement,
    operationId: await conversationOperationId(session.id, 0, first.hash, reviewPlacement) }), { status: 409 });
  assert.deepEqual((await request({ action: "get", conversationId: session.id })).placement, remote.placement);
  const clearPlacement = { notebookId: null, studyMode: null };
  await request({ ...body, expectedRevision: 2, document: old, placement: clearPlacement,
    operationId: await conversationOperationId(session.id, 2, oldHash, clearPlacement) });
  assert.deepEqual((await request({ action: "get", conversationId: session.id })).placement, { notebookId: null, studyMode: null });
  await request(body);
  assert.deepEqual((await request({ action: "get", conversationId: session.id })).placement, { notebookId: null, studyMode: null });
  client.reads.length = 0;
  const off = await request({ action: "get", conversationId: session.id }, "false");
  assert.equal(off.placement, undefined);
  assert.ok(!client.reads.includes("notebook_study_conversation_placement"));
  client.reads.length = 0;
  await request({ ...body, expectedRevision: 3, document: old, operationId: await conversationOperationId(session.id, 3, oldHash, first.placement) }, "false");
  assert.ok(!client.reads.includes("notebook_study_conversation_placement"));
  assert.equal(client.calls.at(-1), "commit_study_conversation");
  for (const mode of ["unknown", 17]) {
    const invalid = structuredClone(first.document); invalid.session.studyMode = mode;
    assert.throws(() => validateConversation(invalid), /invalid_notebook_study_mode/);
  }
});

test("F11 sync persists the placement envelope through lost acknowledgement, reload and new turns", async () => {
  let local: Row = { id: "f11-retry", notebookId: book.id, studyMode: "learn", messages: [{ id: "msg-retry-1", role: "user", displayText: "Question" }] };
  let state: ConversationSyncRecord = {};
  let remote: Row | null = null;
  let lostAck = true;
  const operations = new Map<string, Row>();
  const bodies: Row[] = [];
  const d: ConversationSyncDependencies = {
    ownerId: owner, images: false, writable: true, signal: new AbortController().signal,
    listLocal: async () => [structuredClone(local)], getImage: async () => null,
    state: async (_id, value) => { if (value) state = structuredClone(value); return structuredClone(state); },
    request: async body => {
      if (body.action === "get") return remote ? structuredClone(remote) : { row: null };
      assert.equal(body.action, "put"); bodies.push(structuredClone(body));
      validateLegacyConversation(body.document);
      const hash = await contentHash(stableJson(body.document));
      assert.equal(body.operationId, await conversationOperationId(body.conversationId, body.expectedRevision, hash, body.placement));
      if (operations.has(body.operationId)) return operations.get(body.operationId);
      const result = { ok: true, revision: body.expectedRevision + 1, contentHash: hash };
      operations.set(body.operationId, result);
      remote = { row: { revision: result.revision, content_hash: hash }, document: body.document, placement: body.placement };
      if (lostAck) { lostAck = false; throw new Error("lost_ack_after_commit"); }
      return result;
    },
    upload: async () => { throw new Error("no upload"); }, download: async () => { throw new Error("no download"); },
    restore: async (expected, value) => { assert.deepEqual(expected, local); local = value; },
  };
  await assert.rejects(syncOneConversation(d, local.id), /lost_ack/);
  assert.deepEqual(state.pending?.placement, { notebookId: book.id, studyMode: "learn" });
  assert.equal(state.pending?.document.session.notebookId, undefined);
  state = structuredClone(state); // durable reload boundary
  local.messages.push({ id: "msg-retry-2", role: "user", displayText: "New local turn" });
  await syncOneConversation(d, local.id);
  assert.equal(bodies[0].operationId, bodies[1].operationId);
  assert.deepEqual(bodies.map(body => body.placement), Array.from({ length: 3 }, () => ({ notebookId: book.id, studyMode: "learn" })));
  assert.equal(remote!.document.session.messages.length, 2);
  assert.equal(state.baseline?.revision, 2); assert.equal(state.pending, undefined);
});

test("F11 modified legacy local history keeps its new turn while the outbound envelope retains sidecar placement", async () => {
  const original = { id: "f11-upgrade-edit", messages: [{ id: "msg-old-1", role: "user", displayText: "Original" }] };
  let local: Row = structuredClone(original);
  const initial = await buildConversationDocument(original, false, async () => null);
  let state: ConversationSyncRecord = { baseline: { revision: 1, hash: initial.hash, localHash: initial.localHash } };
  let remote: Row = { row: { revision: 1, content_hash: initial.hash }, document: initial.document,
    placement: { notebookId: book.id, studyMode: "review" } };
  let putCount = 0;
  local.messages.push({ id: "msg-new-2", role: "user", displayText: "Unsynced new turn" });
  const d: ConversationSyncDependencies = {
    ownerId: owner, images: false, writable: true, signal: new AbortController().signal,
    listLocal: async () => [structuredClone(local)], getImage: async () => null,
    state: async (_id, value) => { if (value) state = structuredClone(value); return structuredClone(state); },
    request: async body => {
      if (body.action === "get") return structuredClone(remote);
      putCount++; assert.equal(body.document.session.messages.length, 2);
      assert.deepEqual(body.placement, remote.placement);
      assert.equal(local.notebookId, undefined); // no remote restore over modified state
      const hash = await contentHash(stableJson(body.document));
      remote = { row: { revision: 2, content_hash: hash }, document: body.document, placement: body.placement };
      return { ok: true, revision: 2, contentHash: hash };
    },
    upload: async () => { throw new Error("no upload"); }, download: async () => { throw new Error("no download"); },
    restore: async (expected, value) => { assert.deepEqual(expected, local); assert.equal(putCount, 1); local = value; },
  };
  await syncOneConversation(d, local.id);
  assert.equal(local.messages.length, 2); assert.equal(local.notebookId, book.id); assert.equal(local.studyMode, "review");
  assert.equal(state.baseline?.localHash, await localConversationHash(local));
});

test("F11 notebook tombstone cleanup is optional, account-scoped and retries after failure", async () => {
  const client = new Client();
  client.tables.notebook_study_settings.push({ user_id: owner, notebook_id: book.id, brief: "Mine" }, { user_id: "other", notebook_id: book.id, brief: "Other" });
  const body = { records: [{ recordType: "notebook", localId: book.id, subject: null, payload: {},
    updatedAt: "2026-10-15T00:00:00Z", deletedAt: "2026-10-15T00:00:00Z" }] };
  await pushRecords(client as any, owner, body, () => new Date("2026-10-15T00:00:00Z"));
  assert.ok(!client.reads.includes("notebook_study_settings"));
  client.failCleanup = true;
  const options = { onNotebookDeleted: (ids: string[]) => deleteNotebookStudySettings(client as any, owner, ids) };
  await assert.rejects(pushRecords(client as any, owner, body, () => new Date(), options));
  client.failCleanup = false;
  // Simulate a newer restoration while the old device's cleanup is delayed.
  client.tables.study_records[0].deleted_at = null;
  client.tables.notebook_study_settings[0].brief = "New restored instructions";
  await deleteNotebookStudySettings(client as any, owner, [book.id]);
  assert.equal(client.tables.notebook_study_settings[0].brief, "New restored instructions");
  client.tables.study_records[0].deleted_at = "2026-10-15T00:00:00Z";
  await pushRecords(client as any, owner, body, () => new Date(), options);
  assert.deepEqual(client.tables.notebook_study_settings, [{ user_id: "other", notebook_id: book.id, brief: "Other" }]);
});

test("combined backup CAS rereads a newer restored notebook before deciding whether T6 cleanup may run", async () => {
  const client = new Client();
  client.tables.notebook_study_settings.push({ user_id: owner, notebook_id: book.id, brief: "Restored instructions" },
    { user_id: "other", notebook_id: book.id, brief: "Other instructions" });
  client.beforeBackupCas = () => Object.assign(client.tables.study_records[0], {
    payload: { ...book, name: "Restored book", updatedAt: "2026-10-17T00:00:00Z" },
    updated_at: "2026-10-17T00:00:00Z", deleted_at: null,
  });
  let cleanupCalls = 0;
  const result = await pushRecords(client as any, owner, { records: [{ recordType: "notebook", localId: book.id,
    subject: null, payload: {}, updatedAt: "2026-10-15T00:00:00Z", deletedAt: "2026-10-15T00:00:00Z" }] },
    () => new Date("2026-10-18T00:00:00Z"), { onNotebookDeleted: async ids => {
      cleanupCalls++;
      await deleteNotebookStudySettings(client as any, owner, ids);
    } });
  assert.equal(result.pushed, 0);
  assert.equal(result.skipped, 1);
  assert.equal(client.calls.filter(name => name === "study_backup_compare_and_set").length, 1);
  assert.equal(cleanupCalls, 0, "a CAS attempt which loses to restoration cannot delete surviving notebook data");
  assert.equal(client.tables.study_records[0].deleted_at, null);
  assert.deepEqual(client.tables.notebook_study_settings.map(row => row.brief), ["Restored instructions", "Other instructions"]);
});

test("F11 migration statically protects tables and RPCs without executing SQL", async () => {
  const sql = await readFile(new URL("../supabase_notebook_study.sql", import.meta.url), "utf8");
  for (const table of ["notebook_study_settings", "notebook_study_conversation_placement"]) {
    assert.match(sql, new RegExp(`create table if not exists public\\.${table}`));
    assert.match(sql, new RegExp(`alter table public\\.${table} enable row level security`));
  }
  assert.match(sql, /revoke all on public\.notebook_study_settings, public\.notebook_study_conversation_placement from public, anon, authenticated/);
  assert.match(sql, /security invoker set search_path = ''/);
  assert.doesNotMatch(sql, /security definer|drop table|alter table public\.study_conversations add/);
  assert.match(sql, /excluded\.updated_at > notebook_study_settings\.updated_at/);
  assert.match(sql, /if not coalesce\(\(receipt->>'ok'\)::boolean, false\) then return receipt/);
  assert.match(sql, /revision = \(receipt->>'revision'\)::bigint/);
  assert.match(sql, /if coalesce\(\(receipt->>'replayed'\)::boolean, false\) then return receipt/);
  assert.match(sql, /local_id = book_id and deleted_at is not null for update/);
  assert.match(sql, /foreign key \(user_id, conversation_id\).*on delete cascade/);
  assert.match(sql, /grant execute on function public\.commit_notebook_study_conversation\(uuid,text,bigint,text,text,text,text,jsonb\) to service_role/);
});
