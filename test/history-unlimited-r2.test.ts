import React, { act } from "react";
import { mount } from "./support-dom.ts";
import { useHistoryStore } from "../src/history/useHistoryStore.ts";
import { buildLocalCloudRecords, mergeCloudStudyRecords } from "../src/cloudStudySync.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { indexedDB } from "fake-indexeddb";
import { saveHistorySession, readAllHistorySessionsRaw, listHistorySessions, cacheCloudHistorySummary,
  evictCloudHistoryBody, restoreCloudConversation, reserveHistoryWrite, deleteHistorySession,
  deletedHistorySessionIds, confirmHistoryCloudDeletion, applyLegacyHistorySummary } from "../src/localStudyStorage.ts";
import { buildConversationDocument, localConversationHash, restoreConversation, syncConversations, type ConversationSyncDependencies } from "../src/cloud/conversationSync.ts";
import type { ConversationSyncRecord } from "../src/cloud/conversationStorage.ts";
import { conversationHistorySummary } from "../shared/conversationSummary.ts";

Object.defineProperty(globalThis, "indexedDB", { value: indexedDB, configurable: true });
const session = (ownerId: string, index: number) => ({ ownerId, id: `cached-${index}`, historyType: "chat", subject: "math",
  title: `Chat ${index}`, problem: `Question ${index}`, updatedAt: `2026-10-${String(index).padStart(3, "0")}`,
  messages: [{ id: `message-${index}`, role: "user", displayText: `Unique transcript ${index}` }] });

async function fixture(ownerId: string, count = 55) {
  const states = new Map<string, ConversationSyncRecord>();
  const remote = new Map<string, any>();
  const actions: string[] = [];
  for (let index = 0; index < count; index++) {
    const local = session(ownerId, index);
    await saveHistorySession(local);
    const built = await buildConversationDocument(local, false, async () => null);
    remote.set(local.id, { row: { conversation_id: local.id, revision: 1, content_hash: built.hash,
      image_mode: "text", updated_at: local.updatedAt }, document: built.document });
    states.set(local.id, { baseline: { revision: 1, hash: built.hash, localHash: built.localHash } });
  }
  const d: ConversationSyncDependencies = {
    ownerId, images: false, writable: true, signal: new AbortController().signal,
    listLocal: () => readAllHistorySessionsRaw(ownerId), getImage: async () => null,
    state: async (id, value) => { if (value) states.set(id, value); return states.get(id) || {}; },
    request: async body => {
      actions.push(body.action);
      if (body.action === "list") return { ok: true, rows: [...remote.values()].map(v => v.row), nextOffset: null };
      if (body.action === "get") return { ok: true, ...remote.get(body.conversationId) };
      throw new Error("offline write: no confirmation");
    },
    summary: row => cacheCloudHistorySummary(ownerId, { ...conversationHistorySummary(remote.get(row.conversation_id).document.session), id: row.conversation_id }).then(() => {}),
    evict: expected => evictCloudHistoryBody(ownerId, expected),
    upload: async () => { throw new Error("unexpected image upload"); }, download: async () => { throw new Error("unexpected image download"); },
    restore: (expected, value, images) => restoreCloudConversation({ ownerId, expected, session: value, images }),
  };
  return { d, remote, states, actions };
}

test("55 confirmed histories keep all titles, cache 50 bodies, and download only the opened old body", async () => {
  const f = await fixture("cache-account");
  assert.deepEqual(await syncConversations(f.d), []);
  let rows = await listHistorySessions("cache-account");
  assert.equal(rows.length, 55);
  assert.equal(rows.filter(s => !s.summaryOnly).length, 50);
  const old = rows.find(s => s.id === "cached-0")!;
  assert.equal(old.summaryOnly, true);
  assert.equal(old.title, "Chat 0");
  assert.equal(old.cloudBody, true);
  assert.deepEqual(await deletedHistorySessionIds("cache-account"), []);
  assert.deepEqual(f.actions, ["list"], "background sync downloads no document");
  await syncConversations(f.d);
  assert.deepEqual(f.actions, ["list", "list"], "next round still downloads no document");
  await restoreConversation(f.d, old.id!, (await f.d.listLocal()).find(s => s.id === old.id));
  rows = await listHistorySessions("cache-account");
  const opened = rows.find(s => s.id === old.id)!;
  assert.equal(opened.summaryOnly, undefined);
  assert.equal(opened.messages![0].displayText, "Unique transcript 0");
  assert.deepEqual(f.actions, ["list", "list", "get"]);
});

test("cache skips unconfirmed, dirty, conflicted and reserved bodies, preserving a legitimate later save", async () => {
  const f = await fixture("protected-account", 56);
  const local = await f.d.listLocal();
  f.states.delete("cached-0");
  f.remote.delete("cached-0");
  await saveHistorySession({ ...local.find(s => s.id === "cached-1"), messages: [{ id: "message-1", role: "user", displayText: "offline edit" }] });
  f.remote.get("cached-2").row.revision = 2;
  const ticket = await reserveHistoryWrite("protected-account", "cached-3");
  const expected = (await f.d.listLocal()).find(s => s.id === "cached-3");
  assert.equal(await evictCloudHistoryBody("protected-account", expected), false);
  const errors = await syncConversations(f.d);
  assert.ok(errors.some(v => v.id === "cached-0"));
  assert.ok(errors.some(v => v.id === "cached-1"));
  assert.ok(errors.some(v => v.id === "cached-2"));
  const rows = await f.d.listLocal();
  for (const id of ["cached-0", "cached-1", "cached-2", "cached-3"]) assert.ok(!rows.find(s => s.id === id).summaryOnly, id);
  await saveHistorySession({ ...expected, messages: [{ id: "message-3", role: "user", displayText: "completed answer" }] }, { writeTicket: ticket });
  assert.equal((await f.d.listLocal()).find(s => s.id === "cached-3").messages[0].displayText, "completed answer");
  assert.deepEqual(await deletedHistorySessionIds("protected-account"), []);
});

