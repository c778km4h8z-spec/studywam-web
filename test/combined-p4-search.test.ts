import test from "node:test";
import assert from "node:assert/strict";
import { buildConversationDocument, localConversationHash, restoreConversation, syncOneConversation, ConversationConflict, type ConversationSyncDependencies } from "../src/cloud/conversationSync.ts";
import { canonicalSession, contentHash, conversationOperationId, stableJson } from "../shared/conversationCloud.ts";
import { canonicalSession as oldCanonical, validateConversation as oldValidate, contentHash as oldHash, stableJson as oldJson } from "./fixtures/pre-notebook-study-conversation.ts";
import { attachConversationSearchMetadata, buildConversationSearchMetadata, conversationMessageVersions, matchingConversationSearchMetadata, validateConversationSearchMetadata, type ConversationSearchMetadata } from "../shared/conversationSearchMetadata.ts";
import { createConversationHandler } from "../cloudflare/api/handlers/conversations.ts";
import type { ConversationSyncRecord } from "../src/cloud/conversationStorage.ts";
import { storedSearchStatus } from "../shared/webSearch.ts";

const source = { title: "Official public timetable", url: "https://www.cambridgeinternational.org/exam-schedule", site: "www.cambridgeinternational.org" };
const original = { id: "p4-search-combination", messages: [
  { id: "msg-search-user", role: "user", displayText: "Check the timetable", webSearch: true },
  { id: "msg-search-answer", role: "assistant", displayText: "Check the official timetable.", searchSources: [source], searchStatus: "unavailable" },
] };

async function fixture(initial: any = structuredClone(original), remoteMetadata?: ConversationSearchMetadata, supported = true) {
  let local = initial;
  const built = await buildConversationDocument(original, false, async () => null);
  let remote: any = { row: { revision: 4, content_hash: built.hash }, document: built.document,
    ...(supported ? { searchMetadataSupported: true, searchMetadata: remoteMetadata || { schemaVersion: 1, entries: [] } } : {}) };
  let state: ConversationSyncRecord = {};
  let loseAck = false;
  const puts: any[] = [];
  const receipts = new Map<string, any>();
  const controller = new AbortController();
  const d: ConversationSyncDependencies = {
    ownerId: "synthetic-search-owner", images: false, writable: true, signal: controller.signal,
    listLocal: async () => local ? [structuredClone(local)] : [], getImage: async () => null,
    state: async (_id, next) => { if (next) state = structuredClone(next); return structuredClone(state); },
    request: async body => {
      if (body.action === "get") return structuredClone(remote);
      assert.equal(body.action, "put"); puts.push(structuredClone(body));
      const previous = receipts.get(body.operationId);
      if (previous) return { ...previous, replayed: true };
      assert.equal(body.expectedRevision, remote.row.revision);
      const hash = await contentHash(stableJson(body.document));
      assert.equal(body.operationId, await conversationOperationId(local.id, body.expectedRevision, hash, body.placement, body.searchMetadata));
      oldValidate(body.document);
      const preserved = (await matchingConversationSearchMetadata(remote.searchMetadata || { schemaVersion: 1, entries: [] }, body.document.session)).entries;
      const entries = new Map(preserved.map(entry => [entry.messageId, entry]));
      for (const entry of body.searchMetadata?.entries || []) entries.set(entry.messageId, entry);
      const receipt = { ok: true, revision: remote.row.revision + 1, contentHash: hash };
      receipts.set(body.operationId, receipt);
      remote = { row: { revision: receipt.revision, content_hash: hash }, document: structuredClone(body.document), searchMetadataSupported: true,
        searchMetadata: { schemaVersion: 1, entries: [...entries.values()] } };
      if (loseAck) { loseAck = false; throw new Error("lost_search_ack"); }
      return receipt;
    },
    upload: async () => assert.fail("text-only metadata cannot upload"), download: async () => assert.fail("text-only metadata cannot download"),
    restore: async (expected, next) => { assert.deepEqual(local, expected); local = structuredClone(next); },
  };
  return { d, built, puts, local: () => local, remote: () => remote, state: () => state, edit: (next: any) => { local = next; },
    seedState: (next: ConversationSyncRecord) => { state = next; }, loseAck: () => { loseAck = true; },
    unsupported: () => { delete remote.searchMetadataSupported; delete remote.searchMetadata; }, controller };
}

