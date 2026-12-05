import test from "node:test";
import assert from "node:assert/strict";
import { contentHash, stableJson } from "../shared/conversationCloud.ts";
import { setAttachmentReferenceCapability, rememberConfirmedAttachments, referenceStudyImages } from "../src/ai/attachmentReferences.ts";
import { resolveAttachmentReferences } from "../cloudflare/api/ai/attachment-references.ts";
import { createStudyJobHandlers } from "../cloudflare/compat/_lib/study-jobs.ts";
import { askClaude } from "../src/ai/studyApi.ts";
import { syncOneConversation, type ConversationSyncDependencies } from "../src/cloud/conversationSync.ts";

const alice = "00000000-0000-4000-8000-000000000001";
const bob = "00000000-0000-4000-8000-000000000002";
const bytes = new TextEncoder().encode("the exact processed AI image version");
const hash = await contentHash(bytes);
const photo = { type: "image", source: { type: "base64", media_type: "image/jpeg", data: Buffer.from(bytes).toString("base64") } };
const asset = { hash, size: bytes.length, type: "image/jpeg" };
const reference = { type: "image", source: { type: "study_attachment", attachmentId: hash, size: bytes.length, media_type: "image/jpeg" } };
const messages = [{ role: "user", content: [photo, { type: "text", text: "题目" }] }];
const access = async () => ({ writable: true, images: true });
function storage() {
  const reads: string[] = [];
  let corrupt = false, wrongOwner = false, missing = false;
  return {
    reads,
    get corrupt() { return corrupt; }, set corrupt(v) { corrupt = v; },
    get wrongOwner() { return wrongOwner; }, set wrongOwner(v) { wrongOwner = v; },
    get missing() { return missing; }, set missing(v) { missing = v; },
    env: { STUDY_IMAGE_REUSE_ENABLED: "1", R2_CONVERSATIONS: {
      get: async (key: string) => {
        reads.push(key);
        if (missing || key !== `${alice}/images/${hash}`) return null;
        const data = new Uint8Array(bytes); if (corrupt) data[0]++;
        return { size: bytes.length, body: new Blob([data]).stream(),
          httpMetadata: { contentType: "image/jpeg" }, customMetadata: { account_id: wrongOwner ? bob : alice, sha256: hash } };
      },
    } } as any,
  };
}

test("P5 image transport: initial inline, two follow-ups reuse P4 bytes; canonical messages and provider positions unchanged", async () => {
  setAttachmentReferenceCapability(alice, false);
  const bucket = storage();
  const token = `header.${btoa(JSON.stringify({ sub: alice }))}.signature`;
  const sent: any[] = []; let jobId = ""; let posts = 0;
  const fetchImpl: any = async (path: string, init: RequestInit) => {
    if (path.endsWith("submit")) {
      const body = JSON.parse(String(init.body)); posts++; jobId = body.jobId;
      sent.push(body);
      const resolved = await resolveAttachmentReferences(body.messages, alice, {} as any, bucket.env, access);
      assert.deepEqual((resolved as any[])[0].content, messages[0].content);
      return Response.json({ jobId, status: "queued" });
    }
    assert.ok(path.includes(encodeURIComponent(jobId)));
    return Response.json({ jobId, status: "succeeded", response: { statusCode: 200, body: JSON.stringify({ text: "回答" }) } });
  };
  try {
    await askClaude(messages, "math", "solve", token, "default", { fetchImpl });
    assert.equal(sent[0].messages[0].content[0].source.type, "base64");
    setAttachmentReferenceCapability(alice, true); rememberConfirmedAttachments(alice, [asset]);
    for (const question of ["第一轮追问", "第二轮追问"]) {
      await askClaude([...messages, { role: "user", content: question }] as any, "math", "solve", token, "default", { fetchImpl });
    }
    assert.equal(posts, 3);
    for (const body of sent.slice(1)) {
      assert.deepEqual(body.messages[0].content[0], reference);
      assert.ok(!JSON.stringify(body).includes(photo.source.data));
      assert.ok(!JSON.stringify(body).includes("file_id"));
    }
    assert.equal(new Set(sent.map(b => b.jobId)).size, 3);
    assert.equal(bucket.reads.length, 2);
    assert.deepEqual(messages[0].content[0], photo);
    const crop = structuredClone(messages); crop[0].content[0] = { ...photo, source: { ...photo.source, data: btoa("new crop") } };
    assert.equal((await referenceStudyImages(crop, alice) as any[])[0].content[0].source.type, "base64");
    assert.strictEqual(await referenceStudyImages(messages, bob), messages);
    setAttachmentReferenceCapability(alice, false);
    assert.strictEqual(await referenceStudyImages(messages, alice), messages);
  } finally { setAttachmentReferenceCapability(alice, false); }
});