test("unique local images/classrooms stay on the device; summary CAS cannot overwrite later edits", async () => {
  const f = await fixture("attachments-account", 2);
  const [one, two] = await f.d.listLocal();
  const image = { ...one, messages: [{ ...one.messages[0], imageIds: ["local-only-image"] }] };
  await saveHistorySession(image);
  const room = { ...two, teammates: { local: "discussion" } };
  await saveHistorySession(room);
  assert.equal(await evictCloudHistoryBody("attachments-account", (await f.d.listLocal()).find(s => s.id === image.id)), false);
  assert.equal(await evictCloudHistoryBody("attachments-account", (await f.d.listLocal()).find(s => s.id === room.id)), false);
  assert.equal(await evictCloudHistoryBody("attachments-account", one), false);
  assert.equal((await f.d.listLocal()).length, 2);
});

test("single offline delete remains queued across reads, retries only that id, and cannot revive through catalog or legacy summary", async () => {
  const owner = "deletion-account";
  await saveHistorySession(session(owner, 0)); await saveHistorySession(session(owner, 1));
  await deleteHistorySession(owner, "cached-0");
  assert.deepEqual(await deletedHistorySessionIds(owner), ["cached-0"]);
  assert.deepEqual(await deletedHistorySessionIds("other-account"), []);
  const f = await fixture("deletion-fixture", 0);
  const requests: any[] = [];
  const d: ConversationSyncDependencies = { ...f.d, ownerId: owner, listLocal: () => readAllHistorySessionsRaw(owner),
    pendingDeletes: () => deletedHistorySessionIds(owner), confirmDelete: id => confirmHistoryCloudDeletion(owner, id),
    request: async body => {
      requests.push(body);
      if (body.action === "delete") return { ok: true, deleted: true, conversationId: body.conversationId };
      if (body.action === "list") return { ok: true, rows: [], nextOffset: null };
      throw new Error("offline upload");
    }, evict: undefined };
  await syncConversations(d);
  assert.deepEqual(requests.filter(v => v.action === "delete"), [{ action: "delete", conversationId: "cached-0" }]);
  assert.deepEqual(await deletedHistorySessionIds(owner), []);
  await cacheCloudHistorySummary(owner, { id: "cached-0" });
  assert.deepEqual((await readAllHistorySessionsRaw(owner)).map(s => s.id), ["cached-1"]);
});

test("late legacy display metadata enriches a cloud-only pointer but old automatic tombstones cannot delete it", async () => {
  const owner = "summary-account";
  await cacheCloudHistorySummary(owner, { id: "old-document" });
  await applyLegacyHistorySummary(owner, { id: "old-document", title: "Old title", subject: "physics", historyType: "chat", summaryOnly: true });
  await applyLegacyHistorySummary(owner, { id: "old-document" }, true);
  const [row] = await readAllHistorySessionsRaw(owner);
  assert.equal(row.title, "Old title"); assert.equal(row.historyType, "chat"); assert.equal(row.cloudBody, true);
});


test("mounted history store displays more than 30 rows without a forced prune notice", async () => {
  const owner = "notice-account";
  for (let index = 0; index < 35; index++) await saveHistorySession(session(owner, index));
  let observed: ReturnType<typeof useHistoryStore>;
  function Probe() {
    observed = useHistoryStore({ ownerId: owner, pruneAcknowledged: false });
    return React.createElement("output", null, String(observed.historyPruneTotal));
  }
  const view = await mount(() => React.createElement(Probe));
  try {
    for (let index = 0; index < 100 && !observed!.historyReady; index++) await act(async () => { await new Promise(resolve => setTimeout(resolve, 1)); });
    assert.equal(observed!.historyReady, true);
    assert.equal(observed!.historySessions.length, 35);
    assert.equal(observed!.historyPruneTotal, 0);
  } finally { view.unmount(); }
});

test("cloud pointers are not re-uploaded as empty summaries; older legacy metadata can fill missing display fields", () => {
  const current = { id: "cloud-pointer", summaryOnly: true, cloudBody: true, cloudCanonical: true,
    updatedAt: "2026-10-24T00:00:00Z", subject: "math", messages: [] };
  assert.deepEqual(buildLocalCloudRecords({ historySessions: [current] }), []);
  const merged = mergeCloudStudyRecords({ historySessions: [current] }, [{ recordType: "history", localId: current.id,
    updatedAt: "2026-10-01T00:00:00Z", payload: { title: "A real old title", question: "Old question", historyType: "chat", subject: "physics" } }] as any);
  assert.equal(merged.historySessions[0].title, "A real old title");
  assert.equal(merged.historySessions[0].historyType, "chat");
  assert.equal(merged.historySessions[0].cloudBody, true);
  const tombstone = mergeCloudStudyRecords({ historySessions: [current] }, [{ recordType: "history", localId: current.id,
    updatedAt: "2099-01-01T00:00:00Z", deletedAt: "2099-01-01T00:00:00Z", payload: {} }] as any);
  assert.equal(tombstone.historySessions.length, 1);
});
