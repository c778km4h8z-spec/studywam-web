import test from "node:test";
import assert from "node:assert/strict";
import { indexedDB } from "fake-indexeddb";
import { saveHistorySession, readAllHistorySessionsRaw, restoreCloudConversation, applyLegacyHistorySummary, getWrongBookImage } from "../src/localStudyStorage.ts";
import { conversationSyncStorage, archiveConversationConflict, readConversationConflicts } from "../src/cloud/conversationStorage.ts";
import { mergeCloudStudyRecords } from "../src/cloudStudySync.ts";
import { restoreHistoryMessages } from "../src/history/historyRestoration.ts";
Object.defineProperty(globalThis, "indexedDB", { value: indexedDB, configurable: true });

test("P4 atomic restore refuses a local edit during download; no orphan/restored image is published", async () => {
  const session: any = { id: "atomic", ownerId: "alice", updatedAt: "2026-09-15", messages: [{ id: "msg-1-a", role: "user", displayText: "before download" }] };
  await saveHistorySession(session, { prune: false });
  const expected = (await readAllHistorySessionsRaw("alice"))[0];
  await saveHistorySession({ ...session, messages: [{ ...session.messages[0], displayText: "new local turn" }] }, { prune: false });
  await assert.rejects(restoreCloudConversation({ ownerId: "alice", expected, session: { ...session, messages: [{ ...session.messages[0], displayText: "remote" }] }, images: [{ id: "downloaded", blob: new Blob(["bytes"]) }] }), { code: "conversation_local_changed" });
  assert.equal((await readAllHistorySessionsRaw("alice"))[0].messages![0].displayText, "new local turn");
  assert.equal(await getWrongBookImage("alice", "downloaded"), null);
});

test("P4 legacy summary upserts/tombstones cannot replace canonical history, including stale React snapshots", async () => {
  const canonical: any = { id: "legacy-race", ownerId: "alice", updatedAt: "2026-09-15", messages: [{ id: "msg-1-stable", role: "user", displayText: "full text", evaluation: { verdict: "stuck" } }] };
  await saveHistorySession(canonical, { prune: false });
  const summary = { ...canonical, updatedAt: "2099-01-01", summaryOnly: true, messages: [{ role: "assistant", displayText: "summary" }] };
  await applyLegacyHistorySummary("alice", summary);
  await applyLegacyHistorySummary("alice", summary, true);
  assert.equal((await readAllHistorySessionsRaw("alice")).find((s: any) => s.id === canonical.id)!.messages![0].displayText, "full text");
  const merged = (mergeCloudStudyRecords as any)({ historySessions: [canonical] }, [{ recordType: "history", localId: canonical.id, updatedAt: "2099-01-01T00:00:00Z", deletedAt: "2099-01-01T00:00:00Z" }]);
  assert.deepEqual(merged.historySessions, [canonical]);
  await applyLegacyHistorySummary("bob", summary);
  assert.equal((await readAllHistorySessionsRaw("bob"))[0].summaryOnly, true);
});

test("P4 restore preserves original identity and publishes attachments together, owned by the signed-in account", async () => {
  const session = { id: "restore-new", messages: [{ id: "msg-2-image", role: "user", displayText: "image", imageIds: ["restored-image"] }] };
  await restoreCloudConversation({ ownerId: "carol", expected: null, session, images: [{ id: "restored-image", blob: new Blob(["actual AI version"], { type: "image/jpeg" }) }] });
  const result = (await readAllHistorySessionsRaw("carol"))[0];
  assert.equal(result.id, session.id);
  assert.equal(result.ownerId, "carol");
  assert.equal(result.cloudCanonical, true);
  assert.equal(await (await getWrongBookImage("carol", "restored-image"))!.blob!.text(), "actual AI version");
  assert.equal(await getWrongBookImage("bob", "restored-image"), null);
  await saveHistorySession({ ...session, ownerId: "carol" }, { prune: false });
  assert.equal((await readAllHistorySessionsRaw("carol"))[0].cloudCanonical, true, "continuation saves cannot erase canonical provenance");
});

test("P4 continuation never substitutes wrong-book versions for canonical attachments or Plus placeholders", async () => {
  const requested: string[] = [];
  const options = {
    fallbackImageIds: ["different-wrong-book-version"],
    getImage: async (id: string) => { requested.push(id); return { blob: new Blob([id]) }; },
    readImage: async (blob: Blob) => ({ dataUrl: await blob.text(), base64: await blob.text(), mediaType: "image/jpeg" }),
  };
  const restored = await restoreHistoryMessages({ id: "canonical", messages: [{ id: "msg-1-original", role: "user", displayText: "题图", imageIds: ["actual-request-version"] }] }, options);
  assert.deepEqual(requested, ["actual-request-version"]);
  assert.deepEqual(restored[0].imageDataUrls, ["actual-request-version"]);
  requested.length = 0;
  const plus = await restoreHistoryMessages({ id: "plus", cloudCanonical: true, messages: [{ id: "msg-2-plus", role: "user", displayText: "Plus 原文字" }] }, options);
  assert.deepEqual(requested, []);
  assert.deepEqual(plus[0].imageDataUrls, []);
});

test("P4 receipts survive reopening storage and conflict archives remain owner-isolated and recoverable", async () => {
  const baseline = { revision: 3, hash: "h", localHash: "local" };
  await conversationSyncStorage("alice", "same-id", { baseline });
  assert.deepEqual((await conversationSyncStorage("alice", "same-id")).baseline, baseline);
  assert.deepEqual(await conversationSyncStorage("bob", "same-id"), {});
  await archiveConversationConflict("alice", "same-id", { session: { id: "same-id" }, images: [{ id: "img", blob: new Blob(["preserved"]) }] });
  assert.equal((await readConversationConflicts("bob")).length, 0);
  const preserved = await readConversationConflicts("alice");
  assert.equal(preserved.length, 1);
  assert.equal(await preserved[0].images[0].blob.text(), "preserved");
});