test("P5 private references fail closed for another owner, Plus, missing/corrupt/version-mismatched objects and disabled path", async () => {
  const bucket = storage(); const refs = [{ role: "user", content: [reference, reference] }];
  const resolved = await resolveAttachmentReferences(refs, alice, {} as any, bucket.env, access) as any[];
  assert.deepEqual(resolved[0].content, [photo, photo]);
  assert.equal(bucket.reads.length, 1, "same bytes read/encoded only once in a request");
  await assert.rejects(resolveAttachmentReferences(refs, bob, {} as any, bucket.env, access), { reason: "image_reference_missing" });
  const readCount = bucket.reads.length;
  await assert.rejects(resolveAttachmentReferences(refs, alice, {} as any, bucket.env, async () => ({ images: false, writable: true })), { reason: "image_reference_plan_required" });
  assert.equal(bucket.reads.length, readCount);
  await assert.rejects(resolveAttachmentReferences(refs, alice, {} as any, { ...bucket.env, STUDY_IMAGE_REUSE_ENABLED: "0" }, access), { reason: "image_reference_disabled" });
  bucket.missing = true;
  await assert.rejects(resolveAttachmentReferences(refs, alice, {} as any, bucket.env, access), { reason: "image_reference_missing" });
  bucket.missing = false; bucket.corrupt = true;
  await assert.rejects(resolveAttachmentReferences(refs, alice, {} as any, bucket.env, access), { reason: "image_reference_mismatch" });
  bucket.corrupt = false; bucket.wrongOwner = true;
  await assert.rejects(resolveAttachmentReferences(refs, alice, {} as any, bucket.env, access), { reason: "image_reference_mismatch" });
  bucket.wrongOwner = false;
  const forged = [{ role: "user", content: [{ ...reference, source: { ...reference.source, attachmentId: `../${hash}` } }] }];
  await assert.rejects(resolveAttachmentReferences(forged, alice, {} as any, bucket.env, access), { reason: "image_reference_invalid" });
});

test("P5 retry of an owned existing task does not re-resolve images or start another generation", async () => {
  const id = "11111111-1111-4111-8111-111111111111";
  let permissionChecks = 0;
  const client: any = { from: () => {
    const q: any = { select: () => q, eq: () => q, maybeSingle: async () => ({ data: { id, user_id: alice, status: "succeeded" } }) };
    return q;
  } };
  const handler = createStudyJobHandlers({
    getClient: () => client, requireUser: async () => ({ id: alice }) as any,
    env: { BATCH_CHECK_WORKER_SECRET: "test", URL: "https://app.test" },
    getProductMode: async () => "subscriptions", assertModeFeature: async () => { permissionChecks++; },
    resolveImages: async () => { throw new Error("must reconnect, not reread expired images"); },
    fetchImpl: async () => { throw new Error("must not dispatch completed work"); },
  } as any).submit;
  const result = await handler({ httpMethod: "POST", body: JSON.stringify({ jobId: id, subject: "math", mode: "solve", messages: [{ role: "user", content: [reference] }] }) });
  assert.equal(result.statusCode, 202); assert.equal(JSON.parse(result.body).jobId, id);
  assert.equal(permissionChecks, 1);
});

test("P5 P4 upload hints avoid sending unchanged images each save; failed commit invalidates hints and preserves retry identity", async () => {
  setAttachmentReferenceCapability(alice, false);
  const local: any = { id: "p5-sync", ownerId: alice, historyType: "solve", messages: [{ id: "m1", role: "user", displayText: "题目", hadImage: true, imageCount: 1, imageIds: ["image"] }] };
  const blob = new Blob([bytes], { type: "image/jpeg" });
  let state: any = {}; let remote: any = { row: null }; let uploads = 0; let fail = false;
  const operations: string[] = [];
  const deps: ConversationSyncDependencies = {
    ownerId: alice, images: true, writable: true, signal: new AbortController().signal,
    listLocal: async () => [local], getImage: async () => blob,
    state: async (_id, next) => { if (next) state = next; return state; },
    upload: async () => { uploads++; }, download: async () => blob, restore: async () => {},
    request: async body => {
      if (body.action === "get") return { ...remote, imageRequestReferences: true };
      operations.push(body.operationId);
      if (fail) throw new Error("R2 confirmation failed");
      const digest = await contentHash(stableJson(body.document));
      remote = { row: { revision: body.expectedRevision + 1, content_hash: digest }, document: body.document };
      return { ok: true, revision: remote.row.revision, contentHash: digest };
    },
  };
  try {
    await syncOneConversation(deps, local.id); assert.equal(uploads, 1);
    local.messages.push({ id: "m2", role: "assistant", displayText: "正文" });
    await syncOneConversation(deps, local.id); assert.equal(uploads, 1);
    local.messages.push({ id: "m3", role: "user", displayText: "继续" });
    fail = true;
    await assert.rejects(syncOneConversation(deps, local.id)); assert.ok(state.pending);
    const pendingOperation = state.pending.operationId;
    fail = false;
    await syncOneConversation(deps, local.id); assert.equal(uploads, 2);
    assert.equal(operations.at(-1), pendingOperation);
    assert.equal(remote.document.session.id, local.id);
    assert.deepEqual(remote.document.session.messages.map((m: any) => m.id), ["m1", "m2", "m3"]);
  } finally { setAttachmentReferenceCapability(alice, false); }
});