test("search and book metadata leave frozen-main canonical bytes/hash readable; old operation identity remains exact", async () => {
  const local = { ...structuredClone(original), notebookId: "search-book", studyMode: "learn" };
  const built = await buildConversationDocument(local, false, async () => null);
  const oldDocument = { schemaVersion: 1, imageMode: "text", session: oldCanonical(local), assets: [] };
  oldValidate(built.document);
  assert.deepEqual(built.document, oldDocument);
  assert.equal(built.hash, await oldHash(oldJson(oldDocument)));
  assert.equal(await conversationOperationId(local.id, 4, built.hash), await oldHash(`${local.id}:4:${built.hash}`));
  assert.equal(await localConversationHash({ id: local.id, messages: built.document.session.messages }),
    await oldHash(oldJson({ session: oldCanonical(local), imageIds: [[], []] })));
  assert.notEqual(await conversationOperationId(local.id, 4, built.hash, built.placement, built.searchMetadata),
    await conversationOperationId(local.id, 4, built.hash, built.placement));
  assert.deepEqual(built.searchMetadata?.entries[1].searchSources, [] as never[], "An old source list is stored as the searched status only");
  assert.doesNotMatch(JSON.stringify(built.searchMetadata), /cambridgeinternational|Official public timetable/);
  assert.equal(Object.hasOwn(built.document.session.messages[0], "webSearch"), false);
});

test("metadata rejects private/unsafe fields, duplicate ids, wrong roles and terminal/body-version mismatches", async () => {
  const built = await buildConversationDocument(original, false, async () => null);
  const valid = built.searchMetadata!;
  for (const change of [
    (m: any) => { m.entries[1].snippet = "private"; },
    (m: any) => { m.entries[1].searchSources = "not a list"; },
    (m: any) => { m.entries[1].searchStatus = "searching"; },
    (m: any) => { m.entries[0].searchSources = [source]; },
    (m: any) => { m.entries[1].messageHash = [m.entries[1].messageHash]; },
    (m: any) => { m.entries.push(m.entries[0]); },
  ]) {
    const hostile = structuredClone(valid); change(hostile);
    assert.throws(() => validateConversationSearchMetadata(hostile), /invalid_conversation_search_metadata/);
  }
  const changed = structuredClone(built.document.session); changed.messages[1].displayText = "A changed body with the same id";
  const matched = await matchingConversationSearchMetadata(valid, changed);
  assert.deepEqual(matched.entries.map(entry => entry.messageId), ["msg-search-user"]);
  await assert.rejects(matchingConversationSearchMetadata(valid, changed, true), /invalid_conversation_search_metadata/);
  const restored = attachConversationSearchMetadata(changed, matched);
  assert.equal(restored.messages[1].searchStatus, undefined);
  assert.deepEqual(await conversationMessageVersions(built.document.session), Object.fromEntries(await Promise.all(built.document.session.messages.map(async m => [m.id, await contentHash(stableJson(m))]))));
});

test("missing metadata is committed through original CAS even when immutable text already matches", async () => {
  const f = await fixture();
  await syncOneConversation(f.d, original.id);
  assert.equal(f.puts.length, 1); assert.equal(f.remote().row.revision, 5);
  assert.equal(f.remote().row.content_hash, f.built.hash);
  assert.deepEqual(f.remote().searchMetadata.entries, f.built.searchMetadata!.entries);
  await syncOneConversation(f.d, original.id);
  assert.equal(f.puts.length, 1);
});

