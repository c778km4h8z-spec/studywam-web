import test from "node:test";
import assert from "node:assert/strict";
import {
  buildConversationDocument, ConversationConflict, localConversationHash, syncOneConversation,
  type ConversationSyncDependencies,
} from "../src/cloud/conversationSync.ts";
import type { ConversationSyncRecord } from "../src/cloud/conversationStorage.ts";
import { contentHash, conversationOperationId, stableJson, type ConversationDocument } from "../shared/conversationCloud.ts";
import type { NotebookStudyPlacement } from "../shared/notebookStudy.ts";

type Session = { id: string; messages: { id: string; role: string; displayText: string }[]; notebookId?: string | null; studyMode?: "learn" | "review" | null };
type Remote = { row: { revision: number; content_hash: string }; document: ConversationDocument; placement?: NotebookStudyPlacement };
const original: Session = { id: "combined-p4-placement", messages: [{ id: "msg-combined-p4", role: "user", displayText: "Compare the same immutable answer." }] };

async function fixture(local: Session, placement?: NotebookStudyPlacement) {
  const built = await buildConversationDocument(original, false, async () => null);
  let remote: Remote = { row: { revision: 4, content_hash: built.hash }, document: built.document, ...(placement ? { placement } : {}) };
  let state: ConversationSyncRecord = {};
  const puts: Record<string, any>[] = [];
  const receipts = new Map<string, Record<string, any>>();
  let loseAcknowledgement = false;
  const d: ConversationSyncDependencies = {
    ownerId: "synthetic-combined-p4-owner", images: false, writable: true, signal: new AbortController().signal,
    listLocal: async () => [structuredClone(local)], getImage: async () => null,
    state: async (_id, next) => { if (next) state = structuredClone(next); return structuredClone(state); },
    request: async body => {
      if (body.action === "get") return structuredClone(remote);
      assert.equal(body.action, "put"); puts.push(structuredClone(body));
      const replay = receipts.get(body.operationId);
      if (replay) return { ...replay, replayed: true };
      assert.equal(body.expectedRevision, remote.row.revision, "put must compare the adopted cloud revision");
      const hash = await contentHash(stableJson(body.document));
      assert.equal(body.operationId, await conversationOperationId(local.id, body.expectedRevision, hash, body.placement));
      const result = { ok: true, revision: remote.row.revision + 1, contentHash: hash };
      receipts.set(body.operationId, result);
      remote = { row: { revision: result.revision, content_hash: hash }, document: structuredClone(body.document),
        ...(body.placement ? { placement: structuredClone(body.placement) } : {}) };
      if (loseAcknowledgement) { loseAcknowledgement = false; throw new Error("lost_ack_after_commit"); }
      return result;
    },
    upload: async () => { assert.fail("text-only adoption cannot upload an image"); },
    download: async () => { assert.fail("text-only adoption cannot download an image"); },
    restore: async (expected, next) => { assert.deepEqual(expected, local); local = structuredClone(next) as Session; },
  };
  return { d, puts, built, local: () => local, remote: () => remote, state: () => state,
    update: (next: Session) => { local = next; }, loseAck: () => { loseAcknowledgement = true; } };
}

test("combined P4 first adoption uploads local notebook placement while preserving existing immutable bytes", async () => {
  const f = await fixture({ ...structuredClone(original), notebookId: "book-combined", studyMode: "learn" });
  await syncOneConversation(f.d, original.id);
  assert.equal(f.puts.length, 1);
  assert.deepEqual(f.remote().placement, { notebookId: "book-combined", studyMode: "learn" });
  assert.equal(f.remote().row.content_hash, f.built.hash);
  assert.deepEqual(f.remote().document, f.built.document);
  assert.equal(f.remote().row.revision, 5);
  assert.equal(f.state().baseline?.localHash, await localConversationHash(f.local()));
  await syncOneConversation(f.d, original.id);
  assert.equal(f.puts.length, 1, "confirmed placement must not be uploaded repeatedly");
});

test("combined P4 first adoption uploads an explicitly local study mode missing from a partial sidecar", async () => {
  const f = await fixture({ ...structuredClone(original), notebookId: "book-combined", studyMode: "review" }, { notebookId: "book-combined" });
  await syncOneConversation(f.d, original.id);
  assert.equal(f.puts.length, 1);
  assert.deepEqual(f.remote().placement, { notebookId: "book-combined", studyMode: "review" });
  assert.equal(f.remote().row.content_hash, f.built.hash);
});

test("combined P4 adoption preserves an explicit null placement clear instead of treating absence as its acknowledgement", async () => {
  const f = await fixture({ ...structuredClone(original), notebookId: null, studyMode: null });
  await syncOneConversation(f.d, original.id);
  assert.equal(f.puts.length, 1);
  assert.deepEqual(f.remote().placement, { notebookId: null, studyMode: null });
  assert.equal(f.remote().row.content_hash, f.built.hash);
});

test("combined P4 original and old-client adoption remain write-free, with the original operation identity", async () => {
  const unchanged = await fixture(structuredClone(original));
  await syncOneConversation(unchanged.d, original.id);
  assert.equal(unchanged.puts.length, 0);
  assert.equal(await conversationOperationId(original.id, 4, unchanged.built.hash), await contentHash(`${original.id}:4:${unchanged.built.hash}`));
  const legacy = await fixture(structuredClone(original), { notebookId: "book-combined", studyMode: "learn" });
  await syncOneConversation(legacy.d, original.id);
  assert.equal(legacy.puts.length, 0);
  assert.equal(legacy.local().notebookId, "book-combined");
  assert.equal(legacy.local().studyMode, "learn");
});

test("combined P4 first adoption rejects conflicting known notebook placement without overwriting cloud", async () => {
  const f = await fixture({ ...structuredClone(original), notebookId: "book-local", studyMode: "learn" }, { notebookId: "book-remote", studyMode: "learn" });
  await assert.rejects(syncOneConversation(f.d, original.id), ConversationConflict);
  assert.equal(f.puts.length, 0);
  assert.equal(f.state().baseline, undefined);
  assert.equal(f.remote().placement?.notebookId, "book-remote");
});

test("combined P4 adoption retries the exact placement operation after a lost acknowledgement and then saves a newer local turn", async () => {
  const f = await fixture({ ...structuredClone(original), notebookId: "book-combined", studyMode: "learn" });
  f.loseAck();
  await assert.rejects(syncOneConversation(f.d, original.id), /lost_ack_after_commit/);
  assert.deepEqual(f.state().pending?.placement, { notebookId: "book-combined", studyMode: "learn" });
  f.update({ ...f.local(), messages: [...f.local().messages, { id: "msg-combined-new", role: "user", displayText: "New turn during acknowledgement loss." }] });
  await syncOneConversation(f.d, original.id);
  assert.equal(f.puts.length, 3);
  assert.deepEqual(f.puts[0], f.puts[1], "the original pending bytes, placement, revision and operation id must replay exactly");
  assert.equal(f.puts[2].expectedRevision, 5);
  assert.notEqual(f.puts[2].operationId, f.puts[0].operationId);
  assert.equal(f.remote().document.session.messages.length, 2);
  assert.deepEqual(f.remote().placement, { notebookId: "book-combined", studyMode: "learn" });
  assert.equal(f.state().pending, undefined);
});