test("unsupported old endpoints cannot produce a body-only saved receipt for new sources", async () => {
  const f = await fixture(structuredClone(original), undefined, false);
  await assert.rejects(syncOneConversation(f.d, original.id), /尚未启用|isn't enabled/);
  assert.equal(f.puts.length, 0); assert.ok(f.state().pending?.searchMetadata);
  assert.notEqual(f.state().baseline?.localHash, await localConversationHash(f.local()));
  assert.deepEqual(f.local().messages[1].searchSources, [source]);
});

test("lost ACK replays identical metadata bytes before a newer local turn and cannot overwrite a newer receipt", async () => {
  const f = await fixture(); f.loseAck();
  await assert.rejects(syncOneConversation(f.d, original.id), /lost_search_ack/);
  f.edit({ ...f.local(), messages: [...f.local().messages, { id: "msg-later", role: "user", displayText: "Continue offline" }] });
  await syncOneConversation(f.d, original.id);
  assert.equal(f.puts.length, 3); assert.deepEqual(f.puts[0], f.puts[1]);
  assert.equal(f.puts[2].expectedRevision, 5); assert.equal(f.remote().row.revision, 6);
  assert.equal(f.remote().document.session.messages.length, 3);
  assert.deepEqual(f.remote().searchMetadata.entries[1].searchSources, [] as never[]);
});

test("clean old local writer hydrates the cloud search status; a modified old writer keeps it only for unchanged messages", async () => {
  const metadata = (await buildConversationDocument(original, false, async () => null)).searchMetadata!;
  const old = { id: original.id, messages: oldCanonical(original).messages };
  const clean = await fixture(structuredClone(old), metadata);
  await syncOneConversation(clean.d, original.id);
  assert.equal(clean.puts.length, 0); assert.equal(clean.local().messages[1].searchStatus, "searched");
  const changed = await fixture({ ...old, messages: [...old.messages, { id: "msg-extra", role: "user", displayText: "An old client new turn" }] }, metadata);
  changed.seedState({ baseline: { revision: 4, hash: changed.built.hash, localHash: await localConversationHash(old) } });
  await syncOneConversation(changed.d, original.id);
  assert.deepEqual(changed.remote().searchMetadata.entries[1].searchSources, [] as never[]);
  assert.equal(changed.local().messages[1].searchStatus, "searched");
  const altered = structuredClone(old); altered.messages[1].displayText = "Changed by a frozen old writer";
  const mismatch = await fixture(altered, metadata);
  mismatch.seedState({ baseline: { revision: 4, hash: mismatch.built.hash, localHash: await localConversationHash(old) } });
  await syncOneConversation(mismatch.d, original.id);
  assert.equal(mismatch.remote().searchMetadata.entries.some((entry: any) => entry.messageId === "msg-search-answer"), false);
  assert.equal(mismatch.local().messages[1].searchStatus, undefined);
});

test("known different metadata has unknown ancestry and fails without overwriting", async () => {
  const different: any = structuredClone(original); different.messages[1].searchSources = []; different.messages[1].searchStatus = "limit_reached";
  const f = await fixture(structuredClone(original), (await buildConversationDocument(different, false, async () => null)).searchMetadata!);
  await assert.rejects(syncOneConversation(f.d, original.id), ConversationConflict);
  assert.equal(f.puts.length, 0); assert.equal(f.state().baseline, undefined);
});

test("a snapshot with found results is stored as searched, never as the earlier failure or with sources", async () => {
  const metadata = (await buildConversationDocument(original, false, async () => null)).searchMetadata!;
  const successful: any = structuredClone(original); delete successful.messages[1].searchStatus;
  const f = await fixture(successful, metadata);
  f.seedState({ baseline: { revision: 4, hash: f.built.hash, localHash: await localConversationHash(original) } });
  await syncOneConversation(f.d, original.id);
  const entry = f.remote().searchMetadata.entries.find((item: any) => item.messageId === "msg-search-answer");
  assert.deepEqual(entry.searchSources, [], "Searched is stored as an empty list: no source, no failure status"); assert.equal(entry.searchStatus, undefined);
});

test("explicit restore clears known empty metadata; closed rollout preserves only matching local metadata", async () => {
  const cleared = await fixture(); await restoreConversation(cleared.d, original.id, cleared.local());
  assert.equal(cleared.local().messages[1].searchStatus, undefined); assert.equal(cleared.local().messages[1].searchSources, undefined);
  const closed = await fixture(structuredClone(original), undefined, false);
  await restoreConversation(closed.d, original.id, closed.local());
  assert.equal(storedSearchStatus(closed.local().messages[1]), "searched", "Local data is left alone; it still reads as searched");
});

test("an account-aborted metadata GET cannot adopt a baseline or publish a pending save", async () => {
  const f = await fixture();
  const request = f.d.request;
  let entered!: () => void, release!: () => void;
  const started = new Promise<void>(resolve => { entered = resolve; });
  const held = new Promise<void>(resolve => { release = resolve; });
  f.d.request = async body => { const result = await request(body); entered(); await held; return result; };
  const syncing = syncOneConversation(f.d, original.id);
  await started; f.controller.abort(new DOMException("Synthetic account switched", "AbortError")); release();
  await assert.rejects(syncing, { name: "AbortError" });
  assert.equal(f.puts.length, 0); assert.equal(f.state().baseline, undefined); assert.equal(f.state().pending, undefined);
  assert.deepEqual(f.local(), original);
});

test("native flag-off reads do not access new schema and reject metadata before R2/CAS writes", async () => {
  const built = await buildConversationDocument(original, false, async () => null);
  const queried: string[] = []; let writes = 0;
  const client: any = { from: (table: string) => {
    queried.push(table); assert.equal(table, "study_conversations");
    const builder: any = { select: () => builder, eq: () => builder, maybeSingle: async () => ({ data: { revision: 4, content_hash: built.hash, object_key: "synthetic/document" }, error: null }) }; return builder;
  }, rpc: async () => assert.fail("flag-off metadata must not call CAS") };
  const bucket: any = {
    get: async () => ({ body: new Blob([stableJson(built.document)]).stream() }),
    // Deletion markers are a later head() check. Missing means the conversation is still there.
    head: async () => null,
    put: async () => { writes++; assert.fail("no unsupported metadata write"); },
  };
  const handler = createConversationHandler({ getClient: () => client, requireUser: async () => ({ id: "synthetic-owner" } as any), access: async () => ({ writable: true, images: false }) });
  const request = (body: any) => handler(new Request("https://synthetic.test/api/conversations", { method: "POST", body: JSON.stringify(body) }), { R2_CONVERSATIONS: bucket, WEB_SEARCH_ENABLED: "true" } as any);
  const get = await request({ action: "get", conversationId: original.id });
  assert.equal(get.status, 200); const raw: any = await get.json(); oldValidate(raw.document); assert.equal(raw.searchMetadataSupported, undefined);
  const put = await request({ action: "put", conversationId: original.id, document: built.document, searchMetadata: built.searchMetadata });
  assert.equal(put.status, 503); assert.equal((await put.json() as any).reason, "conversation_search_metadata_unavailable");
  assert.equal(writes, 0); assert.ok(queried.every(table => table === "study_conversations"));
});

test("native put checks the original search receipt and stores only normalized metadata", async () => {
  const built = await buildConversationDocument(original, false, async () => null);
  const legacy = structuredClone(built.searchMetadata!);
  legacy.entries[1].searchSources = [source] as never[];
  const normalized = await matchingConversationSearchMetadata(legacy, built.document.session, true);
  const commits: any[] = [];
  const client: any = {
    from: () => {
      const query: any = { select: () => query, eq: () => query, maybeSingle: async () => ({ data: null, error: null }) };
      return query;
    },
    rpc: async (_name: string, args: any) => {
      commits.push(args);
      return { data: { ok: true, revision: 1, contentHash: built.hash }, error: null };
    },
  };
  const objects = new Map<string, { bytes: Uint8Array; metadata: any }>();
  const bucket: any = {
    put: async (key: string, bytes: Uint8Array, metadata: any) => {
      objects.set(key, { bytes, metadata });
      return { key };
    },
    head: async (key: string) => {
      const stored = objects.get(key);
      return stored && { size: stored.bytes.length, customMetadata: stored.metadata.customMetadata };
    },
  };
  const handler = createConversationHandler({ getClient: () => client, requireUser: async () => ({ id: "synthetic-owner" } as any), access: async () => ({ writable: true, images: false }) });
  const request = async (metadata: any, operationId: string) => handler(new Request("https://synthetic.test/api/conversations", {
    method: "POST", body: JSON.stringify({ action: "put", conversationId: original.id, expectedRevision: 0,
      document: built.document, searchMetadata: metadata, operationId }),
  }), { R2_CONVERSATIONS: bucket, CONVERSATION_SEARCH_METADATA_ENABLED: "true" } as any);

  const operationId = await conversationOperationId(original.id, 0, built.hash, undefined, legacy);
  const success = await request(legacy, operationId);
  assert.equal(success.status, 200, await success.clone().text());
  assert.deepEqual(commits[0].p_search_metadata, normalized);
  assert.deepEqual(commits[0].p_search_metadata.entries[1].searchSources, []);
  assert.doesNotMatch(JSON.stringify(commits[0].p_search_metadata), /cambridgeinternational|Official public timetable/);

  const tampered = await request(legacy, "a".repeat(64));
  assert.equal(tampered.status, 400);
  assert.equal((await tampered.json() as any).reason, "invalid_operation");
  const mismatch = structuredClone(legacy);
  mismatch.entries[1].messageHash = "b".repeat(64);
  const mismatched = await request(mismatch, await conversationOperationId(original.id, 0, built.hash, undefined, mismatch));
  assert.equal(mismatched.status, 400);
  assert.equal((await mismatched.json() as any).reason, "invalid_conversation_search_metadata");
  assert.equal(commits.length, 1);
});
